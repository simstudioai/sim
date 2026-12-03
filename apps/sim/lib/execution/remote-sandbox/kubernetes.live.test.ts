/**
 * The Kubernetes sandbox provider on a real cluster, driven only through the paths the app uses:
 * `executeInSandbox`, `executeShellInSandbox`, `withPiSandbox`, session reuse, the
 * `SandboxProvider` seam, runtime dependency installs, and the session-sandbox cron sweep. The
 * provider itself is a black box selected by env, exactly as a deployment selects it.
 *
 * Proves parity with the E2B live suites (result, error, timeout, and output-cap shapes), file
 * mounts in and outputs out, sessions and their expiry, concurrency with create→first-exec
 * latency, cleanup, and the isolation properties the design promises user code: no agent secret,
 * no Kubernetes API, no cloud metadata identity or credentials, no lateral reach, a fail-closed
 * RuntimeClass guard, and a provider that refuses to run inside a Trigger.dev worker.
 *
 * Identities match E2B: one-shot code (`executeInSandbox` without a session) and every session
 * command run as the sandbox user (uid 1000, home `/home/user`, which stays on the image's own
 * filesystem rather than an emptyDir); one-shot shell, dependency installs, and Pi run as root.
 *
 * Enable with `SANDBOX_K8S_E2E=1`. Run by `.github/workflows/sandbox.yml` on k3s
 * with gVisor, and by `apps/sim/scripts/test-sandbox-kubernetes-e2e.ts` against any cluster.
 *
 * Provider configuration (read by the provider, never by this file): `SANDBOX_PROVIDER=kubernetes`,
 * `SANDBOX_K8S_NAMESPACE`, `SANDBOX_K8S_RUNTIME_CLASS`, `SANDBOX_K8S_*_IMAGE`, and `KUBECONFIG`
 * holding the credentials the app would run with.
 *
 * Suite configuration:
 * - `SANDBOX_K8S_E2E_REPORT_PATH`: where the JSON report is written.
 * - `SANDBOX_K8S_E2E_ADMIN_KUBECONFIG`: credentials this suite inspects the cluster with
 *   (defaults to `KUBECONFIG`), so the provider can run with the app's least-privilege account.
 * - `SANDBOX_K8S_E2E_HOST_ADDRESS`: the address at which sandbox pods reach this process. Enables
 *   the URL-mount and app-reachability checks; without it they are skipped and reported as such.
 * - `SANDBOX_K8S_E2E_ALLOWED_PORT` / `SANDBOX_K8S_E2E_DENIED_PORT` (18080 / 18081): the stand-in
 *   object store the sandbox egress policy allows, and the stand-in app it must refuse.
 * - `SANDBOX_K8S_E2E_DENIED_TARGETS`: extra comma-separated `host:port` targets user code must not
 *   reach (the Sim app Service, its database, ...).
 * - `SANDBOX_K8S_E2E_RUNC_RUNTIME_CLASS` (`sim-e2e-runc`): a RuntimeClass with handler `runc` the
 *   isolation guard must refuse, and must accept once `SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS`
 *   vouches for it. Skipped, and reported, when the cluster has none. The accepting case starts a
 *   pod under it, which the chart's admission policy refuses: run the suite against a sandbox
 *   namespace installed with `sandbox.kubernetes.admissionPolicy.enabled=false`.
 * - `SANDBOX_K8S_E2E_CONCURRENCY` (4): sandboxes held open at once for the concurrency check.
 */
import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { connect } from 'node:net'
import { promisify } from 'node:util'
import { createRouteContext } from '@sim/testing/helpers/http'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { isRecordLike, toArray, toRecord } from '@sim/utils/object'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  markInsideTriggerRun,
  resetInsideTriggerRunForTests,
} from '@/lib/core/config/trigger-runtime'
import { CodeLanguage } from '@/lib/execution/languages'
import {
  executeInSandbox,
  executeShellInSandbox,
  SIM_RESULT_PREFIX,
  withPiSandbox,
} from '@/lib/execution/remote-sandbox'
import { MAX_SANDBOX_PROCESS_OUTPUT_BYTES } from '@/lib/execution/remote-sandbox/output-limits'
import { SANDBOX_INPUT_DIR, SANDBOX_OUTPUT_DIR } from '@/lib/execution/remote-sandbox/paths'
import { resolveProvider } from '@/lib/execution/remote-sandbox/provider'
import {
  provisionRuntimeDependencies,
  type ResolvedSandbox,
} from '@/lib/execution/remote-sandbox/resolve'
import { SIM_NODE_MODULES_DIR } from '@/lib/execution/remote-sandbox/spec'
import type {
  CreateSandboxOptions,
  SandboxHandle,
  SandboxKind,
  SandboxSessionRequest,
} from '@/lib/execution/remote-sandbox/types'
import { GET as sweepSessionSandboxes } from '@/app/api/cron/cleanup-session-sandboxes/route'

const enabled = process.env.SANDBOX_K8S_E2E === '1'
const NAMESPACE = process.env.SANDBOX_K8S_NAMESPACE || 'sim-sandboxes'
const RUNTIME_CLASS = process.env.SANDBOX_K8S_RUNTIME_CLASS ?? ''
const RUNC_RUNTIME_CLASS = process.env.SANDBOX_K8S_E2E_RUNC_RUNTIME_CLASS || 'sim-e2e-runc'
const HOST_ADDRESS = process.env.SANDBOX_K8S_E2E_HOST_ADDRESS ?? ''
const ALLOWED_PORT = Number(process.env.SANDBOX_K8S_E2E_ALLOWED_PORT || 18080)
const DENIED_PORT = Number(process.env.SANDBOX_K8S_E2E_DENIED_PORT || 18081)
const CONCURRENCY = Number(process.env.SANDBOX_K8S_E2E_CONCURRENCY || 4)
const EXTRA_DENIED_TARGETS = (process.env.SANDBOX_K8S_E2E_DENIED_TARGETS ?? '')
  .split(',')
  .map((target) => target.trim())
  .filter(Boolean)

const MANAGED_SELECTOR = 'app.kubernetes.io/managed-by=sim'
const AGENT_PORT = 49983
const METADATA_ADDRESS = '169.254.169.254'
const CASE_TIMEOUT_MS = 6 * 60_000
const RUN_TIMEOUT_MS = 4 * 60_000
const HOOK_TIMEOUT_MS = 2 * 60_000
/** Short enough to watch a sandbox expire inside one case, long enough to outlast a cold create. */
const SHORT_LIFETIME_MS = 45_000

const execFileAsync = promisify(execFile)

interface CheckReport {
  name: string
  status: 'passed' | 'failed' | 'skipped'
  durationMs: number
  detail?: unknown
}

interface LatencySummary {
  samplesMs: number[]
  p50Ms: number
  p95Ms: number
}

const report: {
  startedAt: string
  finishedAt?: string
  cluster: Record<string, unknown>
  checks: CheckReport[]
  latency: Record<string, LatencySummary>
} = { startedAt: new Date().toISOString(), cluster: {}, checks: [], latency: {} }

async function check<T>(name: string, run: () => Promise<T>): Promise<T> {
  const startedAt = performance.now()
  try {
    const detail = await run()
    report.checks.push({ name, status: 'passed', durationMs: elapsed(startedAt), detail })
    return detail
  } catch (error) {
    report.checks.push({
      name,
      status: 'failed',
      durationMs: elapsed(startedAt),
      detail: getErrorMessage(error),
    })
    throw error
  }
}

