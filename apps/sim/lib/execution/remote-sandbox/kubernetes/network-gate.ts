/**
 * The network gate: a new sandbox runs nothing until its NetworkPolicy is seen to be enforced,
 * because some CNIs allow all of a new pod's traffic until its policy is programmed. The latch is
 * in the agent; this decides when to open it.
 *
 * Both ways are probed on a port the sandbox policy refuses: Sim dials the pod, and the pod dials
 * Sim. Only an exchanged nonce counts as getting through, since a service-mesh proxy accepts TCP
 * for a peer it cannot reach. Each probe runs beside a new connection to the agent's own port,
 * which the policy allows, so a network that is down is not mistaken for one that is enforced.
 *
 * @packageDocumentation
 */
import { randomBytes } from 'node:crypto'
import { isIPv6 } from 'node:net'
import { networkInterfaces } from 'node:os'
import type { V1Pod } from '@kubernetes/client-node'
import {
  exchangeOnce,
  networkGateProof,
  SANDBOX_AGENT_ROUTES,
  SANDBOX_NETWORK_GATE_PORT,
  SANDBOX_NETWORK_GATE_PROBE_TIMEOUT_MS,
} from '@sim/sandbox-agent-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep } from '@sim/utils/helpers'
import {
  type SandboxAgentClient,
  SandboxAgentRequestError,
} from '@/lib/execution/remote-sandbox/agent/client'
import {
  KubernetesSandboxCapacityError,
  KubernetesSandboxConfigError,
} from '@/lib/execution/remote-sandbox/kubernetes/errors'
import {
  type AwaitedNonce,
  awaitNonce,
} from '@/lib/execution/remote-sandbox/kubernetes/gate-listener'
import {
  type AgentEndpoint,
  agentEndpoints,
  podTokenDigest,
} from '@/lib/execution/remote-sandbox/kubernetes/pod'
import type { NetworkGateMode } from '@/lib/execution/remote-sandbox/kubernetes/settings'
import { AGENT_PATH_HINT } from '@/lib/execution/remote-sandbox/kubernetes/startup'

/** Longest a sandbox may wait for its policy; slow CNIs take a few seconds. */
const GATE_TIMEOUT_MS = 30_000
/** Samples that must all be blocked, started this far apart so they overlap. */
const SAMPLES = 3
const SAMPLE_INTERVAL_MS = 100
/** Covers the agent's own probe, which a dropping firewall holds for its full timeout. */
const REQUEST_TIMEOUT_MS = SANDBOX_NETWORK_GATE_PROBE_TIMEOUT_MS + 1_500

/** Sandbox traffic the policy should refuse got through until the gate gave up. */
export class NetworkPolicyNotEnforcedError extends KubernetesSandboxConfigError {}

/** Why a batch of samples did not pass. */
class GateNotReady extends Error {
  constructor(
    readonly reason: 'ingress' | 'egress' | 'silent' | 'listener',
    options?: ErrorOptions
  ) {
    super(`Network gate not ready: ${reason}`, options)
  }
}

/**
 * The pod's addresses Sim can dial: its primary one, and a second family when this process has a
 * routable address in that family too.
 */
function sharedEndpoints(pod: V1Pod): AgentEndpoint[] {
  const [primary, ...others] = agentEndpoints(pod)
  if (!primary) throw new Error('Network gate needs the pod address')
  const own = Object.values(networkInterfaces())
    .flatMap((addresses) => addresses ?? [])
    .filter(({ internal, address }) => !internal && !/^(fe80:|169\.254\.)/i.test(address))
  return [
    primary,
    ...others.filter(({ host }) => own.some(({ address }) => isIPv6(address) === isIPv6(host))),
  ]
}

/** Reaches the agent's allowed port over a new connection, resolving to this end's address. */
async function reachAgent({ host, agentPort }: AgentEndpoint, signal: AbortSignal) {
  const { reply, localAddress } = await exchangeOnce(
    { host, port: agentPort },
    `GET ${SANDBOX_AGENT_ROUTES.healthz} HTTP/1.1\r\nHost: sandbox\r\nConnection: close\r\n\r\n`,
    { timeoutMs: SANDBOX_NETWORK_GATE_PROBE_TIMEOUT_MS, signal }
  )
  if (!reply.startsWith('HTTP/1.1 200') || !localAddress) throw new GateNotReady('silent')
  return localAddress
}

interface Batch {
  client: SandboxAgentClient
  endpoints: AgentEndpoint[]
  tokenDigest: string
  /** Absent when only ingress is gated. */
  awaited?: AwaitedNonce
}

async function takeSample(
  { client, endpoints, tokenDigest, awaited }: Batch,
  ownAddresses: string[],
  arrivedBefore: number,
  signal: AbortSignal
): Promise<void> {
  const nonce = randomBytes(16).toString('hex')
  const proof = networkGateProof(tokenDigest, nonce)
  const ingress = Promise.all(
    endpoints.map(async ({ host, gatePort }) => {
      const { reply } = await exchangeOnce({ host, port: gatePort }, `${nonce}\n`, {
        timeoutMs: SANDBOX_NETWORK_GATE_PROBE_TIMEOUT_MS,
        signal,
      })
      if (reply === proof) throw new GateNotReady('ingress')
    })
  )
  const egress = async () => {
    if (!awaited) return
    await client.networkGate(
      {
        dial: {
          nonce: awaited.nonce,
          targets: ownAddresses.map((host) => ({ host, port: awaited.port })),
        },
      },
      signal,
      REQUEST_TIMEOUT_MS
    )
    if (awaited.arrivals() === arrivedBefore) return
    // With both ways open the policy is off, which is the more useful thing to report.
    await ingress
    throw new GateNotReady('egress')
  }
  await Promise.all([
    ingress,
    egress(),
    ...endpoints.map((endpoint) => reachAgent(endpoint, signal)),
  ])
}

