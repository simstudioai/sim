import { useEffect } from 'react'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { isSessionEndedElsewhere } from '@/stores/identity-boundary'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

const HISTORY_INDEX = '__simSettingsIndex'
const HISTORY_GENERATION = '__simSettingsGeneration'
const TRACKER_INSTALLED = Symbol.for('sim.settings.historyTracker')
const BACK_WITHOUT_PROMPT = Symbol.for('sim.settings.backWithoutPrompt')
/** A same-document back lands within a frame or two; this only catches one that never does. */
const QUIET_BACK_TIMEOUT_MS = 1000
const logger = createLogger('SettingsBrowserNavigation')

interface TrackedHistory extends History {
  [TRACKER_INSTALLED]?: boolean
  [BACK_WITHOUT_PROMPT]?: (accept: (previous: URL) => boolean) => boolean
}

/**
 * Installs one document-lifetime tracker. Keeping the same wrappers through root
 * effect remounts also keeps Next's captured history methods valid.
 */
function installBrowserNavigationGuard() {
  const history: TrackedHistory = window.history
  if (history[TRACKER_INSTALLED]) return
  history[TRACKER_INSTALLED] = true
  const originalPush = history.pushState
  const originalReplace = history.replaceState
  const originalGo = history.go
  const navigation = window.navigation as typeof window.navigation | undefined
  const initialState = toRecord(history.state)
  let generation =
    typeof initialState[HISTORY_GENERATION] === 'string'
      ? initialState[HISTORY_GENERATION]
      : generateId()
  const entryIndex = (data: unknown): number | null => {
    if (navigation?.currentEntry) return navigation.currentEntry.index
    const state = toRecord(data)
    return state[HISTORY_GENERATION] === generation && typeof state[HISTORY_INDEX] === 'number'
      ? state[HISTORY_INDEX]
      : null
  }
  let currentIndex: number | null = entryIndex(history.state) ?? 0
  let restoring = false
  let pendingDelta = 0
  let allowTraversal = false
  let quietBack = false
  /** Ends a quiet back whose popstate never came, so it cannot skip the next back's guard. */
  let quietBackTimeout: ReturnType<typeof setTimeout> | undefined
  const endQuietBack = () => {
    quietBack = false
    clearTimeout(quietBackTimeout)
  }
  let warnedUnindexed = false
  let currentUrl = new URL(window.location.href)
  const trackedRoutes = new Map<number, string>()
  const route = (url: URL) => url.pathname + url.search

  const stamp = (data: unknown, index: number, entryGeneration = generation) => {
    const prototype = isRecordLike(data) ? Object.getPrototypeOf(data) : undefined
    return data == null || prototype === Object.prototype || prototype === null
      ? { ...toRecord(data), [HISTORY_INDEX]: index, [HISTORY_GENERATION]: entryGeneration }
      : data
  }
  const cancelPendingTraversal = () => {
    endQuietBack()
    allowTraversal = false
    restoring = false
    pendingDelta = 0
    useSettingsDirtyStore.getState().cancelLeave()
  }

  const traverse = (delta: number) => {
    pendingDelta = delta
    allowTraversal = true
    originalGo.call(history, delta)
  }

  originalReplace.call(history, stamp(history.state, currentIndex), '', window.location.href)
  trackedRoutes.set(currentIndex, route(currentUrl))

  history.pushState = (data: unknown, unused, url) => {
    const previousIndex = entryIndex(history.state)
    const nextGeneration = previousIndex === null ? generateId() : generation
    const nextIndex = (previousIndex ?? -1) + 1
    originalPush.call(history, stamp(data, nextIndex, nextGeneration), unused, url)
    cancelPendingTraversal()
    if (generation !== nextGeneration) trackedRoutes.clear()
    generation = nextGeneration
    currentIndex = nextIndex
    currentUrl = new URL(window.location.href)
    for (const index of trackedRoutes.keys()) {
      if (index > nextIndex || index < nextIndex - history.length + 1) trackedRoutes.delete(index)
    }
    trackedRoutes.set(nextIndex, route(currentUrl))
  }
  history.replaceState = (data: unknown, unused, url) => {
    const index = entryIndex(history.state)
    originalReplace.call(history, index === null ? data : stamp(data, index), unused, url)
    if (index !== currentIndex || window.location.href !== currentUrl.href) cancelPendingTraversal()
    currentIndex = index
    currentUrl = new URL(window.location.href)
    if (index !== null) trackedRoutes.set(index, route(currentUrl))
  }

  history.go = (delta) => {
    // History.go converts its delta to a signed 32-bit integer before traversing.
    delta = (delta ?? 0) | 0
    cancelPendingTraversal()
    if (!delta || Math.abs(delta) >= history.length) {
      originalGo.call(history, delta)
      return
    }
    const sourceIndex = entryIndex(history.state)
    const targetIndex = sourceIndex === null ? null : sourceIndex + delta
    const target = navigation?.entries().find((entry) => entry.index === targetIndex)
    if (navigation?.currentEntry && (!target || !target.sameDocument)) {
      originalGo.call(history, delta)
      return
    }
    const targetRoute = navigation
      ? target?.sameDocument && target.url
        ? route(new URL(target.url))
        : undefined
      : targetIndex === null
        ? undefined
        : trackedRoutes.get(targetIndex)
    const { isDirty, navigationBlocked, requestLeave } = useSettingsDirtyStore.getState()
    if (targetRoute === route(new URL(window.location.href)) || (!isDirty && !navigationBlocked)) {
      originalGo.call(history, delta)
      return
    }
    requestLeave(() => traverse(delta), { discardOnConfirm: false })
  }
  history.back = () => history.go(-1)
  history.forward = () => history.go(1)
  history[BACK_WITHOUT_PROMPT] = (accept) => {
    /** A quiet back already in flight: a second one would step past the sub-view's parent. */
    if (quietBack) return true
    const index = entryIndex(history.state)
    if (index === null) return false
    const previous = navigation
      ? navigation.entries().find((entry) => entry.index === index - 1 && entry.sameDocument)?.url
      : trackedRoutes.get(index - 1)
    if (!previous || !accept(new URL(previous, window.location.origin))) return false
    cancelPendingTraversal()
    quietBack = true
    quietBackTimeout = setTimeout(endQuietBack, QUIET_BACK_TIMEOUT_MS)
    originalGo.call(history, -1)
    return true
  }

  window.addEventListener(
    'popstate',
    (event) => {
      const index = entryIndex(event.state)
      const destinationUrl = new URL(window.location.href)
      if (index !== null) trackedRoutes.set(index, route(destinationUrl))
      if (quietBack) {
        endQuietBack()
        currentIndex = index
        currentUrl = destinationUrl
        return
      }
      if (!restoring && route(destinationUrl) === route(currentUrl)) {
        currentIndex = index
        currentUrl = destinationUrl
        allowTraversal = false
        return
      }
      if (
        allowTraversal &&
        (index === null || currentIndex === null || index - currentIndex === pendingDelta)
      ) {
        if (useSettingsDirtyStore.getState().navigationBlocked) {
          event.stopImmediatePropagation()
          allowTraversal = false
          originalGo.call(history, -pendingDelta)
          return
        }
        useSettingsDirtyStore.getState().discardDrafts()
        currentIndex = index ?? (currentIndex === null ? null : currentIndex + pendingDelta)
        allowTraversal = false
        restoring = false
        currentUrl = destinationUrl
        if (index === null && currentIndex !== null)
          history.replaceState(event.state, '', window.location.href)
        return
      }
      allowTraversal = false
      if (index === null || currentIndex === null) {
        currentIndex = index
        currentUrl = destinationUrl
        restoring = false
        pendingDelta = 0
        if (!warnedUnindexed && index === null) {
          warnedUnindexed = true
          logger.warn('Cannot guard unindexed native history without the Navigation API')
        }
        return
      }
      const delta = index - currentIndex
      if (restoring) {
        event.stopImmediatePropagation()
        if (delta !== 0) {
          originalGo.call(history, -delta)
          return
        }
        restoring = false
        const requestedDelta = pendingDelta
        useSettingsDirtyStore
          .getState()
          .requestLeave(() => traverse(requestedDelta), { discardOnConfirm: false })
        return
      }
      const { isDirty, navigationBlocked } = useSettingsDirtyStore.getState()
      if (!delta || (!isDirty && !navigationBlocked)) {
        currentIndex = index
        currentUrl = destinationUrl
        allowTraversal = false
        return
      }
      event.stopImmediatePropagation()
      pendingDelta = delta
      restoring = true
      originalGo.call(history, -delta)
    },
    true
  )
}

