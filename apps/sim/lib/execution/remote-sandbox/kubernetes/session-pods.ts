/**
 * Which of a session's pods a lookup reconnects to, and which it retires as too close to their
 * 24-hour cap.
 *
 * @packageDocumentation
 */
import type { V1Pod } from '@kubernetes/client-node'
import { compareStrings } from '@sim/utils/string'
import {
  agentBaseUrl,
  isNetworkGated,
  isRetiredPod,
  podExpiresAtMs,
  podHardDeadlineMs,
  podTokenDigest,
} from '@/lib/execution/remote-sandbox/kubernetes/pod'
import type { KubernetesSandboxSettings } from '@/lib/execution/remote-sandbox/kubernetes/settings'
import { podAgentCredentials } from '@/lib/execution/remote-sandbox/kubernetes/token'

/**
 * Least time a session pod must have left before its 24-hour cap to be reused: the session's idle
 * lease (`SESSION_SANDBOX_IDLE_MS`). A longer lease is served by the same pod until the cap ends
 * the run, as on E2B, rather than by a new pod that would lose the workbench's files.
 */
const SESSION_REUSE_FLOOR_MS = 5 * 60_000

/** The live, unexpired session pods a lookup may consider, before the lease is applied. */
interface SessionCandidates {
  /** Oldest pod with enough time left before its cap, if any. */
  pod: V1Pod | null
  /** Live pods too close to their hard deadline to be reused; the lookup retires them. */
  exhausted: V1Pod[]
}

/**
 * Sorts a session's pods into the one to reconnect to and the ones near their 24-hour cap. A pod
 * qualifies when it is running, reachable, not retired, before its `sim.ai/expires-at`, started
 * with the token this deployment derives for it (a pod from before a secret rotation can never
 * authenticate), started behind the network gate (unless it is off), and running under the
 * configured RuntimeClass (unless the operator accepted a shared kernel), so a pod from an older, weaker configuration is never reused.
 *
 * A qualifying pod is reused while its cap leaves at least the lease, or
 * {@link SESSION_REUSE_FLOOR_MS} when the lease is longer: the cap, not a new pod, ends a run that
 * outlasts it. Of those, the oldest wins, so concurrent creates that raced converge on one.
 */
export function selectSessionPods(
  pods: readonly V1Pod[],
  options: {
    nowMs: number
    leaseMs: number
    settings: KubernetesSandboxSettings
  }
): SessionCandidates {
  const live = pods.filter((pod) => {
    const name = pod.metadata?.name
    if (!name || pod.metadata?.deletionTimestamp || pod.status?.phase !== 'Running') return false
    if (isRetiredPod(pod)) return false
    if (!agentBaseUrl(pod)) return false
    const expiresAtMs = podExpiresAtMs(pod)
    if (expiresAtMs === null || expiresAtMs <= options.nowMs) return false
    if (
      !options.settings.allowUnisolated &&
      pod.spec?.runtimeClassName !== options.settings.runtimeClassName
    ) {
      return false
    }
    if (options.settings.networkGate !== 'off' && !isNetworkGated(pod)) return false
    return podTokenDigest(pod) === podAgentCredentials(options.settings.tokenSecret, name).digest
  })
  const neededMs = Math.min(options.leaseMs, SESSION_REUSE_FLOOR_MS)
  const servesLease = (pod: V1Pod) => {
    const hardDeadlineMs = podHardDeadlineMs(pod)
    return hardDeadlineMs !== null && hardDeadlineMs >= options.nowMs + neededMs
  }
  const usable = live.filter(servesLease)
  usable.sort(
    (a, b) =>
      new Date(a.metadata?.creationTimestamp ?? 0).getTime() -
        new Date(b.metadata?.creationTimestamp ?? 0).getTime() ||
      compareStrings(a.metadata?.name ?? '', b.metadata?.name ?? '')
  )
  return { pod: usable[0] ?? null, exhausted: live.filter((pod) => !servesLease(pod)) }
}
