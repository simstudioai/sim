/**
 * @vitest-environment node
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { CoreV1Event, V1Pod } from '@kubernetes/client-node'
import {
  SANDBOX_AGENT_PORT,
  SANDBOX_AGENT_TOKEN_SHA256_ENV,
  sandboxAgentTokenDigest,
} from '@sim/sandbox-agent-protocol'
import { envMock, setEnv } from '@sim/testing/mocks/env.mock'
import { sleep } from '@sim/utils/helpers'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '@/lib/core/config/env'
import {
  markInsideTriggerRun,
  resetInsideTriggerRunForTests,
} from '@/lib/core/config/trigger-runtime'
import {
  KubernetesSandboxCapacityError,
  KubernetesSandboxConfigError,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'
import { createKubernetesSandboxProvider } from '@/lib/execution/remote-sandbox/kubernetes/provider'
import {
  podAgentCredentials,
  sessionLabelValue,
} from '@/lib/execution/remote-sandbox/kubernetes/token'

const { podNetwork } = vi.hoisted(() => ({ podNetwork: { agentPort: 0 } }))

vi.mock('@/lib/core/config/env', () => envMock)

/**
 * The pod network: routes a pod's IP to the loopback port the stand-in agent bound. A real pod's
 * agent listens on the protocol's fixed port, which a test cannot hold without colliding with
 * another process on this machine.
 */
vi.mock('@/lib/execution/remote-sandbox/kubernetes/pod', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/execution/remote-sandbox/kubernetes/pod')>()
  return {
    ...actual,
    agentBaseUrl(pod: V1Pod): string | null {
      const baseUrl = actual.agentBaseUrl(pod)
      if (!baseUrl) return null
      const routed = new URL(baseUrl)
      routed.port = String(podNetwork.agentPort)
      return routed.origin
    },
  }
})

/**
 * Drives the production provider, configured through its env vars and a real `KUBECONFIG` file,
 * through the real `@kubernetes/client-node` against an in-process API server, plus a stand-in
 * agent on the agent port that checks bearer tokens against the pod's digest.
 *
 * The fake API server speaks the REST shapes the client uses: pods create/get/list (honouring
 * `limit` and `continue`, and free to return short pages as the API allows), watch (replaying
 * from a resourceVersion, and scriptable to fail or end early), merge-patch (refusing any other
 * Content-Type, and answering 409 to a stale `metadata.resourceVersion`), delete (marking `deletionTimestamp` before removal), events list, and
 * RuntimeClass get. Its kubelet stand-in only ever writes pod status; its scheduler stand-in only
 * binds `spec.nodeName`, as the real binding subresource does.
 *
 * Each test configures a fresh provider: a provider reads its settings, opens its cluster client,
 * and keeps its RuntimeClass verdict once, so a test never sees another's cached verdict.
 *
 * Both fake servers are real loopback HTTP and the waits are real timers, so this is an
 * integration suite, beside the agent handle suite. It reads neither PostgreSQL nor Redis, which
 * the integration setup still requires to be configured.
 */

const HOUR_MS = 60 * 60 * 1000
const MERGE_PATCH = 'application/merge-patch+json'
const OTHER_SECRET = 'a-different-internal-secret-0123456789'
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

/** How the next watch request is answered; unscripted watches stream normally. */
type WatchStep =
  | { kind: 'status'; code: number }
  | { kind: 'close' }
  | { kind: 'error-event'; code: number }

