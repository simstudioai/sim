/**
 * @vitest-environment node
 */
import { execFile, execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http'
import { createServer, type Server } from 'node:https'
import { type AddressInfo, connect, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { TLSSocket } from 'node:tls'
import { promisify } from 'node:util'
import type { V1Pod } from '@kubernetes/client-node'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  loadDefaultKubeConfig,
  openSandboxCluster,
} from '@/lib/execution/remote-sandbox/kubernetes/cluster'

/**
 * The cluster client against an API server that only a kubeconfig's own CA vouches for and that
 * demands the kubeconfig's client certificate, as a managed control plane does. Sim's app image
 * runs under Bun, while Vitest runs on Node: Bun's fetch ignores the undici `dispatcher`
 * client-node hands it the CA and client certificate through, so the same client that passes here
 * on Node failed every call in the image with "unable to verify the first certificate". Each case
 * therefore runs once in this process (Node) and once in a `bun` child process.
 *
 * Failure modes:
 * - an API call (RuntimeClass read) does not trust the kubeconfig CA or present its certificate;
 * - a pod watch, which client-node issues through its own fetch, does not either;
 * - the client trusts a server the kubeconfig CA did not sign (verification switched off);
 * - under Bun, an operator's `HTTPS_PROXY` carries API calls that client-node sends directly;
 * - under Bun, `NO_PROXY` skips the kubeconfig's `proxy-url`, which client-node always uses.
 *
 * Real loopback TLS, a real child runtime, and real timers, so this is an integration suite. It
 * reads neither PostgreSQL nor Redis, which the integration setup still requires to be configured.
 */

const APP_ROOT = path.resolve(import.meta.dirname, '../../../../')
const execFileAsync = promisify(execFile)
const NAMESPACE = 'sandboxes'
const POD_NAME = 'sim-sbx-tls'
const RESULT_PREFIX = 'CLUSTER_RESULT '

interface ClusterProbe {
  handler?: string | null
  handlerError?: string
  watch?: string
  watchError?: string
}

/** What a cluster client did against the server: the handler it read and how its watch ended. */
async function probe(): Promise<ClusterProbe> {
  const cluster = await openSandboxCluster(await loadDefaultKubeConfig(), NAMESPACE)
  const result: ClusterProbe = {}
  try {
    result.handler = await cluster.readRuntimeClassHandler('gvisor')
  } catch (error) {
    result.handlerError = String(error)
  }
  try {
    result.watch = await cluster.watchPod(
      POD_NAME,
      undefined,
      (pod: V1Pod) => pod.status?.phase === 'Running',
      AbortSignal.timeout(5_000)
    )
  } catch (error) {
    result.watchError = String(error)
  }
  return result
}

/** The same probe, run by `bun` from the app root so `@/` resolves as in the app image. */
async function probeUnderBun(
  kubeconfig: string,
  extraEnv: Record<string, string> = {}
): Promise<ClusterProbe> {
  const script = `
    const { loadDefaultKubeConfig, openSandboxCluster } = await import('@/lib/execution/remote-sandbox/kubernetes/cluster')
    const cluster = await openSandboxCluster(await loadDefaultKubeConfig(), ${JSON.stringify(NAMESPACE)})
    const result = {}
    try { result.handler = await cluster.readRuntimeClassHandler('gvisor') } catch (error) { result.handlerError = String(error) }
    try {
      result.watch = await cluster.watchPod(${JSON.stringify(POD_NAME)}, undefined, (pod) => pod.status?.phase === 'Running', AbortSignal.timeout(5000))
    } catch (error) { result.watchError = String(error) }
    process.stdout.write('\\n${RESULT_PREFIX}' + JSON.stringify(result) + '\\n')
    process.exit(0)
  `
  const { NODE_EXTRA_CA_CERTS: _extraCa, ...inherited } = process.env
  const { stdout } = await execFileAsync('bun', ['-e', script], {
    cwd: APP_ROOT,
    env: { ...inherited, KUBECONFIG: kubeconfig, ...extraEnv },
    timeout: 30_000,
  })
  const line = stdout.split('\n').find((entry) => entry.startsWith(RESULT_PREFIX))
  if (!line) throw new Error(`bun printed no result:\n${stdout}`)
  return JSON.parse(line.slice(RESULT_PREFIX.length)) as ClusterProbe
}

let directory = ''
let server: Server
let trustedConfig = ''
let foreignCaConfig = ''
let proxiedConfig = ''
/**
 * A forward proxy that tunnels CONNECT to the API server when `tunnels` is set and refuses it
 * otherwise; `connects` counts every CONNECT it saw.
 */
let proxy: HttpServer
const proxyState = { tunnels: true, connects: 0 }
const proxySockets = new Set<Socket>()
/** Client certificate subjects the server saw, one per request. */
const clientSubjects: string[] = []

function openssl(...args: string[]): void {
  execFileSync('openssl', args, { cwd: directory, stdio: 'pipe' })
}

/** A CA, and a certificate it signs with `extensions` (a v3 extension section body). */
function issueCertificate(ca: string, name: string, subject: string, extensions: string): void {
  writeFileSync(path.join(directory, `${name}.ext`), extensions)
  openssl('genrsa', '-out', `${name}.key`, '2048')
  openssl('req', '-new', '-key', `${name}.key`, '-subj', subject, '-out', `${name}.csr`)
  openssl(
    'x509',
    '-req',
    '-in',
    `${name}.csr`,
    '-CA',
    `${ca}.crt`,
    '-CAkey',
    `${ca}.key`,
    '-CAcreateserial',
    '-days',
    '1',
    '-extfile',
    `${name}.ext`,
    '-out',
    `${name}.crt`
  )
}

function createCa(name: string): void {
  openssl(
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    `${name}.key`,
    '-subj',
    `/CN=${name}`,
    '-days',
    '1',
    '-out',
    `${name}.crt`
  )
}

function pem(name: string): string {
  return readFileSync(path.join(directory, name), 'utf8')
}

function base64(name: string): string {
  return Buffer.from(pem(name)).toString('base64')
}

function writeKubeconfig(file: string, port: number, caFile: string, proxyUrl?: string): string {
  const target = path.join(directory, file)
  writeFileSync(
    target,
    [
      'apiVersion: v1',
      'kind: Config',
      'clusters:',
      `- name: tls\n  cluster:\n    server: https://127.0.0.1:${port}\n    certificate-authority-data: ${base64(caFile)}${proxyUrl ? `\n    proxy-url: ${proxyUrl}` : ''}`,
      'users:',
      `- name: sim\n  user:\n    client-certificate-data: ${base64('client.crt')}\n    client-key-data: ${base64('client.key')}`,
      'contexts:',
      '- name: tls\n  context:\n    cluster: tls\n    user: sim',
      'current-context: tls',
      '',
    ].join('\n')
  )
  return target
}

const runningPod: V1Pod = {
  metadata: { name: POD_NAME, namespace: NAMESPACE, resourceVersion: '2' },
  status: { phase: 'Running' },
}

beforeAll(async () => {
  directory = mkdtempSync(path.join(tmpdir(), 'sim-k8s-tls-'))
  createCa('cluster-ca')
  createCa('foreign-ca')
  issueCertificate(
    'cluster-ca',
    'server',
    '/CN=kube-apiserver',
    'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=serverAuth\nsubjectAltName=IP:127.0.0.1\n'
  )
  issueCertificate(
    'cluster-ca',
    'client',
    '/CN=sim-sandbox-client',
    'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\nextendedKeyUsage=clientAuth\n'
  )

  server = createServer(
    {
      key: pem('server.key'),
      cert: pem('server.crt'),
      ca: pem('cluster-ca.crt'),
      requestCert: true,
      rejectUnauthorized: true,
    },
    (request, response) => {
      const peer = (request.socket as TLSSocket).getPeerCertificate()
      clientSubjects.push(String(peer.subject?.CN ?? ''))
      const url = new URL(request.url ?? '/', 'https://127.0.0.1')
      if (url.pathname === '/apis/node.k8s.io/v1/runtimeclasses/gvisor') {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.end(
          JSON.stringify({
            apiVersion: 'node.k8s.io/v1',
            kind: 'RuntimeClass',
            metadata: { name: 'gvisor' },
            handler: 'runsc',
          })
        )
        return
      }
      if (
        url.pathname === `/api/v1/namespaces/${NAMESPACE}/pods` &&
        url.searchParams.get('watch') === 'true' &&
        url.searchParams.get('fieldSelector') === `metadata.name=${POD_NAME}`
      ) {
        response.writeHead(200, { 'content-type': 'application/json' })
        response.write(`${JSON.stringify({ type: 'MODIFIED', object: runningPod })}\n`)
        return
      }
      response.writeHead(404, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ kind: 'Status', status: 'Failure', code: 404 }))
    }
  )
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as AddressInfo
  trustedConfig = writeKubeconfig('trusted', port, 'cluster-ca.crt')
  foreignCaConfig = writeKubeconfig('foreign', port, 'foreign-ca.crt')

  proxy = createHttpServer((_request, response) => response.writeHead(502).end())
  proxy.on('connect', (request, client: Socket) => {
    proxyState.connects++
    proxySockets.add(client)
    if (!proxyState.tunnels) return void client.end('HTTP/1.1 403 Forbidden\r\n\r\n')
    const [host, targetPort] = (request.url ?? '').split(':')
    const upstream = connect(Number(targetPort), host, () => {
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n')
      upstream.pipe(client)
      client.pipe(upstream)
    })
    proxySockets.add(upstream)
    upstream.on('error', () => client.destroy())
    client.on('error', () => upstream.destroy())
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  const proxyPort = (proxy.address() as AddressInfo).port
  proxiedConfig = writeKubeconfig(
    'proxied',
    port,
    'cluster-ca.crt',
    `http://127.0.0.1:${proxyPort}`
  )
})

afterAll(async () => {
  vi.unstubAllEnvs()
  server.closeAllConnections()
  for (const socket of proxySockets) socket.destroy()
  await new Promise<void>((resolve) => server.close(() => resolve()))
  await new Promise<void>((resolve) => proxy.close(() => resolve()))
  rmSync(directory, { recursive: true, force: true })
})

describe('cluster client over TLS with the kubeconfig CA and client certificate', () => {
  it('reads and watches on Node', async () => {
    vi.stubEnv('KUBECONFIG', trustedConfig)
    clientSubjects.length = 0
    expect(await probe()).toEqual({ handler: 'runsc', watch: 'matched' })
    expect(clientSubjects).toEqual(['sim-sandbox-client', 'sim-sandbox-client'])
  })

  it('reads and watches under Bun, without NODE_EXTRA_CA_CERTS', async () => {
    clientSubjects.length = 0
    expect(await probeUnderBun(trustedConfig)).toEqual({ handler: 'runsc', watch: 'matched' })
    expect(clientSubjects).toEqual(['sim-sandbox-client', 'sim-sandbox-client'])
  })

  it('refuses a server the kubeconfig CA did not sign, under Bun', async () => {
    clientSubjects.length = 0
    const result = await probeUnderBun(foreignCaConfig)
    expect(result.handler).toBeUndefined()
    expect(result.handlerError).toMatch(/RuntimeClass read failed/)
    expect(result.watch).toBe('ended')
    expect(clientSubjects).toEqual([])
  })

  it('reaches the API server directly under Bun, whatever HTTPS_PROXY says', async () => {
    clientSubjects.length = 0
    proxyState.tunnels = false
    proxyState.connects = 0
    const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`
    const result = await probeUnderBun(trustedConfig, {
      HTTPS_PROXY: proxyUrl,
      https_proxy: proxyUrl,
      NO_PROXY: '',
      no_proxy: '',
    })
    expect(result).toEqual({ handler: 'runsc', watch: 'matched' })
    expect(proxyState.connects).toBe(0)
  })

  it("tunnels through the kubeconfig's proxy-url under Bun, even for a host NO_PROXY names", async () => {
    clientSubjects.length = 0
    proxyState.tunnels = true
    proxyState.connects = 0
    const result = await probeUnderBun(proxiedConfig, { NO_PROXY: '127.0.0.1' })
    expect(result).toEqual({ handler: 'runsc', watch: 'matched' })
    expect(proxyState.connects).toBeGreaterThan(0)
    expect(clientSubjects).toEqual(['sim-sandbox-client', 'sim-sandbox-client'])
  })
})
