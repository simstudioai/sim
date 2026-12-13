/**
 * The provider conformance scenarios (`conformance.test-helpers.ts`) on Kubernetes. The real
 * provider runs against a stand-in cluster whose kubelet starts the real `sim-sandbox-agent` for
 * every pod, so each scenario runs a real program on this machine over real loopback HTTP:
 * integration tier, beside the agent handle suite. E2B and Daytona run the same scenarios against
 * their mocked SDKs in `conformance.test.ts`. Needs `bun`, `python3`, `node`, and `curl` on PATH;
 * reads neither PostgreSQL nor Redis, which the integration setup still requires to be configured.
 */
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { V1Pod } from '@kubernetes/client-node'
import {
  readProcessEvents,
  SANDBOX_AGENT_ROUTES,
  type StartProcessRequest,
} from '@sim/sandbox-agent-protocol'
import { startTestAgent, type TestAgent } from '@sim/sandbox-agent-protocol/testing'
import { envMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterAll, afterEach, beforeEach, describe, expect, vi } from 'vitest'
import type { SandboxAgentClient } from '@/lib/execution/remote-sandbox/agent/client'
import type { SandboxCluster } from '@/lib/execution/remote-sandbox/kubernetes/cluster'

const {
  mockResolveSandbox,
  mockProvisionRuntime,
  mockRecordSandboxProviderLimit,
  mockRecordSandboxTeardownFailure,
  kubernetesStandIns,
} = vi.hoisted(() => ({
  mockResolveSandbox: vi.fn(),
  mockProvisionRuntime: vi.fn(),
  mockRecordSandboxProviderLimit: vi.fn(),
  mockRecordSandboxTeardownFailure: vi.fn(),
  kubernetesStandIns: {
    cluster: null as SandboxCluster | null,
    /** Pod IP to the base URL of the agent the kubelet stand-in started for that pod. */
    agentUrls: new Map<string, string>(),
    interceptAgentRequest: ((_route, _options, proceed) => proceed()) as AgentRequestInterceptor,
  },
}))

vi.mock('@/lib/core/config/env', () => envMock)
vi.mock('@/lib/core/execution-limits/metrics', () => ({
  recordSandboxProviderLimit: mockRecordSandboxProviderLimit,
  recordSandboxTeardownFailure: mockRecordSandboxTeardownFailure,
}))
vi.mock('@/lib/execution/remote-sandbox/resolve', () => ({
  resolveWorkspaceSandbox: mockResolveSandbox,
  provisionRuntimeDependencies: mockProvisionRuntime,
  invalidateSandboxResolution: vi.fn(),
  RUNTIME_INSTALL_TIMEOUT_MS: 240_000,
}))

/**
 * The Kubernetes provider's two outside boundaries, standing in for a cluster: its API (the
 * {@link StandInCluster} below) and the pod network, which routes a pod IP to the loopback port
 * its agent listens on (a real pod's agent always binds the protocol's fixed port, which two
 * agents on one machine cannot share). Every agent request also passes the fixture's recorder.
 */
vi.mock('@/lib/execution/remote-sandbox/kubernetes/cluster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/execution/remote-sandbox/kubernetes/cluster')>()),
  loadDefaultKubeConfig: async () => ({}),
  openSandboxCluster: async () => kubernetesStandIns.cluster,
}))
vi.mock('@/lib/execution/remote-sandbox/kubernetes/pod', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/execution/remote-sandbox/kubernetes/pod')>()),
  agentBaseUrl: (pod: V1Pod) => kubernetesStandIns.agentUrls.get(pod.status?.podIP ?? '') ?? null,
}))
vi.mock('@/lib/execution/remote-sandbox/agent/client', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/execution/remote-sandbox/agent/client')>()
  class RecordedSandboxAgentClient extends actual.SandboxAgentClient {
    override request(route: string, options: AgentRequestOptions = {}): Promise<Response> {
      return kubernetesStandIns.interceptAgentRequest(route, options, () =>
        super.request(route, options)
      )
    }
  }
  return { ...actual, SandboxAgentClient: RecordedSandboxAgentClient }
})

