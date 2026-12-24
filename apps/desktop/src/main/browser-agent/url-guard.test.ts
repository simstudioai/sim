import { flushMacrotask } from '@sim/testing/helpers/async'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// url-guard pulls in @/main/navigation, which imports electron.
vi.mock('electron', () => import('@/test/electron-mock'))

const { mockLookup } = vi.hoisted(() => ({ mockLookup: vi.fn() }))

// The real resolveHostAddresses runs; only the resolver under it is mocked, so
// its deadline and all-addresses behaviour stay covered here.
vi.mock('node:dns/promises', () => ({
  default: { lookup: mockLookup },
}))

import {
  checkAgentUrl,
  clearHostVerdictCache,
  isBlockedSubresourceUrl,
  type PageRequest,
} from '@/main/browser-agent/url-guard'

/**
 * Lookups a test leaves hanging. A hung lookup keeps its DNS slot until it
 * answers, as getaddrinfo keeps its thread, so each is answered after its test.
 */
const unanswered: Array<() => void> = []
function hangingLookup(): Promise<unknown> {
  return new Promise((resolve) => {
    unanswered.push(() => resolve([{ address: '93.184.216.34', family: 4 }]))
  })
}

afterEach(async () => {
  vi.useRealTimers()
  for (const answer of unanswered.splice(0)) answer()
  await flushMacrotask()
  mockLookup.mockReset()
})

/** Runs everything already due, under the fake timers each lane test installs. */
const settle = () => vi.advanceTimersByTimeAsync(0)

/** A request from a public page unless `from` names another, or `null` for no page at all. */
const blocked = (
  url: string,
  {
    from = 'https://evil.example/',
    ...request
  }: Partial<PageRequest> & { from?: string | null } = {}
) =>
  isBlockedSubresourceUrl(url, {
    resourceType: 'xhr',
    documentUrl: () => from ?? undefined,
    ...request,
  })