/** Resolves when every sample was blocked; rejects, ending the others, at the first that was not. */
async function runBatch(batch: Batch, deadline: AbortSignal): Promise<void> {
  const arrivedBefore = batch.awaited?.arrivals() ?? 0
  const stop = new AbortController()
  const signal = AbortSignal.any([deadline, stop.signal])
  try {
    const ownAddresses = await Promise.all(
      batch.endpoints.map((endpoint) => reachAgent(endpoint, signal))
    )
    await Promise.all(
      Array.from({ length: SAMPLES }, async (_, index) => {
        await interruptibleSleep(index * SAMPLE_INTERVAL_MS, signal)
        signal.throwIfAborted()
        await takeSample(batch, ownAddresses, arrivedBefore, signal)
      })
    )
    signal.throwIfAborted()
    if (batch.awaited && batch.awaited.arrivals() !== arrivedBefore) {
      throw new GateNotReady('egress')
    }
  } finally {
    stop.abort()
  }
}

function gateError(name: string, failure: GateNotReady | undefined): Error {
  const port = `TCP ${SANDBOX_NETWORK_GATE_PORT}`
  switch (failure?.reason) {
    case 'ingress':
      return new NetworkPolicyNotEnforcedError(
        `Sandbox pod ${name} was refused: its NetworkPolicy is not enforced (Sim could still reach it on ${port}, which the policy blocks). Turn on NetworkPolicy enforcement in your CNI, and do not run Sim's pod with hostNetwork. To accept unenforced policy, set sandbox.kubernetes.networkGate=off (SANDBOX_K8S_NETWORK_GATE).`
      )
    case 'egress':
      return new NetworkPolicyNotEnforcedError(
        `Sandbox pod ${name} was refused: its egress rules let it reach Sim's pod on ${port}. Add your cluster's pod CIDRs to sandbox.kubernetes.egress.clusterCidrs and remove rules that allow them. If sandboxes are meant to reach the pod network, set sandbox.kubernetes.networkGate=ingress (SANDBOX_K8S_NETWORK_GATE).`
      )
    case 'listener':
      return new KubernetesSandboxConfigError(
        `Sim could not listen on ${port} to check that sandbox NetworkPolicy is enforced: ${getErrorMessage(failure.cause)}. Free the port in Sim's pod, or restart the pod.`,
        { cause: failure }
      )
    case undefined:
      return new KubernetesSandboxCapacityError(
        `Sandbox pod ${name} ran out of time to start before Sim could check that its NetworkPolicy is enforced.`
      )
    default:
      return new KubernetesSandboxCapacityError(
        `Sandbox pod ${name}'s agent stopped answering while Sim checked that its NetworkPolicy is enforced. ${AGENT_PATH_HINT}`,
        { cause: failure }
      )
  }
}

/** An agent without the gate route is older than this release and would ignore the latch. */
function isMissingGate(error: unknown): boolean {
  return error instanceof SandboxAgentRequestError && error.code === 'not_found'
}

/**
 * Opens a latched pod's gate once its policy is seen to be enforced, or at once when `mode` is
 * `off`. Resolves early if another replica opens it first. One sample that gets through, or one
 * the agent does not answer, only restarts the batch; the gate fails after
 * {@link GATE_TIMEOUT_MS}, or when `signal` aborts if that is sooner.
 */
export async function openNetworkGate(
  pod: V1Pod,
  client: SandboxAgentClient,
  mode: NetworkGateMode,
  signal: AbortSignal
): Promise<void> {
  const name = pod.metadata?.name ?? 'sandbox pod'
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(GATE_TIMEOUT_MS)])
  const tokenDigest = podTokenDigest(pod)
  if (!tokenDigest) throw new Error('Network gate needs the pod token digest')
  const batch: Batch = { client, endpoints: sharedEndpoints(pod), tokenDigest }
  let failure: GateNotReady | undefined
  try {
    while (!deadline.aborted) {
      try {
        if (await client.networkGate({}, deadline, REQUEST_TIMEOUT_MS)) return
        if (mode !== 'off') {
          if (mode === 'enforce' && !batch.awaited) {
            batch.awaited = await awaitNonce().catch((cause: unknown) => {
              throw new GateNotReady('listener', { cause })
            })
          }
          await runBatch(batch, deadline)
        }
        if (await client.networkGate({ open: true }, deadline, REQUEST_TIMEOUT_MS)) return
      } catch (error) {
        if (isMissingGate(error)) {
          throw new KubernetesSandboxConfigError(
            'The sandbox agent image is older than this Sim release and cannot check that NetworkPolicy is enforced. Set SANDBOX_K8S_AGENT_IMAGE to the agent image of this release (or unset it to use the default).',
            { cause: error }
          )
        }
        if (deadline.aborted) break
        failure =
          error instanceof GateNotReady ? error : new GateNotReady('silent', { cause: error })
      }
      await interruptibleSleep(SAMPLE_INTERVAL_MS, deadline)
    }
    throw gateError(name, failure)
  } finally {
    batch.awaited?.release()
  }
}
