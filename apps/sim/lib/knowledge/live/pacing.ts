import { interruptibleSleep } from '@sim/utils/helpers'

/**
 * Admits requests in call order so that at most `perSecond` start in any rolling second, for a
 * provider that limits requests per second. A request still waiting for its slot rejects with the
 * reason of the `signal` it was admitted under once that signal aborts.
 */
export function createRequestPacer(perSecond: number): (signal?: AbortSignal) => Promise<void> {
  let starts: number[] = []
  let admissions: Promise<void> = Promise.resolve()
  const admit = async (signal?: AbortSignal) => {
    for (;;) {
      signal?.throwIfAborted()
      const now = Date.now()
      starts = starts.filter((start) => now - start < 1000)
      if (starts.length < perSecond) {
        starts.push(now)
        return
      }
      await interruptibleSleep(1000 - (now - (starts[0] ?? now)), signal)
    }
  }
  return (signal) => {
    // Admissions run one at a time, so only the next request in line waits for a slot.
    const admitted = admissions.then(() => admit(signal))
    admissions = admitted.catch(() => undefined)
    return admitted
  }
}
