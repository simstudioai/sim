/**
 * The network gate end to end: the production provider and gate, a stand-in cluster whose kubelet
 * starts the real `sim-sandbox-agent` for each pod, and the real app listener. The pod network is
 * three loopback relays a test opens and closes (Sim to the gate port, the sandbox to Sim, and
 * Sim's control connections to the agent port). A closed relay still accepts TCP and says nothing,
 * as a service-mesh proxy does for a peer NetworkPolicy blocks.
 *
 * Needs `bun` on PATH and TCP 19984 free; reads neither PostgreSQL nor Redis.
 */
import { connect, createServer, type Server, type Socket } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { V1Pod } from '@kubernetes/client-node'
import {
  SANDBOX_NETWORK_GATE_PORT,
  SANDBOX_NETWORK_GATE_PORT_ENV,
} from '@sim/sandbox-agent-protocol'
import { startTestAgent, type TestAgent } from '@sim/sandbox-agent-protocol/testing'
import { envMock, setEnv } from '@sim/testing/mocks/env.mock'
import { sleep } from '@sim/utils/helpers'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { env } from '@/lib/core/config/env'
import type { SandboxCluster } from '@/lib/execution/remote-sandbox/kubernetes/cluster'

const { network } = vi.hoisted(() => ({
  network: {
    ingress: false,
    egress: false,
    control: true,
    cluster: null as SandboxCluster | null,
    agentUrl: '',
    agentPort: 0,
    gatePort: 0,
    egressPort: 0,
  },
}))

vi.mock('@/lib/core/config/env', () => envMock)
vi.mock('@/lib/execution/remote-sandbox/kubernetes/cluster', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/execution/remote-sandbox/kubernetes/cluster')>()),
  loadDefaultKubeConfig: async () => ({}),
  openSandboxCluster: async () => network.cluster,
}))
vi.mock('@/lib/execution/remote-sandbox/kubernetes/pod', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/execution/remote-sandbox/kubernetes/pod')>()),
  agentBaseUrl: (pod: V1Pod) => (pod.status?.podIP ? network.agentUrl : null),
  agentEndpoints: () => [
    { host: '127.0.0.1', agentPort: network.agentPort, gatePort: network.gatePort },
  ],
}))
vi.mock('@/lib/execution/remote-sandbox/kubernetes/gate-listener', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/execution/remote-sandbox/kubernetes/gate-listener')>()
  return {
    ...actual,
    awaitNonce: async () => ({ ...(await actual.awaitNonce()), port: network.egressPort }),
  }
})

import { KubernetesSandboxConfigError } from '@/lib/execution/remote-sandbox/kubernetes/errors'
import { createKubernetesSandboxProvider } from '@/lib/execution/remote-sandbox/kubernetes/provider'
import { podAgentCredentials } from '@/lib/execution/remote-sandbox/kubernetes/token'

const AGENT_ENTRY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../../../sandbox-agent/src/main.ts'
)
/** Ends a create that can never pass; the gate stops at the create deadline. */
const SHORT_LIFETIME_MS = 4_000

const relays: Server[] = []
let agentPort = 0
let agentGatePort = 0

/** A loopback port that relays to `target()` while `isOpen()`, and otherwise stays silent. */
async function relay(isOpen: () => boolean, target: () => number): Promise<number> {
  const server = createServer((socket: Socket) => {
    socket.on('error', () => socket.destroy())
    if (!isOpen()) return void socket.resume()
    const upstream = connect({ host: '127.0.0.1', port: target() })
    upstream.on('error', () => socket.destroy())
    socket.on('close', () => upstream.destroy())
    socket.pipe(upstream).pipe(socket)
  })
  relays.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('no relay port')
  return address.port
}

/** A free port for the agent's gate: both ends of a real gate listen on 19984, on two hosts. */
async function freePort(): Promise<number> {
  const server = createServer()
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  await new Promise((resolve) => server.close(resolve))
  if (!address || typeof address === 'string') throw new Error('no free port')
  return address.port
}

let agent: TestAgent | null = null
let pod: V1Pod | null = null
const deleted: string[] = []

const cluster: SandboxCluster = {
  namespace: 'sim-sandboxes',
  readRuntimeClassHandler: async () => 'runsc',
  async createPod(created) {
    agentGatePort = await freePort()
    const container = created.spec?.containers[0]
    const environment = Object.fromEntries(
      (container?.env ?? []).map(({ name, value }) => [name, value ?? ''])
    )
    if (environment[SANDBOX_NETWORK_GATE_PORT_ENV]) {
      environment[SANDBOX_NETWORK_GATE_PORT_ENV] = String(agentGatePort)
    }
    agent = await startTestAgent(AGENT_ENTRY, { env: environment })
    agentPort = agent.port
    network.agentUrl = agent.baseUrl
    pod = {
      ...created,
      metadata: { ...created.metadata, creationTimestamp: new Date() },
      status: {
        phase: 'Running',
        podIP: '127.0.0.1',
        startTime: new Date(),
        containerStatuses: [
          {
            name: container?.name ?? '',
            image: '',
            imageID: '',
            ready: true,
            restartCount: 0,
            state: { running: {} },
          },
        ],
      },
    }
    return pod
  },
  readPod: async () => pod,
  listPods: async () => (pod ? [pod] : []),
  listPodEvents: async () => [],
  watchPod: async () => 'ended',
  retirePod: async () => {},
  extendExpiresAt: async () => {},
  async deletePod(name) {
    deleted.push(name)
    pod = null
  },
}