/** How the next pod create is answered; unscripted creates succeed. */
type CreateStep = 'store-then-drop' | 'store-then-hang' | 'conflict' | 'quota' | 'forbidden'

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
  readonly events: CoreV1Event[] = []
  readonly watchScript: WatchStep[] = []
  readonly createScript: CreateStep[] = []
  readonly watchStartedAt: number[] = []
  /** Query strings of every pod DELETE, to check how a delete was asked for. */
  readonly deleteQueries: string[] = []
  /** When set, RuntimeClass reads are accepted but never answered. */
  hangRuntimeClassReads = false
  /** How long a RuntimeClass read waits before it is answered. */
  runtimeClassReadDelayMs = 0
  /** When set, every pod patch is refused as forbidden. */
  refusePatches = false
  /** The bearer token every request must carry; the fixture kubeconfig holds it. */
  readonly token = 'service-account-token'
  /** When set, every request is refused as unauthenticated, as for a revoked token. */
  rejectCredentials = false
  private hung: ServerResponse[] = []
  /** Kept apart from `hung`: a dropped read is retried, and would land in a later test. */
  private hungRuntimeClassReads: ServerResponse[] = []
  /** The API may return fewer items than `limit`; a small page exercises `continue`. */
  maxPageSize = Number.POSITIVE_INFINITY
  /** Runs after a pod is stored, standing in for the scheduler and kubelet. */
  onCreate: (name: string) => void = () => {}
  /** Runs once a pod listing is taken, before it is answered: a write racing the lister. */
  onList: () => void = () => {}
  private log: StoredEvent[] = []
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
    for (const watcher of this.watchers) watcher.response.end()
    this.watchers.clear()
    this.pods.clear()
    this.runtimeClasses.clear()
    this.events.length = 0
    this.watchScript.length = 0
    this.createScript.length = 0
    this.watchStartedAt.length = 0
    this.deleteQueries.length = 0
    this.hangRuntimeClassReads = false
    this.runtimeClassReadDelayMs = 0
    this.refusePatches = false
    this.rejectCredentials = false
    for (const response of this.hung) response.destroy()
    this.hung = []
    for (const response of this.hungRuntimeClassReads) {
      response
        .writeHead(404, { 'Content-Type': 'application/json' })
        .end(JSON.stringify(statusBody(404, 'NotFound', 'not found')))
    }
    this.hungRuntimeClassReads = []
    this.log = []
    this.maxPageSize = Number.POSITIVE_INFINITY
    this.onCreate = () => {}
    this.onList = () => {}
  }

  kubeconfig(token = this.token): string {
    return [
      'apiVersion: v1',
      'kind: Config',
      'clusters:',
      `- name: fake\n  cluster:\n    server: http://127.0.0.1:${this.port}\n    insecure-skip-tls-verify: true`,
      'users:',
      `- name: sim\n  user:\n    token: ${token}`,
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
    this.log.push({ resourceVersion: this.resourceVersion, type, pod: stored })
    for (const watcher of this.watchers) {
      if (watcher.name === name) {
        watcher.response.write(`${JSON.stringify({ type, object: stored })}\n`)
      }
    }
    return stored
  }

  /** The kubelet stand-in: replaces a pod's status, never its spec. */
  setStatus(name: string, status: V1Pod['status']): void {
    const pod = this.pods.get(name)
    if (pod) this.put({ ...pod, status })
  }

  /** The scheduler stand-in: binds the pod to a node, as the binding subresource does. */
  bind(name: string, nodeName: string): void {
    const pod = this.pods.get(name)
    if (pod?.spec) this.put({ ...pod, spec: { ...pod.spec, nodeName } })
  }

  /**
   * Deletes as the API server does: marked terminating first, removed once it has stopped. A force
   * delete (grace period zero, as another actor may issue) skips straight to removal.
   */
  remove(name: string, force = false): void {
    const pod = this.pods.get(name)
    if (!pod) return
    if (force) {
      this.put(pod, 'DELETED')
      return
    }
    this.put({ ...pod, metadata: { ...pod.metadata, deletionTimestamp: new Date() } })
    setTimeout(() => {
      const terminating = this.pods.get(name)
      if (terminating) this.put(terminating, 'DELETED')
    }, 20)
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', 'http://fake')
    const method = request.method ?? 'GET'
    timeline.push(`api ${method} ${url.pathname}`)
    const json = (code: number, body: unknown) => {
      response.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
    }
    if (this.rejectCredentials || request.headers.authorization !== `Bearer ${this.token}`) {
      return json(401, statusBody(401, 'Unauthorized', 'Unauthorized'))
    }

    const runtimeClass = /^\/apis\/node\.k8s\.io\/v1\/runtimeclasses\/([^/]+)$/.exec(url.pathname)
    if (runtimeClass && method === 'GET') {
      if (this.hangRuntimeClassReads) {
        this.hungRuntimeClassReads.push(response)
        return
      }
      if (this.runtimeClassReadDelayMs > 0) {
        await sleep(this.runtimeClassReadDelayMs)
      }
      const handler = this.runtimeClasses.get(runtimeClass[1])
      if (handler === undefined) return json(404, statusBody(404, 'NotFound', 'not found'))
      return json(200, {
        apiVersion: 'node.k8s.io/v1',
        kind: 'RuntimeClass',
        metadata: { name: runtimeClass[1] },
        handler,
      })
    }

    if (url.pathname === `/api/v1/namespaces/${namespace}/events` && method === 'GET') {
      const involved = (url.searchParams.get('fieldSelector') ?? '').replace(
        'involvedObject.name=',
        ''
      )
      return json(200, {
        apiVersion: 'v1',
        kind: 'EventList',
        metadata: {},
        items: this.events.filter((event) => event.involvedObject.name === involved),
      })
    }

    const collection = `/api/v1/namespaces/${namespace}/pods`
    if (url.pathname === collection && method === 'POST') {
      const pod = (await readBody(request)) as V1Pod
      const name = pod.metadata?.name ?? ''
      const step = this.createScript.shift()
      if (step === 'quota') {
        return json(
          403,
          statusBody(
            403,
            'Forbidden',
            `pods "${name}" is forbidden: exceeded quota: sandboxes, requested: pods=1, used: pods=20, limited: pods=20`
          )
        )
      }
      if (step === 'forbidden') {
        return json(
          403,
          statusBody(
            403,
            'Forbidden',
            'pods is forbidden: User "sim" cannot create resource "pods"'
          )
        )
      }
      if (step === 'conflict' || this.pods.has(name)) {
        return json(409, statusBody(409, 'AlreadyExists', `pods "${name}" already exists`))
      }
      const stored = this.put(
        {
          ...pod,
          metadata: { ...pod.metadata, uid: `uid-${name}`, creationTimestamp: new Date() },
          status: { phase: 'Pending' },
        },
        'ADDED'
      )
      this.onCreate(name)
      // The pod exists, but the client never hears so: the create's outcome is ambiguous.
      if (step === 'store-then-drop') return void request.socket.destroy()
      // The pod exists, and the client gives up waiting before any answer arrives.
      if (step === 'store-then-hang') return void this.hung.push(response)
      return json(201, stored)
    }
    if (url.pathname === collection && method === 'GET') {
      if (url.searchParams.get('watch') === 'true') return this.watch(url, request, response)
      const selector = url.searchParams.get('labelSelector')
      const matching = [...this.pods.values()].filter((pod) => matchesSelector(pod, selector))
      const offset = Number(url.searchParams.get('continue') ?? '0')
      const pageSize = Math.min(
        Number(url.searchParams.get('limit') ?? Number.POSITIVE_INFINITY),
        this.maxPageSize
      )
      const items = matching.slice(offset, offset + pageSize)
      const next = offset + items.length
      this.onList()
      return json(200, {
        apiVersion: 'v1',
        kind: 'PodList',
        metadata: {
          resourceVersion: String(this.resourceVersion),
          ...(next < matching.length ? { continue: String(next) } : {}),
        },
        items,
      })
    }

    const item = new RegExp(`^${collection}/([^/]+)$`).exec(url.pathname)
    if (item) {
      const pod = this.pods.get(item[1])
      if (!pod) return json(404, statusBody(404, 'NotFound', `pods "${item[1]}" not found`))
      if (method === 'GET') return json(200, pod)
      if (method === 'DELETE') {
        this.deleteQueries.push(url.search)
        this.remove(item[1])
        return json(200, this.pods.get(item[1]))
      }
      if (method === 'PATCH') {
        if (this.refusePatches) {
          return json(403, statusBody(403, 'Forbidden', 'pods is forbidden: patch refused'))
        }
        if (request.headers['content-type'] !== MERGE_PATCH) {
          return json(415, statusBody(415, 'UnsupportedMediaType', 'unsupported patch type'))
        }
        const patch = (await readBody(request)) as V1Pod
        const precondition = patch.metadata?.resourceVersion
        if (precondition !== undefined && precondition !== pod.metadata?.resourceVersion) {
          return json(409, statusBody(409, 'Conflict', 'the object has been modified'))
        }
        return json(
          200,
          this.put({
            ...pod,
            metadata: {
              ...pod.metadata,
              annotations: { ...pod.metadata?.annotations, ...patch.metadata?.annotations },
            },
          })
        )
      }
    }
    json(404, statusBody(404, 'NotFound', 'no route'))
  }

  private watch(url: URL, request: IncomingMessage, response: ServerResponse): void {
    this.watchStartedAt.push(Date.now())
    const step = this.watchScript.shift()
    if (step?.kind === 'status') {
      response.writeHead(step.code, { 'Content-Type': 'application/json' })
      response.end(JSON.stringify(statusBody(step.code, 'Scripted', 'scripted watch failure')))
      return
    }
    response.writeHead(200, { 'Content-Type': 'application/json' })
    if (step?.kind === 'close') return void response.end()
    if (step?.kind === 'error-event') {
      const status = statusBody(step.code, 'Expired', 'too old resource version')
      return void response.end(`${JSON.stringify({ type: 'ERROR', object: status })}\n`)
    }
    const name = (url.searchParams.get('fieldSelector') ?? '').replace('metadata.name=', '')
    const from = Number(url.searchParams.get('resourceVersion') ?? '0')
    for (const event of this.log) {
      if (event.resourceVersion > from && event.pod.metadata?.name === name) {
        response.write(`${JSON.stringify({ type: event.type, object: event.pod })}\n`)
      }
    }
    const watcher = { name, response }
    this.watchers.add(watcher)
    request.on('close', () => this.watchers.delete(watcher))
  }
}