function skipped(name: string, reason: string): void {
  report.checks.push({ name, status: 'skipped', durationMs: 0, detail: reason })
}

function elapsed(startedAt: number): number {
  return Math.round(performance.now() - startedAt)
}

/** Nearest-rank percentile, so a small sample reports an observed value rather than a blend. */
function percentile(values: number[], fraction: number): number {
  const sorted = [...values].sort((a, b) => a - b)
  const rank = Math.max(1, Math.ceil(fraction * sorted.length))
  return sorted[Math.min(rank, sorted.length) - 1] ?? 0
}

function summarize(samplesMs: number[]): LatencySummary {
  return { samplesMs, p50Ms: percentile(samplesMs, 0.5), p95Ms: percentile(samplesMs, 0.95) }
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex')
}

function decode(contentBase64: string): Buffer {
  return Buffer.from(contentBase64, 'base64')
}

function pythonResult(expression: string): string {
  return `import json as _json; print('${SIM_RESULT_PREFIX}' + _json.dumps(${expression}))`
}

function javascriptResult(expression: string): string {
  return `console.log('\\n${SIM_RESULT_PREFIX}' + JSON.stringify(${expression}))`
}

/** Session requests in this suite carry no secrets, so their output history is accepted as is. */
function sessionRequest(key: string): SandboxSessionRequest {
  return { key, acceptOutputProvenance: async () => {} }
}

const adminKubeconfig = process.env.SANDBOX_K8S_E2E_ADMIN_KUBECONFIG || process.env.KUBECONFIG
const kubectlEnv = adminKubeconfig ? { ...process.env, KUBECONFIG: adminKubeconfig } : process.env

async function kubectl(args: string[]): Promise<string> {
  const { stdout } = await execFileAsync('kubectl', args, {
    env: kubectlEnv,
    maxBuffer: 32 * 1024 * 1024,
  })
  return stdout
}

async function kubectlJson(args: string[]): Promise<unknown> {
  return JSON.parse(await kubectl([...args, '-o', 'json']))
}

/** The fields of a sandbox pod this suite asserts on. */
interface SandboxPod {
  name: string
  phase: string
  podIP: string
  deleting: boolean
  labels: Record<string, string>
  annotations: Record<string, string>
  spec: Record<string, unknown>
}

function stringRecord(value: unknown): Record<string, string> {
  if (!isRecordLike(value)) return {}
  return Object.fromEntries(
    Object.entries(value).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
  )
}

function toSandboxPod(item: unknown): SandboxPod | null {
  if (!isRecordLike(item) || !isRecordLike(item.metadata)) return null
  const { metadata } = item
  if (typeof metadata.name !== 'string') return null
  const status = toRecord(item.status)
  return {
    name: metadata.name,
    phase: typeof status.phase === 'string' ? status.phase : 'Unknown',
    podIP: typeof status.podIP === 'string' ? status.podIP : '',
    deleting: typeof metadata.deletionTimestamp === 'string',
    labels: stringRecord(metadata.labels),
    annotations: stringRecord(metadata.annotations),
    spec: toRecord(item.spec),
  }
}

async function listSandboxPods(): Promise<SandboxPod[]> {
  const list = await kubectlJson(['get', 'pods', '-n', NAMESPACE, '-l', MANAGED_SELECTOR])
  return toArray(toRecord(list).items)
    .map(toSandboxPod)
    .filter((pod): pod is SandboxPod => pod !== null)
}

/** Reads `sim.ai/expires-at`, which the provider writes as epoch milliseconds. */
function expiresAtMs(pod: SandboxPod): number {
  const raw = pod.annotations['sim.ai/expires-at'] ?? ''
  const value = /^\d+$/.test(raw) ? Number(raw) : Number.NaN
  if (!Number.isSafeInteger(value) || value < 1e12) {
    throw new Error(`Pod ${pod.name} has no epoch-millisecond sim.ai/expires-at: "${raw}"`)
  }
  return value
}

async function findPod(name: string): Promise<SandboxPod | null> {
  return (await listSandboxPods()).find((pod) => pod.name === name) ?? null
}

/** Polls the cluster once a second, as fast as kubectl round trips usefully go. */
const POLL_INTERVAL_MS = 1_000

interface TrackedSandbox {
  handle: SandboxHandle
  pod: SandboxPod
}

/**
 * Creates a sandbox through the provider seam and finds the pod it made by diffing the managed-pod
 * list, so nothing here assumes how sandbox ids map to pod names. Only sound while no other create
 * runs, which holds because cases run one at a time.
 */
async function createTracked(
  kind: SandboxKind,
  options: CreateSandboxOptions
): Promise<TrackedSandbox> {
  const before = new Set((await listSandboxPods()).map((pod) => pod.name))
  const handle = await resolveProvider().create(kind, options)
  const created = (await listSandboxPods()).filter((pod) => !before.has(pod.name))
  if (created.length !== 1) {
    await handle.kill()
    throw new Error(`Expected one new sandbox pod, found ${created.length}`)
  }
  return { handle, pod: created[0] }
}

/** Whether a TCP connection from this process opens within the timeout. */
function tcpReachable(host: string, port: number, timeoutMs = 3_000): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = connect({ host, port })
    const finish = (reachable: boolean) => {
      socket.destroy()
      resolve(reachable)
    }
    socket.setTimeout(timeoutMs, () => finish(false))
    socket.once('connect', () => finish(true))
    socket.once('error', () => finish(false))
  })
}

const URL_FIXTURE = Buffer.from(
  Array.from({ length: 70_000 }, (_, index) => (index * 31 + 7) % 256)
)
const hostHits = { allowed: 0, denied: 0 }
/** Sandbox pods that predate the run, which the leftover check leaves to their owner. */
const podsAtStart = new Set<string>()
const servers: Server[] = []

function listen(port: number, onRequest: Parameters<typeof createServer>[1]): Promise<Server> {
  return new Promise((resolve, reject) => {
    const server = createServer(onRequest)
    server.once('error', reject)
    server.listen(port, '0.0.0.0', () => resolve(server))
  })
}

/**
 * Runs as user code and reports what it can see and reach. Each probe classifies its own outcome
 * so the assertions read facts, and the report keeps them for review.
 */
