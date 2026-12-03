import { afterEach, describe, expect, it, vi } from 'vitest'
import { Lifetime } from '@/lifetime'

afterEach(() => {
  vi.useRealTimers()
})

describe('Lifetime', () => {
  it('expires instead of renewing a deadline its lagging timer has not yet acted on', () => {
    vi.useFakeTimers()
    const onExpire = vi.fn()
    const lifetime = new Lifetime(Date.now() + 1_000, onExpire)
    // The clock passes the deadline without the timer firing, as under a busy event loop.
    vi.setSystemTime(Date.now() + 5_000)

    expect(lifetime.extend(60_000)).toBe(0)
    expect(onExpire).toHaveBeenCalledOnce()
    vi.runAllTimers()
    expect(onExpire).toHaveBeenCalledOnce()
  })
})
