import { getErrorMessage } from '@sim/utils/errors'
import { randomFloat } from '@sim/utils/random'
import type { CLSMetric, INPMetric, LCPMetric, Metric } from 'web-vitals'
import type { TelemetryEvent } from '@/lib/api/contracts/telemetry'
import {
  getStoredMeasurementPermission,
  subscribeStoredMeasurementPermission,
} from '@/lib/consent/measurement-permission'
import { sanitizeEventData } from '@/lib/core/security/redaction'
import {
  getBrowserTelemetryPreference,
  subscribeBrowserTelemetryPreference,
} from '@/lib/telemetry/browser-preference'
import { permittedAtPageStart } from '@/lib/telemetry/page-start-consent'
import { getRouteFamily } from '@/lib/telemetry/route-family'
import {
  listenToRouterTransitions,
  type RouterTransitionType,
} from '@/lib/telemetry/router-transitions'

/** A minute between sends keeps a page that navigates constantly to one request a minute. */
const BATCH_INTERVAL_MS = 60_000
const MAX_BATCH_SIZE = 50
const MAX_PAYLOAD_BYTES = 64 * 1024

/**
 * Share of page loads that report performance. The data is anonymous, so it is only ever read in
 * aggregate per route family, where a tenth of hosted traffic is ample; reporting every page load
 * would multiply requests to the shared collector for no extra signal. Errors are not sampled.
 */
const PERFORMANCE_SAMPLE_RATE = 0.1

/** A navigation start older than this never committed, so a later history write does not end it. */
const ABANDONED_TRANSITION_MS = 60_000

let performanceSampled: boolean | undefined

/** The running collector's performance recorder; page-load metrics outlive any one collector. */
let recordPagePerformance: ((event: TelemetryEvent, metricId?: string) => void) | null = null

/**
 * Web-vitals metric ids already sent this page. CLS and INP report again on every hide, and a
 * back/forward-cache restore starts a new id; each id counts as one sample.
 */
const sentMetricIds = new Set<string>()
let pagePerformanceObserved = false
let collectorStarted = false

/**
 * Page time from which performance entries may be reported. Entries recorded before permission
 * was granted are never replayed: it is 0 only when the page started with telemetry already
 * permitted, and otherwise the moment the current grant began.
 */
let reportableSince = Number.POSITIVE_INFINITY

/** Reports an event measured from entries that began at `entriesStart`, unless that predates permission. */
function reportPagePerformance(
  entriesStart: number,
  event: TelemetryEvent,
  metricId?: string
): void {
  if (entriesStart >= reportableSince) recordPagePerformance?.(event, metricId)
}

/** A metric without entries (a zero CLS, a restored page's LCP) may cover the whole page. */
function firstEntryStart(metric: Metric): number {
  return metric.entries.length === 0
    ? 0
    : Math.min(...metric.entries.map((entry) => entry.startTime))
}

function currentRouteFamily() {
  return getRouteFamily(window.location.pathname)
}

/** The web vitals reported; their names are the event labels the contract accepts. */
type ReportedVital = LCPMetric | INPMetric | CLSMetric

function webVital(metric: ReportedVital, measurement: Partial<TelemetryEvent>): TelemetryEvent {
  return { category: 'performance', action: 'web_vital', label: metric.name, ...measurement }
}

/**
 * Observes this page's load once, whichever collector is running when values arrive. The
 * observers read buffered entries, so a collector that starts after the session and settings load
 * still gets the page's LCP when the page started with permission. Metrics that arrive while no
 * collector runs, or that include entries from before permission, are dropped. LCP and the load
 * belong to the route the page loaded on; INP and CLS cover the page's whole life across
 * client-side navigations, so they carry no route.
 */
function observePageLoad(): void {
  if (pagePerformanceObserved) return
  pagePerformanceObserved = true
  const [entry] = performance.getEntriesByType?.('navigation') ?? []
  const loadRoute = getRouteFamily(entry ? new URL(entry.name).pathname : window.location.pathname)

  void import('web-vitals')
    .then(({ onCLS, onINP, onLCP }) => {
      const report = (metric: ReportedVital, measurement: Partial<TelemetryEvent>) =>
        reportPagePerformance(firstEntryStart(metric), webVital(metric, measurement), metric.id)
      const timed = (metric: Metric) => Math.round(metric.value)
      // LCP is measured from navigation start, so it needs permission held since the page started.
      onLCP((metric) =>
        reportPagePerformance(
          0,
          webVital(metric, { durationMs: timed(metric), route: loadRoute }),
          metric.id
        )
      )
      onINP((metric) => report(metric, { durationMs: timed(metric) }))
      onCLS((metric) => report(metric, { value: metric.value }))
    })
    .catch(() => {})

  if (
    typeof PerformanceNavigationTiming === 'undefined' ||
    !(entry instanceof PerformanceNavigationTiming)
  ) {
    return
  }
  const reportLoad = () =>
    reportPagePerformance(0, {
      category: 'performance',
      action: 'navigation',
      label: 'load',
      durationMs: Math.round(entry.loadEventEnd),
      route: loadRoute,
    })
  if (entry.loadEventEnd > 0) reportLoad()
  else window.addEventListener('load', () => setTimeout(reportLoad), { once: true })
}

/**
 * Times client-side navigations from Next's transition start to the first paint after the new
 * route commits. Next writes the history entry when the route commits, so the Navigation API's
 * entry change marks the commit. Browsers without the Navigation API report no transitions.
 */
