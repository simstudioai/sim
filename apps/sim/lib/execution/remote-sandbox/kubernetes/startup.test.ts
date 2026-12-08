/**
 * @vitest-environment node
 */
import type { V1Pod } from '@kubernetes/client-node'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SandboxCluster } from '@/lib/execution/remote-sandbox/kubernetes/cluster'
import {
  KubernetesSandboxCapacityError,
  KubernetesSandboxConfigError,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'
import type { KubernetesSandboxSettings } from '@/lib/execution/remote-sandbox/kubernetes/settings'

const { checkHealth } = vi.hoisted(() => ({ checkHealth: vi.fn() }))

vi.mock('@/lib/execution/remote-sandbox/agent/client', () => ({
  SandboxAgentClient: class {
    checkHealth = checkHealth
  },
}))

import { waitUntilReady } from '@/lib/execution/remote-sandbox/kubernetes/startup'

const CREATE_DEADLINE_MS = 180_000

const SETTINGS: KubernetesSandboxSettings = {
  namespace: 'sim-sandboxes',
  runtimeClassName: 'gvisor',
  allowUnisolated: false,
  networkGate: 'enforce',
  trustedRuntimeHandlers: [],
  images: { agent: 'registry/agent:1', function: 'registry/function:1', pi: 'registry/pi:1' },
  resources: { cpu: '1', memory: '2Gi', ephemeralStorage: '4Gi' },
  tokenSecret: 'internal-secret-internal-secret-0123456789',
}

function runningPod(name: string): V1Pod {
  return {
    metadata: { name, resourceVersion: '1' },
    spec: { nodeName: 'node-a', containers: [] },
    status: {
      phase: 'Running',
      podIP: '10.0.0.7',
      containerStatuses: [
        {
          name: 'sandbox',
          image: 'registry/function:1',
          imageID: '',
          ready: true,
          restartCount: 0,
          state: { running: { startedAt: new Date() } },
        },
      ],
    },
  }
}

function pendingPod(name: string): V1Pod {
  return {
    metadata: { name, resourceVersion: '1' },
    spec: { containers: [] },
    status: {
      phase: 'Pending',
      conditions: [
        {
          type: 'PodScheduled',
          status: 'False',
          message: '0/3 nodes are available: 3 Insufficient cpu.',
        },
      ],
    },
  }
}

/** A running pod whose sandbox container has crashed and restarted since it first ran. */
function crashLoopingPod(name: string): V1Pod {
  const pod = runningPod(name)
  pod.status = {
    ...pod.status,
    containerStatuses: [
      {
        name: 'sandbox',
        image: 'registry/function:1',
        imageID: '',
        ready: false,
        restartCount: 3,
        state: { waiting: { reason: 'CrashLoopBackOff' } },
        lastState: { terminated: { reason: 'Error', exitCode: 127 } },
      },
    ],
  }
  return pod
}

/**
 * A cluster whose pod never changes: every watch ends quietly and every read answers with `read`
 * (the created pod unless given).
 */
function staticCluster(
  pod: V1Pod,
  read: () => Promise<V1Pod | null> = async () => pod
): SandboxCluster {
  return {
    namespace: SETTINGS.namespace,
    readRuntimeClassHandler: async () => 'runsc',
    createPod: async () => pod,
    readPod: read,
    listPods: async () => [],
    listPodEvents: async () => [],
    watchPod: (_name, _version, _onUpdate, signal) =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => resolve('ended'), 30_000)
        signal.addEventListener('abort', () => {
          clearTimeout(timer)
          reject(signal.reason)
        })
      }),
    retirePod: async () => {},
    extendExpiresAt: async () => {},
    deletePod: async () => {},
  }
}

/** Starts `waitUntilReady` under a create deadline and records how it settled. */
function start(pod: V1Pod, read: () => Promise<V1Pod | null> = async () => pod) {
  const deadline = new AbortController()
  setTimeout(() => deadline.abort(), CREATE_DEADLINE_MS)
  const name = pod.metadata?.name ?? ''
  const outcome: { error?: unknown; settled: boolean } = { settled: false }
  waitUntilReady(
    staticCluster(pod, read),
    { pod, name, token: 'token' },
    'code',
    SETTINGS,
    deadline.signal,
    performance.now()
  ).then(
    () => {
      outcome.settled = true
    },
    (error: unknown) => {
      outcome.error = error
      outcome.settled = true
    }
  )
  return outcome
}

beforeEach(() => {
  vi.useFakeTimers()
  checkHealth.mockReset()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('waitUntilReady for a pod that runs but whose agent never answers', () => {
  it('fails as a non-retryable configuration error within a minute, naming the agent port', async () => {
    checkHealth.mockResolvedValue(null)
    const outcome = start(runningPod('sim-sbx-silent'))

    await vi.advanceTimersByTimeAsync(61_000)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(outcome.error)).toContain('49983')
  })
})

describe('waitUntilReady for a pod whose sandbox container crashes before its agent answers', () => {
  it('reports the crash and its exit, not the network path', async () => {
    checkHealth.mockResolvedValue(null)
    const outcome = start(runningPod('sim-sbx-crashing'), async () =>
      crashLoopingPod('sim-sbx-crashing')
    )

    await vi.advanceTimersByTimeAsync(61_000)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(outcome.error)).toContain('Error, exit code 127')
    expect(String(outcome.error)).not.toContain('NetworkPolicy')
  })
})

describe('waitUntilReady when the re-read after a silent agent does not show the container', () => {
  it('keeps a Kubernetes read failure in the error rather than blaming the network', async () => {
    checkHealth.mockResolvedValue(null)
    const outcome = start(runningPod('sim-sbx-unreadable'), async () => {
      throw new Error('Kubernetes readPod failed: etcdserver: request timed out')
    })

    await vi.advanceTimersByTimeAsync(61_000)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toBeInstanceOf(KubernetesSandboxConfigError)
    expect(String(outcome.error)).toContain('etcdserver: request timed out')
    expect(String(outcome.error)).not.toContain('NetworkPolicy')
  })

  it('reports a pod deleted while its agent was starting', async () => {
    checkHealth.mockResolvedValue(null)
    const outcome = start(runningPod('sim-sbx-gone'), async () => null)

    await vi.advanceTimersByTimeAsync(61_000)

    expect(outcome.settled).toBe(true)
    expect(String(outcome.error)).toContain('was deleted while its agent was starting')
    expect(String(outcome.error)).not.toContain('NetworkPolicy')
  })
})

describe('waitUntilReady for a pod no node can schedule', () => {
  it('fails as capacity at the create deadline', async () => {
    const outcome = start(pendingPod('sim-sbx-unscheduled'))

    await vi.advanceTimersByTimeAsync(CREATE_DEADLINE_MS + 1_000)

    expect(outcome.settled).toBe(true)
    expect(outcome.error).toBeInstanceOf(KubernetesSandboxCapacityError)
  })
})
