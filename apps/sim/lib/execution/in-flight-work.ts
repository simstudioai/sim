import { createLogger } from '@sim/logger'

const logger = createLogger('InFlightWork')

/**
 * Work that must finish even when its run is stopped, keyed by the run's execution id: a custom
 * block's child run, or a hosted generation whose cost is still to be billed.
 *
 * A cancelled or timed-out engine returns without draining its in-flight node promises, so the run
 * finishes and the worker tears down while that work is still going. Register the promise BEFORE
 * the work starts and have it cover everything to its last write: registering only the final step
 * is useless on exactly the path this exists for, since at drain time the work has not reached it.
 */
const inFlightWork = new Map<string, Set<Promise<unknown>>>()

/** Longer than a hosted fal cost lookup (10s), the slowest work a stopped run has to finish. */
const DRAIN_TIMEOUT_MS = 15_000

/** Registers work against its run. The promise must settle when the work is fully done. */
export function trackInFlightWork(executionId: string | undefined, work: Promise<unknown>): void {
  if (!executionId) return

  let pending = inFlightWork.get(executionId)
  if (!pending) {
    pending = new Set()
    inFlightWork.set(executionId, pending)
  }
  pending.add(work)

  // Self-cleaning so a run that never drains cannot leak the entry. The
  // `catch` also marks the rejection handled — the drain uses `allSettled`.
  void work
    .catch(() => {})
    .finally(() => {
      pending.delete(work)
      if (pending.size === 0 && inFlightWork.get(executionId) === pending) {
        inFlightWork.delete(executionId)
      }
    })
}

/**
 * Awaits everything registered for this run, bounded.
 *
 * On the normal path the run already awaited its work, so this returns immediately. It only blocks
 * when work was abandoned, where the run's abort should end it quickly. The bound keeps work that
 * never settles from wedging the run.
 */
export async function waitForInFlightWork(executionId: string | undefined): Promise<void> {
  if (!executionId || !inFlightWork.has(executionId)) return

  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<'timeout'>((resolve) => {
    timer = setTimeout(() => resolve('timeout'), DRAIN_TIMEOUT_MS)
  })

  const drained = (async () => {
    // Re-read: nested work can still register while we await, in a fresh set.
    for (
      let pending = inFlightWork.get(executionId);
      pending?.size;
      pending = inFlightWork.get(executionId)
    ) {
      await Promise.allSettled([...pending])
    }
    return 'drained' as const
  })()

  try {
    if ((await Promise.race([drained, timedOut])) === 'timeout') {
      logger.warn('Abandoned work did not finish before the run ended', {
        executionId,
        outstanding: inFlightWork.get(executionId)?.size,
      })
      inFlightWork.delete(executionId)
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
}