/**
 * Stand-in agent on the agent port: health checks, lifetime extensions (each pod's deadline only
 * moves later, as the real agent's does), signals, and the event stream a stop waits on, which
 * ends with the `rejected` tombstone of a key no start named.
 */
class FakeAgent {
  readonly log: string[] = []
  /** Token digests the agent accepts, as the pod env would hand them over. */
  readonly accepted = new Set<string>()
  /** The `ttlMs` of every lifetime request, in arrival order. */
  readonly lifetimeRequests: number[] = []
  /** Each pod's self-termination deadline by its token digest, as its agent holds it. */
  readonly deadlines = new Map<string, number>()
  /** When false, an event stream ends without a terminal event, so no stop can be confirmed. */
  confirmsStops = true
  /** Until this time the agent answers health checks as one still starting. */
  startingUntilMs = 0
  /** When true, a lifetime request is accepted and never answered. */
  hangsLifetime = false
  private server: Server

  constructor() {
    this.server = createServer(async (request, response) => {
      const url = new URL(request.url ?? '/', 'http://agent')
      const reply = (code: number, body: unknown) => {
        response.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body))
      }
      if (url.pathname === '/healthz') {
        if (Date.now() < this.startingUntilMs) return reply(503, { ok: false })
        return reply(200, { ok: true, protocol: 1, agentVersion: 'fake' })
      }
      const token = /^Bearer (.+)$/.exec(request.headers.authorization ?? '')?.[1] ?? ''
      if (!this.accepted.has(sandboxAgentTokenDigest(token))) {
        return reply(401, { error: { code: 'unauthorized', message: 'no' } })
      }
      const body = await readBody(request)
      this.log.push(`${request.method} ${url.pathname}`)
      timeline.push(`agent ${request.method} ${url.pathname}`)
      if (url.pathname === '/v1/lifetime') {
        if (this.hangsLifetime) return
        const { ttlMs } = body as { ttlMs: number }
        this.lifetimeRequests.push(ttlMs)
        const digest = sandboxAgentTokenDigest(token)
        const deadline = Math.max(this.deadlines.get(digest) ?? 0, Date.now() + ttlMs)
        this.deadlines.set(digest, deadline)
        return reply(200, { remainingMs: deadline - Date.now() })
      }
      if (url.pathname.endsWith('/events')) {
        response.writeHead(200, { 'Content-Type': 'application/x-ndjson' })
        response.end(
          this.confirmsStops
            ? `${JSON.stringify({ type: 'rejected', seq: 0, reason: 'cancelled' })}\n`
            : ''
        )
        return
      }
      reply(200, url.pathname.endsWith('/signal') ? { delivered: false } : {})
    })
  }

  /**
   * Binds a free loopback port, where the kubelet stand-in places every pod, and routes the pod
   * network there.
   */
  async start(): Promise<void> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(0, '127.0.0.1', resolve)
    })
    podNetwork.agentPort = (this.server.address() as AddressInfo).port
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise<void>((resolve) => this.server.close(() => resolve()))
  }
}

const cluster = new FakeKubernetes()
const agent = new FakeAgent()

/** Selects the provider's isolation settings for this test, as an operator would in env. */
function configure(
  isolation: { runtimeClass?: string; allowUnisolated?: boolean; trustedHandlers?: string } = {}
) {
  setEnv({
    SANDBOX_K8S_NAMESPACE: namespace,
    // The stand-in agent has no gate; network-gate.integration.ts covers it with the real one.
    SANDBOX_K8S_NETWORK_GATE: 'off',
    SANDBOX_K8S_RUNTIME_CLASS: isolation.runtimeClass ?? 'gvisor',
    SANDBOX_K8S_ALLOW_UNISOLATED: isolation.allowUnisolated ? 'true' : undefined,
    SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS: isolation.trustedHandlers,
  })
  return createKubernetesSandboxProvider()
}

function digestFor(name: string, secret = env.INTERNAL_API_SECRET): string {
  return podAgentCredentials(secret, name).digest
}

function runningStatus(startTime = new Date()): V1Pod['status'] {
  return {
    phase: 'Running',
    podIP: '127.0.0.1',
    startTime,
    containerStatuses: [
      {
        name: 'sandbox',
        image: 'registry/function:1',
        imageID: '',
        ready: true,
        restartCount: 0,
        state: { running: {} },
      },
    ],
  }
}

/** The kubelet stand-in starting a pod: the agent accepts the digest the pod was created with. */
function startPod(name: string): void {
  const digest = cluster.pods
    .get(name)
    ?.spec?.containers[0]?.env?.find(
      ({ name: variable }) => variable === SANDBOX_AGENT_TOKEN_SHA256_ENV
    )?.value
  if (digest) agent.accepted.add(digest)
  const expiresAt = Number(cluster.pods.get(name)?.metadata?.annotations?.['sim.ai/expires-at'])
  if (digest && expiresAt) agent.deadlines.set(digest, expiresAt)
  cluster.setStatus(name, runningStatus())
}

