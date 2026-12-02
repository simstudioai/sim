/**
 * @vitest-environment node
 */
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { V1Pod } from '@kubernetes/client-node'
import { SANDBOX_AGENT_TOKEN_SHA256_ENV } from '@sim/sandbox-agent-protocol'
import { setEnv } from '@sim/testing/mocks/env.mock'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '@/lib/core/config/env'
import {
  KubernetesSandboxCapacityError,
  KubernetesSandboxConfigError,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'
import { kubernetesProvider } from '@/lib/execution/remote-sandbox/kubernetes/provider'
import {
  deriveSandboxAgentToken,
  sandboxAgentTokenDigest,
  sessionLabelValue,
} from '@/lib/execution/remote-sandbox/kubernetes/token'

/**
 * Drives the production provider, configured through its env vars and a real `KUBECONFIG` file,
 * through the real `@kubernetes/client-node` against an in-process API server speaking the REST
 * shapes the client uses (pods create/get/list/watch/patch/delete, RuntimeClass get), plus a
 * stand-in agent that checks bearer tokens against the pod's digest. The fake kubelet moves a pod
 * to Running at the stand-in agent's loopback address and port.
 *
 * Each test gets its own namespace: the provider opens one cluster client, with its own
 * RuntimeClass verdict, per namespace, so a test never sees another's cached verdict.
 */

const HOUR_MS = 60 * 60 * 1000
let namespace = ''
let namespaceCount = 0
let kubeconfigDirectory = ''

/** Every request either fake server saw, in arrival order. */
const timeline: string[] = []

interface StoredEvent {
  resourceVersion: number
  type: 'ADDED' | 'MODIFIED' | 'DELETED'
  pod: V1Pod
}

interface Watcher {
  name: string
  response: ServerResponse
}

function statusBody(code: number, reason: string, message: string) {
  return { kind: 'Status', apiVersion: 'v1', status: 'Failure', reason, message, code }
}

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(chunk as Buffer)
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) : undefined
}

function matchesSelector(pod: V1Pod, selector: string | null): boolean {
  if (!selector) return true
  return selector.split(',').every((term) => {
    const [key, value] = term.split('=')
    return pod.metadata?.labels?.[key] === value
  })
}

class FakeKubernetes {
  readonly pods = new Map<string, V1Pod>()
  readonly runtimeClasses = new Map<string, string>()
  readonly log: string[] = []
  quotaExceeded = false
  /** Runs after a pod is stored, standing in for the scheduler and kubelet. */
  onCreate: (name: string) => void = () => {}
  private events: StoredEvent[] = []
  private watchers = new Set<Watcher>()
  private resourceVersion = 1
  private server: Server
  port = 0

  constructor() {
    this.server = createServer((request, response) => {
      this.handle(request, response).catch((error: unknown) => {
        response.writeHead(500).end(String(error))
      })
    })
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.port = (this.server.address() as AddressInfo).port
  }

  async stop(): Promise<void> {
    for (const watcher of this.watchers) watcher.response.end()
    this.server.closeAllConnections()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }

  reset(): void {
    this.pods.clear()
    this.runtimeClasses.clear()
    this.log.length = 0
    this.events = []
    this.quotaExceeded = false
    this.onCreate = () => {}
  }

  kubeconfig(): string {
    return [
      'apiVersion: v1',
      'kind: Config',
      'clusters:',
      `- name: fake\n  cluster:\n    server: http://127.0.0.1:${this.port}\n    insecure-skip-tls-verify: true`,
      'users:',
      '- name: sim\n  user:\n    token: service-account-token',
      'contexts:',
      '- name: fake\n  context:\n    cluster: fake\n    user: sim',
      'current-context: fake',
      '',
    ].join('\n')
  }

  /** Stores a pod as the API server would and publishes the change to watchers. */
  put(pod: V1Pod, type: StoredEvent['type'] = 'MODIFIED'): V1Pod {
    const name = pod.metadata?.name ?? ''
    this.resourceVersion++
    const stored: V1Pod = {
      ...pod,
      metadata: { ...pod.metadata, resourceVersion: String(this.resourceVersion) },
    }
    if (type === 'DELETED') this.pods.delete(name)
    else this.pods.set(name, stored)
    const event = { resourceVersion: this.resourceVersion, type, pod: stored }
    this.events.push(event)
    for (const watcher of this.watchers) {
      if (watcher.name === name)
        watcher.response.write(`${JSON.stringify({ type, object: stored })}\n`)
    }
    return stored
  }

