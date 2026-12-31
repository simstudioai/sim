/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

interface FakeMetric {
  id: string
  name: string
  value: number
  entries: Array<{ startTime: number }>
}
type Reporter = (metric: FakeMetric) => void

/** A metric measured from one entry recorded at `startTime` on the page's clock. */
function metric(name: string, value: number, startTime: number, id = `v6-${name}`): FakeMetric {
  return { id, name, value, entries: [{ startTime }] }
}

const vitals = vi.hoisted(() => ({ reporters: {} as Record<string, Reporter> }))

vi.mock('@sim/utils/random', () => ({ randomFloat: () => 0 }))
vi.mock('@/lib/core/security/redaction', () => ({ sanitizeEventData: (value: unknown) => value }))
/** The library observes with `buffered: true`, so a late observer is replayed the page's metrics. */
vi.mock('web-vitals', () => ({
  onLCP: (report: Reporter) => {
    vitals.reporters.LCP = report
    queueMicrotask(() => report(metric('LCP', 1234.4, 1234.4)))
  },
  onINP: (report: Reporter) => {
    vitals.reporters.INP = report
  },
  onCLS: (report: Reporter) => {
    vitals.reporters.CLS = report
  },
}))

type Browser = typeof import('@/lib/telemetry/browser')
type Preference = typeof import('@/lib/telemetry/browser-preference')
type RouterTransitions = typeof import('@/lib/telemetry/router-transitions')
type PageStartConsent = typeof import('@/lib/telemetry/page-start-consent')

/** Fresh modules per test: page-load metrics are observed once per page, like a real page. */
let startBrowserTelemetry: Browser['startBrowserTelemetry']
let setBrowserTelemetryPreference: Preference['setBrowserTelemetryPreference']
let recordRouterTransitionStart: RouterTransitions['recordRouterTransitionStart']
let recordPageStartConsent: PageStartConsent['recordPageStartConsent']

const fetchMock = vi.fn().mockResolvedValue({ ok: true })
let stop: (() => void) | undefined

function reportError() {
  window.dispatchEvent(new ErrorEvent('error', { message: 'Example failure' }))
}

function sentEvents(): Array<Record<string, unknown>> {
  return fetchMock.mock.calls.flatMap(([, init]) => JSON.parse(init.body).events)
}

/** Next writes the history entry when the new route commits. */
function commitRoute(path: string) {
  window.history.pushState({}, '', path)
  window.navigation.dispatchEvent(new Event('currententrychange'))
}

beforeEach(async () => {
  vi.resetModules()
  ;({ startBrowserTelemetry } = await import('@/lib/telemetry/browser'))
  ;({ setBrowserTelemetryPreference } = await import('@/lib/telemetry/browser-preference'))
  ;({ recordRouterTransitionStart } = await import('@/lib/telemetry/router-transitions'))
  ;({ recordPageStartConsent } = await import('@/lib/telemetry/page-start-consent'))
  vitals.reporters = {}
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'Date', 'performance', 'requestAnimationFrame'],
  })
  localStorage.clear()
  window.history.replaceState({}, '', '/')
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('navigation', new EventTarget())
})

afterEach(() => {
  Reflect.deleteProperty(document, 'visibilityState')
  stop?.()
  stop = undefined
  setBrowserTelemetryPreference(true)
  localStorage.clear()
  vi.useRealTimers()
})