function waitingStatus(reason: string, message: string): V1Pod['status'] {
  return {
    phase: 'Pending',
    containerStatuses: [
      {
        name: 'sandbox',
        image: 'registry/function:1',
        imageID: '',
        ready: false,
        restartCount: 0,
        state: { waiting: { reason, message } },
      },
    ],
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
  runtimeClassName?: string
  /** The agent's own deadline, when it differs from the annotation (a half-failed extension). */
  agentExpiresInMs?: number
}): void {
  const now = Date.now()
  const created = new Date(now - options.createdAgoMs)
  const digest = digestFor(options.name, options.secret)
  const phase = options.phase ?? 'Running'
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
        runtimeClassName: options.runtimeClassName ?? 'gvisor',
        containers: [
          {
            name: 'sandbox',
            image: 'registry/function:1',
            env: [{ name: SANDBOX_AGENT_TOKEN_SHA256_ENV, value: digest }],
            ports: [{ name: 'agent', containerPort: SANDBOX_AGENT_PORT }],
          },
        ],
      },
      status: phase === 'Running' ? runningStatus(created) : { phase },
    },
    'ADDED'
  )
  agent.accepted.add(digest)
  const agentExpiresInMs = options.agentExpiresInMs ?? options.expiresInMs
  if (agentExpiresInMs !== undefined) agent.deadlines.set(digest, now + agentExpiresInMs)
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
  agent.lifetimeRequests.length = 0
  agent.deadlines.clear()
  agent.confirmsStops = true
  agent.startingUntilMs = 0
  agent.hangsLifetime = false
  agent.accepted.clear()
  timeline.length = 0
})

afterEach(() => {
  vi.useRealTimers()
  resetInsideTriggerRunForTests()
})

describe('create', () => {
  it('watches a new pod to Running and hands back a handle its agent authenticates', async () => {
    cluster.onCreate = (name) => setTimeout(() => startPod(name), 50)
    const sandbox = await configure().create('code', { lifetimeMs: 60_000, sessionKey: 'chat-1' })

    expect(cluster.pods.get(sandbox.sandboxId)?.spec?.runtimeClassName).toBe('gvisor')
    expect(cluster.watchStartedAt.length).toBeGreaterThan(0)

    await sandbox.extendLifetime?.(10 * 60_000)
    expect(agent.log).toEqual(['POST /v1/lifetime'])
    const annotated = Number(
      cluster.pods.get(sandbox.sandboxId)?.metadata?.annotations?.['sim.ai/expires-at']
    )
    expect(annotated).toBeGreaterThan(Date.now() + 9 * 60_000)
    // The pod's annotation moves before the agent is asked, so the reaper never sees a pod whose
    // agent outlives its recorded deadline.
    const patched = timeline.indexOf(
      `api PATCH /api/v1/namespaces/${namespace}/pods/${sandbox.sandboxId}`
    )
    expect(patched).toBeGreaterThan(-1)
    expect(patched).toBeLessThan(timeline.indexOf('agent POST /v1/lifetime'))

    await sandbox.kill()
    await vi.waitFor(() => expect(cluster.pods.has(sandbox.sandboxId)).toBe(false))
    // Deleted with the pod's own termination grace period, never forced.
    expect(cluster.deleteQueries).toEqual([''])
  })

  it('reports an exhausted ResourceQuota as a capacity limit and leaves no pod', async () => {
    cluster.createScript.push('quota')
    const error = await configure()
      .create('code', { lifetimeMs: 60_000 })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(KubernetesSandboxCapacityError)
    expect(String(error)).toMatch(/ResourceQuota/)
    expect(cluster.pods.size).toBe(0)
  })

  it('reports a create the service account may not make as configuration, naming the namespace', async () => {
    cluster.createScript.push('forbidden')
    const error = await configure()
      .create('code', { lifetimeMs: 60_000 })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(error)).toMatch(/SANDBOX_K8S_NAMESPACE/)
  })

  it('reports credentials the API server rejects as configuration, with or without a RuntimeClass', async () => {
    cluster.rejectCredentials = true
    for (const isolation of [{}, { runtimeClass: '', allowUnisolated: true }]) {
      const error = await configure(isolation)
        .create('code', { lifetimeMs: 60_000 })
        .catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
      expect(String(error)).toMatch(/rejected Sim's credentials/)
    }
  })

  it('sends the kubeconfig token, and fails as configuration when the API server does not know it', async () => {
    const wrongToken = path.join(kubeconfigDirectory, 'wrong-token')
    writeFileSync(wrongToken, cluster.kubeconfig('revoked-token'))
    vi.stubEnv('KUBECONFIG', wrongToken)
    const error = await configure()
      .create('code', { lifetimeMs: 60_000 })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(error)).toMatch(/rejected Sim's credentials/)
    expect(cluster.pods.size).toBe(0)
  })

  it('adopts its own pod when the create it retries had already succeeded', async () => {
    cluster.createScript.push('store-then-drop')
    cluster.onCreate = (name) => startPod(name)
    const created = await configure().create('code', { lifetimeMs: 60_000 })
    expect([...cluster.pods.keys()]).toEqual([created.sandboxId])
    expect(timeline.filter((entry) => entry.startsWith('api POST'))).toHaveLength(2)
  })

  it('takes a fresh name when its first name collides with a pod it did not make', async () => {
    cluster.createScript.push('conflict')
    cluster.onCreate = (name) => startPod(name)
    const created = await configure().create('code', { lifetimeMs: 60_000 })
    expect(timeline.filter((entry) => entry.startsWith('api POST'))).toHaveLength(2)
    expect([...cluster.pods.keys()]).toEqual([created.sandboxId])
  })

  it('deletes a pod an unanswered create may have made when the create then fails', async () => {
    cluster.createScript.push('store-then-drop', 'quota')
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(
      /ResourceQuota/
    )
    await vi.waitFor(() => expect(cluster.pods.size).toBe(0))
  })

  it('deletes a pod whose create was still unanswered when the create deadline passed', async () => {
    cluster.createScript.push('store-then-hang')
    await expect(configure().create('code', { lifetimeMs: 1_000 })).rejects.toThrow()
    await vi.waitFor(() => expect(cluster.pods.size).toBe(0))
  })

  it('fails at once on an image that does not exist, naming the variable, and deletes the pod', async () => {
    cluster.onCreate = (name) =>
      setTimeout(
        () =>
          cluster.setStatus(
            name,
            waitingStatus(
              'ErrImagePull',
              'Failed to pull image "registry/function:1": rpc error: code = NotFound desc = failed to pull and unpack image "registry/function:1": failed to resolve reference "registry/function:1": registry/function:1: not found'
            )
          ),
        20
      )
    const startedAt = Date.now()
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(
      /SANDBOX_K8S_FUNCTION_IMAGE/
    )
    expect(Date.now() - startedAt).toBeLessThan(10_000)
    await vi.waitFor(() => expect(cluster.pods.size).toBe(0))
  })

  it('waits out a transient pull failure instead of failing the create', async () => {
    cluster.onCreate = (name) => {
      setTimeout(
        () =>
          cluster.setStatus(
            name,
            waitingStatus(
              'ImagePullBackOff',
              'Back-off pulling image "registry/function:1": failed to do request: dial tcp: i/o timeout'
            )
          ),
        20
      )
      setTimeout(() => startPod(name), 200)
    }
    const created = await configure().create('code', { lifetimeMs: 60_000 })
    expect(cluster.pods.get(created.sandboxId)?.status?.phase).toBe('Running')
  })

  it('deletes a pod that does not start before its create deadline, reporting the pull error', async () => {
    cluster.onCreate = (name) =>
      cluster.setStatus(
        name,
        waitingStatus(
          'ErrImagePull',
          'Failed to pull image "registry/function:1": unexpected status: 503 Service Unavailable'
        )
      )
    const error = await configure()
      .create('code', { lifetimeMs: 1_500 })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(KubernetesSandboxCapacityError)
    expect(String(error)).toMatch(/503 Service Unavailable/)
    await vi.waitFor(() => expect(cluster.pods.size).toBe(0))
  })

  it('fails at once when the node has no runtime for the RuntimeClass', async () => {
    cluster.watchScript.push({ kind: 'close' })
    cluster.onCreate = (name) => {
      cluster.bind(name, 'node-a')
      cluster.events.push({
        metadata: { name: `${name}.1` },
        involvedObject: { name, kind: 'Pod' },
        reason: 'FailedCreatePodSandBox',
        type: 'Warning',
        message:
          'Failed to create pod sandbox: rpc error: code = Unknown desc = failed to get sandbox runtime: no runtime for "runsc" is configured',
      })
    }
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(
      /node-a cannot run RuntimeClass/
    )
  })

  it('refuses to run inside a Trigger.dev worker, which cannot reach sandbox pods', async () => {
    markInsideTriggerRun()
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(
      /TRIGGER_DEV_ENABLED/
    )
    expect(timeline).toEqual([])
  })

  it('refuses a namespace that is not a DNS-1123 label before calling the API server', async () => {
    const sandboxes = configure()
    setEnv({ SANDBOX_K8S_NAMESPACE: 'Sim_Sandboxes' })
    const error = await sandboxes
      .create('code', { lifetimeMs: 60_000 })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(error)).toMatch(/SANDBOX_K8S_NAMESPACE/)
    expect(timeline).toEqual([])
  })

  it('refuses to guess credentials when there is no kubeconfig and no service account', async () => {
    vi.stubEnv('KUBECONFIG', '')
    vi.stubEnv('HOME', kubeconfigDirectory)
    const error = await configure()
      .create('code', { lifetimeMs: 60_000 })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(error)).toMatch(/KUBECONFIG/)
    expect(timeline).toEqual([])
  })
})