  update(name: string, mutate: (pod: V1Pod) => V1Pod): void {
    const pod = this.pods.get(name)
    if (pod) this.put(mutate(pod))
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://fake')
    const method = request.method ?? 'GET'
    this.log.push(`${method} ${url.pathname}`)
    timeline.push(`api ${method} ${url.pathname}`)
    const json = (code: number, body: unknown) => {
      response.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    }

    const runtimeClass = /^\/apis\/node\.k8s\.io\/v1\/runtimeclasses\/([^/]+)$/.exec(url.pathname)
    if (runtimeClass && method === 'GET') {
      const handler = this.runtimeClasses.get(runtimeClass[1])
      if (handler === undefined) return json(404, statusBody(404, 'NotFound', 'not found'))
      return json(200, {
        apiVersion: 'node.k8s.io/v1',
        kind: 'RuntimeClass',
        metadata: { name: runtimeClass[1] },
        handler,
      })
    }

    const collection = `/api/v1/namespaces/${namespace}/pods`
    if (url.pathname === collection && method === 'POST') {
      const pod = (await readBody(request)) as V1Pod
      const name = pod.metadata?.name ?? ''
      if (this.quotaExceeded) {
        return json(
          403,
          statusBody(
            403,
            'Forbidden',
            `pods "${name}" is forbidden: exceeded quota: sandboxes, requested: pods=1, used: pods=20, limited: pods=20`
          )
        )
      }
      if (this.pods.has(name)) return json(409, statusBody(409, 'AlreadyExists', 'exists'))
      const stored = this.put(
        {
          ...pod,
          metadata: {
            ...pod.metadata,
            uid: `uid-${name}`,
            creationTimestamp: new Date(),
          },
          status: { phase: 'Pending' },
        },
        'ADDED'
      )
      json(201, stored)
      this.onCreate(name)
      return
    }
    if (url.pathname === collection && method === 'GET') {
      if (url.searchParams.get('watch') === 'true') {
        const name = (url.searchParams.get('fieldSelector') ?? '').replace('metadata.name=', '')
        const from = Number(url.searchParams.get('resourceVersion') ?? '0')
        response.writeHead(200, { 'Content-Type': 'application/json' })
        for (const event of this.events) {
          if (event.resourceVersion > from && event.pod.metadata?.name === name) {
            response.write(`${JSON.stringify({ type: event.type, object: event.pod })}\n`)
          }
        }
        const watcher = { name, response }
        this.watchers.add(watcher)
        request.on('close', () => this.watchers.delete(watcher))
        return
      }
      const selector = url.searchParams.get('labelSelector')
      return json(200, {
        apiVersion: 'v1',
        kind: 'PodList',
        metadata: { resourceVersion: String(this.resourceVersion) },
        items: [...this.pods.values()].filter((pod) => matchesSelector(pod, selector)),
      })
    }

    const item = new RegExp(`^${collection}/([^/]+)$`).exec(url.pathname)
    if (item) {
      const pod = this.pods.get(item[1])
      if (!pod) return json(404, statusBody(404, 'NotFound', `pods "${item[1]}" not found`))
      if (method === 'GET') return json(200, pod)
      if (method === 'DELETE') {
        this.put(pod, 'DELETED')
        return json(200, pod)
      }
      if (method === 'PATCH') {
        const patch = (await readBody(request)) as V1Pod
        const patched = this.put({
          ...pod,
          metadata: {
            ...pod.metadata,
            annotations: { ...pod.metadata?.annotations, ...patch.metadata?.annotations },
          },
        })
        return json(200, patched)
      }
    }
    json(404, statusBody(404, 'NotFound', 'no route'))
  }
}

/** Stand-in agent: answers health checks and accepts lifetime extensions under the pod's token. */
class FakeAgent {
  readonly log: string[] = []
  /** Token digests the agent accepts, as the pod env would hand them over. */
  readonly accepted = new Set<string>()
  private server: Server
  port = 0