import {
  type ConformanceLegs,
  type ConformanceMocks,
  type ConformanceProviderFixture,
  conformanceScenarios,
  createDispatchScenario,
  customDependencyScenarios,
  javaScriptPreloadScenario,
  removeSandboxDirectories,
  resetSandboxDirectories,
} from '@/lib/execution/remote-sandbox/conformance.test-helpers'

const AGENT_ENTRY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../sandbox-agent/src/main.ts'
)

/** A started sandbox pod: its record, and the real agent the kubelet stand-in runs for it. */
class StandInPod {
  readonly createdAtMs = Date.now()
  readonly running: Promise<V1Pod | null>
  private agent: TestAgent | null = null
  private removed = false

  constructor(
    public pod: V1Pod,
    podIP: string
  ) {
    this.running = this.start(podIP)
  }

  /** The kubelet stand-in: runs the agent with the pod's env, then reports the pod Running. */
  private async start(podIP: string): Promise<V1Pod | null> {
    const environment = Object.fromEntries(
      (this.pod.spec?.containers[0]?.env ?? []).map(({ name, value }) => [name, value ?? ''])
    )
    const agent = await startTestAgent(AGENT_ENTRY, { env: environment })
    if (this.removed) {
      await agent.stop()
      return null
    }
    this.agent = agent
    kubernetesStandIns.agentUrls.set(podIP, agent.baseUrl)
    this.pod = {
      ...this.pod,
      status: {
        phase: 'Running',
        podIP,
        startTime: new Date(),
        containerStatuses: [
          {
            name: this.pod.spec?.containers[0]?.name ?? '',
            image: this.pod.spec?.containers[0]?.image ?? '',
            imageID: '',
            ready: true,
            restartCount: 0,
            state: { running: {} },
          },
        ],
      },
    }
    return this.pod
  }

  async stop(): Promise<void> {
    this.removed = true
    await this.running.catch(() => null)
    await this.agent?.stop()
  }
}

/** Rejects with the signal's reason once it aborts. */
function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

/**
 * The cluster the Kubernetes provider talks to: pods are records here, and each create starts a
 * real agent with the token digest and deadline from the pod's env, as the kubelet would run the
 * pod. Create and delete are mocks, so a scenario can count or fault them like an SDK's calls.
 */
class StandInCluster implements SandboxCluster {
  readonly namespace = 'sim-sandboxes'
  readonly createPod = vi.fn((pod: V1Pod) => this.schedule(pod))
  readonly deletePod = vi.fn((name: string) => this.remove(name))
  /** Every pod created since the last {@link reset}, deleted ones included. */
  readonly created: StandInPod[] = []
  private readonly pods = new Map<string, StandInPod>()
  private podCount = 0

  async schedule(pod: V1Pod): Promise<V1Pod> {
    const name = pod.metadata?.name ?? ''
    this.podCount++
    const podIP = `10.244.${Math.floor(this.podCount / 250)}.${(this.podCount % 250) + 1}`
    const started = new StandInPod(
      {
        ...pod,
        metadata: {
          ...pod.metadata,
          uid: `uid-${name}`,
          resourceVersion: '1',
          creationTimestamp: new Date(),
        },
        status: { phase: 'Pending' },
      },
      podIP
    )
    this.pods.set(name, started)
    this.created.push(started)
    return started.pod
  }

  async remove(name: string): Promise<void> {
    const pod = this.pods.get(name)
    if (!pod) return
    this.pods.delete(name)
    await pod.stop()
  }

  async readRuntimeClassHandler(): Promise<string | null> {
    return 'runsc'
  }

  async readPod(name: string): Promise<V1Pod | null> {
    return this.pods.get(name)?.pod ?? null
  }

  async listPods(labelSelector: string): Promise<V1Pod[]> {
    const terms = labelSelector.split(',').map((term) => term.split('='))
    return [...this.pods.values()]
      .map(({ pod }) => pod)
      .filter((pod) => terms.every(([key, value]) => pod.metadata?.labels?.[key] === value))
  }

  async listPodEvents(): Promise<[]> {
    return []
  }

  async watchPod(
    name: string,
    _resourceVersion: string | undefined,
    onUpdate: (pod: V1Pod) => boolean,
    signal: AbortSignal
  ): Promise<'matched' | 'deleted' | 'ended'> {
    signal.throwIfAborted()
    const pod = this.pods.get(name)
    if (!pod) return 'deleted'
    const running = await Promise.race([pod.running, whenAborted(signal)])
    if (!running || !this.pods.has(name)) return 'deleted'
    return onUpdate(running) ? 'matched' : 'ended'
  }