describe('waiting for a pod', () => {
  it('backs off between watches that end early or fail, instead of reconnecting at once', async () => {
    cluster.watchScript.push(
      { kind: 'close' },
      { kind: 'status', code: 429 },
      { kind: 'status', code: 500 }
    )
    let podName = ''
    cluster.onCreate = (name) => {
      podName = name
    }
    const creating = configure().create('code', { lifetimeMs: 60_000 })
    // The pod starts only once every scripted watch has been followed by another.
    await vi.waitFor(() => expect(cluster.watchStartedAt.length).toBeGreaterThanOrEqual(4), {
      timeout: 5_000,
    })
    startPod(podName)
    await creating
    const starts = cluster.watchStartedAt
    const gaps = starts.slice(1, 4).map((at, index) => at - starts[index])
    expect(gaps).toHaveLength(3)
    expect(gaps.every((gap) => gap >= 150)).toBe(true)
  })

  it('re-reads and keeps watching after its resourceVersion expires', async () => {
    cluster.watchScript.push({ kind: 'status', code: 410 }, { kind: 'error-event', code: 410 })
    let podName = ''
    cluster.onCreate = (name) => {
      podName = name
    }
    const creating = configure().create('code', { lifetimeMs: 60_000 })
    // The pod starts only once both expired watches have been followed by another.
    await vi.waitFor(() => expect(cluster.watchStartedAt.length).toBeGreaterThanOrEqual(3), {
      timeout: 5_000,
    })
    startPod(podName)
    const created = await creating
    expect(cluster.pods.get(created.sandboxId)?.status?.phase).toBe('Running')
    expect(cluster.watchStartedAt.length).toBeGreaterThanOrEqual(3)
  })

  it('reports a watch the service account may not make as configuration', async () => {
    cluster.watchScript.push({ kind: 'status', code: 403 })
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(
      /watch verb on pods/
    )
  })

  it('fails as soon as the pod is force-deleted while starting', async () => {
    cluster.onCreate = (name) => setTimeout(() => cluster.remove(name, true), 50)
    const startedAt = Date.now()
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(/deleted/)
    expect(Date.now() - startedAt).toBeLessThan(5_000)
  })

  it('cannot be held past its create deadline by an API request that never answers', async () => {
    cluster.hangRuntimeClassReads = true
    const startedAt = Date.now()
    await expect(configure().create('code', { lifetimeMs: 1_500 })).rejects.toThrow()
    expect(Date.now() - startedAt).toBeLessThan(5_000)
  })

  it('fails as soon as the pod is deleted while starting', async () => {
    cluster.onCreate = (name) => setTimeout(() => cluster.remove(name), 50)
    const startedAt = Date.now()
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(/deleted/)
    expect(Date.now() - startedAt).toBeLessThan(5_000)
  })
})