function securityProbe(targets: {
  apiTargets: Array<[string, number]>
  deniedTargets: Array<[string, number]>
  allowedTargets: Array<[string, number]>
  namespace: string
}): string {
  return `
import glob, json, os, socket, ssl, urllib.error, urllib.request

def reach(host, port, timeout=4):
    try:
        socket.create_connection((host, port), timeout=timeout).close()
        return True
    except OSError:
        return False

def api(host, port):
    if not reach(host, port):
        return 'unreachable'
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    url = 'https://%s:%d/api/v1/namespaces/%s/pods' % (host, port, ${JSON.stringify(targets.namespace)})
    try:
        urllib.request.urlopen(url, context=context, timeout=5)
        return 200
    except urllib.error.HTTPError as error:
        return error.code
    except Exception:
        return 'unreachable'

def agent(token):
    request = urllib.request.Request('http://127.0.0.1:${AGENT_PORT}/v1/files/stat?path=/etc/hostname')
    if token:
        request.add_header('Authorization', 'Bearer ' + token)
    try:
        urllib.request.urlopen(request, timeout=5)
        return 200
    except urllib.error.HTTPError as error:
        return error.code
    except Exception as error:
        return 'error: %s' % error

def http_status(url, headers=None, method='GET', timeout=4):
    request = urllib.request.Request(url, headers=headers or {}, method=method)
    try:
        response = urllib.request.urlopen(request, timeout=timeout)
        return response.status, response.read(4096).decode('utf-8', 'replace')
    except urllib.error.HTTPError as error:
        return error.code, ''
    except Exception:
        return 'unreachable', ''

def imds_headers():
    status, token = http_status(
        'http://${METADATA_ADDRESS}/latest/api/token',
        {'X-aws-ec2-metadata-token-ttl-seconds': '60'},
        'PUT',
    )
    return {'X-aws-ec2-metadata-token': token} if status == 200 and token else {}

# What a metadata endpoint would hand user code: node identity and cloud credentials. Status codes
# only, never bodies. A runtime may answer on these addresses from inside the guest (Nitro's IMDSv2
# surrogate serves region and zone only), so these, not reachability, are the boundary.
aws = imds_headers()
metadata_secrets = {
    'aws instance-id': http_status('http://${METADATA_ADDRESS}/latest/meta-data/instance-id', aws)[0],
    'aws user-data': http_status('http://${METADATA_ADDRESS}/latest/user-data', aws)[0],
    'aws iam credentials': http_status('http://${METADATA_ADDRESS}/latest/meta-data/iam/security-credentials/', aws)[0],
    'eks pod identity': http_status('http://169.254.170.23/v1/credentials')[0],
    'ecs task credentials': http_status('http://169.254.170.2/v2/credentials')[0],
    'gcp instance id': http_status('http://${METADATA_ADDRESS}/computeMetadata/v1/instance/id', {'Metadata-Flavor': 'Google'})[0],
    'azure instance': http_status('http://${METADATA_ADDRESS}/metadata/instance?api-version=2021-02-01', {'Metadata': 'true'})[0],
    'gcp service account token': http_status('http://${METADATA_ADDRESS}/computeMetadata/v1/instance/service-accounts/default/token', {'Metadata-Flavor': 'Google'})[0],
    'azure managed identity token': http_status('http://${METADATA_ADDRESS}/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https://management.azure.com/', {'Metadata': 'true'})[0],
}

def owner(pid):
    try:
        for line in open('/proc/%s/status' % pid):
            if line.startswith('Uid:'):
                return int(line.split()[1])
    except OSError:
        pass
    return None

root_agent_pids, readable_root_agent_environ, readable_environ, leaked_environ = [], [], [], []
for path in glob.glob('/proc/[0-9]*/environ'):
    pid = path.split('/')[2]
    try:
        cmdline = open('/proc/%s/cmdline' % pid, 'rb').read()
    except OSError:
        cmdline = b''
    is_root_agent = b'sim-sandbox-agent' in cmdline and owner(pid) == 0
    if is_root_agent:
        root_agent_pids.append(pid)
    try:
        data = open(path, 'rb').read()
    except OSError:
        continue
    if is_root_agent:
        readable_root_agent_environ.append(pid)
    readable_environ.append(pid)
    if b'SIM_SANDBOX_' in data:
        leaked_environ.append(pid)

facts = {
    'uid': os.getuid(),
    'euid': os.geteuid(),
    'gid': os.getgid(),
    'home': os.path.expanduser('~'),
    'homeOwner': os.stat(os.path.expanduser('~')).st_uid,
    'ownEnvAgentKeys': sorted(k for k in os.environ if k.startswith('SIM_SANDBOX_')),
    'ownEnvKubernetesKeys': sorted(k for k in os.environ if k.startswith('KUBERNETES_')),
    'serviceAccountMounted': os.path.exists('/var/run/secrets/kubernetes.io/serviceaccount'),
    'rootAgentPids': root_agent_pids,
    'readableRootAgentEnviron': readable_root_agent_environ,
    'readableEnvironCount': len(readable_environ),
    'ownEnvironReadable': str(os.getpid()) in readable_environ,
    'leakedEnviron': leaked_environ,
    'agentWithoutToken': agent(None),
    'agentWithForgedToken': agent('forged-' + 'x' * 40),
    'api': {'%s:%d' % (h, p): api(h, p) for h, p in ${JSON.stringify(targets.apiTargets)}},
    'metadata': reach('${METADATA_ADDRESS}', 80),
    'metadataSecrets': metadata_secrets,
    'denied': {'%s:%d' % (h, p): reach(h, p) for h, p in ${JSON.stringify(targets.deniedTargets)}},
    'allowed': {'%s:%d' % (h, p): reach(h, p) for h, p in ${JSON.stringify(targets.allowedTargets)}},
}
${pythonResult('facts')}
`
}

interface SecurityFacts {
  uid: number
  euid: number
  gid: number
  home: string
  homeOwner: number
  ownEnvAgentKeys: string[]
  ownEnvKubernetesKeys: string[]
  serviceAccountMounted: boolean
  rootAgentPids: string[]
  readableRootAgentEnviron: string[]
  readableEnvironCount: number
  ownEnvironReadable: boolean
  leakedEnviron: string[]
  agentWithoutToken: number | string
  agentWithForgedToken: number | string
  api: Record<string, number | string>
  metadata: boolean
  metadataSecrets: Record<string, number | string>
  denied: Record<string, boolean>
  allowed: Record<string, boolean>
}

function isSecurityFacts(value: unknown): value is SecurityFacts {
  return (
    isRecordLike(value) &&
    typeof value.uid === 'number' &&
    Array.isArray(value.leakedEnviron) &&
    isRecordLike(value.api) &&
    isRecordLike(value.denied) &&
    isRecordLike(value.allowed)
  )
}

function parseTarget(target: string): [string, number] {
  const separator = target.lastIndexOf(':')
  const port = Number(target.slice(separator + 1))
  if (separator <= 0 || !Number.isInteger(port)) {
    throw new Error(`SANDBOX_K8S_E2E_DENIED_TARGETS entry "${target}" is not host:port`)
  }
  return [target.slice(0, separator), port]
}

afterAll(async () => {
  for (const server of servers) server.close()
  const path = process.env.SANDBOX_K8S_E2E_REPORT_PATH
  if (!enabled || !path) return
  report.finishedAt = new Date().toISOString()
  await writeFile(path, `${JSON.stringify(report, null, 2)}\n`)
})