describe('browser performance reporting', () => {
  it('reports the page LCP to a late collector when the page started with consent stored', async () => {
    localStorage.setItem('c15t', JSON.stringify({ consents: { measurement: true } }))
    window.history.replaceState({}, '', '/workspace/ws-7f3a/home')
    recordPageStartConsent()
    await vi.advanceTimersByTimeAsync(3000)
    stop = startBrowserTelemetry(true)
    await vi.advanceTimersByTimeAsync(0)
    vitals.reporters.INP(metric('INP', 312.6, 2000))
    window.dispatchEvent(new Event('pagehide'))

    expect(sentEvents()).toEqual([
      expect.objectContaining({
        action: 'web_vital',
        label: 'LCP',
        durationMs: 1234,
        route: '/workspace/[workspaceId]/home',
      }),
      expect.objectContaining({ action: 'web_vital', label: 'INP', durationMs: 313 }),
    ])
  })

  it('reports nothing recorded before consent was granted mid-page', async () => {
    recordPageStartConsent()
    await vi.advanceTimersByTimeAsync(3000)
    localStorage.setItem('c15t', JSON.stringify({ consents: { measurement: true } }))
    stop = startBrowserTelemetry(true)
    await vi.advanceTimersByTimeAsync(0)
    vitals.reporters.INP(metric('INP', 400, 2000))
    await vi.advanceTimersByTimeAsync(1000)
    vitals.reporters.INP(metric('INP', 500, 3500))
    // A paint after the grant still measures from navigation start, before consent.
    vitals.reporters.LCP(metric('LCP', 3600, 3600))
    window.dispatchEvent(new Event('pagehide'))

    expect(sentEvents()).toEqual([
      expect.objectContaining({ action: 'web_vital', label: 'INP', durationMs: 500 }),
    ])
  })

  it('treats a grant after a withdrawal as mid-page', async () => {
    recordPageStartConsent()
    stop = startBrowserTelemetry(false)
    stop()
    await vi.advanceTimersByTimeAsync(3000)
    stop = startBrowserTelemetry(false)
    vitals.reporters.INP(metric('INP', 400, 2000))
    window.dispatchEvent(new Event('pagehide'))

    expect(sentEvents().filter((event) => event.label === 'INP')).toEqual([])
  })

  it('treats a grant after a refusal seen before collection started as mid-page', async () => {
    recordPageStartConsent()
    setBrowserTelemetryPreference(false)
    await vi.advanceTimersByTimeAsync(3000)
    setBrowserTelemetryPreference(true)
    stop = startBrowserTelemetry(false)
    await vi.advanceTimersByTimeAsync(0)
    vitals.reporters.INP(metric('INP', 400, 2000))
    window.dispatchEvent(new Event('pagehide'))

    expect(sentEvents()).toEqual([])
  })

  it('does not report an entry-less metric after a mid-page grant', async () => {
    recordPageStartConsent()
    await vi.advanceTimersByTimeAsync(3000)
    localStorage.setItem('c15t', JSON.stringify({ consents: { measurement: true } }))
    stop = startBrowserTelemetry(true)
    await vi.advanceTimersByTimeAsync(0)
    vitals.reporters.CLS({ id: 'v6-CLS', name: 'CLS', value: 0, entries: [] })
    window.dispatchEvent(new Event('pagehide'))

    expect(sentEvents()).toEqual([])
  })

  it('sends one sample per metric id, with its latest value', async () => {
    recordPageStartConsent()
    stop = startBrowserTelemetry(false)
    await vi.advanceTimersByTimeAsync(0)
    vitals.reporters.INP(metric('INP', 200, 10))
    vitals.reporters.INP(metric('INP', 350, 20))
    window.dispatchEvent(new Event('pagehide'))
    // Reported again on a later hide: the same page visit, already counted.
    vitals.reporters.INP(metric('INP', 400, 30))
    window.dispatchEvent(new Event('pagehide'))
    // Restored from the back/forward cache: a new visit with a new id.
    vitals.reporters.INP(metric('INP', 120, 40, 'v6-INP-restored'))
    window.dispatchEvent(new Event('pagehide'))

    expect(sentEvents().filter((event) => event.label === 'INP')).toEqual([
      expect.objectContaining({ durationMs: 350 }),
      expect.objectContaining({ durationMs: 120 }),
    ])
  })

  it('sends queued LCP and navigations as soon as the page is hidden', async () => {
    recordPageStartConsent()
    stop = startBrowserTelemetry(false)
    await vi.advanceTimersByTimeAsync(0)
    recordRouterTransitionStart('push')
    await vi.advanceTimersByTimeAsync(300)
    commitRoute('/workspace/ws-7f3a/logs')
    await vi.advanceTimersByTimeAsync(100)
    expect(fetchMock).not.toHaveBeenCalled()

    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock.mock.calls[0][1].keepalive).toBe(true)
    expect(sentEvents().map((event) => event.label)).toEqual(['LCP', 'push'])
  })

  it('times a client navigation to the paint after commit, under its route family', async () => {
    stop = startBrowserTelemetry(false)
    recordRouterTransitionStart('push')
    await vi.advanceTimersByTimeAsync(1500)
    commitRoute('/workspace/ws-7f3a/settings/general')
    await vi.advanceTimersByTimeAsync(100)
    // A history write with no navigation behind it (a query-string update) is not a navigation.
    commitRoute('/workspace/ws-7f3a/settings/general?tab=2')
    await vi.advanceTimersByTimeAsync(100)
    window.dispatchEvent(new Event('pagehide'))

    const navigations = sentEvents().filter((event) => event.action === 'navigation')
    expect(navigations).toHaveLength(1)
    expect(navigations[0]).toMatchObject({
      label: 'push',
      route: '/workspace/[workspaceId]/settings/[section]',
    })
    expect(navigations[0].durationMs).toBeGreaterThanOrEqual(1500)
    expect(navigations[0].durationMs).toBeLessThan(1600)
    expect(fetchMock.mock.calls[0][1].body).not.toContain('ws-7f3a')
  })

  it('times a superseded navigation from the start of the one the user chose last', async () => {
    stop = startBrowserTelemetry(false)
    recordRouterTransitionStart('push')
    await vi.advanceTimersByTimeAsync(500)
    recordRouterTransitionStart('replace')
    await vi.advanceTimersByTimeAsync(200)
    commitRoute('/workspace/ws-7f3a/logs')
    await vi.advanceTimersByTimeAsync(100)
    window.dispatchEvent(new Event('pagehide'))

    const [navigation] = sentEvents().filter((event) => event.action === 'navigation')
    expect(navigation).toMatchObject({ label: 'replace', route: '/workspace/[workspaceId]/logs' })
    expect(navigation.durationMs).toBeLessThan(400)
  })

  it('times from the latest start when an earlier navigation never committed', async () => {
    stop = startBrowserTelemetry(false)
    recordRouterTransitionStart('push')
    await vi.advanceTimersByTimeAsync(70_000)
    recordRouterTransitionStart('replace')
    await vi.advanceTimersByTimeAsync(200)
    commitRoute('/workspace/ws-7f3a/logs')
    await vi.advanceTimersByTimeAsync(100)
    window.dispatchEvent(new Event('pagehide'))

    const [navigation] = sentEvents().filter((event) => event.action === 'navigation')
    expect(navigation).toMatchObject({ label: 'replace', route: '/workspace/[workspaceId]/logs' })
    expect(navigation.durationMs).toBeLessThan(400)
  })

  it('does not report a start that never committed when a later history write lands', async () => {
    stop = startBrowserTelemetry(false)
    recordRouterTransitionStart('push')
    await vi.advanceTimersByTimeAsync(70_000)
    commitRoute('/workspace/ws-7f3a/logs')
    await vi.advanceTimersByTimeAsync(100)
    window.dispatchEvent(new Event('pagehide'))

    expect(sentEvents().filter((event) => event.action === 'navigation')).toEqual([])
  })

  it.each([
    ['when the navigation started', 'before'],
    ['between the start and the commit', 'start'],
    ['between the commit and the paint', 'commit'],
  ])('drops a navigation when the page was hidden %s', async (_when, hideAfter) => {
    const hide = () => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    }
    stop = startBrowserTelemetry(false)
    window.dispatchEvent(new Event('pagehide'))
    fetchMock.mockClear()
    if (hideAfter === 'before') {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' })
    }
    recordRouterTransitionStart('push')
    if (hideAfter === 'before') {
      Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' })
    }
    if (hideAfter === 'start') hide()
    await vi.advanceTimersByTimeAsync(300)
    window.history.pushState({}, '', '/workspace/ws-7f3a/logs')
    window.navigation.dispatchEvent(new Event('currententrychange'))
    if (hideAfter === 'commit') hide()
    await vi.advanceTimersByTimeAsync(100)
    window.dispatchEvent(new Event('pagehide'))

    expect(sentEvents().filter((event) => event.action === 'navigation')).toEqual([])
  })

  it('sends no performance data without Analytics consent', async () => {
    localStorage.setItem('c15t', JSON.stringify({ consents: { measurement: false } }))
    stop = startBrowserTelemetry(true)
    recordRouterTransitionStart('push')
    commitRoute('/workspace/ws-7f3a/logs')
    reportError()
    await vi.advanceTimersByTimeAsync(120_000)
    window.dispatchEvent(new Event('pagehide'))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stops timing navigations and reporting vitals once telemetry is withdrawn', async () => {
    stop = startBrowserTelemetry(false)
    await vi.advanceTimersByTimeAsync(0)
    window.dispatchEvent(new Event('pagehide'))
    fetchMock.mockClear()
    setBrowserTelemetryPreference(false)

    recordRouterTransitionStart('push')
    commitRoute('/workspace/ws-7f3a/logs')
    vitals.reporters.CLS(metric('CLS', 0.2, 10))
    await vi.advanceTimersByTimeAsync(120_000)
    window.dispatchEvent(new Event('pagehide'))
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('optional browser telemetry lifecycle', () => {
  it('discards the queue and aborts requests on withdrawal', async () => {
    stop = startBrowserTelemetry(false)
    reportError()
    await vi.advanceTimersByTimeAsync(60_000)
    const signal = fetchMock.mock.calls[0][1].signal as AbortSignal
    reportError()

    setBrowserTelemetryPreference(false)
    expect(signal.aborted).toBe(true)
    reportError()
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(120_000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('honors withdrawal in another tab without flushing its queued events', async () => {
    stop = startBrowserTelemetry(false)
    reportError()
    localStorage.setItem('simstudio-telemetry-status', JSON.stringify({ enabled: false }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'simstudio-telemetry-status' }))
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('stops immediately when a local refusal cannot be persisted', async () => {
    setBrowserTelemetryPreference(true)
    stop = startBrowserTelemetry(false)
    reportError()
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError')
    })

    setBrowserTelemetryPreference(false)
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('discards queued diagnostics when cookie consent is revoked in another tab', async () => {
    stop = startBrowserTelemetry(true)
    reportError()
    localStorage.setItem(
      'c15t',
      JSON.stringify({ consents: { measurement: false, marketing: false } })
    )
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: 'c15t',
        oldValue: JSON.stringify({ consents: { measurement: true, marketing: false } }),
        newValue: JSON.stringify({ consents: { measurement: false, marketing: false } }),
      })
    )

    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('lets a durable cross-tab refusal override a failed local enable write', async () => {
    setBrowserTelemetryPreference(false)
    const write = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('Storage full', 'QuotaExceededError')
    })
    setBrowserTelemetryPreference(true)
    stop = startBrowserTelemetry(false)
    reportError()
    write.mockRestore()
    localStorage.setItem('simstudio-telemetry-status', JSON.stringify({ enabled: false }))
    window.dispatchEvent(new StorageEvent('storage', { key: 'simstudio-telemetry-status' }))

    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('checks persisted Analytics permission before starting and before a pending flush', async () => {
    localStorage.setItem('c15t', JSON.stringify({ consents: { measurement: true } }))
    stop = startBrowserTelemetry(true)
    reportError()
    localStorage.setItem('c15t', JSON.stringify({ consents: { measurement: false } }))
    window.dispatchEvent(new Event('pagehide'))
    await vi.advanceTimersByTimeAsync(60_000)
    expect(fetchMock).not.toHaveBeenCalled()
    stop()
    stop = startBrowserTelemetry(true)
    reportError()
    window.dispatchEvent(new Event('pagehide'))
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('does not carry queued events into a new grant', async () => {
    stop = startBrowserTelemetry(false)
    reportError()
    stop()
    stop = startBrowserTelemetry(false)
    window.dispatchEvent(new ErrorEvent('error', { message: 'After the new grant' }))
    window.dispatchEvent(new Event('pagehide'))
    const errors = sentEvents().filter((event) => event.category === 'error')
    expect(errors).toEqual([expect.objectContaining({ message: 'After the new grant' })])
  })
})