describe('isolation guard', () => {
  it('refuses a RuntimeClass that does not exist, before creating any pod', async () => {
    cluster.runtimeClasses.clear()
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(
      KubernetesSandboxConfigError
    )
    expect(timeline.some((entry) => entry.startsWith('api POST'))).toBe(false)
  })

  it('refuses a handler it does not recognise as isolating', async () => {
    cluster.runtimeClasses.set('gvisor', 'runc')
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(/"runc"/)
    expect(timeline.some((entry) => entry.startsWith('api POST'))).toBe(false)
  })

  it('accepts a custom handler only when the operator lists it as trusted', async () => {
    cluster.runtimeClasses.set('gvisor', 'acme-microvm')
    cluster.onCreate = (name) => startPod(name)
    await expect(configure().create('code', { lifetimeMs: 60_000 })).rejects.toThrow(
      /SANDBOX_K8S_TRUSTED_RUNTIME_HANDLERS/
    )
    namespace = `sandboxes-${++namespaceCount}`
    await expect(
      configure({ trustedHandlers: 'acme-microvm' }).create('code', { lifetimeMs: 60_000 })
    ).resolves.toBeDefined()
  })

  it('reads the RuntimeClass once per provider, not per create', async () => {
    cluster.onCreate = (name) => startPod(name)
    const sandboxes = configure()
    await sandboxes.create('code', { lifetimeMs: 60_000 })
    await sandboxes.create('code', { lifetimeMs: 60_000 })
    expect(timeline.filter((entry) => entry.includes('runtimeclasses'))).toHaveLength(1)
  })

  it('keeps a refusal for thirty seconds, then reads the RuntimeClass again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    cluster.runtimeClasses.set('gvisor', 'runc')
    cluster.onCreate = (name) => startPod(name)
    const sandboxes = configure()
    await expect(sandboxes.create('code', { lifetimeMs: 60_000 })).rejects.toThrow(/"runc"/)

    cluster.runtimeClasses.set('gvisor', 'runsc')
    await expect(sandboxes.create('code', { lifetimeMs: 60_000 })).rejects.toThrow(/"runc"/)
    vi.setSystemTime(Date.now() + 31_000)
    await expect(sandboxes.create('code', { lifetimeMs: 60_000 })).resolves.toBeDefined()
    expect(timeline.filter((entry) => entry.includes('runtimeclasses'))).toHaveLength(2)
  })

  it('lets a create whose deadline passed during the shared RuntimeClass read fail alone', async () => {
    cluster.runtimeClassReadDelayMs = 1_500
    cluster.onCreate = (name) => startPod(name)
    const sandboxes = configure()
    const [short, long] = await Promise.allSettled([
      sandboxes.create('code', { lifetimeMs: 500 }),
      sandboxes.create('code', { lifetimeMs: 60_000 }),
    ])
    expect(short.status).toBe('rejected')
    expect(long.status).toBe('fulfilled')
  })

  it('runs without a RuntimeClass only when the operator opted into a shared kernel', async () => {
    cluster.runtimeClasses.clear()
    cluster.onCreate = (name) => startPod(name)
    const sandbox = await configure({ runtimeClass: '', allowUnisolated: true }).create('code', {
      lifetimeMs: 60_000,
    })
    expect(cluster.pods.get(sandbox.sandboxId)?.spec).not.toHaveProperty('runtimeClassName')
    expect(timeline.some((entry) => entry.includes('runtimeclasses'))).toBe(false)
  })
})