/** Asks the agent to run a program, as another replica holding the pod's token could. */
async function tryToRun(): Promise<number> {
  const name = pod?.metadata?.name ?? ''
  const { token } = podAgentCredentials(env.INTERNAL_API_SECRET, name)
  const response = await fetch(`${network.agentUrl}/v1/processes`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}` },
    body: JSON.stringify({
      processKey: 'probe',
      argv: ['true'],
      envs: {},
      user: 'user',
      timeoutMs: 5_000,
      maxOutputBytes: 1024,
    }),
  })
  await response.body?.cancel()
  return response.status
}

beforeAll(async () => {
  network.cluster = cluster
  network.gatePort = await relay(
    () => network.ingress,
    () => agentGatePort
  )
  network.agentPort = await relay(
    () => network.control,
    () => agentPort
  )
  network.egressPort = await relay(
    () => network.egress,
    () => SANDBOX_NETWORK_GATE_PORT
  )
})

afterAll(() => {
  for (const server of relays) server.close()
})

beforeEach(() => {
  Object.assign(network, { ingress: false, egress: false, control: true })
  deleted.length = 0
  setEnv({ SANDBOX_K8S_RUNTIME_CLASS: 'gvisor', SANDBOX_K8S_NETWORK_GATE: 'enforce' })
})

afterEach(async () => {
  await agent?.stop()
  agent = null
  pod = null
})

async function refusal(): Promise<unknown> {
  return createKubernetesSandboxProvider()
    .create('code', { lifetimeMs: SHORT_LIFETIME_MS })
    .then(
      () => null,
      (error: unknown) => error
    )
}

describe('creating a sandbox behind the network gate', () => {
  it('refuses and deletes a pod Sim can still reach on the blocked port', async () => {
    network.ingress = true
    const error = await refusal()
    expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(error)).toContain('NetworkPolicy is not enforced')
    expect(deleted).toHaveLength(1)
  })

  it('refuses and deletes a pod that can reach Sim, naming the egress setting', async () => {
    network.egress = true
    const error = await refusal()
    expect(error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(error)).toContain('sandbox.kubernetes.egress.clusterCidrs')
    expect(deleted).toHaveLength(1)
  })

  it('does not take a silent network for an enforced policy', async () => {
    network.control = false
    expect(String(await refusal())).toContain('agent stopped answering')
    expect(deleted).toHaveLength(1)
  })

  it('waits out a policy that is enforced late, running nothing before then', async () => {
    Object.assign(network, { ingress: true, egress: true })
    const creating = createKubernetesSandboxProvider().create('code', { lifetimeMs: 60_000 })
    await vi.waitFor(() => expect(pod).not.toBeNull(), { timeout: 10_000 })
    await sleep(500)
    expect(await tryToRun()).toBe(409)
    Object.assign(network, { ingress: false, egress: false })
    await creating
    expect(await tryToRun()).toBe(200)
    expect(deleted).toEqual([])
  })

  it('accepts sandboxes that may reach Sim when only ingress is gated', async () => {
    network.egress = true
    setEnv({ SANDBOX_K8S_NETWORK_GATE: 'ingress' })
    await createKubernetesSandboxProvider().create('code', { lifetimeMs: 60_000 })
    expect(await tryToRun()).toBe(200)
  })

  it('requires an explicit setting outside the cluster, before creating a pod', async () => {
    setEnv({ SANDBOX_K8S_NETWORK_GATE: undefined })
    expect(String(await refusal())).toContain('Set SANDBOX_K8S_NETWORK_GATE')
    expect(pod).toBeNull()
  })
})

describe('finding a session pod another replica is still gating', () => {
  it('hands it back only once the policy is enforced', async () => {
    network.ingress = true
    const creating = createKubernetesSandboxProvider().create('code', {
      lifetimeMs: 60_000,
      sessionKey: 'chat-1',
    })
    await vi.waitFor(() => expect(pod).not.toBeNull(), { timeout: 10_000 })
    let found = false
    const finding = createKubernetesSandboxProvider()
      .findSessionSandbox?.('chat-1', {})
      .then((handle) => {
        found = true
        return handle
      })
    await sleep(1_000)
    expect(found).toBe(false)
    expect(await tryToRun()).toBe(409)
    network.ingress = false
    const [created, reused] = await Promise.all([creating, finding])
    expect(reused?.sandboxId).toBe(created.sandboxId)
    expect(await tryToRun()).toBe(200)
  })
})

describe('finding a session pod created under another gate mode', () => {
  it('does not reuse a pod whose agent started open', async () => {
    setEnv({ SANDBOX_K8S_NETWORK_GATE: 'off' })
    const session = { lifetimeMs: 60_000, sessionKey: 'chat-1' }
    await createKubernetesSandboxProvider().create('code', session)
    expect(
      await createKubernetesSandboxProvider().findSessionSandbox?.('chat-1', {})
    ).not.toBeNull()
    setEnv({ SANDBOX_K8S_NETWORK_GATE: 'enforce' })
    expect(await createKubernetesSandboxProvider().findSessionSandbox?.('chat-1', {})).toBeNull()
  })
})