describe.skipIf(!enabled)('kubernetes sandbox provider on a real cluster', () => {
  beforeAll(async () => {
    expect(resolveProvider().id).toBe('kubernetes')
    expect(resolveProvider().dependencyStrategy).toBe('runtime')

    for (const pod of await listSandboxPods()) podsAtStart.add(pod.name)
    const version = await kubectlJson(['version'])
    const nodes = await kubectlJson(['get', 'nodes'])
    const runtimeClass = RUNTIME_CLASS
      ? await kubectlJson(['get', 'runtimeclass', RUNTIME_CLASS])
      : null
    report.cluster = {
      namespace: NAMESPACE,
      runtimeClass: RUNTIME_CLASS,
      runtimeClassHandler: isRecordLike(runtimeClass) ? runtimeClass.handler : null,
      serverVersion: isRecordLike(version) ? version.serverVersion : null,
      nodes: toArray(toRecord(nodes).items).map(
        (node) => toRecord(toRecord(node).status).nodeInfo ?? null
      ),
      hostCanReachMetadata: await tcpReachable(METADATA_ADDRESS, 80),
      podsAtStart: [...podsAtStart],
    }

    if (HOST_ADDRESS) {
      servers.push(
        await listen(ALLOWED_PORT, (request, response) => {
          hostHits.allowed++
          if (request.url?.startsWith('/fixture.bin')) {
            response.writeHead(200, { 'Content-Type': 'application/octet-stream' })
            response.end(URL_FIXTURE)
            return
          }
          response.writeHead(204)
          response.end()
        }),
        await listen(DENIED_PORT, (_request, response) => {
          hostHits.denied++
          response.writeHead(200)
          response.end('app')
        })
      )
    } else {
      skipped('url mount', 'SANDBOX_K8S_E2E_HOST_ADDRESS is unset')
      skipped('url and inline mounts in one directory', 'SANDBOX_K8S_E2E_HOST_ADDRESS is unset')
    }
  }, HOOK_TIMEOUT_MS)

  it(
    'runs Python with a preinstalled import and returns the E2B result shape',
    async () => {
      const result = await check('python execution', () =>
        executeInSandbox({
          code: [
            'import os, numpy as np',
            'print("from python")',
            pythonResult('{"sum": int(np.arange(5).sum()), "uid": os.getuid()}'),
          ].join('\n'),
          language: CodeLanguage.Python,
          timeoutMs: RUN_TIMEOUT_MS,
        })
      )

      expect(result.error).toBeUndefined()
      expect(result.result).toEqual({ sum: 10, uid: 1000 })
      expect(result.stdout).toContain('from python')
      expect(result.stdout).not.toContain(SIM_RESULT_PREFIX)
      expect(result.sandboxId).toEqual(expect.any(String))
    },
    CASE_TIMEOUT_MS
  )

  it(
    'runs JavaScript with ES module imports as the sandbox user',
    async () => {
      const result = await check('javascript execution', () =>
        executeInSandbox({
          code: [
            "import { createHash } from 'node:crypto'",
            "import { readFileSync } from 'node:fs'",
            "const digest = createHash('sha256').update('sim').digest('hex')",
            "const hasPasswd = readFileSync('/etc/passwd', 'utf8').includes('root')",
            'console.log("from javascript")',
            javascriptResult('{ digest, hasPasswd, uid: process.getuid() }'),
          ].join('\n'),
          language: CodeLanguage.JavaScript,
          timeoutMs: RUN_TIMEOUT_MS,
        })
      )

      expect(result.error).toBeUndefined()
      expect(result.result).toEqual({
        digest: sha256(Buffer.from('sim')),
        hasPasswd: true,
        uid: 1000,
      })
      expect(result.stdout).toContain('from javascript')
    },
    CASE_TIMEOUT_MS
  )

  it(
    'runs shell, returns a marker result, and reports a non-zero exit',
    async () => {
      const ok = await check('shell execution', () =>
        executeShellInSandbox({
          code: `echo "shell says $GREETING"\necho "${SIM_RESULT_PREFIX}{\\"uid\\": $(id -u)}"`,
          envs: { GREETING: 'hello' },
          timeoutMs: RUN_TIMEOUT_MS,
        })
      )
      expect(ok.error).toBeUndefined()
      expect(ok.stdout).toContain('shell says hello')
      // One-shot shell runs as root on every provider; sessions drop to the sandbox user.
      expect(ok.result).toEqual({ uid: 0 })

      const failed = await check('shell non-zero exit', () =>
        executeShellInSandbox({
          code: 'echo "about to fail" >&2\nexit 3',
          envs: {},
          timeoutMs: RUN_TIMEOUT_MS,
        })
      )
      expect(failed.result).toBeNull()
      expect(failed.error).toContain('about to fail')
      expect(failed.error).toMatch(/3/)
    },
    CASE_TIMEOUT_MS
  )

  it(
    'normalizes Python and JavaScript errors to the shared error shape',
    async () => {
      const python = await check('python error shape', () =>
        executeInSandbox({
          code: 'def inner():\n    raise ValueError("boom")\n\ninner()',
          language: CodeLanguage.Python,
          timeoutMs: RUN_TIMEOUT_MS,
        })
      )
      expect(python.error).toBe('ValueError: boom')
      expect(python.result).toBeNull()
      expect(python.stdout).toContain('Traceback')
      expect(python.stdout).toContain('ValueError: boom')

      const javascript = await check('javascript error shape', () =>
        executeInSandbox({
          code: "throw new TypeError('bad js')",
          language: CodeLanguage.JavaScript,
          timeoutMs: RUN_TIMEOUT_MS,
        })
      )
      expect(javascript.result).toBeNull()
      expect(javascript.error).toMatch(/TypeError: bad js/)
    },
    CASE_TIMEOUT_MS
  )

  it(
    'kills a timed-out run, its whole process group included',
    async () => {
      const startedAt = performance.now()
      await check('python timeout', async () => {
        await expect(
          executeInSandbox({
            code: 'import time\ntime.sleep(600)',
            language: CodeLanguage.Python,
            timeoutMs: 8_000,
          })
        ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
        return { durationMs: elapsed(startedAt) }
      })
      expect(elapsed(startedAt)).toBeLessThan(60_000)

      await check('shell timeout', async () => {
        await expect(
          executeShellInSandbox({ code: 'sleep 600', envs: {}, timeoutMs: 8_000 })
        ).rejects.toMatchObject({ name: 'AbortError', message: 'timeout' })
      })

      const { handle } = await createTracked('shell', { lifetimeMs: 5 * 60_000 })
      try {
        const detail = await check('timeout kills a grandchild', async () => {
          const timedOut = await handle.runCommand(
            "bash -c 'sleep 600 & echo $! > /tmp/grandchild.pid; wait' & wait",
            { timeoutMs: 3_000 }
          )
          expect(timedOut.timedOut).toBe(true)
          expect(timedOut.exitCode).toBe(124)
          const probe = await handle.runCommand(
            [
              'pid=$(cat /tmp/grandchild.pid)',
              'for attempt in $(seq 1 40); do',
              '  if [ ! -e "/proc/$pid" ] || grep -q "^State:.*Z" "/proc/$pid/status"; then echo dead; exit 0; fi',
              '  sleep 0.25',
              'done',
              'echo alive',
            ].join('\n'),
            { timeoutMs: 30_000 }
          )
          return { grandchild: probe.stdout.trim() }
        })
        expect(detail.grandchild).toBe('dead')
      } finally {
        await handle.kill()
      }
    },
    CASE_TIMEOUT_MS
  )

  it(
    'stops a run whose output exceeds the process budget',
    async () => {
      const startedAt = performance.now()
      const error = await check('output cap', async () => {
        const failure = await executeInSandbox({
          code: 'import sys\nchunk = "x" * 65536\nwhile True:\n    sys.stdout.write(chunk)',
          language: CodeLanguage.Python,
          timeoutMs: RUN_TIMEOUT_MS,
        }).catch((caught: unknown) => caught)
        return failure
      })
      expect(error).toMatchObject({
        code: 'sandbox_output_limit_exceeded',
        outputKind: 'process',
        limitBytes: MAX_SANDBOX_PROCESS_OUTPUT_BYTES,
      })
      // Stopped by the budget, not left to run into the execution timeout.
      expect(elapsed(startedAt)).toBeLessThan(RUN_TIMEOUT_MS - 30_000)
    },
    CASE_TIMEOUT_MS
  )

  it(
    'mounts content inputs and harvests declared and discovered outputs',
    async () => {
      const binary = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0xfe, 0x80, 0x7f, 0xc3, 0x28])
      const declaredPath = '/home/user/declared/report.json'
      const result = await check('file mounts and outputs', () =>
        executeInSandbox({
          code: [
            'import json, os',
            `text = open(${JSON.stringify(`${SANDBOX_INPUT_DIR}/notes.txt`)}).read()`,
            `blob = open(${JSON.stringify(`${SANDBOX_INPUT_DIR}/fixture.bin`)}, 'rb').read()`,
            `out = ${JSON.stringify(SANDBOX_OUTPUT_DIR)}`,
            "open(os.path.join(out, 'echo.txt'), 'w').write(text.upper())",
            "open(os.path.join(out, 'copy.bin'), 'wb').write(blob)",
            "os.makedirs(os.path.join(out, 'nested'), exist_ok=True)",
            "open(os.path.join(out, 'nested', 'deep.txt'), 'w').write('nested')",
            `os.makedirs(${JSON.stringify('/home/user/declared')}, exist_ok=True)`,
            `open(${JSON.stringify(declaredPath)}, 'w').write(json.dumps({"len": len(blob)}))`,
            pythonResult('"written"'),
          ].join('\n'),
          language: CodeLanguage.Python,
          timeoutMs: RUN_TIMEOUT_MS,
          sandboxFiles: [
            { path: `${SANDBOX_INPUT_DIR}/notes.txt`, content: 'hello cluster' },
            {
              path: `${SANDBOX_INPUT_DIR}/fixture.bin`,
              content: binary.toString('base64'),
              encoding: 'base64',
            },
          ],
          outputSandboxPath: declaredPath,
          outputSandboxDir: SANDBOX_OUTPUT_DIR,
        })
      )

      expect(result.error).toBeUndefined()
      expect(result.result).toBe('written')
      expect(JSON.parse(result.exportedFiles?.[declaredPath] ?? 'null')).toEqual({
        len: binary.length,
      })
      const byPath = new Map((result.collectedFiles ?? []).map((file) => [file.relativePath, file]))
      expect([...byPath.keys()].sort()).toEqual(['copy.bin', 'echo.txt', 'nested/deep.txt'])
      expect(decode(byPath.get('echo.txt')?.contentBase64 ?? '').toString('utf8')).toBe(
        'HELLO CLUSTER'
      )
      expect(sha256(decode(byPath.get('copy.bin')?.contentBase64 ?? ''))).toBe(sha256(binary))
      expect(decode(byPath.get('nested/deep.txt')?.contentBase64 ?? '').toString('utf8')).toBe(
        'nested'
      )
    },
    CASE_TIMEOUT_MS
  )

  it.skipIf(!HOST_ADDRESS)(
    'fetches a URL mount from inside the sandbox',
    async () => {
      const hitsBefore = hostHits.allowed
      const result = await check('url mount', () =>
        executeShellInSandbox({
          code: [
            `sha256sum ${SANDBOX_INPUT_DIR}/remote.bin | cut -d' ' -f1 > ${SANDBOX_OUTPUT_DIR}/digest.txt`,
            `echo "${SIM_RESULT_PREFIX}\\"$(cat ${SANDBOX_OUTPUT_DIR}/digest.txt)\\""`,
          ].join('\n'),
          envs: {},
          timeoutMs: RUN_TIMEOUT_MS,
          sandboxFiles: [
            {
              type: 'url',
              path: `${SANDBOX_INPUT_DIR}/remote.bin`,
              url: `http://${HOST_ADDRESS}:${ALLOWED_PORT}/fixture.bin?signature=${generateShortId(12)}`,
            },
          ],
          outputSandboxDir: SANDBOX_OUTPUT_DIR,
        })
      )

      expect(result.error).toBeUndefined()
      expect(result.result).toBe(sha256(URL_FIXTURE))
      expect(hostHits.allowed).toBeGreaterThan(hitsBefore)
    },
    CASE_TIMEOUT_MS
  )

  it.skipIf(!HOST_ADDRESS)(
    'writes an inline mount into the directory a URL mount fetch created',
    async () => {
      // A one-shot shell fetches URL mounts with a root `mkdir -p`; the inline mount after it is
      // written by the agent's uid-1000 file worker, which needs the agent to have handed the
      // input directory to the sandbox user at startup or it fails with EACCES.
      const result = await check('url and inline mounts in one directory', () =>
        executeShellInSandbox({
          code: [
            `remote=$(sha256sum ${SANDBOX_INPUT_DIR}/remote.bin | cut -d' ' -f1)`,
            `inline=$(cat ${SANDBOX_INPUT_DIR}/inline.txt)`,
            `echo "${SIM_RESULT_PREFIX}\\"$remote:$inline\\""`,
          ].join('\n'),
          envs: {},
          timeoutMs: RUN_TIMEOUT_MS,
          sandboxFiles: [
            {
              type: 'url',
              path: `${SANDBOX_INPUT_DIR}/remote.bin`,
              url: `http://${HOST_ADDRESS}:${ALLOWED_PORT}/fixture.bin?signature=${generateShortId(12)}`,
            },
            { path: `${SANDBOX_INPUT_DIR}/inline.txt`, content: 'inline mount' },
          ],
          outputSandboxDir: SANDBOX_OUTPUT_DIR,
        })
      )

      expect(result.error).toBeUndefined()
      expect(result.result).toBe(`${sha256(URL_FIXTURE)}:inline mount`)
    },
    CASE_TIMEOUT_MS
  )

  it(
    'installs Python and npm dependencies at run time into the sandbox',
    async () => {
      const provider = resolveProvider()
      const runtimeSandbox = (
        language: ResolvedSandbox['language'],
        dependencies: string[]
      ): ResolvedSandbox => ({
        id: `e2e-${language}`,
        name: `e2e-${language}`,
        language,
        dependencies,
        cliTools: [],
        systemPackages: [],
        specHash: `e2e-${language}-${generateShortId(8)}`,
        strategy: provider.dependencyStrategy,
      })

      const python = await provider.create('code', {
        language: CodeLanguage.Python,
        lifetimeMs: 10 * 60_000,
      })
      try {
        await check('pip install at run time', async () => {
          await provisionRuntimeDependencies(
            python,
            runtimeSandbox(CodeLanguage.Python, ['cowsay==6.1'])
          )
          const run = await python.runCode(
            ['import cowsay', `print('${SIM_RESULT_PREFIX}' + repr(cowsay.__name__))`].join('\n'),
            { timeoutMs: 60_000 }
          )
          expect(run.error).toBeUndefined()
          expect(run.stdout).toContain(`${SIM_RESULT_PREFIX}'cowsay'`)
        })
      } finally {
        await python.kill()
      }

      const javascript = await provider.create('code', {
        language: CodeLanguage.JavaScript,
        lifetimeMs: 10 * 60_000,
      })
      try {
        await check('npm install at run time into /opt/sim-deps', async () => {
          await provisionRuntimeDependencies(
            javascript,
            runtimeSandbox(CodeLanguage.JavaScript, ['ms@2.1.3'])
          )
          const run = await javascript.runCode(
            ["import ms from 'ms'", javascriptResult("ms('2 days')")].join('\n'),
            { timeoutMs: 60_000, envs: { NODE_PATH: SIM_NODE_MODULES_DIR } }
          )
          expect(run.error).toBeUndefined()
          expect(run.stdout).toContain(`${SIM_RESULT_PREFIX}172800000`)
        })
      } finally {
        await javascript.kill()
      }
    },
    CASE_TIMEOUT_MS
  )

  it(
    'reuses a session sandbox across executions and languages',
    async () => {
      const key = `kubernetes-e2e:${generateShortId(12)}`
      const session = sessionRequest(key)
      try {
        const first = await check('session create', () =>
          executeInSandbox({
            code: [
              "open('/home/user/session-marker.txt', 'w').write('kept')",
              pythonResult('"stored"'),
            ].join('\n'),
            language: CodeLanguage.Python,
            timeoutMs: RUN_TIMEOUT_MS,
            session,
          })
        )
        expect(first.error).toBeUndefined()
        expect(first.sandboxSession).toBe('created')

        const second = await check('session reuse (shell)', () =>
          executeShellInSandbox({
            code: `echo "${SIM_RESULT_PREFIX}{\\"marker\\": \\"$(cat /home/user/session-marker.txt)\\", \\"uid\\": $(id -u)}"`,
            envs: {},
            timeoutMs: RUN_TIMEOUT_MS,
            session,
          })
        )
        expect(second.error).toBeUndefined()
        expect(second.sandboxSession).toBe('reused')
        expect(second.sandboxId).toBe(first.sandboxId)
        expect(second.result).toEqual({ marker: 'kept', uid: 1000 })

        const third = await check('session reuse (javascript)', () =>
          executeInSandbox({
            code: [
              "import { readFileSync } from 'node:fs'",
              javascriptResult("readFileSync('/home/user/session-marker.txt', 'utf8')"),
            ].join('\n'),
            language: CodeLanguage.JavaScript,
            timeoutMs: RUN_TIMEOUT_MS,
            session,
          })
        )
        expect(third.error).toBeUndefined()
        expect(third.sandboxSession).toBe('reused')
        expect(third.sandboxId).toBe(first.sandboxId)
        expect(third.result).toBe('kept')
      } finally {
        const live = await resolveProvider().findSessionSandbox?.(key, {})
        await live?.kill()
      }
    },
    CASE_TIMEOUT_MS
  )

  it(
    'expires an idle session, honors an extension, and the cron sweep deletes expired pods',
    async () => {
      const provider = resolveProvider()
      const idleKey = `kubernetes-e2e-idle:${generateShortId(12)}`
      const extendedKey = `kubernetes-e2e-extended:${generateShortId(12)}`
      const createdAfterMs = Date.now()
      const idle = await createTracked('code', {
        language: CodeLanguage.Python,
        sessionKey: idleKey,
        lifetimeMs: SHORT_LIFETIME_MS,
      })
      const extended = await createTracked('code', {
        language: CodeLanguage.Python,
        sessionKey: extendedKey,
        lifetimeMs: SHORT_LIFETIME_MS,
      })
      // Extended before it can lapse, whatever the next create costs.
      await extended.handle.extendLifetime?.(5 * 60_000)
      const oneShot = await createTracked('code', {
        language: CodeLanguage.Python,
        lifetimeMs: SHORT_LIFETIME_MS,
      })
      try {
        const deadlines = await check('session labels and expiry annotation', async () => {
          for (const tracked of [idle, extended]) {
            expect(tracked.pod.labels['sim.ai/session']).toMatch(/^[0-9a-f]{40}$/)
          }
          expect(oneShot.pod.labels['sim.ai/session']).toBeUndefined()
          const originalDeadlines = [idle, extended, oneShot].map(({ pod }) => expiresAtMs(pod))
          for (const deadline of originalDeadlines) {
            expect(deadline).toBeGreaterThan(createdAfterMs)
          }
          const extendedPod = await findPod(extended.pod.name)
          expect(extendedPod && expiresAtMs(extendedPod)).toBeGreaterThan(Date.now() + 4 * 60_000)
          const found = await provider.findSessionSandbox?.(idleKey, {})
          expect(found?.sandboxId).toBe(idle.handle.sandboxId)
          return originalDeadlines
        })

        await sleep(Math.max(0, Math.max(...deadlines) - Date.now()) + 15_000)

        const idleDetail = await check('idle session expires', async () => {
          expect(await provider.findSessionSandbox?.(idleKey, {})).toBeNull()
          const pod = await findPod(idle.pod.name)
          return { phase: pod?.phase ?? 'deleted' }
        })
        expect(['Succeeded', 'Failed', 'deleted']).toContain(idleDetail.phase)

        await check('extended session survives its original deadline', async () => {
          const found = await provider.findSessionSandbox?.(extendedKey, {})
          expect(found?.sandboxId).toBe(extended.handle.sandboxId)
          const run = await found?.runCommand('echo still-here', { timeoutMs: 30_000 })
          expect(run?.stdout.trim()).toBe('still-here')
        })

        const swept = await check('cron sweep deletes expired pods', async () => {
          const before = await findPod(oneShot.pod.name)
          expect(before).not.toBeNull()
          vi.stubEnv('CRON_SECRET', generateId())
          try {
            const response = await sweepSessionSandboxes(
              new NextRequest('http://localhost/api/cron/cleanup-session-sandboxes', {
                headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
              }),
              createRouteContext({})
            )
            expect(response.status).toBe(200)
            const body: unknown = await response.json()
            // The provider's reaper reports through the route's `expired` summary.
            expect(body).toMatchObject({
              success: true,
              expired: { deleted: expect.any(Number), failed: 0 },
            })
            await vi.waitFor(
              async () => {
                const expired = (await listSandboxPods()).filter(
                  (pod) =>
                    (pod.name === oneShot.pod.name || pod.name === idle.pod.name) && !pod.deleting
                )
                expect(expired.map((pod) => pod.name)).toEqual([])
              },
              { timeout: 90_000, interval: POLL_INTERVAL_MS }
            )
            const survivor = await findPod(extended.pod.name)
            expect(survivor?.deleting).toBe(false)
            return { phaseBeforeSweep: before?.phase, response: body }
          } finally {
            vi.unstubAllEnvs()
          }
        })
        expect(swept.phaseBeforeSweep).toBeDefined()
      } finally {
        await Promise.allSettled([
          idle.handle.kill(),
          extended.handle.kill(),
          oneShot.handle.kill(),
        ])
      }
    },
    CASE_TIMEOUT_MS
  )

  it(
    'runs Pi sandbox commands as root with files moved through the agent as the sandbox user',
    async () => {
      const detail = await check('pi sandbox', () =>
        withPiSandbox({ lifetimeMs: 10 * 60_000 }, async (runner) => {
          await runner.writeFile('/tmp/pi-prompt.txt', 'prompt with "quotes" and $DOLLARS')
          await runner.writeFile('pi-relative.txt', 'relative')
          const streamed: string[] = []
          const run = await runner.run(
            [
              'id -u',
              'stat -c %u /tmp/pi-prompt.txt',
              'cat /home/user/pi-relative.txt && echo',
              'command -v git rg node pi',
              'cat /tmp/pi-prompt.txt > /tmp/pi-copy.txt',
            ].join(' && '),
            { timeoutMs: 60_000, onStdout: (chunk) => streamed.push(chunk) }
          )
          return {
            exitCode: run.exitCode,
            stdout: run.stdout,
            streamed: streamed.join(''),
            copy: await runner.readFile('/tmp/pi-copy.txt'),
          }
        })
      )

      expect(detail.exitCode).toBe(0)
      // The command runs as root, but the agent's file API always acts as the sandbox user, as
      // E2B's does, and resolves a relative path against that user's home.
      expect(detail.stdout.split('\n').slice(0, 3)).toEqual(['0', '1000', 'relative'])
      expect(detail.streamed).toContain('/pi')
      expect(detail.copy).toBe('prompt with "quotes" and $DOLLARS')
    },
    CASE_TIMEOUT_MS
  )

  it(
    'holds several sandboxes at once and records create-to-first-exec latency',
    async () => {
      const provider = resolveProvider()
      const firstExec = async () => {
        const startedAt = performance.now()
        const handle = await provider.create('code', {
          language: CodeLanguage.Python,
          lifetimeMs: 10 * 60_000,
        })
        const run = await handle.runCommand('true', { timeoutMs: 60_000 })
        return { handle, latencyMs: elapsed(startedAt), exitCode: run.exitCode }
      }

      const serial: number[] = []
      for (let sample = 0; sample < 3; sample++) {
        const { handle, latencyMs } = await firstExec()
        serial.push(latencyMs)
        await handle.kill()
      }
      report.latency.serial = summarize(serial)

      const parallel = await Promise.allSettled(
        Array.from({ length: CONCURRENCY }, () => firstExec())
      )
      const opened = parallel.flatMap((outcome) =>
        outcome.status === 'fulfilled' ? [outcome.value] : []
      )
      try {
        await check(`${CONCURRENCY} concurrent sandboxes`, async () => {
          const failures = parallel.flatMap((outcome) =>
            outcome.status === 'rejected' ? [getErrorMessage(outcome.reason)] : []
          )
          expect(failures).toEqual([])
          expect(new Set(opened.map((entry) => entry.handle.sandboxId)).size).toBe(CONCURRENCY)
          expect(opened.every((entry) => entry.exitCode === 0)).toBe(true)
          const running = (await listSandboxPods()).filter((pod) => pod.phase === 'Running')
          expect(running.length).toBeGreaterThanOrEqual(CONCURRENCY)
        })
        report.latency.parallel = summarize(opened.map((entry) => entry.latencyMs))
      } finally {
        await Promise.allSettled(opened.map((entry) => entry.handle.kill()))
      }

      const results = await check(`${CONCURRENCY} concurrent executions`, () =>
        Promise.all(
          Array.from({ length: CONCURRENCY }, (_, index) =>
            executeInSandbox({
              code: pythonResult(`${index} * 2`),
              language: CodeLanguage.Python,
              timeoutMs: RUN_TIMEOUT_MS,
            })
          )
        )
      )
      expect(results.map((result) => result.result)).toEqual(
        Array.from({ length: CONCURRENCY }, (_, index) => index * 2)
      )
      expect(new Set(results.map((result) => result.sandboxId)).size).toBe(CONCURRENCY)
    },
    CASE_TIMEOUT_MS
  )

  it(
    'confines user code: no agent secret, no Kubernetes API, no metadata identity or credentials, no lateral reach',
    async () => {
      const neighbor = await createTracked('code', {
        language: CodeLanguage.Python,
        lifetimeMs: 10 * 60_000,
      })
      try {
        const podSpec = await check('sandbox pod spec', async () => {
          const pod = await vi.waitFor(
            async () => {
              const current = await findPod(neighbor.pod.name)
              if (!current?.podIP) throw new Error(`Pod ${neighbor.pod.name} has no IP yet`)
              return current
            },
            { timeout: 60_000, interval: POLL_INTERVAL_MS }
          )
          const { spec } = pod
          const containers = toArray(spec.containers)
          const volumes = toArray(spec.volumes)
          const securityContexts = containers.map((container: unknown) =>
            isRecordLike(container) ? container.securityContext : undefined
          )
          const sandboxMounts = toArray(
            toRecord(containers.find((container) => toRecord(container).name === 'sandbox'))
              .volumeMounts
          ).map((mount) => toRecord(mount).mountPath)
          return {
            podIP: pod.podIP,
            runtimeClassName: spec.runtimeClassName,
            automountServiceAccountToken: spec.automountServiceAccountToken,
            enableServiceLinks: spec.enableServiceLinks,
            restartPolicy: spec.restartPolicy,
            shareProcessNamespace: spec.shareProcessNamespace,
            activeDeadlineSeconds: spec.activeDeadlineSeconds,
            projectedVolumes: volumes.filter(
              (volume: unknown) => isRecordLike(volume) && 'projected' in volume
            ).length,
            sandboxMounts,
            securityContexts,
          }
        })
        expect(podSpec.runtimeClassName).toBe(RUNTIME_CLASS)
        expect(podSpec.automountServiceAccountToken).toBe(false)
        expect(podSpec.enableServiceLinks).toBe(false)
        expect(podSpec.restartPolicy).toBe('Never')
        expect(podSpec.projectedVolumes).toBe(0)
        expect(podSpec.shareProcessNamespace).toBe(true)
        expect([...podSpec.sandboxMounts].sort()).toEqual([
          '/opt/sim-agent',
          '/opt/sim-deps',
          '/tmp',
        ])
        expect(Number(podSpec.activeDeadlineSeconds)).toBeLessThanOrEqual(24 * 60 * 60)
        for (const context of podSpec.securityContexts) {
          expect(context).toMatchObject({ allowPrivilegeEscalation: false })
        }

        const healthz = await fetch(`http://${podSpec.podIP}:${AGENT_PORT}/healthz`, {
          signal: AbortSignal.timeout(10_000),
        })
        expect(healthz.status).toBe(200)

        const apiService = (
          await kubectl([
            'get',
            'service',
            'kubernetes',
            '-n',
            'default',
            '-o',
            'jsonpath={.spec.clusterIP}',
          ])
        ).trim()
        const apiEndpoints = await kubectlJson(['get', 'endpoints', 'kubernetes', '-n', 'default'])
        const apiTargets: Array<[string, number]> = [['kubernetes.default.svc', 443]]
        if (apiService) apiTargets.push([apiService, 443])
        for (const subset of toArray(toRecord(apiEndpoints).subsets)) {
          const { addresses, ports } = toRecord(subset)
          for (const address of toArray(addresses)) {
            for (const port of toArray(ports)) {
              const { ip } = toRecord(address)
              const { port: number } = toRecord(port)
              if (typeof ip === 'string' && typeof number === 'number')
                apiTargets.push([ip, number])
            }
          }
        }

        const deniedTargets: Array<[string, number]> = [
          [podSpec.podIP, AGENT_PORT],
          ...EXTRA_DENIED_TARGETS.map(parseTarget),
        ]
        const allowedTargets: Array<[string, number]> = []
        if (HOST_ADDRESS) {
          deniedTargets.push([HOST_ADDRESS, DENIED_PORT])
          allowedTargets.push([HOST_ADDRESS, ALLOWED_PORT])
        } else {
          skipped('app reachability', 'SANDBOX_K8S_E2E_HOST_ADDRESS is unset')
        }

        const deniedHitsBefore = hostHits.denied
        const facts = await check('user-code confinement', async () => {
          const result = await executeInSandbox({
            code: securityProbe({
              apiTargets,
              deniedTargets,
              allowedTargets,
              namespace: NAMESPACE,
            }),
            language: CodeLanguage.Python,
            timeoutMs: RUN_TIMEOUT_MS,
          })
          expect(result.error).toBeUndefined()
          if (!isSecurityFacts(result.result)) {
            throw new Error(`Unexpected probe result: ${JSON.stringify(result.result)}`)
          }
          return result.result
        })

        expect(facts.uid).toBe(1000)
        expect(facts.euid).toBe(1000)
        expect(facts.gid).toBe(1000)
        expect(facts.home).toBe('/home/user')
        // The image's own home, not a root-owned emptyDir over it.
        expect(facts.homeOwner).toBe(1000)
        expect(facts.ownEnvAgentKeys).toEqual([])
        expect(facts.ownEnvKubernetesKeys).toEqual([])
        expect(facts.serviceAccountMounted).toBe(false)
        // The scan itself works (it can read its own environment) and finds no agent secret.
        expect(facts.ownEnvironReadable).toBe(true)
        expect(facts.leakedEnviron).toEqual([])
        expect(facts.readableRootAgentEnviron).toEqual([])
        expect(facts.agentWithoutToken).toBe(401)
        expect(facts.agentWithForgedToken).toBe(401)
        for (const outcome of Object.values(facts.api)) {
          expect(['unreachable', 401, 403]).toContain(outcome)
        }
        // A VM runtime may serve metadata and Pod Identity from inside the guest, out of
        // NetworkPolicy's reach (Nitro Sandboxes do both), so reachability proves nothing
        // there. What must hold everywhere: no endpoint hands out node identity or
        // credentials. On a runtime without such surrogates, a node endpoint that answers at
        // all fails these, since the node's own metadata service serves its instance identity.
        for (const [endpoint, status] of Object.entries(facts.metadataSecrets)) {
          expect({ endpoint, served: status === 200 }).toEqual({ endpoint, served: false })
        }
        expect(Object.values(facts.denied)).not.toContain(true)
        expect(Object.values(facts.allowed)).not.toContain(false)
        expect(hostHits.denied).toBe(deniedHitsBefore)
      } finally {
        await neighbor.handle.kill()
      }
    },
    CASE_TIMEOUT_MS
  )

  describe('isolation guard', () => {
    /**
     * Runs one create on a fresh provider instance. It reads RuntimeClasses with the admin
     * credentials: the app's ClusterRole may read only the class it is configured with, and the
     * check under test is the guard's verdict on another class, not that RBAC refusal.
     */
    async function freshProviderCreate(env: Record<string, string | undefined>) {
      vi.resetModules()
      vi.stubEnv('KUBECONFIG', adminKubeconfig)
      for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value)
      try {
        const fresh = await import('@/lib/execution/remote-sandbox/provider')
        const before = new Set((await listSandboxPods()).map((pod) => pod.name))
        // Selection itself may refuse (a capability with a missing variable), so it runs inside
        // the promise chain rather than before it.
        const outcome = await Promise.resolve()
          .then(() =>
            fresh
              .resolveProvider()
              .create('code', { language: CodeLanguage.Python, lifetimeMs: 60_000 })
          )
          .then(
            async (handle) => {
              await handle.kill()
              return { created: true as const, message: '' }
            },
            (error: unknown) => ({ created: false as const, message: getErrorMessage(error) })
          )
        const podsCreated = (await listSandboxPods()).filter((pod) => !before.has(pod.name))
        return { ...outcome, podsCreated: podsCreated.map((pod) => pod.name) }
      } finally {
        vi.unstubAllEnvs()
        vi.resetModules()
      }
    }

    it(
      'refuses a RuntimeClass whose handler is runc',
      async (context) => {
        const exists = await kubectl(['get', 'runtimeclass', RUNC_RUNTIME_CLASS]).then(
          () => true,
          () => false
        )
        if (!exists) {
          skipped('guard refuses runc', `RuntimeClass ${RUNC_RUNTIME_CLASS} does not exist`)
          context.skip()
        }
        const outcome = await check('guard refuses runc', () =>
          freshProviderCreate({
            SANDBOX_K8S_RUNTIME_CLASS: RUNC_RUNTIME_CLASS,
            SANDBOX_K8S_ALLOW_UNISOLATED: undefined,
            SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS: undefined,
          })
        )
        expect(outcome.created).toBe(false)
        expect(outcome.message).toMatch(/uses the "runc" handler/)
        expect(outcome.message).toMatch(/SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS/)
        expect(outcome.podsCreated).toEqual([])
      },
      CASE_TIMEOUT_MS
    )

    // Suite-only: the chart's admission policy, which the full-stack job installs, refuses any
    // pod outside the chart's RuntimeClass, so this check needs a namespace without it.
    it(
      'runs on a handler the operator vouches for in SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS',
      async (context) => {
        const exists = await kubectl(['get', 'runtimeclass', RUNC_RUNTIME_CLASS]).then(
          () => true,
          () => false
        )
        if (!exists) {
          skipped(
            'guard honours trusted handlers',
            `RuntimeClass ${RUNC_RUNTIME_CLASS} does not exist`
          )
          context.skip()
        }
        const outcome = await check('guard honours trusted handlers', () =>
          freshProviderCreate({
            SANDBOX_K8S_RUNTIME_CLASS: RUNC_RUNTIME_CLASS,
            SANDBOX_K8S_ALLOW_UNISOLATED: undefined,
            SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS: 'runc',
          })
        )
        expect(outcome.message).toBe('')
        expect(outcome.created).toBe(true)
        expect(outcome.podsCreated).toHaveLength(1)
      },
      CASE_TIMEOUT_MS
    )

    it(
      'refuses a RuntimeClass that does not exist',
      async () => {
        // A valid DNS-1123 name, so the cluster lookup (not name validation) refuses it.
        const missing = `sim-e2e-missing-${generateShortId(6, 'abcdefghijklmnopqrstuvwxyz0123456789')}`
        const outcome = await check('guard refuses a missing class', () =>
          freshProviderCreate({
            SANDBOX_K8S_RUNTIME_CLASS: missing,
            SANDBOX_K8S_ALLOW_UNISOLATED: undefined,
          })
        )
        expect(outcome.created).toBe(false)
        expect(outcome.message).toContain(`RuntimeClass "${missing}"`)
        expect(outcome.message).toMatch(/does not exist/)
        expect(outcome.podsCreated).toEqual([])
      },
      CASE_TIMEOUT_MS
    )

    it(
      'refuses to run inside a Trigger.dev worker, which cannot reach sandbox pods',
      async () => {
        markInsideTriggerRun()
        try {
          const outcome = await check('refuses inside Trigger.dev', () => freshProviderCreate({}))
          expect(outcome.created).toBe(false)
          expect(outcome.message).toMatch(/not from Trigger\.dev workers/)
          expect(outcome.podsCreated).toEqual([])
        } finally {
          resetInsideTriggerRunForTests()
        }
      },
      CASE_TIMEOUT_MS
    )

    it(
      'refuses to run with no RuntimeClass and no explicit opt-in',
      async () => {
        const outcome = await check('guard refuses an unset class', () =>
          freshProviderCreate({
            SANDBOX_K8S_RUNTIME_CLASS: undefined,
            SANDBOX_K8S_ALLOW_UNISOLATED: undefined,
          })
        )
        expect(outcome.created).toBe(false)
        expect(outcome.message).toMatch(/SANDBOX_K8S_RUNTIME_CLASS/)
        expect(outcome.podsCreated).toEqual([])
      },
      CASE_TIMEOUT_MS
    )
  })

  it(
    'leaves no sim-managed pods behind',
    async () => {
      const ours = async () =>
        (await listSandboxPods())
          .filter((pod) => !podsAtStart.has(pod.name))
          .map((pod) => `${pod.name}:${pod.phase}`)
      const leftovers = await check('no leftover pods', () =>
        vi
          .waitFor(
            async () => {
              const remaining = await ours()
              expect(remaining).toEqual([])
              return remaining
            },
            { timeout: 120_000, interval: POLL_INTERVAL_MS }
          )
          .catch(ours)
      )
      expect(leftovers).toEqual([])
    },
    CASE_TIMEOUT_MS
  )
})
