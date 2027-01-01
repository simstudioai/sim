import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRequestPacer } from '@/lib/knowledge/live/pacing'

/** Failure mode: a stopped search's request waits behind another search's queue on a shared pace. */
describe('createRequestPacer', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] }))
  afterEach(() => vi.useRealTimers())

  it('rejects a stopped request at once, while requests ahead of it still wait their turn', async () => {
    const pace = createRequestPacer(1)
    await pace()
    const ahead = pace()
    const stop = new AbortController()
    const stopped = pace(stop.signal)
    const behind = pace()
    let settled: unknown
    stopped.then(
      () => {
        settled = 'admitted'
      },
      (error) => {
        settled = error
      }
    )
    stop.abort('user_stop:test')
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toBe('user_stop:test')
    await vi.advanceTimersByTimeAsync(1000)
    await ahead
    await vi.advanceTimersByTimeAsync(1000)
    await behind
  })
})