  private async annotate(name: string, annotations: Record<string, string>): Promise<void> {
    const pod = this.pods.get(name)
    if (!pod) return
    pod.pod = {
      ...pod.pod,
      metadata: {
        ...pod.pod.metadata,
        annotations: { ...pod.pod.metadata?.annotations, ...annotations },
      },
    }
  }

  async retirePod(name: string): Promise<void> {
    await this.annotate(name, { 'sim.ai/retired': 'true' })
  }

  async extendExpiresAt(name: string, expiresAtMs: number): Promise<void> {
    if (this.recordedExpiresAtMs(name) >= expiresAtMs) return
    await this.annotate(name, { 'sim.ai/expires-at': String(expiresAtMs) })
  }

  private recordedExpiresAtMs(name: string): number {
    return Number(this.pods.get(name)?.pod.metadata?.annotations?.['sim.ai/expires-at'])
  }

  /** Deletes every pod a scenario left behind and forgets the history. */
  async reset(): Promise<void> {
    await Promise.all([...this.pods.keys()].map((name) => this.remove(name)))
    this.created.length = 0
  }
}

const kubernetesCluster = new StandInCluster()
kubernetesStandIns.cluster = kubernetesCluster

type AgentRequestOptions = NonNullable<Parameters<SandboxAgentClient['request']>[1]>

type AgentRequestInterceptor = (
  route: string,
  options: AgentRequestOptions,
  proceed: () => Promise<Response>
) => Promise<Response>

/** The agent requests a scenario observes or faults, by what they do. */
type AgentCall = 'write' | 'read' | 'inspect' | 'list' | 'remove' | 'process'

function agentCallOf(route: string, method: string): AgentCall | null {
  if (route === SANDBOX_AGENT_ROUTES.files) {
    return method === 'PUT' ? 'write' : method === 'DELETE' ? 'remove' : 'read'
  }
  if (route === SANDBOX_AGENT_ROUTES.fileStat) return 'inspect'
  if (route === SANDBOX_AGENT_ROUTES.fileList) return 'list'
  if (route === SANDBOX_AGENT_ROUTES.processes && method === 'POST') return 'process'
  return null
}

interface AgentRequestRecord {
  call: AgentCall
  path?: string
  body?: unknown
  process?: StartProcessRequest
}

/** Every agent request a scenario made, in Vitest's global call order with every other mock. */
const agentRequests = vi.fn<(request: AgentRequestRecord) => void>()

interface AgentFault {
  call: AgentCall
  respond(proceed: () => Promise<Response>): Promise<Response>
  /** Applies to every matching request rather than the next one. */
  persistent?: boolean
}

const agentFaults: AgentFault[] = []

/**
 * Every process-group leader an agent reported starting. Pod deletion ends every process in a
 * pod; the suite's `afterAll` holds the stand-in to the same by requiring each group to be gone.
 */
const startedProcessGroups = new Set<number>()

/** Reads a launch's event stream up to its `started` event, then lets that copy go. */
async function recordStartedProcessGroup(events: ReadableStream<Uint8Array>): Promise<void> {
  for await (const event of readProcessEvents(events)) {
    if (event.type === 'heartbeat') continue
    if (event.type === 'started') startedProcessGroups.add(event.pid)
    return
  }
}

/** Hands the caller one copy of a launch's event stream and records its pid from the other. */
async function observeLaunch(launched: Promise<Response>): Promise<Response> {
  const response = await launched
  if (!response.body) return response
  const [forCaller, forRecord] = response.body.tee()
  void recordStartedProcessGroup(forRecord).catch(() => {})
  return new Response(forCaller, response)
}

/** True while any process in the group `pgid` leads exists. */
function processGroupExists(pgid: number): boolean {
  try {
    process.kill(-pgid, 0)
    return true
  } catch {
    return false
  }
}

