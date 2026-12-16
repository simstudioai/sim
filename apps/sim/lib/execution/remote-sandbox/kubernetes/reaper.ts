import type { V1Pod } from '@kubernetes/client-node'
import { createLogger } from '@sim/logger'
import { mapSettledWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import type { SandboxCluster } from '@/lib/execution/remote-sandbox/kubernetes/cluster'
import {
  MANAGED_SELECTOR,
  podExpiresAtMs,
  podHardDeadlineMs,
} from '@/lib/execution/remote-sandbox/kubernetes/pod'
import type { ExpiredSandboxSweep } from '@/lib/execution/remote-sandbox/types'

const logger = createLogger('KubernetesSandboxReaper')

/**
 * How long past its recorded deadline a pod is left alone. The agent ends itself at its deadline,
 * so a pod still present this long after is orphaned (the app died mid-run, or its kill failed);
 * the margin also absorbs clock skew between app replicas.
 */
const SANDBOX_REAP_GRACE_MS = 5 * 60_000

const REAP_CONCURRENCY = 8

/**
 * Sim-managed pods the reaper deletes: those that have finished (`Succeeded` or `Failed`, which
 * `restartPolicy: Never` makes final) and those past `sim.ai/expires-at` plus the grace period.
 * A pod whose annotation is missing or malformed falls back to its hard deadline, so nothing Sim
 * labelled outlives the 24-hour cap by more than the grace period.
 */
function selectReapablePods(pods: readonly V1Pod[], nowMs: number): V1Pod[] {
  return pods.filter((pod) => {
    if (!pod.metadata?.name || pod.metadata.deletionTimestamp) return false
    const phase = pod.status?.phase
    if (phase === 'Succeeded' || phase === 'Failed') return true
    const deadlineMs = podExpiresAtMs(pod) ?? podHardDeadlineMs(pod)
    return deadlineMs !== null && nowMs > deadlineMs + SANDBOX_REAP_GRACE_MS
  })
}

/**
 * Deletes every reapable sandbox pod in the namespace. `deadline` bounds the listing and every
 * delete; a delete it cuts short is deferred to the next sweep.
 */
export async function reapSandboxPods(
  cluster: SandboxCluster,
  deadline: AbortSignal
): Promise<ExpiredSandboxSweep> {
  const pods = await cluster.listPods(MANAGED_SELECTOR, { signal: deadline })
  const names = selectReapablePods(pods, Date.now()).flatMap((pod) =>
    pod.metadata?.name ? [pod.metadata.name] : []
  )
  const result: ExpiredSandboxSweep = { deleted: 0, deferred: 0, failed: 0 }
  const outcomes = await mapSettledWithConcurrency(names, REAP_CONCURRENCY, async (name) => {
    if (deadline.aborted) return 'deferred' as const
    try {
      await cluster.deletePod(name, { signal: deadline })
    } catch (error) {
      if (deadline.aborted) return 'deferred' as const
      throw error
    }
    return 'deleted' as const
  })
  outcomes.forEach((outcome, index) => {
    if (outcome.status === 'fulfilled') {
      result[outcome.value]++
      return
    }
    result.failed++
    logger.warn('Failed to delete an expired sandbox pod; the next sweep retries', {
      pod: names[index],
      error: getErrorMessage(outcome.reason),
    })
  })
  return result
}