  constructor() {
    this.server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://agent')
      if (url.pathname === '/healthz') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ ok: true, protocol: 1, agentVersion: 'fake' }))
        return
      }
      const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
      if (!this.accepted.has(createHash('sha256').update(token).digest('hex'))) {
        response.writeHead(401, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify({ error: { code: 'unauthorized', message: 'no' } }))
        return
      }
      const body = await readBody(request)
      this.log.push(`${request.method} ${url.pathname}`)
      timeline.push(`agent ${request.method} ${url.pathname}`)
      if (url.pathname === '/v1/lifetime') {
        response.writeHead(200, { 'Content-Type': 'application/json' })
        response.end(JSON.stringify(body))
        return
      }
      response.writeHead(200, { 'Content-Type': 'application/json' }).end('{}')
    })
  }

  async start(): Promise<void> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
    this.port = (this.server.address() as AddressInfo).port
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }
}

const cluster = new FakeKubernetes()
const agent = new FakeAgent()

/** Selects the provider's isolation settings for this test, as an operator would in env. */
function configure(isolation: { runtimeClass?: string; allowUnisolated?: boolean } = {}) {
  setEnv({
    SANDBOX_K8S_NAMESPACE: namespace,
    SANDBOX_K8S_RUNTIME_CLASS: isolation.runtimeClass ?? 'gvisor',
    SANDBOX_K8S_ALLOW_UNISOLATED: isolation.allowUnisolated ? 'true' : undefined,
  })
  return kubernetesProvider
}

/** The fake kubelet: starts the pod at the stand-in agent, accepting the digest the pod carries. */
function runPod(pod: V1Pod): V1Pod {
  const container = pod.spec?.containers[0]
  const digest = container?.env?.find(({ name }) => name === SANDBOX_AGENT_TOKEN_SHA256_ENV)?.value
  if (digest) agent.accepted.add(digest)
  return {
    ...pod,
    spec: pod.spec && {
      ...pod.spec,
      containers: pod.spec.containers.map((entry) => ({
        ...entry,
        ports: [{ name: 'agent', containerPort: agent.port }],
      })),
    },
    status: {
      phase: 'Running',
      podIP: '127.0.0.1',
      startTime: new Date(),
      containerStatuses: [
        {
          name: 'sandbox',
          image: container?.image ?? '',
          imageID: '',
          ready: true,
          restartCount: 0,
          state: { running: {} },
        },
      ],
    },
  }
}

/** A pod as another replica (or an earlier create) left it in the cluster. */
function seedPod(options: {
  name: string
  phase?: string
  createdAgoMs: number
  expiresInMs?: number
  sessionKey?: string
  secret?: string
  managed?: boolean
}): void {
  const now = Date.now()
  const created = new Date(now - options.createdAgoMs)
  const digest = sandboxAgentTokenDigest(
    deriveSandboxAgentToken(options.secret ?? env.INTERNAL_API_SECRET, options.name)
  )
  cluster.put(
    {
      metadata: {
        name: options.name,
        namespace,
        creationTimestamp: created,
        labels: {
          'app.kubernetes.io/managed-by': options.managed === false ? 'someone-else' : 'sim',
          'sim.ai/sandbox-kind': 'code',
          ...(options.sessionKey
            ? { 'sim.ai/session': sessionLabelValue(options.sessionKey) }
            : {}),
        },
        annotations:
          options.expiresInMs === undefined
            ? {}
            : { 'sim.ai/expires-at': String(now + options.expiresInMs) },
      },
      spec: {
        containers: [
          {
            name: 'sandbox',
            image: 'registry/function:1',
            env: [{ name: SANDBOX_AGENT_TOKEN_SHA256_ENV, value: digest }],
            ports: [{ name: 'agent', containerPort: agent.port }],
          },
        ],
      },
      status: {
        phase: options.phase ?? 'Running',
        podIP: '127.0.0.1',
        startTime: created,
      },
    },
    'ADDED'
  )
  agent.accepted.add(digest)
}