describe('checkAgentUrl', () => {
  beforeEach(() => {
    clearHostVerdictCache()
    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
  })

  it('rejects non-http(s) schemes without resolving', async () => {
    const result = await checkAgentUrl('file:///etc/passwd')
    expect(result.ok).toBe(false)
    expect(mockLookup).not.toHaveBeenCalled()
  })

  it('blocks private IP literals without resolving', async () => {
    expect((await checkAgentUrl('http://169.254.169.254/latest/meta-data')).ok).toBe(false)
    expect((await checkAgentUrl('http://10.0.0.5/')).ok).toBe(false)
    expect((await checkAgentUrl('http://192.168.1.1/')).ok).toBe(false)
    expect((await checkAgentUrl('http://[fd00::1]/')).ok).toBe(false)
    expect(mockLookup).not.toHaveBeenCalled()
  })

  it('allows loopback, so a local dev server can be opened', async () => {
    // The panel exists to browse from this machine, and the agent already has
    // an unrestricted shell on it. The LAN and the metadata endpoint above are
    // a different matter and stay blocked.
    expect((await checkAgentUrl('http://127.0.0.1:3000/')).ok).toBe(true)
    expect((await checkAgentUrl('http://[::1]:3000/')).ok).toBe(true)
    expect(mockLookup).not.toHaveBeenCalled()
  })

  it('opens a *.localhost dev server the system resolver does not know', async () => {
    // Chromium answers *.localhost with loopback itself; macOS getaddrinfo has no such name.
    mockLookup.mockRejectedValue(Object.assign(new Error('not found'), { code: 'ENOTFOUND' }))
    expect((await checkAgentUrl('http://app.localhost:5173/')).ok).toBe(true)
    await expect(
      blocked('http://api.app.localhost:5173/x', { from: 'http://app.localhost:5173/' })
    ).resolves.toBe(false)
  })

  it('still blocks a host that resolves to the LAN alongside loopback', async () => {
    mockLookup.mockResolvedValue([
      { address: '127.0.0.1', family: 4 },
      { address: '192.168.0.9', family: 4 },
    ])
    expect((await checkAgentUrl('http://sneaky.test/')).ok).toBe(false)
  })

  it('blocks hostnames that resolve to a private address (DNS rebinding)', async () => {
    mockLookup.mockResolvedValue([{ address: '10.1.2.3', family: 4 }])
    expect((await checkAgentUrl('https://rebind.evil.test/')).ok).toBe(false)
  })

  it('fails closed when DNS resolution fails', async () => {
    mockLookup.mockRejectedValue(new Error('ENOTFOUND'))
    expect((await checkAgentUrl('https://nope.invalid/')).ok).toBe(false)
  })

  it('fails closed when the DNS lookup exceeds the deadline', async () => {
    vi.useFakeTimers()
    try {
      mockLookup.mockImplementation(hangingLookup)
      const pending = checkAgentUrl('https://slow.test/')
      await vi.advanceTimersByTimeAsync(5_000)
      expect((await pending).ok).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })
})

describe('isBlockedSubresourceUrl', () => {
  beforeEach(() => {
    clearHostVerdictCache()
    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
  })

  it('blocks a public hostname whose A record points at a private address', async () => {
    mockLookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }])

    await expect(blocked('https://10-0-0-5.evil.example/probe.json')).resolves.toBe(true)
  })

  it('blocks a websocket to a privately-resolving host', async () => {
    mockLookup.mockResolvedValue([{ address: '172.16.4.4', family: 4 }])

    await expect(blocked('ws://internal.evil.example/socket')).resolves.toBe(true)
  })

  it('blocks IPv6-mapped and link-local literals without resolving', async () => {
    await expect(blocked('http://169.254.169.254/latest/meta-data')).resolves.toBe(true)
    await expect(blocked('http://[::ffff:10.0.0.5]/x')).resolves.toBe(true)
    expect(mockLookup).not.toHaveBeenCalled()
  })

  it('lets a page served from this machine reach it, so a local dev server works', async () => {
    const local = { from: 'http://localhost:3000/' }
    await expect(blocked('http://127.0.0.1:3000/x', local)).resolves.toBe(false)
    await expect(blocked('ws://localhost:3000/hmr', local)).resolves.toBe(false)
    await expect(
      blocked('http://api.app.localhost/x', { from: 'http://app.localhost/' })
    ).resolves.toBe(false)
    await expect(
      blocked('http://[::1]:8080/app.css', { from: 'http://[::1]:8080/' })
    ).resolves.toBe(false)
    expect(mockLookup).not.toHaveBeenCalled()
  })

  it('keeps a public page off the services on this machine', async () => {
    await expect(blocked('http://127.0.0.1:3000/x')).resolves.toBe(true)
    await expect(
      blocked('ws://localhost:9222/devtools', { resourceType: 'webSocket' })
    ).resolves.toBe(true)
    await expect(blocked('http://anything.localhost/x')).resolves.toBe(true)
    await expect(blocked('http://[::1]:8080/font.woff2', { resourceType: 'font' })).resolves.toBe(
      true
    )
    await expect(blocked('http://127.0.0.1:3000/x', { from: null })).resolves.toBe(true)
  })

  it('keeps a page that rebinds its own name to loopback off this machine', async () => {
    // The page loaded while evil.example was public; it now answers with 127.0.0.1.
    mockLookup.mockResolvedValue([{ address: '127.0.0.1', family: 4 }])
    await expect(blocked('http://evil.example:3000/x')).resolves.toBe(true)
    await expect(blocked('ws://evil.example:9222/', { resourceType: 'webSocket' })).resolves.toBe(
      true
    )
  })

  it('re-resolves once the verdict expires', async () => {
    await blocked('https://example.com/a.js')
    expect(mockLookup).toHaveBeenCalledTimes(1)

    const now = performance.now()
    vi.spyOn(performance, 'now').mockReturnValue(now + 30_001)
    mockLookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }])
    // lru-cache reads its clock at most once a millisecond, so the new time lands on a later read.
    await vi.waitFor(async () => expect(await blocked('https://example.com/a.js')).toBe(true), {
      interval: 1,
    })
    expect(mockLookup).toHaveBeenCalledTimes(2)
  })

  it('never lets a navigation through on a cached verdict the host has since rebound past', async () => {
    await expect(blocked('https://rebinds.example/a.js')).resolves.toBe(false)
    mockLookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }])
    await expect(checkAgentUrl('https://rebinds.example/')).resolves.toMatchObject({
      ok: false,
      refusal: 'private-network',
    })
  })

  it('caches a blocked verdict too, not only an allowed one', async () => {
    mockLookup.mockResolvedValue([{ address: '10.0.0.5', family: 4 }])

    await expect(blocked('https://internal.example/a.js')).resolves.toBe(true)
    await expect(blocked('https://internal.example/b.js')).resolves.toBe(true)

    expect(mockLookup).toHaveBeenCalledTimes(1)
  })

  it('shares one lookup across concurrent requests to the same host', async () => {
    // Sequential calls would pass on the result cache alone; a page issues these
    // in parallel, and one getaddrinfo per request saturates the libuv pool.
    await Promise.all([
      blocked('https://example.com/a.js'),
      blocked('https://example.com/b.js'),
      blocked('https://example.com/c.js'),
      blocked('wss://example.com/socket'),
    ])

    expect(mockLookup).toHaveBeenCalledTimes(1)
  })

  it('bounds DNS concurrency below the threadpool, keeping one slot for navigations', async () => {
    vi.useFakeTimers()
    let active = 0
    let peak = 0
    const releases: Array<() => void> = []
    mockLookup.mockImplementation(
      () =>
        new Promise((resolve) => {
          active++
          peak = Math.max(peak, active)
          releases.push(() => {
            active--
            resolve([{ address: '93.184.216.34', family: 4 }])
          })
        })
    )

    const verdicts = Array.from({ length: 9 }, (_, index) =>
      blocked(`https://parallel-${index}.example/app.js`, { requester: index % 3 })
    )
    // Below libuv's four threadpool slots, which `fs` shares, less the one kept for navigations.
    for (const calls of [2, 4, 6, 8, 9]) {
      await settle()
      expect(mockLookup).toHaveBeenCalledTimes(calls)
      // A lookup the cap let through would already have started by the next turn.
      await settle()
      expect(mockLookup).toHaveBeenCalledTimes(calls)
      releases.splice(0).forEach((release) => release())
    }
    await Promise.all(verdicts)
    expect(peak).toBe(2)

    // One page alone gets one at a time, so another tab always has the other.
    const single = Array.from({ length: 2 }, (_, index) =>
      blocked(`https://single-${index}.example/app.js`, { requester: 7 })
    )
    await settle()
    expect(mockLookup).toHaveBeenCalledTimes(10)
    await settle()
    expect(mockLookup).toHaveBeenCalledTimes(10)
    releases.splice(0).forEach((release) => release())
    await settle()
    expect(mockLookup).toHaveBeenCalledTimes(11)
    releases.splice(0).forEach((release) => release())
    await Promise.all(single)
  })

  it('holds a slot until a hung lookup really ends, not just until its deadline', async () => {
    vi.useFakeTimers()
    try {
      mockLookup.mockImplementation(hangingLookup)
      const hung = unanswered
      const verdicts = [1, 2].map((requester) =>
        blocked(`https://slow-${requester}.example/app.js`, { requester })
      )
      await vi.advanceTimersByTimeAsync(5_000)
      await expect(Promise.all(verdicts)).resolves.toEqual([true, true])

      // getaddrinfo still holds its thread, so the next lookup waits for one to come back.
      const next = blocked('https://next.example/app.js', { requester: 4 })
      await vi.advanceTimersByTimeAsync(100)
      expect(mockLookup).toHaveBeenCalledTimes(2)
      hung.shift()?.()
      await vi.advanceTimersByTimeAsync(0)
      expect(mockLookup).toHaveBeenCalledTimes(3)
      hung.pop()?.()
      await expect(next).resolves.toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps navigations moving while a page and its workers leave lookups hanging', async () => {
    vi.useFakeTimers()
    const pending = new Map<string, () => void>()
    mockLookup.mockImplementation(
      (host: string) =>
        new Promise((resolve) => {
          pending.set(host, () => resolve([{ address: '93.184.216.34', family: 4 }]))
        })
    )
    const flood = Array.from({ length: 30 }, (_, index) =>
      blocked(`https://flood-${index}.example/a.js`, { requester: 1 })
    )
    // A service worker's requests name no tab.
    const workers = Array.from({ length: 4 }, (_, index) =>
      blocked(`https://worker-${index}.example/a.js`)
    )
    // Both slots a subresource may take are held by lookups that will not come back.
    await settle()
    expect(mockLookup.mock.calls.length).toBeGreaterThanOrEqual(2)
    await settle()
    const navigation = checkAgentUrl('https://quiet.example/', 2)
    await settle()
    expect(pending.has('quiet.example')).toBe(true)
    pending.get('quiet.example')?.()
    await expect(navigation).resolves.toMatchObject({ ok: true })
    // Nor by another page's lookup for the same host, waiting for a subresource slot.
    const popular = blocked('https://popular.example/a.js', { requester: 5 })
    const toPopular = checkAgentUrl('https://popular.example/', 3)
    await settle()
    expect(pending.has('popular.example')).toBe(true)
    pending.get('popular.example')?.()
    pending.delete('popular.example')
    await expect(toPopular).resolves.toMatchObject({ ok: true })

    // The flooding tab itself can still leave, even waiting for a slot behind its full queue.
    const elsewhere = checkAgentUrl('https://elsewhere.example/', 4)
    await settle()
    expect(pending.has('elsewhere.example')).toBe(true)
    const leaving = checkAgentUrl('https://away.example/', 1)
    await settle()
    expect(pending.has('away.example')).toBe(false)
    pending.get('elsewhere.example')?.()
    await expect(elsewhere).resolves.toMatchObject({ ok: true })
    await settle()
    expect(pending.has('away.example')).toBe(true)
    pending.get('away.example')?.()
    await expect(leaving).resolves.toMatchObject({ ok: true })

    // The flood got its own share of the queue and no more; the rest fail closed.
    for (let round = 0; round < 40; round++) {
      for (const [host, release] of pending) {
        pending.delete(host)
        release()
      }
      await settle()
    }
    const verdicts = await Promise.all(flood)
    expect(verdicts.filter((verdict) => verdict).length).toBe(30 - 1 - 16)
    await expect(popular).resolves.toBe(false)
    await expect(Promise.all(workers)).resolves.toEqual([false, false, false, false])
  })

  it('leaves another tab a slot of each kind while a page navigates to a hanging host', async () => {
    vi.useFakeTimers()
    const pending = new Map<string, () => void>()
    mockLookup.mockImplementation(
      (host: string) =>
        new Promise((resolve) => {
          pending.set(host, () => resolve([{ address: '93.184.216.34', family: 4 }]))
        })
    )
    const hanging = [
      blocked('https://hang-a.example/a.js', { requester: 1 }),
      blocked('https://hang-b.example/b.js', { requester: 1 }),
    ]
    const leaving = checkAgentUrl('https://hang-nav.example/', 1)
    await settle()
    expect(pending.has('hang-nav.example')).toBe(true)

    const otherPage = blocked('https://other.example/app.js', { requester: 2 })
    await settle()
    expect(pending.has('other.example')).toBe(true)
    pending.get('other.example')?.()
    await expect(otherPage).resolves.toBe(false)
    const otherNavigation = checkAgentUrl('https://other-next.example/', 2)
    await settle()
    expect(pending.has('other-next.example')).toBe(true)
    pending.get('other-next.example')?.()
    await expect(otherNavigation).resolves.toMatchObject({ ok: true })

    for (let round = 0; round < 5; round++) {
      for (const [host, release] of pending) {
        pending.delete(host)
        release()
      }
      await settle()
    }
    await expect(Promise.all([...hanging, leaving])).resolves.toEqual([false, false, { ok: true }])
  })

  it('keeps one waiting navigation per tab, the newest, so a tab cannot fill the queue', async () => {
    vi.useFakeTimers()
    const pending = new Map<string, () => void>()
    mockLookup.mockImplementation(
      (host: string) =>
        new Promise((resolve) => {
          pending.set(host, () => resolve([{ address: '93.184.216.34', family: 4 }]))
        })
    )
    // Every slot is held, so each navigation below has to wait.
    const held = [
      blocked('https://held-a.example/a.js', { requester: 1 }),
      blocked('https://held-b.example/b.js', { requester: 2 }),
      checkAgentUrl('https://held-nav.example/', 3),
    ]
    await settle()
    expect(pending.size).toBe(3)

    const navigations = Array.from({ length: 70 }, (_, index) =>
      checkAgentUrl(`https://nav-${index}.example/`, 1)
    )
    // The older ones are replaced, not queued: another tab still gets a place in line.
    const otherTab = blocked('https://other.example/app.js', { requester: 4 })
    // Checks made before a tab exists share a lane across task browsers, so neither replaces the other.
    const pretab = [
      checkAgentUrl('https://pretab-a.example/'),
      checkAgentUrl('https://pretab-b.example/'),
    ]
    await expect(Promise.all(navigations.slice(0, 69))).resolves.toEqual(
      Array.from({ length: 69 }, () => expect.objectContaining({ ok: false }))
    )

    for (let round = 0; round < 5; round++) {
      for (const [host, release] of pending) {
        pending.delete(host)
        release()
      }
      await settle()
    }
    await expect(navigations[69]).resolves.toMatchObject({ ok: true })
    await expect(Promise.all(pretab)).resolves.toEqual([{ ok: true }, { ok: true }])
    await expect(otherTab).resolves.toBe(false)
    await expect(Promise.all(held)).resolves.toEqual([false, false, { ok: true }])
    expect(mockLookup).not.toHaveBeenCalledWith('nav-0.example', expect.anything())
  })

  it('fails closed when the host does not resolve, without caching that', async () => {
    mockLookup.mockRejectedValueOnce(new Error('ENOTFOUND'))
    await expect(blocked('https://flaky.example/a.js')).resolves.toBe(true)

    mockLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }])
    await expect(blocked('https://flaky.example/a.js')).resolves.toBe(false)
  })

  it('bounds the verdict cache', async () => {
    for (let i = 0; i < 300; i++) {
      await blocked(`https://host-${i}.example/a.js`)
    }
    mockLookup.mockClear()

    // The earliest hosts were evicted, so they resolve again; the newest do not.
    await blocked('https://host-0.example/a.js')
    await blocked('https://host-299.example/a.js')
    expect(mockLookup).toHaveBeenCalledTimes(1)
  })
})
