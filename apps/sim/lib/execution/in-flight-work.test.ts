import { describe, expect, it, vi } from 'vitest'
import { trackInFlightWork, waitForInFlightWork } from '@/lib/execution/in-flight-work'

describe('in-flight work tracking', () => {
  it('waits for a child the engine abandoned mid-execution', async () => {
    // The scenario this exists for: the parent cancelled, so at drain time the
    // child has NOT finished. Registration must already have happened.
    let settle: () => void = () => {}
    let finished = false
    const childRun = new Promise<void>((resolve) => {
      settle = resolve
    }).then(() => {
      finished = true
    })

    trackInFlightWork('invoker-1', childRun)

    const drained = waitForInFlightWork('invoker-1')
    expect(finished).toBe(false)
    settle()
    await drained

    expect(finished).toBe(true)
  })

  it('gives up on a hung child rather than wedging the invoking run', async () => {
    vi.useFakeTimers()
    try {
      // Never settles — an unbounded drain would hang the parent forever.
      trackInFlightWork('invoker-hung', new Promise<void>(() => {}))

      const drained = waitForInFlightWork('invoker-hung')
      await vi.advanceTimersByTimeAsync(15_000)

      await expect(drained).resolves.toBeUndefined()
    } finally {
      vi.useRealTimers()
    }
  })

  it('releases its entry so a run that never drains cannot leak', async () => {
    const childRun = Promise.resolve()
    trackInFlightWork('invoker-3', childRun)
    await childRun
    await Promise.resolve()

    await expect(waitForInFlightWork('invoker-3')).resolves.toBeUndefined()
  })
})