beforeAll(async () => {
  await Promise.all([cluster.start(), agent.start()])
  kubeconfigDirectory = mkdtempSync(path.join(tmpdir(), 'sim-k8s-sandbox-'))
  writeFileSync(path.join(kubeconfigDirectory, 'config'), cluster.kubeconfig())
})

afterAll(async () => {
  await Promise.all([cluster.stop(), agent.stop()])
  rmSync(kubeconfigDirectory, { recursive: true, force: true })
})

beforeEach(() => {
  vi.stubEnv('KUBECONFIG', path.join(kubeconfigDirectory, 'config'))
  namespace = `sandboxes-${++namespaceCount}`
  cluster.reset()
  cluster.runtimeClasses.set('gvisor', 'runsc')
  agent.log.length = 0
  agent.accepted.clear()
  timeline.length = 0
})

afterEach(() => {
  cluster.onCreate = () => {}
})

describe('create', () => {
  it('watches a new pod to Running, then hands back a handle its agent authenticates', async () => {
    cluster.onCreate = (name) => {
      setTimeout(() => cluster.update(name, runPod), 50)
    }
    const sandbox = await configure().create('code', { lifetimeMs: 60_000, sessionKey: 'chat-1' })

    const pod = cluster.pods.get(sandbox.sandboxId)
    expect(pod?.spec?.runtimeClassName).toBe('gvisor')
    expect(pod?.metadata?.labels?.['sim.ai/session']).toBe(sessionLabelValue('chat-1'))
    expect(cluster.log).toContain(`GET /api/v1/namespaces/${namespace}/pods`)

    await sandbox.extendLifetime?.(10 * 60_000)
    expect(agent.log).toEqual(['POST /v1/lifetime'])
    const annotated = Number(
      cluster.pods.get(sandbox.sandboxId)?.metadata?.annotations?.['sim.ai/expires-at']
    )
    expect(annotated).toBeGreaterThan(Date.now() + 9 * 60_000)
    // The pod's annotation is moved before the agent is asked, so the reaper never sees a pod
    // whose agent outlives its recorded deadline.
    const patched = timeline.indexOf(
      `api PATCH /api/v1/namespaces/${namespace}/pods/${sandbox.sandboxId}`
    )
    expect(patched).toBeGreaterThan(-1)
    expect(patched).toBeLessThan(timeline.indexOf('agent POST /v1/lifetime'))

    await sandbox.kill()
    expect(cluster.pods.has(sandbox.sandboxId)).toBe(false)
  })

  it('reports an exhausted ResourceQuota as a capacity limit and creates nothing', async () => {
    cluster.quotaExceeded = true
    const error = await configure()
      .create('code', { lifetimeMs: 60_000 })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(KubernetesSandboxCapacityError)
    expect(String(error)).toMatch(/ResourceQuota/)
    expect(cluster.pods.size).toBe(0)
  })

  it('fails fast on an image the cluster cannot pull, naming the variable, and deletes the pod', async () => {
    cluster.onCreate = (name) => {
      setTimeout(
        () =>
          cluster.update(name, (pod) => ({
            ...pod,
            status: {
              phase: 'Pending',
              containerStatuses: [
                {
                  name: 'sandbox',
                  image: 'registry/function:1',
                  imageID: '',
                  ready: false,
                  restartCount: 0,
                  state: { waiting: { reason: 'ImagePullBackOff', message: 'pull denied' } },
                },
              ],
            },
          })),
        20
      )
    }
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(
      /SANDBOX_K8S_FUNCTION_IMAGE/
    )
    expect(cluster.pods.size).toBe(0)
  })
})