describe('findSessionSandbox', () => {
  it('reconnects to the oldest live pod this deployment can authenticate to and trusts', async () => {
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
      secret: OTHER_SECRET,
    })
    seedPod({
      name: 'shared-kernel',
      createdAgoMs: 5 * HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
      runtimeClassName: 'runc-class',
    })
    seedPod({
      name: 'pending',
      phase: 'Pending',
      createdAgoMs: 6 * HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
    })
    seedPod({
      name: 'other-chat',
      createdAgoMs: 7 * HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'x',
    })

    const sandbox = await configure().findSessionSandbox?.('chat', { lifetimeMs: 60_000 })
    expect(sandbox?.sandboxId).toBe('oldest-live')
    await sandbox?.extendLifetime?.(2 * HOUR_MS)
    // The lookup reads the agent's deadline with a 1 ms lease; the extension asks for the rest.
    expect(agent.log).toEqual(['POST /v1/lifetime', 'POST /v1/lifetime'])
    expect(agent.lifetimeRequests[0]).toBe(1)
  })

  it("never extends a session past its pod's 24-hour cap", async () => {
    seedPod({ name: 'old', createdAgoMs: 23 * HOUR_MS, expiresInMs: 60_000, sessionKey: 'chat' })
    const sandbox = await configure().findSessionSandbox?.('chat', { lifetimeMs: 60_000 })
    await sandbox?.extendLifetime?.(2 * HOUR_MS)

    const ttlMs = agent.lifetimeRequests.at(-1) ?? 0
    expect(ttlMs).toBeLessThanOrEqual(HOUR_MS)
    expect(ttlMs).toBeGreaterThan(HOUR_MS - 60_000)
    const annotated = Number(cluster.pods.get('old')?.metadata?.annotations?.['sim.ai/expires-at'])
    expect(annotated).toBeLessThanOrEqual(Date.now() + HOUR_MS)
    expect(sandbox?.outlives?.(2 * HOUR_MS, Date.now())).toBe(false)
  })

  it('reuses a session pod for a lease longer than its cap allows, letting the cap end the run', async () => {
    seedPod({
      name: 'workbench',
      createdAgoMs: 2 * HOUR_MS,
      expiresInMs: 60_000,
      sessionKey: 'chat',
    })
    const week = 7 * 24 * HOUR_MS
    const sandbox = await configure().findSessionSandbox?.('chat', { lifetimeMs: week })
    expect(sandbox?.sandboxId).toBe('workbench')
    expect(cluster.pods.get('workbench')?.metadata?.annotations?.['sim.ai/retired']).toBeUndefined()
    await sandbox?.extendLifetime?.(week)
    expect(agent.lifetimeRequests.at(-1)).toBeLessThanOrEqual(22 * HOUR_MS)
    expect(agent.lifetimeRequests.at(-1)).toBeGreaterThan(22 * HOUR_MS - 60_000)
  })

  it('retires a pod too close to its 24-hour cap, so later lookups cannot split the session', async () => {
    const expiresInMs = 2 * 60_000
    seedPod({ name: 'near-cap', createdAgoMs: 23.95 * HOUR_MS, expiresInMs, sessionKey: 'chat' })
    seedPod({ name: 'fresh', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    const recordedExpiresAt =
      cluster.pods.get('near-cap')?.metadata?.annotations?.['sim.ai/expires-at']
    const sandboxes = configure()
    const long = await sandboxes.findSessionSandbox?.('chat', { lifetimeMs: 30 * 60_000 })
    expect(long?.sandboxId).toBe('fresh')
    const retired = cluster.pods.get('near-cap')?.metadata?.annotations
    expect(retired?.['sim.ai/retired']).toBe('true')
    // Retiring leaves its deadline alone, so the reaper spares commands still running there.
    expect(retired?.['sim.ai/expires-at']).toBe(recordedExpiresAt)
    await sandboxes.reapExpiredSandboxes?.(AbortSignal.timeout(10_000))
    expect(cluster.pods.has('near-cap')).toBe(true)
    // A shorter lease no longer brings the retired pod back.
    const short = await sandboxes.findSessionSandbox?.('chat', { lifetimeMs: 60_000 })
    expect(short?.sandboxId).toBe('fresh')
  })

  it('fails the lookup when a pod near its cap cannot be retired', async () => {
    seedPod({
      name: 'near-cap',
      createdAgoMs: 23.95 * HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
    })
    seedPod({ name: 'fresh', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    cluster.refusePatches = true
    await expect(
      configure().findSessionSandbox?.('chat', { lifetimeMs: 30 * 60_000 })
    ).rejects.toThrow(/patch refused/)
  })

  it("waits for a running session pod's agent to answer before reconnecting to it", async () => {
    seedPod({ name: 'starting', createdAgoMs: 1_000, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    agent.startingUntilMs = Date.now() + 500
    const sandbox = await configure().findSessionSandbox?.('chat', { lifetimeMs: 60_000 })
    expect(sandbox?.sandboxId).toBe('starting')
    expect(Date.now()).toBeGreaterThanOrEqual(agent.startingUntilMs)
  })

  it('keeps an extension that lands between the listing and the retirement of a pod near its cap', async () => {
    seedPod({
      name: 'near-cap',
      createdAgoMs: 23.95 * HOUR_MS,
      expiresInMs: 60_000,
      sessionKey: 'chat',
    })
    seedPod({ name: 'fresh', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    const extendedAtMs = Date.now() + 5 * 60_000
    cluster.onList = () => {
      cluster.onList = () => {}
      const pod = cluster.pods.get('near-cap')
      cluster.put({
        ...pod,
        metadata: {
          ...pod?.metadata,
          annotations: { ...pod?.metadata?.annotations, 'sim.ai/expires-at': String(extendedAtMs) },
        },
      })
    }
    const long = await configure().findSessionSandbox?.('chat', { lifetimeMs: 30 * 60_000 })
    expect(long?.sandboxId).toBe('fresh')
    expect(cluster.pods.get('near-cap')?.metadata?.annotations?.['sim.ai/expires-at']).toBe(
      String(extendedAtMs)
    )
  })

  it('never lowers a deadline another handle on the same pod recorded', async () => {
    seedPod({ name: 'shared', createdAgoMs: HOUR_MS, expiresInMs: 60_000, sessionKey: 'chat' })
    const sandboxes = configure()
    const shortRun = await sandboxes.findSessionSandbox?.('chat', { lifetimeMs: 60_000 })
    const longRun = await sandboxes.findSessionSandbox?.('chat', { lifetimeMs: 60_000 })
    const recorded = () =>
      Number(cluster.pods.get('shared')?.metadata?.annotations?.['sim.ai/expires-at'])
    await longRun?.extendLifetime?.(2 * HOUR_MS)
    const longDeadline = recorded()
    await shortRun?.extendLifetime?.(10 * 60_000)
    expect(recorded()).toBe(longDeadline)
  })

  it("takes a reused pod's deadline from its agent when an extension never reached it", async () => {
    // The annotation was raised for an extension whose agent request then failed.
    seedPod({
      name: 'half-extended',
      createdAgoMs: HOUR_MS,
      expiresInMs: HOUR_MS,
      agentExpiresInMs: 10 * 60_000,
      sessionKey: 'chat',
    })
    const sandbox = await configure().findSessionSandbox?.('chat', { lifetimeMs: 60_000 })
    expect(sandbox?.outlives?.(30 * 60_000, Date.now())).toBe(false)
    expect(sandbox?.outlives?.(5 * 60_000, Date.now())).toBe(true)
  })

  it('refuses to reuse a session pod while its RuntimeClass is not isolating', async () => {
    seedPod({ name: 'live', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    cluster.runtimeClasses.set('gvisor', 'runc')
    await expect(configure().findSessionSandbox?.('chat', { lifetimeMs: 60_000 })).rejects.toThrow(
      /"runc"/
    )
  })

  it('gives up on a session pod whose agent never answers its lifetime within the lookup deadline', async () => {
    seedPod({ name: 'live', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    agent.hangsLifetime = true
    const startedAtMs = Date.now()
    await expect(configure().findSessionSandbox?.('chat', { lifetimeMs: 60_000 })).rejects.toThrow(
      /agent does not answer/
    )
    expect(Date.now() - startedAtMs).toBeLessThan(20_000)
  }, 40_000)

  it('resolves null when the session has no live pod', async () => {
    seedPod({ name: 'expired', createdAgoMs: HOUR_MS, expiresInMs: -1_000, sessionKey: 'chat' })
    await expect(configure().findSessionSandbox?.('chat', {})).resolves.toBeNull()
  })
})

describe('rejected credentials', () => {
  it('fails as configuration on every API call, not only a create', async () => {
    seedPod({ name: 'workbench', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    const sandboxes = configure({ runtimeClass: '', allowUnisolated: true })
    const sandbox = await sandboxes.findSessionSandbox?.('chat', { lifetimeMs: 60_000 })
    cluster.rejectCredentials = true
    const attempts: (() => Promise<unknown> | undefined)[] = [
      () => sandboxes.findSessionSandbox?.('chat', { lifetimeMs: 60_000 }),
      () =>
        sandboxes.stopSessionProcess?.(
          { id: 'process-1', sandboxId: 'workbench', sessionKey: 'chat' },
          AbortSignal.timeout(5_000)
        ),
      () => sandbox?.extendLifetime?.(2 * HOUR_MS),
      () => sandboxes.reapExpiredSandboxes?.(AbortSignal.timeout(5_000)),
    ]
    for (const attempt of attempts) {
      const error = await Promise.resolve()
        .then(attempt)
        .catch((caught: unknown) => caught)
      expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
      expect(String(error)).toMatch(/rejected Sim's credentials/)
    }
  })

  it('fails as configuration when a watch is refused for credentials revoked mid-create', async () => {
    cluster.onCreate = () => {
      cluster.rejectCredentials = true
    }
    const error = await configure()
      .create('code', { lifetimeMs: 60_000 })
      .catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(error)).toMatch(/rejected Sim's credentials/)
    // Refused at the watch itself, not after backing off and re-reading the pod.
    expect(timeline.filter((entry) => /^api GET .*\/pods\/sim-sbx-/.test(entry))).toEqual([])
  })
})

describe('stopSessionProcess', () => {
  it("signals the process on the session's own pod", async () => {
    seedPod({ name: 'workbench', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    await configure().stopSessionProcess?.(
      { id: 'process-1', sandboxId: 'workbench', sessionKey: 'chat' },
      AbortSignal.timeout(5_000)
    )
    expect(agent.log).toEqual([
      'POST /v1/processes/process-1/signal',
      'GET /v1/processes/process-1/events',
    ])
  })

  it('fails, leaving the receipt open, when the agent cannot confirm the process ended', async () => {
    seedPod({ name: 'workbench', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    agent.confirmsStops = false
    await expect(
      configure().stopSessionProcess?.(
        { id: 'process-1', sandboxId: 'workbench', sessionKey: 'chat' },
        AbortSignal.timeout(5_000)
      )
    ).rejects.toThrow(/unconfirmed/)
  })

  it('never signals a pod of another session or not made by Sim', async () => {
    seedPod({ name: 'other-session', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'x' })
    seedPod({
      name: 'not-ours',
      createdAgoMs: HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
      managed: false,
    })
    const sandboxes = configure()
    for (const sandboxId of ['other-session', 'not-ours', 'missing']) {
      await sandboxes.stopSessionProcess?.(
        { id: 'process-1', sandboxId, sessionKey: 'chat' },
        AbortSignal.timeout(5_000)
      )
    }
    expect(agent.log).toEqual([])
    expect([...cluster.pods.keys()].sort()).toEqual(['not-ours', 'other-session'])
  })

  it('deletes a pre-rotation pod it cannot signal, confirming the stop only once it is gone', async () => {
    seedPod({
      name: 'pre-rotation',
      createdAgoMs: HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
      secret: OTHER_SECRET,
    })
    const sandboxes = configure()
    const stop = () =>
      sandboxes.stopSessionProcess?.(
        { id: 'process-1', sandboxId: 'pre-rotation', sessionKey: 'chat' },
        AbortSignal.timeout(5_000)
      )
    await expect(stop()).rejects.toThrow(/unconfirmed/)
    expect(agent.log).toEqual([])
    await vi.waitFor(() => expect(cluster.pods.has('pre-rotation')).toBe(false))
    await expect(stop()).resolves.toBeUndefined()
  })
})

describe('terminateSessionSandbox', () => {
  it("deletes the session's own pod and resolves only once it is gone", async () => {
    seedPod({ name: 'workbench', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'chat' })
    const sandboxes = configure()
    await sandboxes.terminateSessionSandbox?.(
      { sandboxId: 'workbench', sessionKey: 'chat' },
      AbortSignal.timeout(5_000)
    )
    expect(cluster.pods.has('workbench')).toBe(false)
    await expect(sandboxes.findSessionSandbox?.('chat', {})).resolves.toBeNull()
  })

  it('never deletes a pod of another session or not made by Sim', async () => {
    seedPod({ name: 'other-session', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS, sessionKey: 'x' })
    seedPod({
      name: 'not-ours',
      createdAgoMs: HOUR_MS,
      expiresInMs: HOUR_MS,
      sessionKey: 'chat',
      managed: false,
    })
    const sandboxes = configure()
    for (const sandboxId of ['other-session', 'not-ours', 'missing']) {
      await sandboxes.terminateSessionSandbox?.(
        { sandboxId, sessionKey: 'chat' },
        AbortSignal.timeout(5_000)
      )
    }
    expect([...cluster.pods.keys()].sort()).toEqual(['not-ours', 'other-session'])
  })
})

describe('reapExpiredSandboxes', () => {
  it('deletes finished pods and pods past their deadline plus grace, and nothing else', async () => {
    seedPod({ name: 'succeeded', phase: 'Succeeded', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS })
    seedPod({ name: 'failed', phase: 'Failed', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS })
    // Past the five-minute grace.
    seedPod({ name: 'orphaned', createdAgoMs: HOUR_MS, expiresInMs: -6 * 60_000 })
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
    await vi.waitFor(() =>
      expect([...cluster.pods.keys()].sort()).toEqual([
        'in-grace',
        'live',
        'not-ours',
        'unannotated-young',
      ])
    )
  })

  it('pages through a namespace larger than one API page', async () => {
    cluster.maxPageSize = 2
    for (const name of ['a', 'b', 'c', 'd', 'e']) {
      seedPod({ name, phase: 'Succeeded', createdAgoMs: HOUR_MS, expiresInMs: HOUR_MS })
    }
    const result = await configure().reapExpiredSandboxes?.(AbortSignal.timeout(10_000))
    expect(result?.deleted).toBe(5)
  })
})