kubernetesStandIns.interceptAgentRequest = (route, options, proceed) => {
  const call = agentCallOf(route, options.method ?? 'GET')
  if (!call) return proceed()
  agentRequests({
    call,
    ...(options.query?.path !== undefined ? { path: options.query.path } : {}),
    ...(options.body !== undefined ? { body: options.body } : {}),
    ...(call === 'process' ? { process: options.json as StartProcessRequest } : {}),
  })
  const proceedObserved = call === 'process' ? () => observeLaunch(proceed()) : proceed
  const index = agentFaults.findIndex((fault) => fault.call === call)
  if (index === -1) return proceedObserved()
  const fault = agentFaults[index]
  if (!fault.persistent) agentFaults.splice(index, 1)
  return fault.respond(proceedObserved)
}

function recordedAgentRequests(call: AgentCall): Array<AgentRequestRecord & { order: number }> {
  return agentRequests.mock.calls.flatMap(([request], index) =>
    request.call === call
      ? [{ ...request, order: agentRequests.mock.invocationCallOrder[index] }]
      : []
  )
}

function launchedProcesses(): Array<StartProcessRequest & { order: number }> {
  return recordedAgentRequests('process').flatMap(({ process, order }) =>
    process ? [{ ...process, order }] : []
  )
}

function rejectAgentRequest(error: Error): () => Promise<Response> {
  return async () => {
    throw error
  }
}

const neverSettles = () => new Promise<Response>(() => {})

/**
 * The real Kubernetes provider over the stand-in cluster, with a real agent per pod. Its `stub*`
 * hooks do nothing: the scenario's program produces the outcome they describe.
 */
const kubernetesFixture: ConformanceProviderFixture = {
  images: {
    function: 'registry.test/sim-function:conformance',
    mothership: 'registry.test/mothership-shell:conformance',
    doc: 'registry.test/mothership-docs:conformance',
  },
  mergesStderrIntoStdout: false,
  billsUsage: false,
  scriptsSdk: false,
  stubCodeRun() {},
  stubShellCommand() {},
  stubStreamedStdoutOnce() {},
  stubPiStdoutOnce() {},
  stubPiStderrOnce() {},
  stubTimeoutOnce() {},
  stubTimedOutProcessAfterOnce() {},
  stubMountFetchFailure() {},
  stubOutputFileSizes() {},
  stubNonRegularOutputFile() {},
  stubOutputFileRead(_content, onRead) {
    if (!onRead) return
    agentFaults.push({
      call: 'read',
      respond(proceed) {
        onRead()
        return proceed()
      },
    })
  },
  stubOutputDirListing() {},
  failNextProcess(error, before) {
    agentFaults.push({
      call: 'process',
      async respond() {
        before?.()
        throw error
      },
    })
  },
  failProcesses(error) {
    agentFaults.push({ call: 'process', respond: rejectAgentRequest(error), persistent: true })
  },
  failNextWrite(error, options) {
    for (let index = 0; index < (options?.after ?? 0); index++) {
      agentFaults.push({ call: 'write', respond: (proceed) => proceed() })
    }
    agentFaults.push({ call: 'write', respond: rejectAgentRequest(error) })
  },
  replaceNextWrite(effect) {
    agentFaults.push({
      call: 'write',
      async respond() {
        effect()
        return new Response(null)
      },
    })
  },
  stallNextWrite() {
    agentFaults.push({ call: 'write', respond: neverSettles })
  },
  failNextInspect(error) {
    agentFaults.push({ call: 'inspect', respond: rejectAgentRequest(error) })
  },
  stallNextInspect() {
    agentFaults.push({ call: 'inspect', respond: neverSettles })
  },
  failNextRead(error) {
    agentFaults.push({ call: 'read', respond: rejectAgentRequest(error) })
  },
  stallNextCreate() {
    let release: () => void = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    kubernetesCluster.createPod.mockImplementationOnce(async (pod) => {
      await released
      return kubernetesCluster.schedule(pod)
    })
    return release
  },
  failNextTeardown(error) {
    kubernetesCluster.deletePod.mockRejectedValueOnce(error)
  },
  createdAt: () => kubernetesCluster.createPod.mock.invocationCallOrder[0],
  teardowns: () => kubernetesCluster.deletePod.mock.calls.length,
  launches: () => recordedAgentRequests('process').length,
  reads: () => recordedAgentRequests('read').length,
  listings: () => recordedAgentRequests('list').length,
  removedPaths: () => recordedAgentRequests('remove').map(({ path: removed }) => removed ?? ''),
  writes() {
    return recordedAgentRequests('write').map(({ path: written, body, order }) => ({
      path: written ?? '',
      content: body,
      order,
    }))
  },
  launchedCommands() {
    return launchedProcesses().map((process) => process.shell ?? process.argv?.join(' ') ?? '')
  },
  expectCommandEnvironment(expected, secret) {
    const [first] = launchedProcesses()
    expect(first?.envs).toMatchObject(expected)
    if (secret !== undefined) expect(JSON.stringify(first?.envs)).not.toContain(secret)
    return { deliveredAt: first?.order ?? 0, launchedAt: first?.order ?? 0 }
  },
  expectCommandEnvironmentLacks(name) {
    expect(launchedProcesses()[0]?.envs?.[name]).toBe(undefined)
  },
  expectCreatedWithImage(image, nth) {
    const images = kubernetesCluster.createPod.mock.calls.map(
      ([pod]) => pod.spec?.containers[0]?.image
    )
    if (nth === undefined) expect(images).toContain(image)
    else expect(images[nth - 1]).toBe(image)
  },
  expectLifetimeBudget(budgetMs) {
    const [pod] = kubernetesCluster.created
    const lifetimeMs =
      Number(pod?.pod.metadata?.annotations?.['sim.ai/expires-at']) - (pod?.createdAtMs ?? 0)
    expect(lifetimeMs).toBeGreaterThan(budgetMs - 1000)
    expect(lifetimeMs).toBeLessThanOrEqual(budgetMs)
  },
  expectCommandBudget(budgetMs, exclusiveFloorMs) {
    const commandTimeoutMs = launchedProcesses().at(-1)?.timeoutMs
    expect(commandTimeoutMs).toBeGreaterThan(exclusiveFloorMs)
    expect(commandTimeoutMs).toBeLessThanOrEqual(budgetMs)
  },
  expectJavaScriptPreloadLaunch() {
    expect(launchedProcesses().at(-1)?.envs?.SIM_PRELOAD_PATH).toMatch(
      /^\.\/\.sim-function-[A-Za-z0-9_-]+\.cjs$/
    )
  },
}

