import { interruptibleSleep } from '@sim/utils/helpers'
import { waitWithAbort } from '@/lib/core/utils/concurrency'

/**
 * Admits requests in call order so that at most `perSecond` start in any rolling second, for a
 * provider that limits requests per second. A request rejects with its `signal`'s reason as soon
 * as that signal aborts, even while requests ahead of it are still waiting, and gives up its place
 * in line.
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
  return async (signal) => {
    // Admissions run one at a time, so only the next request in line waits for a slot.
    const ahead = admissions
    let done = () => {}
    const turn = new Promise<void>((resolve) => {
      done = resolve
    })
    admissions = ahead.then(() => turn)
    try {
      await waitWithAbort(ahead, signal)
      await admit(signal)
    } finally {
      done()
    }
  }
}
