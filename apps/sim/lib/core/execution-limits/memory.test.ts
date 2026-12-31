import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  isExecutionMemoryHigh,
  isMemoryLimitAbortReason,
  runWithExecutionMemoryGuard,
} from '@/lib/core/execution-limits/memory'

const GIB = 1024 ** 3

/** A sample with a roomy heap, so only RSS decides. */
const rss = (rssBytes: number) => () => ({
  rssBytes,
  heapUsedBytes: 0,
  heapLimitBytes: 4 * GIB,
})

describe('runWithExecutionMemoryGuard', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('leaves a run under the limit alone and passes a parent cancellation through as its own', async () => {
    const parent = new AbortController()
    const cancellation = new DOMException('user', 'AbortError')

    const reason = await runWithExecutionMemoryGuard(
      4 * GIB,
      parent.signal,
      async (signal) => {
        vi.advanceTimersByTime(60_000)
        expect(signal.aborted).toBe(false)
        parent.abort(cancellation)
        return signal.reason
      },
      rss(3 * GIB)
    )

    expect(reason).toBe(cancellation)
    expect(isMemoryLimitAbortReason(reason)).toBe(false)
  })

  it('stops a run whose memory passes the limit with a memory-limit reason', async () => {
    const reason = await runWithExecutionMemoryGuard(
      4 * GIB,
      new AbortController().signal,
      async (signal) => {
        vi.advanceTimersByTime(5_000)
        return signal.reason
      },
      rss(3.7 * GIB)
    )

    expect(isMemoryLimitAbortReason(reason)).toBe(true)
  })

  it('reports high memory only while a guarded run is active', async () => {
    expect(isExecutionMemoryHigh()).toBe(false)
    const highDuringRun = await runWithExecutionMemoryGuard(
      2 * GIB,
      undefined,
      async () => isExecutionMemoryHigh(),
      rss(2 * GIB)
    )

    expect(highDuringRun).toBe(true)
    expect(isExecutionMemoryHigh()).toBe(false)
  })

  it('judges a run by RSS alone where the runtime enforces no heap limit', async () => {
    const aborted = await runWithExecutionMemoryGuard(
      4 * GIB,
      undefined,
      async (signal) => {
        vi.advanceTimersByTime(5_000)
        return signal.aborted
      },
      () => ({ rssBytes: 3 * GIB, heapUsedBytes: 3 * GIB, heapLimitBytes: null })
    )

    expect(aborted).toBe(false)
  })

  it('stops a run whose V8 heap nears its own limit while RSS is still under the machine limit', async () => {
    const reason = await runWithExecutionMemoryGuard(
      4 * GIB,
      undefined,
      async (signal) => {
        vi.advanceTimersByTime(5_000)
        return signal.reason
      },
      () => ({ rssBytes: 3.3 * GIB, heapUsedBytes: 3.1 * GIB, heapLimitBytes: 3.2 * GIB })
    )

    expect(isMemoryLimitAbortReason(reason)).toBe(true)
  })
})