/**
 * Goes back one history entry when `accept` takes the entry behind, without the unsaved-changes
 * prompt or a discard, for a caller that has already guarded the leave (a sub-view's header Back).
 * Returns false, having done nothing, when it is refused or cannot be known.
 */
export function backWithoutPromptIf(accept: (previous: URL) => boolean): boolean {
  const history: TrackedHistory = window.history
  return history[BACK_WITHOUT_PROMPT]?.(accept) ?? false
}

/**
 * A route detail page's Back: after the unsaved-changes prompt, steps back when the entry behind
 * is `href`, so the page left never stacks a second copy of it, and otherwise replaces this entry
 * with `href`.
 */
export function leaveToSettingsPage(router: { replace: (href: string) => void }, href: string) {
  useSettingsDirtyStore.getState().requestLeave(() => {
    if (!backWithoutPromptIf((previous) => previous.pathname === href)) router.replace(href)
  })
}

/**
 * Protects refresh, programmatic traversal, and indexed native Back/Forward.
 * Without the Navigation API, unindexed native entries (including legacy entries)
 * cannot be guarded: popstate does not expose their traversal direction.
 */
export function useSettingsBrowserNavigation() {
  const shouldBlock = useSettingsDirtyStore((state) => state.isDirty || state.navigationBlocked)
  useEffect(installBrowserNavigationGuard, [])
  useEffect(() => {
    if (!shouldBlock) return
    const preventUnload = (event: BeforeUnloadEvent) => {
      const { isDirty, navigationBlocked } = useSettingsDirtyStore.getState()
      if ((isDirty || navigationBlocked) && !isSessionEndedElsewhere()) event.preventDefault()
    }
    window.addEventListener('beforeunload', preventUnload)
    return () => window.removeEventListener('beforeunload', preventUnload)
  }, [shouldBlock])
}