describe('isolation guard', () => {
  it('refuses a RuntimeClass that does not exist, before creating any pod', async () => {
    cluster.runtimeClasses.clear()
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(
      KubernetesSandboxConfigError
    )
    expect(cluster.log.some((entry) => entry.startsWith('POST'))).toBe(false)
  })

  it('refuses a RuntimeClass whose handler shares the node kernel', async () => {
    cluster.runtimeClasses.set('gvisor', 'runc')
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(/runc/)
    expect(cluster.log.some((entry) => entry.startsWith('POST'))).toBe(false)
  })

  it('reads the RuntimeClass once per provider, not per create', async () => {
    cluster.onCreate = (name) => cluster.update(name, runPod)
    const sandboxes = configure()
    await sandboxes.create('code', { lifetimeMs: 60_000 })
    await sandboxes.create('code', { lifetimeMs: 60_000 })
    expect(cluster.log.filter((entry) => entry.includes('runtimeclasses'))).toHaveLength(1)
  })

  it('runs without a RuntimeClass only when the operator opted into a shared kernel', async () => {
    cluster.runtimeClasses.clear()
    cluster.onCreate = (name) => cluster.update(name, runPod)
    const sandbox = await configure({ runtimeClass: '', allowUnisolated: true }).create('code', {
      lifetimeMs: 60_000,
    })
    expect(cluster.pods.get(sandbox.sandboxId)?.spec).not.toHaveProperty('runtimeClassName')
    expect(cluster.log.some((entry) => entry.includes('runtimeclasses'))).toBe(false)
  })
})

describe('findSessionSandbox', () => {
  it('reconnects to the oldest live pod this deployment can authenticate to', async () => {
    seedPod({ name: 'expired', createdAgoMs: 3 * HOUR_MS, expiresInMs: -1_000, sessionKey: 'chat' })
    seedPod({
      name: 'oldest-live',
      createdAgoMs: 2 * HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
    })
    seedPod({ name: 'newer-live', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    seedPod({
      name: 'rotated-secret',
      createdAgoMs: 4 * HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
      secret: 'a-different-internal-secret-0123456789',
    })
    seedPod({
      name: 'pending',
      phase: 'Pending',
      createdAgoMs: 5 * HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
    })
    seedPod({
      name: 'other-chat',
      createdAgoMs: 6 * HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'x',
    })

    const sandbox = await configure().findSessionSandbox?.('chat', { lifetimeMs: 60_000 })
    expect(sandbox?.sandboxId).toBe('oldest-live')
    // The reconnected handle authenticates with the token derived for that pod.
    await sandbox?.extendLifetime?.(2 * HOUR_MS)
    expect(agent.log).toEqual(['POST /v1/lifetime'])
  })

  it('skips a pod whose 24-hour cap falls inside the requested lease', async () => {
    seedPod({
      name: 'near-cap',
      createdAgoMs: 23.9 * HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
    })
    seedPod({ name: 'fresh', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    const sandbox = await configure().findSessionSandbox?.('chat', { lifetimeMs: 30 * 60_000 })
    expect(sandbox?.sandboxId).toBe('fresh')
  })

  it('resolves null when the session has no live pod', async () => {
    seedPod({ name: 'expired', createdAgoMs: HOUR_MS, expiresInMs: -1_000, sessionKey: 'chat' })
    await expect(configure().findSessionSandbox?.('chat', {})).resolves.toBeNull()
  })
})

describe('reapExpiredSandboxes', () => {
  it('deletes finished pods and pods past their deadline plus grace, and nothing else', async () => {
    seedPod({ name: 'succeeded', phase: 'Succeeded', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS })
    seedPod({ name: 'failed', phase: 'Failed', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS })
    seedPod({
      name: 'orphaned',
      createdAgoMs: HOUR_MS,
      // Past the five-minute grace.
      expiresInMs: -6 * 60_000,
    })
    seedPod({ name: 'in-grace', createdAgoMs: HOUR_MS, expiresInMs: -60_000 })
    seedPod({ name: 'live', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS })
    seedPod({ name: 'unannotated-past-cap', createdAgoMs: 25 * HOUR_MS })
    seedPod({ name: 'unannotated-young', createdAgoMs: HOUR_MS })
    seedPod({
      name: 'not-ours',
      phase: 'Succeeded',
      createdAgoMs: HOUR_MS,
      expiresInMs: -HOUR_MS,
      managed: false,
    })

    const result = await configure().reapExpiredSandboxes?.(AbortSignal.timeout(10_000))

    expect(result).toEqual({ deleted: 4, deferred: 0, failed: 0 })
    expect([...cluster.pods.keys()].sort()).toEqual([
      'in-grace',
      'live',
      'not-ours',
      'unannotated-young',
    ])
  })
})