function observeRouteTransitions(record: (event: TelemetryEvent) => void): () => void {
  if (!('navigation' in window)) return () => {}

  // Counts hides, so a measurement that spans one (before or after commit) is dropped: a hidden
  // page does not paint, and the duration would measure the user's absence.
  let hides = 0
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') hides++
  }
  let pending: { navigationType: RouterTransitionType; startTime: number; hides: number } | null =
    null
  // A newer start supersedes the pending one: the user waits for the destination they chose last.
  const stopListening = listenToRouterTransitions((navigationType, startTime) => {
    pending = document.visibilityState === 'hidden' ? null : { navigationType, startTime, hides }
  })
  const isMeasurable = (transition: NonNullable<typeof pending>) =>
    transition.hides === hides &&
    document.visibilityState !== 'hidden' &&
    performance.now() - transition.startTime <= ABANDONED_TRANSITION_MS
  const onCommit = () => {
    const transition = pending
    pending = null
    if (!transition || !isMeasurable(transition)) return
    const route = currentRouteFamily()
    requestAnimationFrame(() =>
      setTimeout(() => {
        if (!isMeasurable(transition)) return
        record({
          category: 'performance',
          action: 'navigation',
          label: transition.navigationType,
          durationMs: Math.round(performance.now() - transition.startTime),
          route,
        })
      })
    )
  }
  document.addEventListener('visibilitychange', onVisibilityChange)
  window.navigation.addEventListener('currententrychange', onCommit)
  return () => {
    stopListening()
    document.removeEventListener('visibilitychange', onVisibilityChange)
    window.navigation.removeEventListener('currententrychange', onCommit)
  }
}

/** Starts optional browser diagnostics. Cleanup discards pending data instead of sending it. */
export function startBrowserTelemetry(consentRequired: boolean): () => void {
  const isAllowed = () =>
    getBrowserTelemetryPreference() && (!consentRequired || getStoredMeasurementPermission())
  if (!isAllowed()) return () => {}

  let active = true
  let batchTimer: ReturnType<typeof setTimeout> | undefined
  const events: TelemetryEvent[] = []
  /** Queue position of each unsent metric id, so a newer report replaces the older one. */
  const queuedMetricIds = new Map<string, number>()
  const requests = new AbortController()

  function flush(): void {
    if (!active || !isAllowed() || events.length === 0) return
    clearTimeout(batchTimer)
    batchTimer = undefined

    const payload = JSON.stringify({
      category: 'batch',
      action: 'client_events',
      events: events.splice(0).map(sanitizeEventData),
    })
    for (const metricId of queuedMetricIds.keys()) sentMetricIds.add(metricId)
    queuedMetricIds.clear()
    if (new Blob([payload]).size >= MAX_PAYLOAD_BYTES) return

    /** Page-exit diagnostics must survive navigation; requestJson does not support keepalive. */
    // boundary-raw-fetch: page-exit diagnostics require keepalive and must not add a persistent client identifier
    void fetch('/api/telemetry', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
      signal: requests.signal,
    }).catch(() => {})
  }

  function add(event: TelemetryEvent, metricId?: string): void {
    if (!active || !isAllowed()) return
    if (metricId !== undefined) {
      if (sentMetricIds.has(metricId)) return
      const queuedAt = queuedMetricIds.get(metricId)
      if (queuedAt !== undefined) {
        events[queuedAt] = event
        return
      }
      queuedMetricIds.set(metricId, events.length)
    }
    events.push(event)
    if (events.length >= MAX_BATCH_SIZE) flush()
    else batchTimer ??= setTimeout(flush, BATCH_INTERVAL_MS)
  }

  const onError = (event: ErrorEvent) => {
    if (event.defaultPrevented) return
    add({
      category: 'error',
      action: 'unhandled_error',
      message: getErrorMessage(event.error, event.message || 'Unknown error'),
      route: currentRouteFamily(),
    })
  }
  const onRejection = (event: PromiseRejectionEvent) => {
    if (event.defaultPrevented) return
    add({
      category: 'error',
      action: 'unhandled_rejection',
      message: getErrorMessage(event.reason, 'Unhandled promise rejection'),
      route: currentRouteFamily(),
    })
  }
  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') flush()
  }

  window.addEventListener('error', onError)
  window.addEventListener('unhandledrejection', onRejection)
  window.addEventListener('pagehide', flush)
  document.addEventListener('visibilitychange', onVisibilityChange)

  reportableSince =
    !collectorStarted && permittedAtPageStart(consentRequired) ? 0 : performance.now()
  collectorStarted = true
  performanceSampled ??= randomFloat() < PERFORMANCE_SAMPLE_RATE
  let stopRouteTransitions = () => {}
  if (performanceSampled) {
    recordPagePerformance = add
    observePageLoad()
    stopRouteTransitions = observeRouteTransitions(add)
  }

  const unsubscribe = subscribeBrowserTelemetryPreference(() => {
    if (!getBrowserTelemetryPreference()) stop()
  })
  const unsubscribeConsent = subscribeStoredMeasurementPermission(() => {
    if (consentRequired && !getStoredMeasurementPermission()) stop()
  })

  function stop(): void {
    if (!active) return
    active = false
    clearTimeout(batchTimer)
    events.length = 0
    queuedMetricIds.clear()
    requests.abort()
    if (recordPagePerformance === add) recordPagePerformance = null
    stopRouteTransitions()
    window.removeEventListener('error', onError)
    window.removeEventListener('unhandledrejection', onRejection)
    window.removeEventListener('pagehide', flush)
    document.removeEventListener('visibilitychange', onVisibilityChange)
    unsubscribe()
    unsubscribeConsent()
  }

  return stop
}