const KUBERNETES_LEGS: ConformanceLegs = [['kubernetes', kubernetesFixture]]

const conformanceMocks: ConformanceMocks = {
  resolveSandbox: mockResolveSandbox,
  provisionRuntime: mockProvisionRuntime,
  recordSandboxTeardownFailure: mockRecordSandboxTeardownFailure,
}

setEnv({
  // The scenarios are about what a sandbox runs; network-gate.integration.ts covers the gate.
  SANDBOX_K8S_NETWORK_GATE: 'off',
  SANDBOX_PROVIDER: 'kubernetes',
  PI_SANDBOX_LIFETIME_MS: undefined,
  SANDBOX_K8S_RUNTIME_CLASS: 'gvisor',
  SANDBOX_K8S_FUNCTION_IMAGE: kubernetesFixture.images.function,
  SANDBOX_K8S_MOTHERSHIP_IMAGE: kubernetesFixture.images.mothership,
  SANDBOX_K8S_DOC_IMAGE: kubernetesFixture.images.doc,
})

beforeEach(() => {
  vi.resetAllMocks()
  mockResolveSandbox.mockResolvedValue(null)
  mockProvisionRuntime.mockResolvedValue(undefined)
  agentFaults.length = 0
  resetSandboxDirectories()
})

afterEach(() => kubernetesCluster.reset())

afterAll(async () => {
  removeSandboxDirectories()
  expect(startedProcessGroups.size).toBeGreaterThan(0)
  await vi.waitFor(() => expect([...startedProcessGroups].filter(processGroupExists)).toEqual([]), {
    timeout: 5_000,
  })
})

describe('provider-effective sandbox lifetimes', () => {
  createDispatchScenario(KUBERNETES_LEGS)
})

describe.each(KUBERNETES_LEGS)('sandbox conformance [%s]', (provider, fixture) =>
  conformanceScenarios(provider, fixture, conformanceMocks)
)

describe('custom dependency sets', () => {
  customDependencyScenarios(KUBERNETES_LEGS, conformanceMocks)
})

describe('provider selection', () => {
  javaScriptPreloadScenario(KUBERNETES_LEGS)
})
