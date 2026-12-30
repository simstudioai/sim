/**
 * Browser-agent driver: executes the copilot's `browser_*` tools against the
 * agent browser (session.ts) and keeps the renderer's panel header fed with
 * live page state.
 *
 * Perception drives through injected page functions (element registry with a
 * structural outline). Keyboard actuation (press_key, type) goes through
 * TRUSTED CDP input events — synthetic DOM KeyboardEvents never trigger
 * default editing actions (select-all, deletion, character insertion) and are
 * ignored by code editors, so they exist only as a fallback. Top-page clicks
 * use trusted CDP pointer input after page-side target/hit checks; focusable
 * cross-origin controls use trusted keyboard activation where possible. The user needs
 * no input translation at all — the real page is embedded in the Sim window,
 * so their clicks and typing are native. Tool calls serialize through a
 * queue — one real browser can only do one thing at a time — and every call
 * is bounded by a watchdog so the Sim side always gets a response instead of
 * waiting out its own timeout against silence.
 */
import {
  BROWSER_DATA_KINDS,
  BROWSER_NAVIGATION_NATIVE_WATCHDOG_MS,
  BROWSER_TOOL_OBSERVES_ONLY,
  BROWSER_TOOL_QUEUE_WAIT_TIMEOUT_MS,
  BROWSER_UPLOAD_MAX_FILES,
  type BrowserDataKind,
  type BrowserKnownSessionsState,
  type BrowserPageIssue,
  type BrowserPageState,
  type BrowserPanelAction,
  type BrowserRecentSitesState,
  type BrowserTabsState,
  type BrowserToolName,
  normalizeBrowserWaitForTimeoutMs,
} from '@sim/browser-protocol'
import type { BrowserDownloadsState, BrowserToolbarCommand } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { interruptibleSleep, sleep } from '@sim/utils/helpers'
import { isRecordLike, omit, toArray, toRecord } from '@sim/utils/object'
import type { BrowserWindow, MenuItemConstructorOptions, WebContents, WebFrameMain } from 'electron'
import { Menu } from 'electron'
import * as cdp from '@/main/browser-agent/cdp'
import {
  BASE_ZOOM_FACTOR,
  steppedZoomFactor,
  zoomPercentOf,
} from '@/main/browser-agent/context-menu'
import { AgentCursor } from '@/main/browser-agent/cursor'
import { ToolError } from '@/main/browser-agent/errors'
import {
  discardStagedUploads,
  type LocalFileSource,
  saveDownloadToWorkspace,
  stageUploadFiles,
} from '@/main/browser-agent/file-transfer'
import {
  cdpModifiers,
  comboTouchesClipboard,
  dispatchKeyCombo,
  KeyDispatchError,
  parseKeyCombo,
  parseModifiers,
} from '@/main/browser-agent/keyboard'
import { BrowserKnownSessionRegistry } from '@/main/browser-agent/known-sessions'
import {
  activeElementSecrecy,
  clickElement,
  collectSnapshot,
  describeFocusedEditable,
  describePointTarget,
  focusElementForTyping,
  getElementScreenshotRect,
  getViewportInfo,
  hoverElement,
  pageContainsText,
  pressKeyOnPage,
  readActiveElementState,
  readCheckableElementState,
  readChildFrameElementState,
  readDomQuiet,
  readFormFieldState,
  readPageActionState,
  readPageText,
  readSelectElementState,
  resolveFileInputTarget,
  scrollPage,
  selectOptionInElement,
  serializePageCall,
  setFocusedInputValue,
  typeIntoElement,
} from '@/main/browser-agent/page-functions'
import {
  appLaunchNoticeForContents,
  pagePromptForContents,
  respondToPagePrompt,
} from '@/main/browser-agent/page-prompts'
import { isPanelVisible, panelWindow } from '@/main/browser-agent/panel'
import {
  observeRequest,
  withFailedPostActionObservation,
  withPostActionObservation,
} from '@/main/browser-agent/post-action-observation'
import { describeSavedLoginResult, focusLoginField } from '@/main/browser-agent/saved-login'
import * as session from '@/main/browser-agent/session'
import {
  agentMayUsePage,
  type AgentPageUse,
  assertAgentMayOpenUrl,
  describeTabForAgent,
  SimPageRefusal,
} from '@/main/browser-agent/sim-pages'
import { checkAgentUrl } from '@/main/browser-agent/url-guard'
import { clearCredentials, fillCoordinator, initFillCoordinator } from '@/main/browser-credentials'
import { agentSecrets } from '@/main/browser-credentials/agent-secrets'
import type { ConfigStore } from '@/main/config'
import { trackInputActivity } from '@/main/input-activity'
import { desktopFeatures } from '@/shared/platform-features'

const logger = createLogger('BrowserAgentDriver')

const NAVIGATION_TIMEOUT_MS = 25_000
const NAVIGATION_SETTLE_MS = 400
const TAKEOVER_POLL_MS = 1_500
/**
 * Hard ceiling on any single tool execution (takeover excepted): whatever
 * goes wrong, the Sim side always gets a response. Sits above the longest
 * legitimate tool (browser_wait_for caps at 120s).
 */
const DEFAULT_TOOL_WATCHDOG_MS = 20_000
const MAX_FORM_FIELDS = 8
const MAX_FORM_FIELD_TEXT = 4_096
const MAX_FORM_TEXT = 16_384
const WAIT_FOR_TOOL_WATCHDOG_GRACE_MS = 5_000
/** Retained native tool calls: generous for normal serial use, finite under a wedged caller. */
export const BROWSER_TOOL_ADMISSION_LIMITS = Object.freeze({
  perScope: 16,
  process: 64,
})
const MAX_CROSS_ORIGIN_SNAPSHOT_FRAMES = 8
const MAX_CROSS_ORIGIN_SCAN_FRAMES = 32
const COMBINED_SNAPSHOT_LINE_CAP = 900
const BROWSER_WAIT_ELEMENT_STATES = [
  'attached',
  'detached',
  'visible',
  'hidden',
  'enabled',
  'disabled',
  'checked',
  'unchecked',
  'expanded',
  'collapsed',
  'selected',
  'unselected',
] as const
const BROWSER_WAIT_ELEMENT_STATE_SET: ReadonlySet<string> = new Set(BROWSER_WAIT_ELEMENT_STATES)

type BrowserWaitElementState = (typeof BROWSER_WAIT_ELEMENT_STATES)[number]

function isBrowserWaitElementState(value: string): value is BrowserWaitElementState {
  return BROWSER_WAIT_ELEMENT_STATE_SET.has(value)
}

type PageExecutionTarget = WebContents | WebFrameMain

/**
 * Refs remembered per page or frame. Above the page's own 5000-ref store by
 * one snapshot's 300 refs, and refreshed by the same snapshots, so the driver
 * never forgets a ref the page can still hand back.
 */
const ISSUED_REFS_PER_TARGET = 5300

/** Whether two targets are the same page or frame; Electron may hand out separate wrappers for one frame. */
function samePageTarget(
  left: PageExecutionTarget | undefined,
  right: PageExecutionTarget
): boolean {
  if (left === right) return true
  return (
    left !== undefined && 'routingId' in left && 'routingId' in right && sameWebFrame(left, right)
  )
}

type BrowserActionOutcome = { status: 'pending' } | { status: 'acknowledged'; result: unknown }

type FormField =
  | { elementId: number; kind: 'text'; text: string }
  | { elementId: number; kind: 'select'; value: string }
  | { elementId: number; kind: 'checked'; checked: boolean }

const MAX_BATCH_ACTIONS = 8
/** Single-page interactions a batch may run; navigation, observation, and file tools stay separate. */
const BATCH_ACTION_TOOLS: ReadonlySet<BrowserToolName> = new Set([
  'browser_click',
  'browser_click_at',
  'browser_type',
  'browser_insert_text',
  'browser_press_key',
  'browser_scroll',
  'browser_select_option',
  'browser_set_checked',
  'browser_hover',
])

interface BatchAction {
  tool: BrowserToolName
  args: Record<string, unknown>
}

function isBatchActionTool(value: unknown): value is BrowserToolName {
  return BATCH_ACTION_TOOLS.has(value as BrowserToolName)
}

function parseBatchActions(params: Record<string, unknown>): BatchAction[] {
  if (Object.keys(params).some((key) => key !== 'actions')) {
    throw new ToolError('A batch accepts only actions; pass observe on the batch itself.')
  }
  if (
    !Array.isArray(params.actions) ||
    params.actions.length < 2 ||
    params.actions.length > MAX_BATCH_ACTIONS
  ) {
    throw new ToolError(`A batch requires between 2 and ${MAX_BATCH_ACTIONS} actions.`)
  }
  return params.actions.map((action, index): BatchAction => {
    if (!isRecordLike(action) || !isBatchActionTool(action.tool) || !isRecordLike(action.args)) {
      throw new ToolError(
        `Batch action ${index} must be {tool, args} with tool one of ${[...BATCH_ACTION_TOOLS].join(', ')}.`
      )
    }
    if ('observe' in action.args) {
      throw new ToolError(`Batch action ${index} cannot observe; pass observe on the batch itself.`)
    }
    if (num(action.args, 'holdMs')) {
      throw new ToolError(`Batch action ${index} cannot press and hold; run it as its own click.`)
    }
    if ('via' in action.args || 'durationMs' in action.args) {
      throw new ToolError(
        `Batch action ${index} cannot follow a timed pointer path; run it as its own action.`
      )
    }
    return { tool: action.tool, args: action.args }
  })
}

function parseFormFields(params: Record<string, unknown>): FormField[] {
  if (Object.keys(params).some((key) => key !== 'fields')) {
    throw new ToolError('Form filling accepts only fields; submitting is not supported.')
  }
  if (
    !Array.isArray(params.fields) ||
    params.fields.length === 0 ||
    params.fields.length > MAX_FORM_FIELDS
  ) {
    throw new ToolError(`Form filling requires between 1 and ${MAX_FORM_FIELDS} fields.`)
  }
  const ids = new Set<number>()
  let totalText = 0
  return params.fields.map((field): FormField => {
    if (
      !isRecordLike(field) ||
      typeof field.elementId !== 'number' ||
      !Number.isSafeInteger(field.elementId) ||
      field.elementId < 0 ||
      ids.has(field.elementId)
    ) {
      throw new ToolError('Every form field requires a unique nonnegative integer elementId.')
    }
    ids.add(field.elementId)
    const valueKey =
      field.kind === 'text'
        ? 'text'
        : field.kind === 'select'
          ? 'value'
          : field.kind === 'checked'
            ? 'checked'
            : null
    if (
      !valueKey ||
      Object.keys(field).some((key) => !['elementId', 'kind', valueKey].includes(key))
    ) {
      throw new ToolError(
        'Each form field must specify text, select, or checked and only its matching value parameter.'
      )
    }
    if (field.kind === 'checked' && typeof field.checked === 'boolean') {
      return { elementId: field.elementId, kind: 'checked', checked: field.checked }
    }
    const value = field[valueKey]
    if (
      typeof value !== 'string' ||
      value.length > MAX_FORM_FIELD_TEXT ||
      field.kind === 'checked'
    ) {
      throw new ToolError(
        `Text and selection values must be strings of at most ${MAX_FORM_FIELD_TEXT} characters; checked must be boolean.`
      )
    }
    totalText += value.length
    if (totalText > MAX_FORM_TEXT)
      throw new ToolError(`Form field text cannot exceed ${MAX_FORM_TEXT} characters in total.`)
    return field.kind === 'text'
      ? { elementId: field.elementId, kind: 'text', text: value }
      : { elementId: field.elementId, kind: 'select', value }
  })
}

export type BrowserSessionPersistence = session.BrowserSessionPersistence

export interface DriverCallbacks {
  onPageState: (state: BrowserPageState) => void
  onTabsState: (state: BrowserTabsState) => void
  onSessionStatus: (alive: boolean, scopeId: string) => void
  /** Whether the active tab shows a login form Sim holds a credential for. */
  onFillAvailability: (available: boolean, scopeId: string) => void
  /** Live native download state for one isolated browser scope. */
  onDownloadsChanged?: (state: BrowserDownloadsState) => void
}

let driverCallbacks: DriverCallbacks | null = null
/**
 * The panel window on screen with the active browser scope, which the cursor and login pickers
 * draw over.
 */
function shownPanel(): { scopeId: string; window: BrowserWindow } | null {
  const scopeId = session.getActiveBrowserScopeId()
  const window = panelWindow()
  if (!scopeId || !window || window.isDestroyed() || !window.isVisible() || !isPanelVisible())
    return null
  return { scopeId, window }
}
const agentCursor = new AgentCursor({
  visiblePage: () => {
    const shown = shownPanel()
    if (!shown) return null
    const view = session.withBrowserScope(shown.scopeId, () => session.activeTab()?.view)
    return view?.getVisible() ? { window: shown.window, view } : null
  },
})
/** The app origin and authenticated session file transfers use; absent in headless tests. */
let driverAppSession: session.BrowserAppSession | undefined
let driverLocalFiles: LocalFileSource | undefined
let knownSessions: BrowserKnownSessionRegistry | null = null
/** Kept so teardown can force its erasures past the settings write debounce. */
let configStore: ConfigStore | null = null

/**
 * Page states auto-handled since the last tool result (currently dismissed
 * dialogs). Attached to the next tool result so the model reacts to what
 * actually happened on the page.
 */
interface DriverScopeState {
  /** Unique state generation so teardown cannot suffer an epoch ABA race. */
  generation: number
  pendingNotices: string[]
  /** Answer for JavaScript dialogs from the running action's target tab only. */
  dialogResponse: { contents: WebContents; response: cdp.DialogResponse } | null
  takeoverActive: boolean
  takeoverDone: boolean
  takeoverResponse: string | null
  /** Invocation that currently owns the shared takeover response state. */
  takeoverInvocationEpoch: number | null
  /** Monotonic browser-tool invocation id used to supersede an abandoned takeover. */
  toolInvocationEpoch: number
  /** Exact client tool currently at the head of this scope's serialized queue. */
  activeToolCallId: string | null
  /** Rejects the active queue entry while its underlying Chromium work winds down. */
  activeToolCancel: (() => void) | null
  /**
   * Whether the active tool is an action now driving this scope's automation tab: past its wait
   * for the user, and never a read or a takeover, which leave the page to the user.
   */
  agentActing: boolean
  /** Invalidates every invocation already queued when a scope-level cancel establishes a boundary. */
  toolQueueCancellationEpoch: number
  lastTabsStateFingerprint: string | null
  toolQueue: Promise<unknown>
  /** Admissions held by queued and in-flight tools for this scope. */
  toolAdmissions: Set<symbol>
  /** Prevents detached queue entries from running after their scope is torn down. */
  disposed: boolean
  /** True while activation is the only operation that has touched this scope. */
  activationOnly: boolean
  /** Tab whose latest monotonic element refs are valid for element actions. */
  snapshotTabId: string | null
  /** Routes each snapshot ref to the frame whose page-world registry owns it. */
  snapshotTargets: Map<number, PageExecutionTarget>
  /** Monotonic ref floor shared by every frame in this browser scope. */
  nextElementRefId: number
  /** Every ref this scope issued and its frame: a later snapshot may reuse it there, and an action may still name it. */
  issuedRefTargets: Map<number, PageExecutionTarget>
  /** The same refs per page or frame, oldest first, so each page's history stays bounded. */
  issuedRefsByTarget: Map<PageExecutionTarget, Set<number>>
  /** Invalidates captures that finish after a tab/navigation/timeout race. */
  snapshotCaptureEpoch: number
  /** Cancels a timed-out multi-step action before any later native dispatch. */
  toolExecutionEpoch: number
}

/** Captures the native queue boundary before an async authorization round trip. */
export interface BrowserToolQueueBoundary {
  scopeId: string
  /** Invalidates authorization captured before a process-wide browser teardown. */
  lifecycleEpoch: number
  /** Present only when the scope already existed at capture time. */
  generation: number | null
  cancellationEpoch: number | null
  cancelled: boolean
}

let nextDriverScopeGeneration = 1
let browserToolQueueLifecycleEpoch = 0

function createDriverScopeState(): DriverScopeState {
  return {
    generation: nextDriverScopeGeneration++,
    pendingNotices: [],
    dialogResponse: null,
    takeoverActive: false,
    takeoverDone: false,
    takeoverResponse: null,
    takeoverInvocationEpoch: null,
    toolInvocationEpoch: 0,
    activeToolCallId: null,
    activeToolCancel: null,
    agentActing: false,
    toolQueueCancellationEpoch: 0,
    lastTabsStateFingerprint: null,
    toolQueue: Promise.resolve(),
    toolAdmissions: new Set(),
    disposed: false,
    activationOnly: true,
    snapshotTabId: null,
    snapshotTargets: new Map(),
    nextElementRefId: 0,
    issuedRefTargets: new Map(),
    issuedRefsByTarget: new Map(),
    snapshotCaptureEpoch: 0,
    toolExecutionEpoch: 0,
  }
}

function invalidateSnapshot(state = driverScopeState()): void {
  state.snapshotTabId = null
  state.snapshotTargets.clear()
  cancelPendingSnapshotCapture(state)
}

/**
 * Keeps the current refs but stops any in-flight capture from committing its own. A capture
 * clears the refs when it starts, so this is all a failed action with a pending observation needs.
 */
function cancelPendingSnapshotCapture(state: DriverScopeState): void {
  state.snapshotCaptureEpoch++
}

/**
 * Cross-document navigation counters, bumped by tab instrumentation. A live
 * SPA rewrites its URL with pushState/replaceState between a snapshot and the
 * input dispatched from it, so URL equality cannot distinguish "the document
 * the model saw is gone" from routine same-document churn — only a real
 * document swap increments these.
 */
const crossDocumentNavigations = new WeakMap<WebContents, number>()
const crossDocumentFrameNavigations = new WeakMap<WebContents, Map<string, number>>()

function navigationEpoch(contents: WebContents): number {
  return crossDocumentNavigations.get(contents) ?? 0
}

function frameEpochKey(processId: number, routingId: number): string {
  return `${processId}:${routingId}`
}

function frameNavigationEpoch(contents: WebContents, frame: WebFrameMain): number {
  const key = frameEpochKey(frame.processId, frame.routingId)
  return crossDocumentFrameNavigations.get(contents)?.get(key) ?? 0
}

const driverScopeStates = new Map<string, DriverScopeState>()
const driverScopeAliases = new Map<string, string>()
const activeBrowserToolAdmissions = new Set<symbol>()
const pendingBrowserToolQueueBoundaries = new Set<BrowserToolQueueBoundary>()
const CANCELLED_TOOL_TTL_MS = 5 * 60_000
const MAX_CANCELLED_TOOL_TOMBSTONES = 256
const cancelledToolCallIds = new Map<string, number>()

function pruneCancelledToolCallIds(now = Date.now()): void {
  for (const [toolCallId, expiresAt] of cancelledToolCallIds) {
    if (expiresAt > now && cancelledToolCallIds.size <= MAX_CANCELLED_TOOL_TOMBSTONES) break
    cancelledToolCallIds.delete(toolCallId)
  }
}

function isToolCallCancelled(toolCallId: string | undefined): boolean {
  if (!toolCallId) return false
  pruneCancelledToolCallIds()
  return cancelledToolCallIds.has(toolCallId)
}

function resolveDriverScopeId(scopeId: string): string {
  let resolved = scopeId
  const visited = new Set<string>()
  while (driverScopeAliases.has(resolved) && !visited.has(resolved)) {
    visited.add(resolved)
    resolved = driverScopeAliases.get(resolved) as string
  }
  return session.resolveBrowserScopeId(resolved)
}

function driverScopeState(scopeId = session.getBrowserScopeId()): DriverScopeState {
  const resolved = resolveDriverScopeId(scopeId)
  let state = driverScopeStates.get(resolved)
  if (!state) {
    state = createDriverScopeState()
    driverScopeStates.set(resolved, state)
  }
  return state
}

function reserveBrowserToolAdmission(state: DriverScopeState): symbol {
  const admission = Symbol('browser-tool-admission')
  state.toolAdmissions.add(admission)
  activeBrowserToolAdmissions.add(admission)
  return admission
}

function releaseBrowserToolAdmission(state: DriverScopeState, admission: symbol): void {
  state.toolAdmissions.delete(admission)
  activeBrowserToolAdmissions.delete(admission)
}

/** Whether any chat has a browser action queued or running in this process. */
export function isBrowserToolRunning(): boolean {
  return activeBrowserToolAdmissions.size > 0 || pendingBrowserToolQueueBoundaries.size > 0
}

function retireDriverScopeState(state: DriverScopeState): void {
  state.disposed = true
  state.toolQueueCancellationEpoch++
  state.toolInvocationEpoch++
  state.toolExecutionEpoch++
  state.activeToolCancel?.()
  state.agentActing = false
  state.takeoverActive = false
  state.takeoverDone = false
  state.takeoverResponse = null
  state.takeoverInvocationEpoch = null
  for (const admission of state.toolAdmissions) {
    activeBrowserToolAdmissions.delete(admission)
  }
  state.toolAdmissions.clear()
}

function retireAllDriverScopeStates(): void {
  browserToolQueueLifecycleEpoch++
  for (const state of driverScopeStates.values()) retireDriverScopeState(state)
  for (const boundary of pendingBrowserToolQueueBoundaries) boundary.cancelled = true
  driverScopeStates.clear()
  activeBrowserToolAdmissions.clear()
  driverScopeAliases.clear()
}

export function captureBrowserToolQueueBoundary(scopeId: string): BrowserToolQueueBoundary | null {
  const resolvedScopeId = resolveDriverScopeId(scopeId)
  const state = driverScopeStates.get(resolvedScopeId)
  if (
    activeBrowserToolAdmissions.size + pendingBrowserToolQueueBoundaries.size >=
      BROWSER_TOOL_ADMISSION_LIMITS.process ||
    (state?.toolAdmissions.size ?? 0) +
      [...pendingBrowserToolQueueBoundaries].filter(
        (boundary) => resolveDriverScopeId(boundary.scopeId) === resolvedScopeId
      ).length >=
      BROWSER_TOOL_ADMISSION_LIMITS.perScope
  ) {
    return null
  }
  const boundary: BrowserToolQueueBoundary = {
    scopeId: resolvedScopeId,
    lifecycleEpoch: browserToolQueueLifecycleEpoch,
    generation: state?.generation ?? null,
    cancellationEpoch: state?.toolQueueCancellationEpoch ?? null,
    cancelled: false,
  }
  pendingBrowserToolQueueBoundaries.add(boundary)
  return boundary
}

export function releaseBrowserToolQueueBoundary(boundary: BrowserToolQueueBoundary): void {
  pendingBrowserToolQueueBoundaries.delete(boundary)
}

function cancelPendingBrowserToolQueueBoundaries(scopeId: string): boolean {
  const resolvedScopeId = resolveDriverScopeId(scopeId)
  let cancelled = false
  for (const boundary of pendingBrowserToolQueueBoundaries) {
    if (resolveDriverScopeId(boundary.scopeId) !== resolvedScopeId) continue
    boundary.cancelled = true
    cancelled = true
  }
  return cancelled
}

function cancelBrowserToolQueueBoundaries(boundaries: readonly BrowserToolQueueBoundary[]): void {
  for (const boundary of boundaries) {
    boundary.cancelled = true
  }
}

function isBrowserToolQueueBoundaryCurrent(boundary: BrowserToolQueueBoundary): boolean {
  if (boundary.cancelled) return false
  if (boundary.lifecycleEpoch !== browserToolQueueLifecycleEpoch) return false
  if (boundary.generation === null) return true
  const state = driverScopeStates.get(resolveDriverScopeId(boundary.scopeId))
  return (
    state?.generation === boundary.generation &&
    state.toolQueueCancellationEpoch === boundary.cancellationEpoch
  )
}

function recordNotice(notice: string): void {
  const state = driverScopeState()
  state.activationOnly = false
  if (state.pendingNotices.length < 10) state.pendingNotices.push(notice)
}

/**
 * True while browser_request_takeover waits on the user. The question card on
 * the chat's takeover tool row completes it via the `takeover-done` panel action;
 * the state lives here (session-level, not in the page) so it survives
 * navigations and tab switches.
 */
function pageStateFor(contents: WebContents, tabId: string): BrowserPageState {
  const issue = session.pageIssueForContents(contents)
  const mediaPermissionRequest = session.mediaPermissionRequestForContents(contents)
  const dialog = session.pageDialogForContents(contents)
  const prompt = pagePromptForContents(contents)
  const appLaunchNotice = appLaunchNoticeForContents(contents)
  return {
    scopeId: session.getBrowserScopeId(),
    tabId,
    url: issue?.url ?? contents.getURL(),
    title: issue?.kind === 'load-error' ? '' : contents.getTitle(),
    loading: issue ? false : contents.isLoadingMainFrame(),
    canGoBack: contents.navigationHistory.canGoBack(),
    canGoForward: contents.navigationHistory.canGoForward(),
    ...(issue ? { issue } : {}),
    ...(mediaPermissionRequest ? { mediaPermissionRequest } : {}),
    ...(dialog ? { dialog } : {}),
    ...(prompt ? { prompt } : {}),
    ...(appLaunchNotice ? { appLaunchNotice } : {}),
  }
}

function pushPageState(contents: WebContents): void {
  if (contents.isDestroyed()) return
  const active = session.activeTab()
  if (active?.view.webContents !== contents) return
  driverCallbacks?.onPageState(pageStateFor(contents, active.id))
}

/**
 * Pushes the tab list to the renderer, skipping a push identical to the last.
 *
 * Every tab's load and title events call this, background tabs included, and a
 * site that rewrites its title on a timer fires them continuously — each an
 * unconditional broadcast that rebuilt the whole strip. The fingerprint drops
 * the repeats, matching what the terminal side already does with emitTabs.
 */
function pushTabsState(): void {
  const state = session.getTabsState()
  const fingerprint = JSON.stringify(state)
  const driverState = driverScopeState()
  if (fingerprint === driverState.lastTabsStateFingerprint) return
  driverState.lastTabsStateFingerprint = fingerprint
  driverCallbacks?.onTabsState(state)
}

/** Instruments a fresh tab: CDP dialog handling + page-state pushes. */
function instrumentTab(contents: WebContents): void {
  trackInputActivity(contents)
  const scopeId = session.browserScopeIdForContents(contents) ?? session.getBrowserScopeId()
  const inScope =
    <Args extends unknown[]>(fn: (...args: Args) => void) =>
    (...args: Args) =>
      session.withBrowserScope(scopeId, () => fn(...args))

  const callbacks: cdp.CdpCallbacks = {
    onDialog: inScope((dialog: cdp.PageDialog) => {
      // Any tab of the chat can raise one, so it is struck of that tab's passwords here.
      const notice = agentSecrets.redact(
        !dialog.handled
          ? `The page showed a ${dialog.type} dialog ("${dialog.message}") which could not be answered and may still be blocking the page.`
          : dialog.accepted
            ? `The page showed a ${dialog.type} dialog ("${dialog.message}") which was accepted as requested.`
            : `The page showed a ${dialog.type} dialog ("${dialog.message}") which was dismissed. If the task needs it accepted, repeat the same action with dialog: {"accept": true}.`,
        contents
      )
      recordNotice(notice)
    }),
    dialogResponse: () =>
      session.withBrowserScope(scopeId, () => {
        const requested = driverScopeState().dialogResponse
        return requested?.contents === contents ? requested.response : null
      }),
    claimUserDialog: () =>
      session.withBrowserScope(scopeId, () => session.claimUserDialog(contents)),
    onDialogClosed: inScope(() => session.notePageDialogClosed(contents)),
    claimUserLeave: () => session.withBrowserScope(scopeId, () => session.claimUserLeave(contents)),
  }
  void (async () => {
    let lastError: unknown
    for (let attempt = 0; attempt < 3 && !contents.isDestroyed(); attempt++) {
      try {
        await cdp.ensureInstrumented(contents, callbacks)
        await session.withBrowserScope(scopeId, () =>
          cdp.setColorScheme(contents, session.getBrowserTheme())
        )
        return
      } catch (error) {
        lastError = error
        if (attempt < 2) await sleep(250 * 2 ** attempt)
      }
    }
    logger.warn('CDP instrumentation failed after retries', {
      error: getErrorMessage(lastError),
    })
  })()
  contents.on(
    'did-navigate',
    inScope(() => {
      crossDocumentNavigations.set(contents, navigationEpoch(contents) + 1)
      if (session.automationTab()?.view.webContents === contents) {
        invalidateSnapshot()
      }
      knownSessions?.noteTopLevelNavigation(contents.getURL())
      pushPageState(contents)
      pushTabsState()
    })
  )
  // A failed navigation commits an error page and reports it here. A plain
  // did-fail-load also fires when a committed page's body is cut short, which
  // leaves that page rendered, as Chrome does.
  contents.on(
    'did-fail-provisional-load',
    inScope((_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
      if (!isMainFrame || errorCode === 0 || errorCode === -3) return
      session.recordPageLoadFailure(contents, {
        kind: 'load-error',
        code: errorCode,
        description: errorDescription,
        url: agentSecrets.redact(validatedURL || contents.getURL(), contents),
      })
    })
  )
  contents.on(
    'did-frame-navigate',
    inScope(
      (_event, _url, _httpResponseCode, _httpStatusText, _isMainFrame, processId, routingId) => {
        const frames = crossDocumentFrameNavigations.get(contents) ?? new Map<string, number>()
        const key = frameEpochKey(processId, routingId)
        frames.set(key, (frames.get(key) ?? 0) + 1)
        crossDocumentFrameNavigations.set(contents, frames)
      }
    )
  )
  // Same-document navigation deliberately does NOT invalidate the snapshot: a
  // live SPA (Slack) pushStates continuously, and invalidating here made every
  // ref die between snapshot and act. Element-level identity checks and the
  // in-page ref resolver keep individual actions honest instead.
  for (const event of [
    'did-navigate-in-page',
    'page-title-updated',
    'did-finish-load',
    'did-start-loading',
    'did-stop-loading',
  ] as const) {
    contents.on(
      event as 'did-navigate',
      inScope(() => {
        pushPageState(contents)
        pushTabsState()
      })
    )
  }
  contents.on('audio-state-changed', inScope(pushTabsState))
  // A load error clears when the next document starts, not when the spinner does: a navigation
  // started while the error page is still loading never starts the spinner again.
  contents.on(
    'did-start-navigation',
    inScope(
      ({ isMainFrame, isSameDocument }: Electron.WebContentsDidStartNavigationEventParams) => {
        if (isMainFrame && !isSameDocument) session.notePageLoadStarted(contents)
      }
    )
  )
  driverCallbacks?.onSessionStatus(true, scopeId)
}

export function initDriver(
  callbacks: DriverCallbacks,
  getMainWindow: () => BrowserWindow | null,
  config?: ConfigStore,
  persistence?: BrowserSessionPersistence,
  downloadSettings?: session.BrowserDownloadSettings,
  appSession?: session.BrowserAppSession,
  localFiles?: LocalFileSource
): void {
  driverCallbacks = callbacks
  driverAppSession = appSession
  driverLocalFiles = localFiles
  void discardStagedUploads().catch(() => {})
  knownSessions = config ? new BrowserKnownSessionRegistry(config) : null
  configStore = config ?? null
  // The rest of this module's state is per-session too. Left behind, a new
  // session inherits the previous one's pending notices, a takeover still
  // waiting on a user who is gone, and a fingerprint that suppresses its very
  // first tab push as a duplicate.
  retireAllDriverScopeStates()
  cancelledToolCallIds.clear()
  // The serialization chain, too. A takeover from the previous session can sit
  // unresolved indefinitely, and its `takeoverDone` flag is reset above — so
  // leaving the old chain head in place would queue the new session's first
  // tool call behind a promise nothing can ever settle.
  initFillCoordinator({
    pickerHost: (contents, bounds) => {
      const shown = shownPanel()
      if (!shown) return null
      const { scopeId, window } = shown
      return session.withBrowserScope(scopeId, () => {
        const tab = session.activeTab()
        if (!tab || tab.view.webContents !== contents || !tab.view.getVisible()) return null
        const panel = tab.view.getBounds()
        const content = window.getContentBounds()
        const zoom = contents.getZoomFactor()
        if (
          bounds.x + bounds.width <= 0 ||
          bounds.y + bounds.height <= 0 ||
          bounds.x * zoom >= panel.width ||
          bounds.y * zoom >= panel.height
        )
          return null
        return {
          window,
          anchor: {
            x: content.x + panel.x + bounds.x * zoom,
            y: content.y + panel.y + bounds.y * zoom,
            width: bounds.width * zoom,
            height: bounds.height * zoom,
          },
        }
      })
    },
    promptHost: (requestedScopeId) => {
      const shown = shownPanel()
      if (!shown) return null
      const { scopeId, window } = shown
      // A chat's request is asked over that chat's own panel, never over another chat's page.
      if (requestedScopeId && session.resolveBrowserScopeId(requestedScopeId) !== scopeId)
        return null
      const tab = session.withBrowserScope(scopeId, () => session.activeTab())
      if (!tab?.view.getVisible()) return null
      const panel = tab.view.getBounds()
      const content = window.getContentBounds()
      return {
        window,
        anchor: { x: content.x + panel.x, y: content.y + panel.y, width: panel.width, height: 0 },
      }
    },
    // A key the agent pressed is not the user choosing a login, even though Chromium trusts it.
    // Only the tab an action drives counts: the user keeps their list in every other tab, and in
    // this one while the agent reads, waits for them, or has handed them the page.
    agentActing: (contents) => {
      if (cdp.isDispatchingAgentInput(contents)) return true
      const scopeId = session.browserScopeIdForContents(contents)
      if (!scopeId || !driverScopeStates.get(resolveDriverScopeId(scopeId))?.agentActing) {
        return false
      }
      return (
        session.withBrowserScope(scopeId, () => session.automationTab())?.view.webContents ===
        contents
      )
    },
    openPasswordSettings: () => {
      const scopeId = session.getActiveBrowserScopeId()
      const window = panelWindow()
      if (!scopeId || !window || window.isDestroyed()) return
      window.webContents.send('browser-agent:toolbar-command', 'passwords', scopeId)
    },
    getActiveContents: (scopeId) => {
      const activeScopeId = session.getActiveBrowserScopeId()
      if (!activeScopeId) return null
      const requestedScopeId = session.resolveBrowserScopeId(scopeId ?? activeScopeId)
      if (requestedScopeId !== activeScopeId) return null
      return session.withBrowserScope(
        requestedScopeId,
        () => session.activeTab()?.view.webContents ?? null
      )
    },
    scopeOwnsContents: (scopeId, contents) =>
      session.resolveBrowserScopeId(scopeId) === session.browserScopeIdForContents(contents),
    onAvailabilityChanged: (available, contents) => {
      const scopeId = contents
        ? session.browserScopeIdForContents(contents)
        : session.getActiveBrowserScopeId()
      if (scopeId) callbacks.onFillAvailability(available, scopeId)
    },
  })
  cdp.observeAgentInput({
    pointer: (contents, x, y, press) => agentCursor.show(contents, x, y, press),
    typing: (contents) => agentCursor.typing(contents),
  })
  session.initSession(
    {
      onPanelGeometryChanged: () => {
        fillCoordinator()?.followPanel()
        agentCursor.hide()
      },
      onSessionClosed: () => {
        driverCallbacks?.onSessionStatus(false, session.getBrowserScopeId())
      },
      onTabCreated: instrumentTab,
      onTabNavigated: (contents, sameDocument) =>
        fillCoordinator()?.noteNavigation(contents, sameDocument),
      onTabClosed: (contents) => fillCoordinator()?.forget(contents),
      onActiveTabChanged: (contents) => {
        invalidateSnapshot()
        pushPageState(contents)
        // The fill affordance belongs to whichever page is in front.
        void fillCoordinator()?.refreshAvailability(true)
      },
      onPageStateChanged: pushPageState,
      onTabsChanged: pushTabsState,
      onTabThemeChanged: (contents, theme) => {
        void cdp.setColorScheme(contents, theme).catch((error) => {
          logger.warn('Could not update browser tab theme', {
            error: getErrorMessage(error),
          })
        })
      },
      onDownloadsChanged: (state) => callbacks.onDownloadsChanged?.(state),
      onAgentNotice: recordNotice,
    },
    getMainWindow,
    persistence,
    downloadSettings,
    appSession
  )
}

/** Opens the browser's native overflow menu above the embedded page. */
export function showToolbarMenu(
  scopeId: string,
  ownerWindow: BrowserWindow,
  anchor: { x: number; y: number }
): boolean {
  if (ownerWindow.isDestroyed()) return false
  const resolved = session.resolveBrowserScopeId(scopeId)
  const tab = session.withBrowserScope(resolved, () => session.activeTab())
  const contents = tab?.view.webContents
  const pageAvailable = Boolean(contents && !contents.isDestroyed())
  const zoomFactor = pageAvailable
    ? (contents?.getZoomFactor() ?? BASE_ZOOM_FACTOR)
    : BASE_ZOOM_FACTOR
  const zoomIn = steppedZoomFactor(zoomFactor, 1)
  const zoomOut = steppedZoomFactor(zoomFactor, -1)
  const muted = pageAvailable && Boolean(contents?.isAudioMuted())
  const audible = pageAvailable && Boolean(contents?.isCurrentlyAudible())
  const sendCommand = (command: BrowserToolbarCommand) => {
    if (ownerWindow.isDestroyed()) return
    ownerWindow.webContents.send('browser-agent:toolbar-command', command, resolved)
  }
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'Find in page',
      accelerator: 'CommandOrControl+F',
      enabled: pageAvailable,
      click: () => {
        if (!ownerWindow.isDestroyed()) {
          ownerWindow.webContents.send('browser-agent:open-find', resolved)
        }
      },
    },
    {
      label: 'Ask about this page',
      accelerator: 'CommandOrControl+E',
      enabled: pageAvailable,
      click: () => {
        if (contents && !contents.isDestroyed()) void session.addPageToChat(contents)
      },
    },
    ...(tab && (audible || muted)
      ? [
          {
            label: muted ? 'Unmute tab' : 'Mute tab',
            click: () =>
              session.withBrowserScope(resolved, () => session.setTabAudioMuted(tab.id, !muted)),
          },
        ]
      : []),
    { type: 'separator' },
    {
      label: 'Zoom in',
      accelerator: 'CommandOrControl+Plus',
      enabled: pageAvailable && zoomIn !== zoomFactor,
      click: () => contents?.setZoomFactor(zoomIn),
    },
    {
      label: 'Zoom out',
      accelerator: 'CommandOrControl+-',
      enabled: pageAvailable && zoomOut !== zoomFactor,
      click: () => contents?.setZoomFactor(zoomOut),
    },
    {
      label: 'Actual size',
      accelerator: 'CommandOrControl+0',
      enabled: pageAvailable && zoomFactor !== BASE_ZOOM_FACTOR,
      click: () => contents?.setZoomFactor(BASE_ZOOM_FACTOR),
    },
    { type: 'separator' },
    {
      label: 'Fill saved password',
      enabled: pageAvailable,
      click: () => {
        void fillCoordinator()?.showChooser(ownerWindow, anchor, resolved)
      },
    },
    { label: 'Passwords', click: () => sendCommand('passwords') },
    ...(desktopFeatures(process.platform).browserImport
      ? [{ label: 'Import passwords', click: () => sendCommand('import') }]
      : []),
    { type: 'separator' },
    { label: 'Browser settings', click: () => sendCommand('browser-settings') },
  ]
  Menu.buildFromTemplate(template).popup({
    window: ownerWindow,
    x: Math.round(anchor.x),
    y: Math.round(anchor.y),
  })
  return true
}

/** Activates a chat's isolated browser state and publishes its current header. */
export function activateBrowserScope(scopeId: string): string {
  const resolved = session.activateBrowserScope(scopeId)
  driverScopeState(resolved)
  session.withBrowserScope(resolved, () => {
    pushTabsState()
    const active = session.activeTab()
    if (active) pushPageState(active.view.webContents)
    driverCallbacks?.onSessionStatus(session.hasSession(), resolved)
  })
  // Availability is scoped UI state. Replay it on every chat activation even
  // when its boolean matches the chat that previously owned the compositor.
  void fillCoordinator()?.refreshAvailability(true)
  return resolved
}

/**
 * Materializes a lazily activated chat without changing which chat owns the
 * singleton compositor. Used before page-dependent tools so persisted tabs can
 * wake even while their resource panel is hidden.
 */
export function restoreBrowserScope(scopeId: string): BrowserTabsState {
  const resolved = resolveDriverScopeId(scopeId)
  if (session.isBrowserScopeSuspended(resolved)) {
    return session.withBrowserScope(resolved, () => session.peekTabsState())
  }
  const state = driverScopeState(resolved)
  return session.withBrowserScope(resolved, () => {
    session.restoreBrowserSession()
    const tabs = session.peekTabsState()
    // Only a scope that actually holds pages is material; one restored empty
    // stays adoptable by a pending chat migrating onto its id.
    if (tabs.tabs.length > 0) state.activationOnly = false
    return tabs
  })
}

/** Whether a chat's browser has a live page for a tool to act on. */
export function hasBrowserScopeSession(scopeId: string): boolean {
  const resolved = resolveDriverScopeId(scopeId)
  return session.withBrowserScope(resolved, () => session.hasSession())
}

/** Moves pending-new-chat driver and tab state to the server-issued chat id. */
export function migrateBrowserScope(fromScopeId: string, toScopeId: string): boolean {
  const from = resolveDriverScopeId(fromScopeId)
  const to = resolveDriverScopeId(toScopeId)
  if (from === to) return true
  const state = driverScopeStates.get(from)
  const destinationState = driverScopeStates.get(to)
  const sourceBoundaries = [...pendingBrowserToolQueueBoundaries].filter(
    (boundary) => resolveDriverScopeId(boundary.scopeId) === from
  )
  const destinationBoundaries = [...pendingBrowserToolQueueBoundaries].filter(
    (boundary) => resolveDriverScopeId(boundary.scopeId) === to
  )
  if (destinationState && !destinationState.activationOnly) return false
  if (!session.migrateBrowserScope(from, to)) return false
  for (const boundary of sourceBoundaries) boundary.scopeId = to
  cancelBrowserToolQueueBoundaries(destinationBoundaries)
  if (destinationState) {
    retireDriverScopeState(destinationState)
    driverScopeStates.delete(to)
  }
  if (state) {
    driverScopeStates.delete(from)
    driverScopeStates.set(to, state)
  }
  driverScopeAliases.set(from, to)
  return true
}

export function disposeBrowserScope(scopeId: string): void {
  const wasAlias = session.resolveBrowserScopeId(scopeId) !== scopeId
  const resolved = resolveDriverScopeId(scopeId)
  session.disposeBrowserScope(scopeId)
  if (wasAlias) {
    return
  }

  cancelPendingBrowserToolQueueBoundaries(resolved)
  const state = driverScopeStates.get(resolved)
  if (state) retireDriverScopeState(state)
  driverScopeStates.delete(resolved)
  void discardStagedUploads(resolved).catch(() => {})
  for (const [alias, target] of driverScopeAliases) {
    if (alias === resolved || resolveDriverScopeId(target) === resolved) {
      driverScopeAliases.delete(alias)
    }
  }
}

/**
 * Stops one soft-deleted chat's live browser while retaining its persisted
 * strip. Driver-only notices and takeover state are intentionally ephemeral;
 * a restored chat receives fresh WebContents and a fresh automation queue.
 */
export function suspendBrowserScope(scopeId: string): boolean {
  const resolved = resolveDriverScopeId(scopeId)
  if (!session.suspendBrowserScope(resolved)) return false
  cancelPendingBrowserToolQueueBoundaries(resolved)
  const state = driverScopeStates.get(resolved)
  if (state) retireDriverScopeState(state)
  driverScopeStates.delete(resolved)
  return true
}

/** Websites the built-in browser visited recently, for Home's recently visited row. */
export function getRecentSites(): BrowserRecentSitesState {
  return knownSessions ? knownSessions.recentSites() : { sites: [] }
}

export async function getKnownSessions(): Promise<BrowserKnownSessionsState> {
  if (!knownSessions) return { sessions: [] }
  const cookieSignals = await session.listAgentCookieSignals()
  return knownSessions.list(cookieSignals)
}

/**
 * Cookies, site storage, cache, and the remembered browsing trail.
 *
 * Saved passwords are deliberately NOT touched. "Clear browsing data" is about
 * signing out of websites, and a user who wanted to erase their password vault
 * would have to say so separately — silently taking their credentials with it
 * would be a destructive surprise.
 */
export async function clearBrowsingData(
  kinds: readonly BrowserDataKind[] = BROWSER_DATA_KINDS
): Promise<void> {
  // The remembered browsing trail is the local mirror of the cookie jar, so it
  // goes when cookies do and stays when they do not.
  const settingsCleared = !kinds.includes('cookies') || knownSessions?.clear() !== false
  await session.clearAgentData(kinds)
  if (!settingsCleared) throw new Error('Browser settings could not be erased')
}

/**
 * Everything the embedded browser holds for the signed-in user, including the
 * credential vault. This is the Sim sign-out path: a different account signing
 * in on the same machine must not inherit the previous user's sessions or
 * passwords.
 */
export interface ClearBrowserProfileOptions {
  /** The server picker will replace the blocked settings file immediately after profile erasure. */
  settingsPersistence: 'required' | 'server-repair'
}

export async function clearBrowserProfile(
  options: ClearBrowserProfileOptions = { settingsPersistence: 'required' }
): Promise<void> {
  retireAllDriverScopeStates()
  const settingsCleared = knownSessions?.clear() !== false
  const outcomes = await Promise.allSettled([session.clearProfileStorage(), clearCredentials()])
  // Last, covering the saved tab list `clearProfileStorage` just emptied.
  // Settings writes coalesce, and an erasure that is still sitting in that
  // window when the process dies leaves the previous account's data on disk
  // after sign-out already told the user it was gone.
  if (
    (!settingsCleared || configStore?.flush() === false) &&
    options.settingsPersistence === 'required'
  ) {
    outcomes.push({ status: 'rejected', reason: new Error('Browser settings could not be erased') })
  }
  const failures = outcomes.flatMap((outcome) =>
    outcome.status === 'rejected' ? [outcome.reason] : []
  )
  if (failures.length > 0) {
    throw new AggregateError(failures, 'Browser profile teardown was incomplete.')
  }
}

/** Stops every authorized or queued browser action before closing its live pages. */
export function closeBrowserSession(): void {
  retireAllDriverScopeStates()
  session.closeSession()
  void discardStagedUploads().catch(() => {})
}

function str(params: Record<string, unknown>, key: string): string | undefined {
  const value = params[key]
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function num(params: Record<string, unknown>, key: string): number | undefined {
  const value = params[key]
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return parsed
  }
  return undefined
}

/**
 * Bounds native execution after a call reaches the head of its serialized
 * scope queue. The renderer separately budgets authorization, queueing, and
 * bridge delivery around this watchdog.
 */
export function browserToolWatchdogMs(
  tool: BrowserToolName,
  params: Record<string, unknown>
): number | null {
  if (tool === 'browser_request_takeover') return null
  if (
    tool === 'browser_navigate' ||
    tool === 'browser_open_url' ||
    tool === 'browser_go_back' ||
    tool === 'browser_go_forward' ||
    tool === 'browser_reload' ||
    tool === 'browser_open_tab' ||
    tool === 'browser_switch_tab' ||
    tool === 'browser_upload_file' ||
    tool === 'browser_save_download' ||
    tool === 'browser_batch' ||
    // May wait on the user to allow signing in to the site.
    tool === 'browser_fill_saved_login'
  ) {
    return BROWSER_NAVIGATION_NATIVE_WATCHDOG_MS
  }
  if (tool === 'browser_wait_for') {
    // A wait ends with a snapshot, which gets the same budget a standalone snapshot does.
    const requested = normalizeBrowserWaitForTimeoutMs(params.timeoutMs)
    return requested + WAIT_FOR_TOOL_WATCHDOG_GRACE_MS + DEFAULT_TOOL_WATCHDOG_MS
  }
  return DEFAULT_TOOL_WATCHDOG_MS
}

function requireStr(params: Record<string, unknown>, key: string): string {
  const value = str(params, key)
  if (value === undefined) throw new ToolError(`Missing required parameter "${key}"`)
  return value
}

function requireNum(params: Record<string, unknown>, key: string): number {
  const value = num(params, key)
  if (value === undefined) throw new ToolError(`Missing required numeric parameter "${key}"`)
  return value
}

const POINTER_BUTTONS: ReadonlySet<string> = new Set(['left', 'right', 'middle'])
/** Enough to walk a slider or list by keyboard in one call without flooding the page. */
const MAX_KEY_REPEAT = 50

/** Longest press-and-hold a click may request; well inside the click tool's watchdog. */
const MAX_POINTER_HOLD_MS = 10_000

/** The optional click gesture shared by `browser_click` and `browser_click_at`. */
function pointerClick(params: Record<string, unknown>): cdp.PointerClick {
  const button = str(params, 'button') ?? 'left'
  if (!POINTER_BUTTONS.has(button)) throw new ToolError('button must be left, right, or middle.')
  const clickCount = num(params, 'clickCount') ?? 1
  if (clickCount !== 1 && clickCount !== 2 && clickCount !== 3) {
    throw new ToolError('clickCount must be 1 (click), 2 (double-click), or 3 (triple-click).')
  }
  const names = params.modifiers ?? []
  if (!Array.isArray(names) || names.length > 4 || names.some((name) => typeof name !== 'string')) {
    throw new ToolError('modifiers must be a list of modifier names such as ["Shift"] or ["Mod"].')
  }
  const holdMs = num(params, 'holdMs') ?? 0
  if (!Number.isInteger(holdMs) || holdMs < 0 || holdMs > MAX_POINTER_HOLD_MS) {
    throw new ToolError(
      `holdMs must be a whole number of milliseconds from 0 to ${MAX_POINTER_HOLD_MS}.`
    )
  }
  if (holdMs > 0 && clickCount !== 1) {
    throw new ToolError('holdMs applies to a single press; use clickCount 1.')
  }
  return {
    button: button as cdp.PointerClick['button'],
    clickCount,
    modifiers: cdpModifiers(parseModifiers(names)),
    holdMs,
  }
}

const NOTHING_RENDERED_AT_POINT =
  "Nothing is rendered at that point. Coordinates are CSS pixels in the current viewport — when reading them off a browser_screenshot, follow its caption's X/Y coordinate mapping and crop origin."

const MAX_POINTER_PATH_POINTS = 20
/** Longest timed pointer movement; well inside the pointer tools' watchdog. */
const MAX_POINTER_PATH_MS = 10_000

/** The optional pointer route shared by `browser_drag` and coordinate `browser_hover`. */
function pointerPath(params: Record<string, unknown>): cdp.PointerPath {
  const rawVia = params.via ?? []
  if (!Array.isArray(rawVia) || rawVia.length > MAX_POINTER_PATH_POINTS) {
    throw new ToolError(
      `via must be a list of at most ${MAX_POINTER_PATH_POINTS} {x, y} viewport points.`
    )
  }
  const via = rawVia.map((point) => {
    const x = isRecordLike(point) ? point.x : undefined
    const y = isRecordLike(point) ? point.y : undefined
    if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x + y)) {
      throw new ToolError('Each via point must be {x, y} in CSS viewport pixels.')
    }
    return { x, y }
  })
  const durationMs = params.durationMs ?? null
  if (
    durationMs !== null &&
    (typeof durationMs !== 'number' ||
      !Number.isInteger(durationMs) ||
      durationMs < 0 ||
      durationMs > MAX_POINTER_PATH_MS)
  ) {
    throw new ToolError(
      `durationMs must be a whole number of milliseconds from 0 to ${MAX_POINTER_PATH_MS}.`
    )
  }
  return { via, durationMs }
}

/** The exact client tool call executing now; the app binds file transfers to it. */
function requireActiveToolCallId(): string {
  const toolCallId = driverScopeState().activeToolCallId
  if (!toolCallId) throw new ToolError('This browser action has no tool call to authorize it.')
  return toolCallId
}

function uploadPaths(params: Record<string, unknown>): string[] {
  const paths = params.paths
  if (
    !Array.isArray(paths) ||
    paths.length === 0 ||
    paths.length > BROWSER_UPLOAD_MAX_FILES ||
    paths.some((path) => typeof path !== 'string' || path.trim() === '' || path.length > 1024)
  ) {
    throw new ToolError(
      `paths must list 1 to ${BROWSER_UPLOAD_MAX_FILES} file paths (files/…, uploads/…, or user-local/…).`
    )
  }
  return paths as string[]
}

function isPrimaryClick(click: cdp.PointerClick): boolean {
  return (
    click.button === 'left' && click.clickCount === 1 && click.modifiers === 0 && click.holdMs === 0
  )
}

const DIALOG_ANSWERING_TOOLS: ReadonlySet<BrowserToolName> = new Set([
  'browser_click',
  'browser_click_at',
  'browser_press_key',
  'browser_type',
])

/** The optional answer for JavaScript dialogs an action opens; absent means dismiss. */
function dialogResponse(
  tool: BrowserToolName,
  params: Record<string, unknown>
): cdp.DialogResponse | null {
  const value = params.dialog
  if (value === undefined) return null
  if (
    !DIALOG_ANSWERING_TOOLS.has(tool) ||
    !isRecordLike(value) ||
    typeof value.accept !== 'boolean' ||
    Object.keys(value).some((key) => key !== 'accept')
  ) {
    throw new ToolError(
      'dialog must be {accept: boolean} on browser_click, browser_click_at, browser_press_key, or browser_type.'
    )
  }
  return { accept: value.accept }
}

function browserElementStateMatches(
  targetState: Record<string, unknown>,
  requestedState: BrowserWaitElementState
): boolean {
  const present = targetState.present === true
  const rendered = targetState.rendered === true
  const checked =
    targetState.checked === 'mixed' || targetState.ariaChecked === 'mixed'
      ? undefined
      : typeof targetState.checked === 'boolean'
        ? targetState.checked
        : targetState.ariaChecked === 'true' || targetState.ariaPressed === 'true'
          ? true
          : targetState.ariaChecked === 'false' || targetState.ariaPressed === 'false'
            ? false
            : undefined
  const expanded =
    typeof targetState.open === 'boolean'
      ? targetState.open
      : targetState.ariaExpanded === 'true'
        ? true
        : targetState.ariaExpanded === 'false'
          ? false
          : undefined
  const selected =
    typeof targetState.selected === 'boolean'
      ? targetState.selected
      : targetState.ariaSelected === 'true'
        ? true
        : targetState.ariaSelected === 'false'
          ? false
          : undefined

  switch (requestedState) {
    case 'attached':
      return present
    case 'detached':
      return !present
    case 'visible':
      return present && rendered
    case 'hidden':
      return !present || !rendered || targetState.hidden === true
    case 'enabled':
      return present && targetState.disabled !== true
    case 'disabled':
      return present && targetState.disabled === true
    case 'checked':
      return present && checked === true
    case 'unchecked':
      return present && checked === false
    case 'expanded':
      return present && expanded === true
    case 'collapsed':
      return present && expanded === false
    case 'selected':
      return present && selected === true
    case 'unselected':
      return present && selected === false
  }
}

/**
 * Serializes a self-contained page function with JSON-encoded arguments.
 * Root and child frames share a persistent CDP isolated world, so snapshot refs
 * and retained DOM handles have the same execution context. Page scripts cannot
 * replace its registry or built-ins. Test doubles without an immutable frame id
 * retain the executeJavaScript fallback.
 */
async function execInPage<Args extends unknown[], Result>(
  target: PageExecutionTarget,
  fn: (...args: Args) => Result,
  args: Args,
  userGesture = false,
  notAfter?: number
): Promise<Result> {
  const url = 'getURL' in target ? target.getURL() : target.url
  if ('getURL' in target && (url === '' || url === 'about:blank')) {
    throw new ToolError(
      'The active tab is blank. Call browser_navigate before using page inspection or interaction tools.'
    )
  }
  const invocation = serializePageCall(fn as (...args: never[]) => unknown, args)
  const expression =
    typeof notAfter === 'number'
      ? `(Date.now() >= ${Math.floor(notAfter)} ? ({error: "expired"}) : ${invocation})`
      : invocation
  try {
    const frame = 'getURL' in target ? target.mainFrame : target
    if (frame && typeof frame.frameTreeNodeId === 'number') {
      const contents = 'getURL' in target ? target : session.automationTab()?.view.webContents
      if (
        !contents ||
        contents.isDestroyed() ||
        !contents.mainFrame.framesInSubtree.includes(frame)
      ) {
        throw new Error('The frame no longer belongs to the active browser tab')
      }
      if (userGesture) session.noteAgentGesture(contents)
      return (await cdp.evaluateInIsolatedFrame(contents, frame, expression, userGesture)) as Result
    }
    /** Unit-test frame doubles omit Electron's immutable frameTreeNodeId. */
    return (await target.executeJavaScript(expression, userGesture)) as Result
  } catch (error) {
    const message = getErrorMessage(error)
    throw new ToolError(
      `Cannot act on this page (${message}). Browser-internal pages cannot be automated — ` +
        'navigate to a regular website first.'
    )
  }
}

/**
 * The completion endpoint ultimately stores browser results as Postgres jsonb.
 * JavaScript strings may contain NUL or lone UTF-16 surrogates that JSON can
 * spell but Postgres cannot store as text. Normalize them at the native bridge
 * boundary so one hostile title/label cannot strand the async checkpoint.
 */
function sanitizeBrowserResult(
  value: unknown,
  source: WebContents | undefined,
  seen = new WeakSet<object>(),
  depth = 0,
  fieldName = ''
): unknown {
  if (typeof value === 'string') {
    const screenshot = fieldName === 'dataUrl' && value.startsWith('data:image/')
    // Redacted before this cut, so it never leaves part of a password behind; a page read that
    // cut a value earlier loses it whole. Pixels are beyond text redaction.
    const text = screenshot ? value : agentSecrets.redact(value, source)
    const maxLength =
      fieldName === 'title'
        ? 500
        : fieldName === 'url'
          ? 4096
          : fieldName === 'error' || fieldName === 'note'
            ? 4000
            : fieldName === 'outline'
              ? 500_000
              : fieldName === 'text'
                ? 30_000
                : screenshot
                  ? 8_000_000
                  : 100_000
    let clean = ''
    for (let index = 0; index < text.length && clean.length < maxLength; index++) {
      const code = text.charCodeAt(index)
      if (code === 0) {
        clean += '\uFFFD'
      } else if (code >= 0xd800 && code <= 0xdbff) {
        const next = text.charCodeAt(index + 1)
        if (next >= 0xdc00 && next <= 0xdfff) {
          if (clean.length + 2 > maxLength) break
          clean += text[index] + text[index + 1]
          index++
        } else {
          clean += '\uFFFD'
        }
      } else {
        clean += code >= 0xdc00 && code <= 0xdfff ? '\uFFFD' : text[index]
      }
    }
    return clean
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint') return value.toString()
  if (value === null || typeof value !== 'object') return value
  if (depth >= 40 || seen.has(value)) return '[unserializable browser result]'
  seen.add(value)
  if (Array.isArray(value)) {
    const result = value
      .slice(0, 2000)
      .map((entry) => sanitizeBrowserResult(entry, source, seen, depth + 1, fieldName))
    seen.delete(value)
    return result
  }
  const result: Record<string, unknown> = Object.create(null)
  for (const [key, entry] of Object.entries(value).slice(0, 2000)) {
    const safeKey = String(sanitizeBrowserResult(key, source, undefined, 0, 'title'))
    result[safeKey] = sanitizeBrowserResult(entry, source, seen, depth + 1, safeKey)
  }
  seen.delete(value)
  return result
}

/**
 * Covers focusing, clicking, and typing: the agent never types a password. It
 * can fill a login the user saved, which it never sees, or the user can enter
 * credentials in the visible embedded browser before the agent resumes.
 */
const PASSWORD_REFUSAL =
  'Refusing to act on a password field. If your tools include one that signs in with a login the user saved, use it on this field; otherwise ask the user to enter their credentials in the visible browser, then take a fresh browser_snapshot.'

/** Maps sentinel `{ error: ... }` results from injected functions to ToolErrors. */
const FILE_INPUT_REFUSAL =
  'Clicking a file input opens a native file chooser the browser agent cannot complete. Use browser_upload_file with this element and the files to attach.'

function unwrapPageResult(result: unknown): unknown {
  if (isRecordLike(result) && 'error' in result) {
    const code = (result as { error: string }).error
    if (code === 'stale') {
      const reason =
        isRecordLike(result) && typeof result.reason === 'string' && result.reason
          ? result.reason
          : 'the page changed since the last snapshot'
      throw new ToolError(
        `That element id is stale (${reason}). Call browser_snapshot again and use a fresh id.`
      )
    }
    if (code === 'password') {
      throw new ToolError(PASSWORD_REFUSAL)
    }
    if (code === 'file-input') {
      throw new ToolError(FILE_INPUT_REFUSAL)
    }
    if (code === 'no-file-input') {
      throw new ToolError(
        'No file input belongs to that element. Target the file input, its label, or the upload button or drop zone that contains it.'
      )
    }
    if (code === 'ambiguous-file-input') {
      throw new ToolError(
        'That element contains several file inputs. Target the specific upload control or its file input.'
      )
    }
    if (code === 'expired') {
      throw new ToolError('This browser action expired before it could change the page.')
    }
    if (code === 'not-visible') {
      throw new ToolError(
        'That element is no longer visibly rendered. Take a fresh browser_snapshot and use its current field or control.'
      )
    }
    if (code === 'obstructed') {
      const blocker = String((result as { blocker?: unknown }).blocker || 'another element')
      const controls = toArray((result as { blockerControls?: unknown }).blockerControls)
        .map(toRecord)
        .filter((control) => typeof control.id === 'number')
        .map((control) => `[ref=${control.id}] "${String(control.name ?? '')}"`)
      throw new ToolError(
        controls.length > 0
          ? `That element is covered by ${blocker}. The overlay's controls in the current snapshot: ${controls.join(', ')}. Dismiss it with one of those, then retry the same id.`
          : `That element is covered by ${blocker}. Close or move the overlay, then take a fresh browser_snapshot.`
      )
    }
    if (code === 'nested-control') {
      const blocker = String((result as { blocker?: unknown }).blocker || 'a nested control')
      const controlId = (result as { controlId?: unknown }).controlId
      throw new ToolError(
        typeof controlId === 'number'
          ? `The point you targeted lands on ${blocker} [ref=${controlId}], which is its own control inside that element — nothing is covering it. Use id ${controlId} if that is the control you want; otherwise target the element through a part that is not a separate control.`
          : `The point you targeted lands on ${blocker}, which is its own control inside that element — nothing is covering it. Take a fresh browser_snapshot and use the id of the control you actually want.`
      )
    }
    if (code === 'suggestions-open') {
      throw new ToolError(
        'That editable field is already focused and covered by its own suggestions popup. Use browser_type on the same element; do not dismiss the popup first.'
      )
    }
    if (code === 'not-editable') {
      const tag = isRecordLike(result) ? String(result.elementTag ?? '') : ''
      const role = isRecordLike(result) ? String(result.elementRole ?? '') : ''
      const described = [tag ? `<${tag}>` : '', role ? `role="${role}"` : '']
        .filter(Boolean)
        .join(' ')
      throw new ToolError(
        `That element is not a text input${described ? ` (it is ${described})` : ''} — take a fresh browser_snapshot and target the editable field itself.`
      )
    }
    if (code === 'outside-viewport') {
      throw new ToolError(
        "That point is outside the visible viewport. Coordinates are CSS pixels within the current viewport — when reading them off a browser_screenshot, follow its caption's X/Y coordinate mapping and crop origin, and scroll the target into view first."
      )
    }
    if (code === 'ambiguous-editable') {
      const candidates =
        isRecordLike(result) && Array.isArray(result.candidates)
          ? result.candidates.map(String).filter(Boolean)
          : []
      throw new ToolError(
        `That composite control contains multiple editable fields${
          candidates.length > 0 ? ` (${candidates.join(', ')})` : ''
        }. Take a fresh browser_snapshot and target the exact field.`
      )
    }
    if (code === 'different') {
      throw new ToolError(
        'A different field took focus before the action. No text was entered; take a fresh browser_snapshot and try again.'
      )
    }
    if (code === 'disabled') {
      throw new ToolError('That control is disabled and cannot be operated by the user.')
    }
    if (code === 'readonly') {
      throw new ToolError('That field is read-only and cannot be changed.')
    }
    if (code === 'not-select') {
      throw new ToolError('That element is not a <select> dropdown.')
    }
    if (code === 'not-checkable') {
      throw new ToolError(
        'That element is not a checkbox, radio button, switch, or checkable menu item.'
      )
    }
    if (code === 'framed-screenshot') {
      throw new ToolError(
        'Element screenshots are limited to the top page. Use browser_screenshot without elementId for framed content.'
      )
    }
    if (code === 'framed-wait') {
      throw new ToolError(
        'Element-state waits are limited to the top page. Use a text or URL condition for framed content.'
      )
    }
    if (code === 'framed-snapshot') {
      throw new ToolError(
        'Scoped snapshots require a top-page element. Omit elementId to capture framed content.'
      )
    }
    if (code === 'no-option') {
      const options = (result as { options?: string[] }).options ?? []
      throw new ToolError(
        `No option matched that label or value. Available options: ${options.join(', ')}`
      )
    }
    throw new ToolError(String(code))
  }
  return result
}

function waitForLoadComplete(
  contents: WebContents,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<void> {
  return new Promise((resolve, reject) => {
    let settled = false
    let sawStart = contents.isLoading()
    const cleanup = () => {
      signal?.removeEventListener('abort', finish)
      contents.removeListener('did-start-loading', start)
      contents.removeListener('did-stop-loading', finish)
      contents.removeListener('did-fail-provisional-load', fail)
      contents.removeListener('destroyed', destroyed)
      clearTimeout(startGrace)
      clearTimeout(timer)
    }
    const finish = () => {
      if (settled) return
      settled = true
      cleanup()
      resolve()
    }
    const start = () => {
      sawStart = true
    }
    const destroyed = () => {
      if (settled) return
      settled = true
      cleanup()
      // A tab that changed session in place closes its old page; the load goes on in the new one.
      if (session.navigationTarget(contents) !== contents) resolve()
      else reject(new ToolError('The tab was closed during navigation.'))
    }
    const fail = (
      _event: unknown,
      errorCode: number,
      errorDescription: string,
      _validatedUrl: string,
      isMainFrame?: boolean
    ) => {
      if (isMainFrame === false || errorCode === -3) return
      if (settled) return
      settled = true
      cleanup()
      // The tab's recorder ran first and explained a refusal Sim made itself.
      const issue = session.pageIssueForContents(contents)
      reject(
        new ToolError(
          issue?.kind === 'load-error'
            ? loadErrorMessage(issue)
            : `The page failed to load (${String(errorDescription || errorCode).slice(0, 300)}).`
        )
      )
    }
    const timer = setTimeout(finish, timeoutMs)
    // Give Electron one turn to emit did-start-loading. The old immediate
    // `!isLoading()` check won the race before loadURL/history had started.
    const startGrace = setTimeout(() => {
      if (!sawStart && !contents.isLoading()) finish()
      else sawStart = true
    }, 100)
    contents.on('did-start-loading', start)
    contents.on('did-stop-loading', finish)
    contents.on('did-fail-provisional-load', fail)
    contents.on('destroyed', destroyed)
    signal?.addEventListener('abort', finish)
  })
}

/** Tools that read or act in the page itself, which a tab with no page yet cannot serve. */
const BROWSER_TOOL_USES_PAGE = {
  browser_navigate: false,
  browser_open_url: false,
  browser_go_back: false,
  browser_go_forward: false,
  browser_reload: false,
  browser_open_tab: false,
  browser_switch_tab: false,
  browser_close_tab: false,
  browser_list_tabs: false,
  browser_list_sessions: false,
  browser_list_downloads: false,
  browser_save_download: false,
  browser_wait_for: true,
  browser_snapshot: true,
  browser_find: true,
  browser_read_text: true,
  browser_screenshot: true,
  browser_extract: true,
  browser_click: true,
  browser_click_at: true,
  browser_type: true,
  browser_fill_form: true,
  browser_batch: true,
  browser_insert_text: true,
  browser_press_key: true,
  browser_scroll: true,
  browser_select_option: true,
  browser_set_checked: true,
  browser_upload_file: true,
  browser_hover: true,
  browser_drag: true,
  browser_zoom: false,
  browser_fill_saved_login: true,
  browser_request_takeover: false,
} as const satisfies Readonly<Record<BrowserToolName, boolean>>

/**
 * A tab a link or popup just opened reports no URL until its first page commits, so a page tool
 * reaching it first would refuse it as blank. Returns the wait for that first load, run before the
 * action records any page state, or null when the agent's tab already has a page.
 */
function firstPageLoad(signal: AbortSignal, maxWaitMs: number): Promise<void> | null {
  const contents = session.automationTab()?.view.webContents
  if (!contents || contents.isDestroyed() || !contents.isLoading()) return null
  const url = contents.getURL()
  if (url !== '' && url !== 'about:blank') return null
  return waitForLoadComplete(contents, maxWaitMs, signal).then(() => {
    const target = session.navigationTarget(contents)
    return target === contents ? undefined : waitForLoadComplete(target, maxWaitMs, signal)
  })
}

async function navigationResult(
  contents: WebContents,
  completion = waitForLoadComplete(contents, NAVIGATION_TIMEOUT_MS)
): Promise<Record<string, unknown>> {
  await completion
  const target = session.navigationTarget(contents)
  if (target !== contents) {
    contents = target
    await waitForLoadComplete(contents, NAVIGATION_TIMEOUT_MS)
  }
  await sleep(NAVIGATION_SETTLE_MS)
  if (contents.isDestroyed()) throw new ToolError('The tab was closed during navigation.')
  const issue = session.pageIssueForContents(contents)
  if (issue?.kind === 'load-error') throw new ToolError(loadErrorMessage(issue))
  assertAgentMayUse(contents, 'read')
  return { url: contents.getURL(), title: contents.getTitle() }
}

function loadErrorMessage(issue: Extract<BrowserPageIssue, { kind: 'load-error' }>): string {
  if (issue.refusal === 'private-network') {
    return 'The page is on a private or internal network, which the browser does not open.'
  }
  if (issue.refusal === 'password-in-address') {
    return 'The page tried to send a password the agent filled inside a web address, so it was blocked.'
  }
  if (issue.refusal === 'cross-session-form') {
    return 'The page tried to send a form between Sim and another site, which the browser does not allow.'
  }
  return `The page failed to load (${issue.description || issue.code}).`
}

/** Refuses the page a tab shows, unless the agent may use it. */
function assertAgentMayUse(contents: WebContents, use: AgentPageUse): void {
  if (!agentMayUsePage(contents, driverAppSession?.origin, use)) throw new SimPageRefusal()
}

function tabForAgent(contents: WebContents): { url: string; title: string } {
  return describeTabForAgent(
    { url: contents.getURL(), title: contents.getTitle() },
    contents,
    driverAppSession?.origin
  )
}

/** Refuses an address the agent may not open; `requester` is the tab that would load it, if any. */
async function assertAgentMayOpen(url: string, requester?: number): Promise<void> {
  assertAgentMayOpenUrl(url, driverAppSession?.origin)
  const guard = await checkAgentUrl(url, requester)
  if (!guard.ok) throw new ToolError(guard.error ?? 'That address was blocked.')
}

async function loadAgentCheckedUrlAndGetResult(
  contents: WebContents,
  url: string
): Promise<Record<string, unknown>> {
  contents = session.tabForNavigation(contents, url, { agentOwned: true })
  session.prepareExplicitNavigation(contents)
  if (contents.isDestroyed()) {
    throw new ToolError('The tab was closed before navigation could start.')
  }
  const beforeUrl = contents.getURL()
  let loadCompleted = false
  let committed = false
  const noteCommit = () => {
    committed = true
  }
  const loading = contents
  loading.on('did-navigate', noteCommit)
  try {
    await contents.loadURL(url)
    loadCompleted = true
  } catch (error) {
    const candidate = error as { code?: unknown; errno?: unknown }
    const routineAbort =
      candidate.code === 'ERR_ABORTED' ||
      candidate.errno === -3 ||
      /ERR_ABORTED/i.test(getErrorMessage(error))
    // loadURL also rejects when a committed page's body is cut short, and that page stands. A
    // navigation that failed recorded its issue on did-fail-provisional-load, before this rejection.
    const issue = session.pageIssueForContents(contents)
    if (
      !routineAbort &&
      issue?.kind === 'load-error' &&
      session.navigationTarget(contents) === contents
    ) {
      throw new ToolError(loadErrorMessage(issue))
    }
    // A document committed, so its body was cut short and the page stands, even at the same URL.
    if (!routineAbort && committed && session.navigationTarget(contents) === contents) {
      return await navigationResult(contents, Promise.resolve())
    }
    // Redirect/client-abort races can reject the initiating promise even
    // though a replacement navigation committed. Accept only concrete URL
    // progress; an unchanged URL is a real failure, not a successful load.
    await sleep(100)
    contents = session.navigationTarget(contents)
    if (!contents.getURL() && contents.isLoading())
      await waitForLoadComplete(contents, NAVIGATION_TIMEOUT_MS)
    if (!contents.getURL() || contents.getURL() === beforeUrl) {
      throw new ToolError(`The navigation was aborted (${getErrorMessage(error)}).`)
    }
  } finally {
    loading.removeListener('did-navigate', noteCommit)
  }
  return await navigationResult(
    contents,
    loadCompleted && !contents.isLoading() ? Promise.resolve() : undefined
  )
}

/**
 * Bounds a tool call, always clearing the timer once the race settles.
 *
 * Not `sleep()` — that timer cannot be cancelled, so racing against it leaves
 * one pending for the full watchdog window (up to two minutes) after the tool
 * has already finished, dozens at a time over an agent run.
 */
function raceAgainstWatchdog<T>(
  execution: Promise<T>,
  watchdogMs: number,
  onTimeout?: () => void
): Promise<T> {
  let timer: NodeJS.Timeout | undefined
  const expiry = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout?.()
      reject(
        new ToolError(
          'The browser did not finish this action in time. Take a browser_snapshot to see the current page state.'
        )
      )
    }, watchdogMs)
  })
  return Promise.race([execution, expiry]).finally(() => clearTimeout(timer))
}

/**
 * What a readback found, or nothing once the action has moved the tab to a page the agent may not
 * read. The action itself was sent, so this reports no detail instead of failing it.
 */
function readablePageState(target: PageExecutionTarget, state: unknown): Record<string, unknown> {
  const page = 'getURL' in target ? target : session.automationTab()?.view.webContents
  if (page && !agentMayUsePage(page, driverAppSession?.origin, 'read')) return {}
  return toRecord(state)
}

/**
 * Post-action readback so the model sees the real effect (selection size,
 * value length) instead of assuming the key "worked".
 */
async function activeElementState(target: PageExecutionTarget): Promise<Record<string, unknown>> {
  const state = await execInPage(target, readActiveElementState, []).catch(() => null)
  return readablePageState(target, state)
}

function requireSnapshotForElementAction(): void {
  const tab = session.requireAutomationTab()
  if (driverScopeState().snapshotTabId === tab.id) return
  throw new ToolError(
    'Element ids are not valid in this tab. Call browser_snapshot and use an id from that result.'
  )
}

function rememberIssuedRef(
  state: DriverScopeState,
  ref: number,
  target: PageExecutionTarget
): void {
  const previous = state.issuedRefTargets.get(ref)
  if (previous && previous !== target) state.issuedRefsByTarget.get(previous)?.delete(ref)
  state.issuedRefTargets.set(ref, target)
  const refs = state.issuedRefsByTarget.get(target) ?? new Set<number>()
  state.issuedRefsByTarget.set(target, refs)
  refs.delete(ref)
  refs.add(ref)
  const oldest = refs.values().next()
  if (refs.size > ISSUED_REFS_PER_TARGET && !oldest.done) {
    refs.delete(oldest.value)
    state.issuedRefTargets.delete(oldest.value)
  }
}

/**
 * The frame that owns a ref: the latest snapshot's, or for a ref an earlier
 * snapshot issued, its frame while that frame still belongs to the tab the
 * latest snapshot covered. The page then confirms the element itself.
 */
function elementTarget(elementId: number): PageExecutionTarget | undefined {
  const state = driverScopeState()
  const latest = state.snapshotTargets.get(elementId)
  if (latest) return latest
  const issued = state.issuedRefTargets.get(elementId)
  const contents = session.automationTab()?.view.webContents
  if (!issued || !contents || contents.isDestroyed()) return undefined
  if (!('routingId' in issued)) return issued === contents ? contents : undefined
  return liveFrameInTab(contents, issued)
}

function pageTargetForElement(elementId: number): PageExecutionTarget {
  requireSnapshotForElementAction()
  const target = elementTarget(elementId)
  if (!target || ('isDestroyed' in target && target.isDestroyed())) {
    throw new ToolError(
      'That element id is not present in the current snapshot. Call browser_snapshot and use a visible ref from that result.'
    )
  }
  return target
}

// The user's claim on the visible tab (visibleTabUserSelected) deliberately
// does NOT gate input here: the user clicking or typing in the panel must
// never leave the agent unable to act — hand-off is cooperative via
// browser_request_takeover, whose serialized tool slot already keeps agent
// input out while the user drives.
/**
 * The click-that-navigates race: a press submits a form, the navigation tears
 * the origin document down, and everything AFTER the dispatch — the CDP call's
 * own completion, the confirmation probe, the postcondition reads — fails
 * against a destroyed context. Reporting that as a failed click is wrong twice
 * over: the press reached the page, and the navigation IS the strongest
 * possible evidence it worked. This detects that case at the driver level,
 * where the navigation epoch and URL survive the renderer teardown.
 *
 * Returns a success result when the page provably navigated since dispatch
 * began, and null otherwise (caller keeps its original failure).
 */
function navigationRescue(
  contents: WebContents,
  epochAtDispatch: number,
  urlAtDispatch: string,
  base: { trusted: boolean; activation: string }
): Record<string, unknown> | null {
  if (contents.isDestroyed()) return null
  const navigated =
    navigationEpoch(contents) !== epochAtDispatch || contents.getURL() !== urlAtDispatch
  if (!navigated) return null
  return {
    dispatched: true,
    trusted: base.trusted,
    activation: base.activation,
    effectObserved: true,
    possibleEffectObserved: true,
    navigatedDuringDispatch: true,
    effect: { urlChanged: true },
    dialogs: [],
    note: 'The click triggered a page navigation, and the origin document was torn down before its result could be read — that teardown is why no postconditions are reported, not a failure. Take a fresh browser_snapshot of the new page.',
  }
}

/**
 * The tab closed while the click's final release was in flight (cdp.clickAt raises
 * TabClosedOnReleaseError only then). Whether the release reached the page cannot be confirmed,
 * so the result reports the tab change but not the click's effect, and forbids a repeat. Any other
 * dispatch failure keeps its own error.
 */
function closedTabRescue(
  error: unknown,
  base: { trusted: boolean; activation: string }
): Record<string, unknown> | null {
  if (!(error instanceof cdp.TabClosedOnReleaseError)) return null
  const activeTab = session.automationTab()
  return {
    dispatched: true,
    trusted: base.trusted,
    activation: base.activation,
    possibleEffectObserved: true,
    closedDuringDispatch: true,
    doNotRetry: true,
    effect: { tabChanged: true },
    dialogs: [],
    ...(activeTab
      ? { activeTab: { tabId: activeTab.id, url: tabForAgent(activeTab.view.webContents).url } }
      : {}),
    note: "The tab closed while the click's release was in flight, so the click's outcome could not be confirmed. Do not repeat the click; verify the outcome with browser_snapshot before relying on it.",
  }
}

function assertActiveContents(contents: WebContents, expectedNavigationEpoch?: number): void {
  const active = session.automationTab()
  if (
    !active ||
    active.view.webContents !== contents ||
    contents.isDestroyed() ||
    (expectedNavigationEpoch !== undefined && navigationEpoch(contents) !== expectedNavigationEpoch)
  ) {
    throw new ToolError('The active tab or page changed before input could be dispatched.')
  }
}

function assertElementActionCurrent(
  contents: WebContents,
  elementId: number,
  target: PageExecutionTarget
): void {
  assertActiveContents(contents)
  const state = driverScopeState()
  const active = session.automationTab()
  if (state.snapshotTabId !== active?.id || !samePageTarget(elementTarget(elementId), target)) {
    throw new ToolError(
      'The page changed before input could be dispatched. Take a fresh browser_snapshot and try again.'
    )
  }
}

function focusedPageTarget(contents: WebContents): PageExecutionTarget {
  const focused = contents.focusedFrame
  return focused && focused !== contents.mainFrame && !focused.isDestroyed() ? focused : contents
}

/** The tab's current wrapper for a frame, if the frame is still live in that tab. */
function liveFrameInTab(contents: WebContents, frame: WebFrameMain): WebFrameMain | undefined {
  return contents.mainFrame.framesInSubtree.find(
    (candidate) => !candidate.isDestroyed() && sameWebFrame(candidate, frame)
  )
}

function sameWebFrame(left: WebFrameMain, right: WebFrameMain): boolean {
  if (left === right) return true
  if (Number.isSafeInteger(left.frameTreeNodeId) && Number.isSafeInteger(right.frameTreeNodeId)) {
    return left.frameTreeNodeId === right.frameTreeNodeId
  }
  if (
    Number.isSafeInteger(left.processId) &&
    Number.isSafeInteger(right.processId) &&
    Number.isSafeInteger(left.routingId) &&
    Number.isSafeInteger(right.routingId)
  ) {
    return left.processId === right.processId && left.routingId === right.routingId
  }
  return false
}

function assertFocusedTargetUnchanged(
  contents: WebContents,
  target: PageExecutionTarget,
  expectedFrameNavigationEpoch?: number
): void {
  const focused = focusedPageTarget(contents)
  if (!samePageTarget(focused, target)) {
    throw new ToolError(
      'Focus moved to a different page or frame before the keystroke. No retry was attempted; inspect the page first.'
    )
  }
  if (target !== contents) {
    const frame = target as WebFrameMain
    if (
      frame.isDestroyed() ||
      frame.detached ||
      (expectedFrameNavigationEpoch !== undefined &&
        frameNavigationEpoch(contents, frame) !== expectedFrameNavigationEpoch) ||
      !liveFrameInTab(contents, frame)
    ) {
      throw new ToolError(
        'The focused frame navigated or was replaced before the keystroke. Inspect the page before continuing.'
      )
    }
  }
}

function frameExecutionTarget(
  target: PageExecutionTarget,
  contents: WebContents
): WebFrameMain | null {
  return target === contents ? null : (target as WebFrameMain)
}

async function prepareElementSurface(
  target: PageExecutionTarget,
  elementId: number,
  executionDeadline?: number,
  allowDisabled = false
): Promise<Record<string, unknown>> {
  const prepared = unwrapPageResult(
    await execInPage(
      target,
      clickElement,
      [elementId, false, false, allowDisabled],
      false,
      executionDeadline
    )
  )
  if (
    !isRecordLike(prepared) ||
    typeof prepared.x !== 'number' ||
    !Number.isFinite(prepared.x) ||
    typeof prepared.y !== 'number' ||
    !Number.isFinite(prepared.y)
  ) {
    throw new ToolError('Could not verify that element on the visible page surface.')
  }
  return prepared
}

async function prepareTypingSurface(
  target: PageExecutionTarget,
  elementId: number,
  moveFocus: boolean,
  executionDeadline?: number,
  settleGraceMs = 0
): Promise<Record<string, unknown>> {
  const prepared = unwrapPageResult(
    settleGraceMs > 0
      ? await execInPageWithSettleGrace(
          target,
          focusElementForTyping,
          [elementId, moveFocus],
          executionDeadline,
          settleGraceMs
        )
      : await execInPage(
          target,
          focusElementForTyping,
          [elementId, moveFocus],
          false,
          executionDeadline
        )
  )
  if (
    !isRecordLike(prepared) ||
    prepared.focused !== true ||
    typeof prepared.x !== 'number' ||
    !Number.isFinite(prepared.x) ||
    typeof prepared.y !== 'number' ||
    !Number.isFinite(prepared.y)
  ) {
    throw new ToolError('Could not verify and focus that editable element.')
  }
  return prepared
}

const TRANSIENT_PROBE_ERRORS = new Set(['stale', 'not-visible', 'not-editable'])
const SETTLE_GRACE_MS = 1_000
const SETTLE_PROBE_INTERVAL_MS = 250
/** Structural quiet that counts as settled, and the most an observation waits for it. */
const DOM_QUIET_MS = 150
const DOM_SETTLE_MAX_MS = 2_000
/** How often browser_wait_for rechecks its conditions. */
const WAIT_FOR_POLL_MS = 100

/**
 * First-touch page probe with a short settle grace. A live view re-rendering
 * under the agent (Slack's virtualized sidebar, its late-mounting composer)
 * can transiently report an element as stale, invisible, or not yet editable
 * while its replacement mounts one frame later. These call sites run before
 * anything is dispatched, so a bounded reprobe safely turns that churn into a
 * recovery instead of a dead ref.
 */
async function execInPageWithSettleGrace<Args extends unknown[], Result>(
  target: PageExecutionTarget,
  fn: (...args: Args) => Result,
  args: Args,
  executionDeadline?: number,
  graceMs = SETTLE_GRACE_MS
): Promise<Result> {
  const graceDeadline = Date.now() + graceMs
  for (;;) {
    const result = await execInPage(target, fn, args, false, executionDeadline)
    const code =
      isRecordLike(result) && typeof result.error === 'string' ? String(result.error) : null
    if (
      code === null ||
      !TRANSIENT_PROBE_ERRORS.has(code) ||
      Date.now() + SETTLE_PROBE_INTERVAL_MS > graceDeadline ||
      (executionDeadline !== undefined &&
        Date.now() + SETTLE_PROBE_INTERVAL_MS >= executionDeadline)
    ) {
      return result
    }
    await sleep(SETTLE_PROBE_INTERVAL_MS)
  }
}

/**
 * Lets a page finish rendering what an action started (a route change, a fetched list) before it
 * is observed, so the observation is not a half-rendered page. A page already quiet costs one probe.
 */
async function waitForDomQuiet(
  target: PageExecutionTarget,
  signal: AbortSignal,
  executionDeadline?: number
) {
  const until = Math.min(
    Date.now() + DOM_SETTLE_MAX_MS,
    executionDeadline ?? Number.POSITIVE_INFINITY
  )
  while (!signal.aborted && Date.now() + 25 < until) {
    if (target.isDestroyed()) return
    const probe = await execInPage(target, readDomQuiet, [], false, executionDeadline).catch(
      () => null
    )
    // A failed probe while the tab loads is a document swapping mid-navigation, so keep waiting;
    // one that fails on a loaded tab (a page that cannot be scripted) has nothing to settle.
    if (probe === null && (target.isDestroyed() || !('isLoading' in target && target.isLoading())))
      return
    const state = toRecord(probe)
    const quietMs = typeof state.quietMs === 'number' ? state.quietMs : 0
    if (quietMs >= DOM_QUIET_MS && state.loading === false) return
    await interruptibleSleep(Math.min(100, Math.max(25, DOM_QUIET_MS - quietMs)), signal)
  }
}

function pointFromPrepared(prepared: Record<string, unknown>): { x: number; y: number } {
  return { x: prepared.x as number, y: prepared.y as number }
}

async function pageActionState(
  target: PageExecutionTarget,
  resetMutationRevision = false,
  elementId?: number
): Promise<Record<string, unknown>> {
  const state = await execInPage(target, readPageActionState, [
    resetMutationRevision,
    elementId,
  ]).catch(() => null)
  return readablePageState(target, state)
}

/**
 * Which signals each tool accepts as proof its action reached the page.
 *
 * The tools deliberately do NOT share one predicate — the differences are real,
 * and flattening them would make every tool wrong in a different direction:
 *
 * - `browser_drag` is the only tool that trusts `domChanged`, because a drop
 *   that reorders a list may change nothing else observable. Everywhere else
 *   background churn (Slack, Gmail) would forge success for an ignored action.
 * - `browser_hover` ignores `fieldChanged` and `focusChanged`: hovering does not
 *   type or focus, so those would only ever be someone else's effect.
 * - `browser_click` / `browser_click_at` count `focusChanged` only when the
 *   target was editable — otherwise a click that merely moved focus reads as
 *   success.
 * - `targetChanged` requires a `targetState`, which `pageActionState` captures
 *   only when given an `elementId`. Tools without one (click_at, insert_text,
 *   drag, press_key) cannot use it; listing it there read as coverage they did
 *   not have, and it was silently always false.
 *
 * What IS shared is this function: every signal is computed here once, so a
 * tool's formula is a statement about which evidence it trusts, not a private
 * re-derivation of what changed.
 */
function pageEffect(
  beforePage: Record<string, unknown>,
  afterPage: Record<string, unknown>,
  beforeElement: Record<string, unknown>,
  afterElement: Record<string, unknown>
): {
  effectObserved: boolean
  possibleEffectObserved: boolean
  effect: Record<string, boolean>
} {
  const changed = (key: string): boolean =>
    key in beforePage && key in afterPage && beforePage[key] !== afterPage[key]
  const effect = {
    urlChanged: changed('url'),
    titleChanged: changed('title'),
    focusChanged: changed('focus'),
    domChanged: typeof afterPage.mutationRevision === 'number' && afterPage.mutationRevision > 0,
    dialogChanged:
      'dialogs' in beforePage &&
      'dialogs' in afterPage &&
      JSON.stringify(beforePage.dialogs) !== JSON.stringify(afterPage.dialogs),
    popupChanged:
      'popups' in beforePage &&
      'popups' in afterPage &&
      JSON.stringify(beforePage.popups) !== JSON.stringify(afterPage.popups),
    scrollChanged:
      'scroll' in beforePage &&
      'scroll' in afterPage &&
      JSON.stringify(beforePage.scroll) !== JSON.stringify(afterPage.scroll),
    fieldChanged:
      Object.keys(beforeElement).length > 0 &&
      Object.keys(afterElement).length > 0 &&
      JSON.stringify(beforeElement) !== JSON.stringify(afterElement),
    targetChanged:
      'targetState' in beforePage &&
      'targetState' in afterPage &&
      JSON.stringify(beforePage.targetState) !== JSON.stringify(afterPage.targetState),
  }
  // Generic DOM churn and title badges are weak evidence in Slack/Gmail: both
  // update in the background while an ignored shortcut is in flight. Keep
  // those signals for diagnosis, but never let them alone prove success.
  const effectObserved =
    effect.urlChanged ||
    effect.focusChanged ||
    effect.dialogChanged ||
    effect.popupChanged ||
    effect.fieldChanged ||
    effect.targetChanged
  return {
    effectObserved,
    possibleEffectObserved:
      effectObserved || effect.titleChanged || effect.domChanged || effect.scrollChanged,
    effect,
  }
}

/** Inline sandboxed previews are real browser frames even though they have no HTTP URL. */
function isInspectableFrameUrl(url: string): boolean {
  return /^https?:\/\//i.test(url) || /^about:(?:srcdoc|blank)(?:[?#]|$)/i.test(url)
}

function crossOriginBoundaryFrames(contents: WebContents): WebFrameMain[] {
  const mainFrame = contents.mainFrame
  if (!mainFrame) return []
  return mainFrame.framesInSubtree.filter((frame) => {
    if (sameWebFrame(frame, mainFrame) || frame.detached || frame.isDestroyed() || !frame.parent) {
      return false
    }
    if (!isInspectableFrameUrl(frame.url)) return false
    return frame.origin === 'null' || frame.origin !== frame.parent.origin
  })
}

function frameIsWithin(frame: WebFrameMain | null, ancestor: WebFrameMain): boolean {
  for (let current = frame; current; current = current.parent) {
    if (sameWebFrame(current, ancestor)) return true
  }
  return false
}

async function inspectFrameEmbedding(
  frame: WebFrameMain,
  point?: { x: number; y: number },
  notAfter?: number
): Promise<{
  known: boolean
  visible: boolean
  blocker?: string
  point?: { x: number; y: number }
  nativePointReliable: boolean
}> {
  let child = frame
  let childX = point?.x
  let childY = point?.y
  let nativePointReliable = true
  while (child.parent) {
    const parent = child.parent
    const childIndex = Array.isArray(parent.frames)
      ? parent.frames.findIndex((candidate) => sameWebFrame(candidate, child))
      : -1
    const raw = await execInPage(
      parent,
      readChildFrameElementState,
      [child.name, child.url, child.origin, childIndex, childX, childY],
      false,
      notAfter
    ).catch(() => null)
    if (!isRecordLike(raw) || raw.known !== true) {
      return { known: false, visible: false, nativePointReliable: false }
    }
    if (raw.pointMappingReliable === false) nativePointReliable = false
    if (raw.visible !== true) {
      return {
        known: true,
        visible: false,
        nativePointReliable,
        ...(typeof raw.blocker === 'string' && raw.blocker ? { blocker: raw.blocker } : {}),
      }
    }
    if (
      typeof raw.mappedX !== 'number' ||
      !Number.isFinite(raw.mappedX) ||
      typeof raw.mappedY !== 'number' ||
      !Number.isFinite(raw.mappedY)
    ) {
      return { known: false, visible: false, nativePointReliable: false }
    }
    childX = raw.mappedX
    childY = raw.mappedY
    child = parent
  }
  return {
    known: true,
    visible: true,
    nativePointReliable,
    ...(typeof childX === 'number' &&
    Number.isFinite(childX) &&
    typeof childY === 'number' &&
    Number.isFinite(childY)
      ? { point: { x: childX, y: childY } }
      : {}),
  }
}

async function assertFrameEmbeddingVisible(
  frame: WebFrameMain,
  point?: { x: number; y: number },
  notAfter?: number
): Promise<{ point?: { x: number; y: number }; nativePointReliable: boolean }> {
  const embedding = await inspectFrameEmbedding(frame, point, notAfter)
  if (!embedding.known) {
    throw new ToolError(
      'The frame containing that element could not be matched to a visible page surface. Take a fresh browser_snapshot and try again.'
    )
  }
  if (!embedding.visible) {
    throw new ToolError(
      embedding.blocker
        ? `The frame containing that element is covered by ${embedding.blocker}. Close or move the overlay first.`
        : 'The frame containing that element is hidden, offscreen, or covered.'
    )
  }
  return { point: embedding.point, nativePointReliable: embedding.nativePointReliable }
}

async function visibleFrameTargets(
  contents: WebContents,
  notAfter?: number
): Promise<{
  targets: WebFrameMain[]
  hidden: number
  unreadable: number
  truncated: boolean
}> {
  const mainFrame = contents.mainFrame
  const descendants = mainFrame.framesInSubtree
    .filter(
      (frame) =>
        !sameWebFrame(frame, mainFrame) &&
        !frame.detached &&
        !frame.isDestroyed() &&
        Boolean(frame.parent) &&
        isInspectableFrameUrl(frame.url)
    )
    .slice(0, MAX_CROSS_ORIGIN_SCAN_FRAMES)
  const targets: WebFrameMain[] = []
  let hidden = 0
  let unreadable = 0
  let considered = 0
  for (const frame of descendants) {
    if (targets.length >= MAX_CROSS_ORIGIN_SNAPSHOT_FRAMES) break
    considered++
    const embedding = await inspectFrameEmbedding(frame, undefined, notAfter).catch(() => null)
    if (!embedding?.known) {
      unreadable++
    } else if (!embedding.visible) {
      hidden++
    } else {
      targets.push(frame)
    }
  }
  return {
    targets,
    hidden,
    unreadable,
    truncated:
      mainFrame.framesInSubtree.length - 1 > descendants.length || considered < descendants.length,
  }
}

async function readWholePageText(
  contents: WebContents,
  notAfter?: number
): Promise<Record<string, unknown>> {
  const top = await execInPage(contents, readPageText, [undefined], false, notAfter)
  if (!isRecordLike(top) || typeof top.text !== 'string') {
    throw new ToolError('The page did not return readable text.')
  }
  const frames = await visibleFrameTargets(contents, notAfter)
  const maxCombinedChars = 30_000
  // Each read is redacted before it is cut, so a cut never leaves part of a password behind.
  const topText = agentSecrets.redact(top.text, contents)
  const sections: string[] = [topText.slice(0, 20_000)]
  let used = sections[0].length
  let framesRead = 0
  let unreadableFrames = frames.unreadable
  let truncated = top.truncated === true || topText.length > sections[0].length || frames.truncated
  for (const frame of frames.targets) {
    if (used >= maxCombinedChars) {
      truncated = true
      break
    }
    try {
      const result = await execInPage(frame, readPageText, [undefined], false, notAfter)
      if (!isRecordLike(result) || typeof result.text !== 'string') {
        unreadableFrames++
        continue
      }
      const label = agentSecrets
        .redact(String(result.title || frame.name || frame.url), contents)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120)
      const header = `\n\n[Frame: ${label}]\n`
      const remaining = maxCombinedChars - used - header.length
      if (remaining <= 0) {
        truncated = true
        break
      }
      const fullFrameText = agentSecrets.redact(result.text, contents)
      const frameText = fullFrameText.slice(0, Math.min(5_000, remaining))
      sections.push(`${header}${frameText}`)
      used += header.length + frameText.length
      framesRead++
      if (result.truncated === true || frameText.length < fullFrameText.length) truncated = true
    } catch {
      unreadableFrames++
    }
  }
  return {
    ...top,
    text: sections.join(''),
    truncated,
    framesRead,
    unreadableFrames,
    hiddenFrames: frames.hidden,
  }
}

function validateSnapshotRefs(
  snapshot: Record<string, unknown>,
  startingElementId: number,
  issuedHere: (ref: number) => boolean
): { refs: number[]; nextElementId: number; lineIndexes: Map<number, number> } | null {
  if (typeof snapshot.outline !== 'string' || snapshot.outline.length > 500_000) return null
  if (!Array.isArray(snapshot.refIds) || snapshot.refIds.length > 300) return null
  const nextElementId = snapshot.nextElementId
  if (
    typeof nextElementId !== 'number' ||
    !Number.isSafeInteger(nextElementId) ||
    nextElementId < startingElementId ||
    nextElementId - startingElementId > 100_000
  ) {
    return null
  }
  const refs: number[] = []
  const unique = new Set<number>()
  const rawLineIndexes = snapshot.refLineIndexes
  if (!isRecordLike(rawLineIndexes)) return null
  const outlineLines = snapshot.outline.length > 0 ? snapshot.outline.split('\n') : []
  const lineIndexes = new Map<number, number>()
  const uniqueLineIndexes = new Set<number>()
  for (const value of snapshot.refIds) {
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      (value < startingElementId && !issuedHere(value)) ||
      value >= nextElementId ||
      unique.has(value)
    ) {
      return null
    }
    unique.add(value)
    refs.push(value)
    const lineIndex = rawLineIndexes[String(value)]
    if (
      typeof lineIndex !== 'number' ||
      !Number.isSafeInteger(lineIndex) ||
      lineIndex < 0 ||
      lineIndex >= outlineLines.length ||
      uniqueLineIndexes.has(lineIndex)
    ) {
      return null
    }
    const refToken = `[ref=${value}]`
    const tokens = outlineLines[lineIndex].match(/\[ref=\d+\]/g) ?? []
    if (tokens.length !== 1 || tokens[0] !== refToken) return null
    uniqueLineIndexes.add(lineIndex)
    lineIndexes.set(value, lineIndex)
  }
  return { refs, nextElementId, lineIndexes }
}

/**
 * Captures the top page plus each cross-origin boundary frame in its own
 * isolated world. CDP is the privileged bridge the top document's same-origin
 * policy intentionally lacks; password redaction still runs inside every frame
 * before any result crosses back to the driver. `markNew` is false for reads the
 * model never sees as an outline, so they neither carry nor consume `new` markers.
 */
async function captureSnapshot(
  contents: WebContents,
  notAfter?: number,
  elementId?: number,
  markNew = true
): Promise<unknown> {
  const state = driverScopeState()
  const tab = session.requireAutomationTab()
  if (tab.view.webContents !== contents) {
    throw new ToolError('The active tab changed before the snapshot started. Try again.')
  }
  if (elementId !== undefined && pageTargetForElement(elementId) !== contents) {
    throw new ToolError(
      'Scoped snapshots require a top-page element. Omit elementId to capture framed content.'
    )
  }
  invalidateSnapshot(state)
  const captureEpoch = state.snapshotCaptureEpoch
  const capturedTabId = tab.id
  const capturedNavigationEpoch = navigationEpoch(contents)
  const targets = new Map<number, PageExecutionTarget>()
  const targetLineIndexes = new Map<number, number>()
  const stillCurrent = (): boolean => {
    const active = session.automationTab()
    return (
      state.snapshotCaptureEpoch === captureEpoch &&
      active?.id === capturedTabId &&
      active.view.webContents === contents &&
      !contents.isDestroyed() &&
      // Same-document URL drift (SPA pushState) must not abort the capture;
      // only a cross-document navigation makes the collected refs meaningless.
      navigationEpoch(contents) === capturedNavigationEpoch
    )
  }

  const mainStartingElementId = state.nextElementRefId
  // A page reuses ids it issued in a capture this scope never committed (an
  // aborted or timed-out snapshot); when validation cannot vouch for one, the
  // page forgets its issued refs and the capture runs once more.
  const captureMain = async (forgetIssuedRefs: boolean) => {
    const snapshot = unwrapPageResult(
      await execInPage(
        contents,
        collectSnapshot,
        [mainStartingElementId, elementId ?? null, markNew, state.generation, forgetIssuedRefs],
        false,
        notAfter
      )
    )
    if (!stillCurrent()) {
      throw new ToolError('The tab changed while its snapshot was being captured. Try again.')
    }
    if (
      !isRecordLike(snapshot) ||
      typeof snapshot.outline !== 'string' ||
      !Array.isArray(snapshot.refIds)
    ) {
      throw new ToolError('The page returned an incomplete snapshot. Try browser_snapshot again.')
    }
    const refs = validateSnapshotRefs(snapshot, mainStartingElementId, (ref) =>
      samePageTarget(state.issuedRefTargets.get(ref), contents)
    )
    return { snapshot, refs }
  }
  let { snapshot: mainSnapshot, refs: mainRefs } = await captureMain(false)
  if (!mainRefs) ({ snapshot: mainSnapshot, refs: mainRefs } = await captureMain(true))
  if (!mainRefs) {
    throw new ToolError('The page returned invalid element ids. Try browser_snapshot again.')
  }

  let nextElementId = mainRefs.nextElementId
  for (const ref of mainRefs.refs) {
    targets.set(ref, contents)
    targetLineIndexes.set(ref, mainRefs.lineIndexes.get(ref) as number)
  }

  const mainOutline = String(mainSnapshot.outline ?? '')
  const sections = mainOutline ? [mainOutline] : []
  let combinedLineCount = mainOutline ? mainOutline.split('\n').length : 0
  let truncated = mainSnapshot.truncated === true
  let capturedCrossOriginFrames = 0
  let unreadableCrossOriginFrames = 0
  let hiddenCrossOriginFrames = 0
  const boundaryFrames = elementId === undefined ? crossOriginBoundaryFrames(contents) : []
  const frames = boundaryFrames.slice(0, MAX_CROSS_ORIGIN_SCAN_FRAMES)
  if (boundaryFrames.length > frames.length) truncated = true

  for (const frame of frames) {
    if (capturedCrossOriginFrames >= MAX_CROSS_ORIGIN_SNAPSHOT_FRAMES) {
      truncated = true
      break
    }
    try {
      const embedding = await inspectFrameEmbedding(frame, undefined, notAfter)
      if (!embedding.known) {
        unreadableCrossOriginFrames++
        continue
      }
      if (!embedding.visible) {
        hiddenCrossOriginFrames++
        continue
      }
      const frameUrl = frame.url
      const frameStartingElementId = nextElementId
      const captureFrame = (forgetIssuedRefs: boolean) =>
        execInPage(
          frame,
          collectSnapshot,
          [frameStartingElementId, null, markNew, state.generation, forgetIssuedRefs],
          false,
          notAfter
        )
      let frameSnapshot = await captureFrame(false)
      if (!stillCurrent()) {
        throw new ToolError('The tab changed while its frames were being captured. Try again.')
      }
      if (frame.isDestroyed() || frame.detached || frame.url !== frameUrl) {
        unreadableCrossOriginFrames++
        continue
      }
      if (
        !isRecordLike(frameSnapshot) ||
        typeof frameSnapshot.outline !== 'string' ||
        !Array.isArray(frameSnapshot.refIds)
      ) {
        unreadableCrossOriginFrames++
        continue
      }
      const validateFrame = (snapshot: Record<string, unknown>) =>
        validateSnapshotRefs(snapshot, frameStartingElementId, (ref) =>
          samePageTarget(state.issuedRefTargets.get(ref), frame)
        )
      let frameRefs = validateFrame(frameSnapshot)
      if (!frameRefs) {
        frameSnapshot = await captureFrame(true)
        if (!stillCurrent()) {
          throw new ToolError('The tab changed while its frames were being captured. Try again.')
        }
        if (frame.isDestroyed() || frame.detached || frame.url !== frameUrl) {
          unreadableCrossOriginFrames++
          continue
        }
        if (isRecordLike(frameSnapshot) && Array.isArray(frameSnapshot.refIds)) {
          frameRefs = validateFrame(frameSnapshot)
        }
      }
      if (!frameRefs || !isRecordLike(frameSnapshot) || typeof frameSnapshot.outline !== 'string') {
        unreadableCrossOriginFrames++
        continue
      }
      nextElementId = frameRefs.nextElementId
      const outline = frameSnapshot.outline.trim()
      // Hidden tracking/auth frames commonly have no rendered structure but
      // used to consume the eight-frame budget ahead of Gmail's visible OGS UI.
      if (!outline) continue
      const label = agentSecrets
        .redact(String(frameSnapshot.title || frame.origin || frame.url), contents)
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 120)
        .replace(/\[ref=/g, '[ref\u200b=')
      const frameLines = outline.split('\n')
      const sectionStartLine = combinedLineCount
      sections.push(
        `- cross-origin iframe ${JSON.stringify(label)}:\n${frameLines
          .map((line) => `  ${line}`)
          .join('\n')}`
      )
      for (const ref of frameRefs.refs) {
        targets.set(ref, frame)
        targetLineIndexes.set(
          ref,
          sectionStartLine + 1 + (frameRefs.lineIndexes.get(ref) as number)
        )
      }
      combinedLineCount += 1 + frameLines.length
      capturedCrossOriginFrames++
      if (frameSnapshot.truncated === true) truncated = true
    } catch {
      if (!stillCurrent()) {
        throw new ToolError('The tab changed while its frames were being captured. Try again.')
      }
      unreadableCrossOriginFrames++
    }
  }

  if (!stillCurrent()) {
    throw new ToolError('The tab changed before its snapshot could be committed. Try again.')
  }
  assertAgentMayUse(contents, 'read')
  state.nextElementRefId = nextElementId
  const outlineLines = sections.join('\n').split('\n')
  if (outlineLines.length > COMBINED_SNAPSHOT_LINE_CAP) truncated = true
  const visibleOutlineLines = outlineLines.slice(0, COMBINED_SNAPSHOT_LINE_CAP)
  const omittedFromY = num(mainSnapshot, 'omittedFromY')
  state.snapshotTargets = new Map(
    Array.from(targets).filter(
      ([elementId]) =>
        (targetLineIndexes.get(elementId) ?? Number.POSITIVE_INFINITY) < visibleOutlineLines.length
    )
  )
  for (const [target, refs] of state.issuedRefsByTarget) {
    if (!('isDestroyed' in target && target.isDestroyed())) continue
    for (const ref of refs) state.issuedRefTargets.delete(ref)
    state.issuedRefsByTarget.delete(target)
  }
  for (const [ref, target] of targets) rememberIssuedRef(state, ref, target)
  state.snapshotTabId = capturedTabId
  const truncationNote = truncated
    ? [
        `- (outline incomplete: ${visibleOutlineLines.length} lines shown${omittedFromY === undefined ? '' : `; the first omitted content is near page y=${omittedFromY}`}. Use browser_find for a specific control, or browser_snapshot with elementId for one section.)`,
      ]
    : []
  return {
    ...omit(mainSnapshot, ['refIds', 'refLineIndexes', 'nextElementId', 'omittedFromY']),
    outline: [...visibleOutlineLines, ...truncationNote].join('\n'),
    truncated,
    capturedCrossOriginFrames,
    unreadableCrossOriginFrames,
    hiddenCrossOriginFrames,
  }
}

/**
 * Hands control to the user: the page is already natively interactive in the
 * panel, and the chat's takeover tool row shows the reason as a question.
 * The tool resolves when that question sends the `takeover-done` panel action.
 * Nothing is injected into the page, so nothing covers page content and the
 * pending state survives navigations.
 */
async function runTakeover(purpose: string | undefined, invocationEpoch: number): Promise<unknown> {
  const tab = session.ensureAutomationTab()
  const contents = tab.view.webContents
  const state = driverScopeState()
  state.takeoverActive = true
  state.takeoverDone = false
  state.takeoverResponse = null
  state.takeoverInvocationEpoch = invocationEpoch
  session.setAutomationNeedsAttention(true)

  const startedAt = Date.now()
  try {
    for (;;) {
      await sleep(TAKEOVER_POLL_MS)
      if (state.toolInvocationEpoch !== invocationEpoch) {
        throw new ToolError('The browser takeover was superseded by a newer browser action.')
      }
      if (!session.hasSession() || contents.isDestroyed()) {
        throw new ToolError(
          'The browser session was closed during takeover. Ask the user what happened, then reopen with browser_navigate.'
        )
      }
      if (state.takeoverDone) {
        if (purpose === 'sign_in') {
          const activeContents = session.automationTab()?.view.webContents
          if (activeContents && !activeContents.isDestroyed()) {
            knownSessions?.noteSignInCompleted(activeContents.getURL())
          }
        }
        return {
          completed: true,
          elapsedMs: Date.now() - startedAt,
          ...(state.takeoverResponse ? { userInstruction: state.takeoverResponse } : {}),
        }
      }
    }
  } finally {
    // Cancellation releases the serialized tool queue before this polling
    // loop observes its superseding epoch. Never let that delayed cleanup
    // erase a newer takeover that has already claimed the same scope state.
    if (state.takeoverInvocationEpoch === invocationEpoch) {
      session.setAutomationNeedsAttention(false)
      state.takeoverActive = false
      state.takeoverDone = false
      state.takeoverResponse = null
      state.takeoverInvocationEpoch = null
    }
  }
}

async function executeToolInner(
  tool: BrowserToolName,
  params: Record<string, unknown>,
  assertCurrentExecution: () => void,
  executionDeadline: number | undefined,
  invocationEpoch: number,
  signal?: AbortSignal,
  onActionOutcome?: (outcome: BrowserActionOutcome) => void
): Promise<unknown> {
  switch (tool) {
    case 'browser_navigate': {
      const url = requireStr(params, 'url')
      invalidateSnapshot()
      // Up-front SSRF check for a clean model-facing error. The partition's
      // onBeforeRequest is the actual enforcement seam (it also catches
      // page-initiated navigations); this pre-check exists because loadURL's
      // rejection is swallowed below, so a blocked nav would otherwise surface
      // as a blank page with no error.
      await assertAgentMayOpen(url, session.automationTab()?.view.webContents.id)
      assertCurrentExecution()
      const tab = session.ensureAutomationTab()
      const contents = tab.view.webContents
      assertCurrentExecution()
      return await loadAgentCheckedUrlAndGetResult(contents, url)
    }

    case 'browser_open_url': {
      // Composite navigate + snapshot: one round trip for the copilot's
      // direct "open this page and look at it" tool, instead of two
      // checkpoint/resume cycles for browser_navigate then browser_snapshot.
      const url = requireStr(params, 'url')
      invalidateSnapshot()
      await assertAgentMayOpen(url, session.automationTab()?.view.webContents.id)
      assertCurrentExecution()
      const tab = session.ensureAutomationTab()
      const contents = tab.view.webContents
      assertCurrentExecution()
      const nav = await loadAgentCheckedUrlAndGetResult(contents, url)
      // A failed snapshot (browser-internal page, injection error) should not
      // fail the open itself — the page is on screen either way.
      assertCurrentExecution()
      const snapshot = await captureSnapshot(
        session.requireAutomationTab().view.webContents,
        executionDeadline
      ).catch(() => null)
      return snapshot === null
        ? { ...nav, note: 'The page loaded but a snapshot could not be captured.' }
        : { ...nav, snapshot }
    }

    case 'browser_go_back':
    case 'browser_go_forward': {
      invalidateSnapshot()
      const contents = session.requireAutomationTab().view.webContents
      assertCurrentExecution()
      let completion: Promise<void>
      if (tool === 'browser_go_back') {
        if (!contents.navigationHistory.canGoBack()) {
          throw new ToolError('Cannot go back — no earlier history entry.')
        }
        completion = waitForLoadComplete(contents, NAVIGATION_TIMEOUT_MS)
        session.goBack(contents)
      } else {
        if (!contents.navigationHistory.canGoForward()) {
          throw new ToolError('Cannot go forward — no later history entry.')
        }
        completion = waitForLoadComplete(contents, NAVIGATION_TIMEOUT_MS)
        session.goForward(contents)
      }
      return await navigationResult(contents, completion)
    }

    case 'browser_reload': {
      invalidateSnapshot()
      const contents = session.requireAutomationTab().view.webContents
      const completion = waitForLoadComplete(contents, NAVIGATION_TIMEOUT_MS)
      assertCurrentExecution()
      session.reloadPage(contents)
      return await navigationResult(contents, completion)
    }

    case 'browser_open_tab': {
      invalidateSnapshot()
      const url = str(params, 'url')
      if (url) {
        // The tab does not exist yet, so its check waits in the shared lane, not the current tab's.
        await assertAgentMayOpen(url)
      }
      assertCurrentExecution()
      const tab = session.addAutomationTab(url)
      const contents = tab.view.webContents
      if (url) {
        assertCurrentExecution()
        const result = await loadAgentCheckedUrlAndGetResult(contents, url)
        return { tabId: session.requireAutomationTab().id, ...result }
      }
      return { tabId: tab.id, url: '', title: '' }
    }

    case 'browser_switch_tab': {
      invalidateSnapshot()
      const tab = session.switchAutomationTab(requireStr(params, 'tabId'))
      const restored = await session.waitForPendingTabRestore(tab)
      assertCurrentExecution()
      const contents = tab.view.webContents
      if (contents.isDestroyed() || session.automationTab()?.id !== tab.id) {
        throw new ToolError('The tab was closed or replaced while it was being restored.')
      }
      if (!restored) {
        throw new ToolError(
          'The saved tab did not finish loading. Retry browser_switch_tab, or navigate it to the saved URL from browser_list_tabs.'
        )
      }
      return { tabId: tab.id, ...tabForAgent(contents) }
    }

    case 'browser_close_tab': {
      invalidateSnapshot()
      const tabId = requireStr(params, 'tabId')
      session.closeAutomationTab(tabId)
      // The tab the agent falls back to may be one that was never loaded or was unloaded while
      // idle; the next action must find its page, not a placeholder that is still loading.
      const adopted = session.automationTab()
      if (adopted && !(await session.waitForPendingTabRestore(adopted))) {
        return {
          closed: tabId,
          note: 'The tab now in use did not finish loading. Retry with browser_switch_tab, or navigate it to its saved URL from browser_list_tabs.',
        }
      }
      return { closed: tabId }
    }

    case 'browser_list_tabs': {
      session.restoreBrowserSession()
      return session.getAutomationTabsState()
    }

    case 'browser_list_sessions': {
      return await getKnownSessions()
    }

    case 'browser_list_downloads': {
      return session.getBrowserDownloadsState(session.getBrowserScopeId())
    }

    case 'browser_save_download': {
      const download = session.completedBrowserDownload(
        session.getBrowserScopeId(),
        requireStr(params, 'downloadId')
      )
      if (!download) {
        throw new ToolError(
          'That download is not a completed file. Check browser_list_downloads for its id and state.'
        )
      }
      if (download.accountData) throw new SimPageRefusal()
      if (download.accountData === undefined) {
        throw new ToolError(
          'Sim has no record of where this older download came from, so you cannot save it. Download it again, or ask the user to add the file themselves.'
        )
      }
      assertCurrentExecution()
      return saveDownloadToWorkspace({
        appSession: driverAppSession,
        toolCallId: requireActiveToolCallId(),
        filePath: download.savePath,
        filename: download.filename,
        signal,
      })
    }

    case 'browser_upload_file': {
      const contents = session.requireAutomationTab().view.webContents
      const elementId = requireNum(params, 'elementId')
      const paths = uploadPaths(params)
      const target = pageTargetForElement(elementId)
      assertCurrentExecution()
      const frame = 'getURL' in target ? target.mainFrame : target
      const expression = `(${String(resolveFileInputTarget)})(${elementId})`
      const input = await cdp.resolveFileInput(contents, frame, expression)
      let attachment: Awaited<ReturnType<typeof cdp.setFileInputFiles>>
      try {
        assertCurrentExecution()
        if (!input.multiple && paths.length > 1) {
          throw new ToolError('That file input accepts one file. Upload the files one at a time.')
        }
        const files = await stageUploadFiles({
          scopeId: session.getBrowserScopeId(),
          toolCallId: requireActiveToolCallId(),
          paths,
          appSession: driverAppSession,
          localFiles: driverLocalFiles,
          signal,
        })
        assertCurrentExecution()
        assertActiveContents(contents)
        attachment = await cdp.setFileInputFiles(contents, input, files, signal, (status) => {
          onActionOutcome?.(
            status === 'pending' ? { status } : { status, result: { dispatched: true } }
          )
        })
      } finally {
        await cdp.releaseFileInput(contents, input)
      }
      if ('readbackError' in attachment) {
        return withFailedPostActionObservation({ dispatched: true }, attachment.readbackError)
      }
      const result = {
        dispatched: true,
        uploaded: attachment.files,
        effectObserved: attachment.files.length === paths.length,
        ...(input.accept ? { accept: input.accept } : {}),
      }
      try {
        await sleep(150)
        const afterPage = await pageActionState(contents)
        return {
          ...result,
          dialogs: Array.isArray(afterPage.dialogs) ? afterPage.dialogs.map(String) : [],
        }
      } catch (error) {
        return withFailedPostActionObservation(result, error)
      }
    }

    case 'browser_wait_for': {
      const text = str(params, 'text')
      const urlContains = str(params, 'urlContains')
      const elementId = num(params, 'elementId')
      const requestedState = str(params, 'state')
      if ((elementId === undefined) !== (requestedState === undefined)) {
        throw new ToolError('browser_wait_for requires elementId and state together.')
      }
      const elementState =
        requestedState && isBrowserWaitElementState(requestedState) ? requestedState : undefined
      if (requestedState && !elementState) {
        throw new ToolError(`Unsupported element state "${requestedState}".`)
      }
      const timeoutMs = normalizeBrowserWaitForTimeoutMs(params.timeoutMs)
      const startedAt = Date.now()
      if (!text && !urlContains && elementId === undefined) {
        await sleep(timeoutMs)
        return { waitedMs: timeoutMs }
      }
      const waitedTab = session.requireAutomationTab()
      const contents = waitedTab.view.webContents
      const waitTarget = elementId === undefined ? undefined : pageTargetForElement(elementId)
      if (waitTarget && waitTarget !== contents) {
        throw new ToolError(
          'Element-state waits are limited to the top page. Use a text or URL condition for framed content.'
        )
      }
      const waitedNavigationEpoch = navigationEpoch(contents)
      const waitedUrl = contents.getURL()
      const assertWaitTargetIsCurrent = (): void => {
        assertCurrentExecution()
        if (
          waitTarget &&
          (navigationEpoch(contents) !== waitedNavigationEpoch || contents.getURL() !== waitedUrl)
        ) {
          throw new ToolError(
            'The page changed while waiting for an element. Take a fresh browser_snapshot.'
          )
        }
      }
      while (Date.now() - startedAt < timeoutMs) {
        assertCurrentExecution()
        const active = session.automationTab()
        if (active?.id !== waitedTab.id || active.view.webContents !== contents) {
          throw new ToolError(
            'The active tab changed while waiting. Start browser_wait_for again on the tab you want to inspect.'
          )
        }
        let textFound = !text
        let foundInFrame = false
        if (text) {
          textFound = await execInPage(
            contents,
            pageContainsText,
            [text],
            false,
            executionDeadline
          ).catch(() => false)
          if (!textFound) {
            const frames = await visibleFrameTargets(contents, executionDeadline)
            for (const frame of frames.targets) {
              foundInFrame = await execInPage(
                frame,
                pageContainsText,
                [text],
                false,
                executionDeadline
              ).catch(() => false)
              if (foundInFrame) break
            }
            textFound = foundInFrame
          }
        }
        const urlMatched = !urlContains || contents.getURL().includes(urlContains)
        let elementMatched = elementId === undefined
        if (elementId !== undefined && elementState && waitTarget) {
          assertWaitTargetIsCurrent()
          const state = toRecord(
            unwrapPageResult(
              await execInPage(
                waitTarget,
                readPageActionState,
                [false, elementId, 'registered'],
                false,
                executionDeadline
              )
            )
          )
          assertWaitTargetIsCurrent()
          elementMatched = browserElementStateMatches(toRecord(state.targetState), elementState)
        }
        if (textFound && urlMatched && elementMatched) {
          return {
            found: true,
            elapsedMs: Date.now() - startedAt,
            matched: [
              ...(text ? ['text'] : []),
              ...(urlContains ? ['url'] : []),
              ...(elementId !== undefined ? ['element'] : []),
            ],
            ...(foundInFrame ? { foundInFrame: true } : {}),
          }
        }
        await interruptibleSleep(WAIT_FOR_POLL_MS, signal)
      }
      return {
        found: false,
        elapsedMs: Date.now() - startedAt,
        note: 'The requested conditions were not all met before the timeout. Take a browser_snapshot to inspect the current page state.',
      }
    }

    case 'browser_snapshot': {
      const contents = session.requireAutomationTab().view.webContents
      assertCurrentExecution()
      return await captureSnapshot(contents, executionDeadline, num(params, 'elementId'))
    }

    case 'browser_find': {
      const query = requireStr(params, 'query')
      if (query.length > 4096) throw new ToolError('Search text must not exceed 4096 characters.')
      const requestedMax = num(params, 'maxResults')
      const maxResults = Math.min(50, Math.max(1, Math.floor(requestedMax ?? 20)))
      const contents = session.requireAutomationTab().view.webContents
      const snapshot = toRecord(
        await captureSnapshot(contents, executionDeadline, num(params, 'elementId'), false)
      )
      const outline = typeof snapshot.outline === 'string' ? snapshot.outline : ''
      const needle = query.toLowerCase()
      const matches = outline.split('\n').flatMap((line) => {
        const ref = line.match(/\[ref=(\d+)\]/)
        return ref && line.toLowerCase().includes(needle)
          ? [{ elementId: Number(ref[1]), line }]
          : []
      })
      return {
        query,
        matches: matches.slice(0, maxResults),
        totalMatches: matches.length,
        truncated: snapshot.truncated === true || matches.length > maxResults,
        url: snapshot.url,
        title: snapshot.title,
        ...(snapshot.scoped === true ? { scoped: true } : {}),
      }
    }

    case 'browser_read_text': {
      const contents = session.requireAutomationTab().view.webContents
      const elementId = num(params, 'elementId')
      if (elementId === undefined) return await readWholePageText(contents, executionDeadline)
      const target = pageTargetForElement(elementId)
      return unwrapPageResult(
        await execInPage(target, readPageText, [elementId], false, executionDeadline)
      )
    }

    case 'browser_screenshot': {
      const capturedTab = session.requireAutomationTab()
      const contents = capturedTab.view.webContents
      const capturedNavigationEpoch = navigationEpoch(contents)
      const capturedUrl = contents.getURL()
      const capturedTitle = contents.getTitle()
      const elementId = num(params, 'elementId')
      let elementClip: Record<string, unknown> | undefined
      if (elementId !== undefined) {
        const target = pageTargetForElement(elementId)
        if (target !== contents) {
          throw new ToolError(
            'Element screenshots are limited to the top page. Use browser_screenshot without elementId for framed content.'
          )
        }
        elementClip = toRecord(
          unwrapPageResult(
            await execInPage(
              contents,
              getElementScreenshotRect,
              [elementId],
              false,
              executionDeadline
            )
          )
        )
      }
      const capturedViewportUrl = capturedUrl.slice(0, 4096)
      const capturedViewportTitle = capturedTitle.slice(0, 500)
      const captureIsCurrent = (): boolean => {
        assertCurrentExecution()
        const activeTab = session.automationTab()
        return (
          activeTab?.id === capturedTab.id &&
          activeTab.view.webContents === contents &&
          !contents.isDestroyed() &&
          navigationEpoch(contents) === capturedNavigationEpoch &&
          contents.getURL() === capturedUrl &&
          contents.getTitle() === capturedTitle
        )
      }
      const assertCaptureIsCurrent = (): void => {
        if (captureIsCurrent()) return
        throw new ToolError(
          'The page changed while its screenshot was being captured. Retry browser_screenshot before using image coordinates.'
        )
      }
      const clip =
        elementClip &&
        typeof elementClip.x === 'number' &&
        typeof elementClip.y === 'number' &&
        typeof elementClip.width === 'number' &&
        typeof elementClip.height === 'number'
          ? {
              x: elementClip.x,
              y: elementClip.y,
              width: elementClip.width,
              height: elementClip.height,
            }
          : undefined
      assertCaptureIsCurrent()
      const shot = await cdp.captureScreenshot(contents, clip, signal).catch((error) => {
        throw new ToolError(
          `Could not capture the page: ${getErrorMessage(error)}. Use browser_snapshot or browser_read_text instead.`
        )
      })
      assertCaptureIsCurrent()
      if (elementId !== undefined && elementClip) {
        const currentClip = toRecord(
          unwrapPageResult(
            await execInPage(
              contents,
              getElementScreenshotRect,
              [elementId],
              false,
              executionDeadline
            )
          )
        )
        assertCaptureIsCurrent()
        if (['x', 'y', 'width', 'height'].some((key) => currentClip[key] !== elementClip[key])) {
          throw new ToolError(
            'The element moved while its screenshot was being captured. Retry browser_screenshot before using image coordinates.'
          )
        }
      }
      if (shot.dataUrl.length > 8_000_000) {
        throw new ToolError(
          'The screenshot result was too large to return safely. Use browser_snapshot or browser_read_text instead.'
        )
      }
      const viewport = shot.viewport
        ? {
            url: capturedViewportUrl,
            title: capturedViewportTitle,
            ...shot.viewport,
          }
        : await execInPage(contents, getViewportInfo, []).catch(() => null)
      assertCaptureIsCurrent()
      if (
        !shot.viewport &&
        isRecordLike(viewport) &&
        (viewport.url !== capturedViewportUrl || viewport.title !== capturedViewportTitle)
      ) {
        throw new ToolError(
          'The page changed while its screenshot viewport was being verified. Retry browser_screenshot before using image coordinates.'
        )
      }
      let scale = shot.scale
      const viewportWidth =
        isRecordLike(viewport) && typeof viewport.width === 'number' ? viewport.width : 0
      const viewportHeight =
        isRecordLike(viewport) && typeof viewport.height === 'number' ? viewport.height : 0
      if (
        !Number.isFinite(viewportWidth) ||
        !Number.isFinite(viewportHeight) ||
        viewportWidth <= 0 ||
        viewportHeight <= 0
      ) {
        throw new ToolError(
          'Could not verify the page viewport for this screenshot. Retry browser_screenshot or use browser_snapshot instead.'
        )
      }
      if (!shot.viewport) {
        const widthScale = shot.imageSize.width / viewportWidth
        const heightScale = shot.imageSize.height / viewportHeight
        const scaleDelta = Math.abs(widthScale - heightScale)
        if (
          !Number.isFinite(widthScale) ||
          !Number.isFinite(heightScale) ||
          widthScale <= 0 ||
          heightScale <= 0 ||
          scaleDelta > Math.max(widthScale, heightScale) * 0.02
        ) {
          throw new ToolError(
            'The page viewport changed while the screenshot was captured. Retry browser_screenshot before using image coordinates.'
          )
        }
        scale = widthScale
      }
      return {
        dataUrl: shot.dataUrl,
        imageSize: shot.imageSize,
        viewport,
        scale,
        ...(clip
          ? {
              element: elementClip?.element,
              refRecovered: elementClip?.refRecovered === true,
              clip: shot.clip ?? clip,
            }
          : {}),
      }
    }

    case 'browser_extract': {
      const instruction = requireStr(params, 'instruction')
      const contents = session.requireAutomationTab().view.webContents
      const page = await readWholePageText(contents, executionDeadline)
      return { instruction, page }
    }

    case 'browser_click': {
      const clickedTab = session.requireAutomationTab()
      const contents = clickedTab.view.webContents
      const elementId = requireNum(params, 'elementId')
      const click = pointerClick(params)
      const target = pageTargetForElement(elementId)
      const targetFrame = frameExecutionTarget(target, contents)
      let trusted = false
      let activation = 'synthetic-pointer'
      let prepared: Record<string, unknown>
      let preparedTopPoint: { x: number; y: number } | undefined
      let nativeFramePointReliable = false

      if (!targetFrame) {
        assertCurrentExecution()
        const first = unwrapPageResult(
          await execInPageWithSettleGrace(
            target,
            clickElement,
            [elementId, false, false],
            executionDeadline
          )
        )
        if (!isRecordLike(first)) throw new ToolError('Could not resolve that click target.')
        prepared = first

        // Moving the native pointer can reveal a hover overlay or make a
        // virtualized row move. Re-hit-test after the move and require a stable
        // point before pressing so the click cannot silently land elsewhere.
        let stable = false
        for (let attempt = 0; attempt < 2; attempt++) {
          const x = prepared.x
          const y = prepared.y
          if (typeof x !== 'number' || typeof y !== 'number') {
            throw new ToolError('Could not determine where to click that element.')
          }
          assertCurrentExecution()
          assertElementActionCurrent(contents, elementId, target)
          await cdp.moveMouse(contents, x, y)
          const checked = unwrapPageResult(
            await execInPage(
              target,
              clickElement,
              [elementId, false, false],
              false,
              executionDeadline
            )
          )
          if (!isRecordLike(checked)) throw new ToolError('Could not re-check that click target.')
          stable =
            typeof checked.x === 'number' &&
            typeof checked.y === 'number' &&
            Math.abs(checked.x - x) < 1 &&
            Math.abs(checked.y - y) < 1
          prepared = checked
          if (stable) break
        }
        if (!stable) {
          throw new ToolError(
            'The click target kept moving or was replaced. Take a fresh browser_snapshot and try again.'
          )
        }
      } else {
        assertCurrentExecution()
        await assertFrameEmbeddingVisible(targetFrame, undefined, executionDeadline)
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        const focused = unwrapPageResult(
          await execInPageWithSettleGrace(
            target,
            clickElement,
            [elementId, false, true],
            executionDeadline
          )
        )
        if (!isRecordLike(focused)) throw new ToolError('Could not resolve that click target.')
        prepared = focused
        let embedding = await assertFrameEmbeddingVisible(
          targetFrame,
          pointFromPrepared(prepared),
          executionDeadline
        )
        nativeFramePointReliable = embedding.nativePointReliable && Boolean(embedding.point)
        preparedTopPoint = embedding.point
        if (nativeFramePointReliable && preparedTopPoint) {
          let topPoint = preparedTopPoint
          let stable = false
          for (let attempt = 0; attempt < 2; attempt++) {
            assertCurrentExecution()
            assertElementActionCurrent(contents, elementId, target)
            await cdp.moveMouse(contents, topPoint.x, topPoint.y)
            const checked = await prepareElementSurface(target, elementId, executionDeadline)
            assertCurrentExecution()
            assertElementActionCurrent(contents, elementId, target)
            embedding = await assertFrameEmbeddingVisible(
              targetFrame,
              pointFromPrepared(checked),
              executionDeadline
            )
            const checkedPoint = embedding.point
            stable = Boolean(
              embedding.nativePointReliable &&
              checkedPoint &&
              Math.abs(checkedPoint.x - topPoint.x) < 1 &&
              Math.abs(checkedPoint.y - topPoint.y) < 1
            )
            prepared = checked
            preparedTopPoint = checkedPoint
            if (checkedPoint) topPoint = checkedPoint
            nativeFramePointReliable = embedding.nativePointReliable && Boolean(checkedPoint)
            if (stable) break
          }
          if (!stable) {
            throw new ToolError(
              'The framed click target kept moving or was replaced. Take a fresh browser_snapshot and try again.'
            )
          }
        }
      }

      const observeTopPage = targetFrame !== null || Number(prepared.frameDepth || 0) > 0
      const epochAtDispatch = navigationEpoch(contents)
      const urlAtDispatch = contents.getURL()
      const beforePage = await pageActionState(target, true, elementId)
      const beforeElement = await activeElementState(target)
      const beforeTopPage = observeTopPage ? await pageActionState(contents, true) : beforePage
      const beforeTopElement = observeTopPage ? await activeElementState(contents) : beforeElement

      if (!targetFrame) {
        // This is deliberately the final renderer round trip before the native
        // press. Baseline reads above can give a virtualized app time to move,
        // replace, or cover the row.
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        const finalCheck = unwrapPageResult(
          await execInPage(
            target,
            clickElement,
            [elementId, false, false],
            false,
            executionDeadline
          )
        )
        if (!isRecordLike(finalCheck)) throw new ToolError('Could not re-check that click target.')
        const x = finalCheck.x
        const y = finalCheck.y
        if (typeof x !== 'number' || typeof y !== 'number') {
          throw new ToolError('Could not determine where to click that element.')
        }
        if (
          typeof prepared.x !== 'number' ||
          typeof prepared.y !== 'number' ||
          Math.abs(x - prepared.x) >= 1 ||
          Math.abs(y - prepared.y) >= 1
        ) {
          throw new ToolError(
            'The click target moved during its final safety check. Take a fresh browser_snapshot and try again.'
          )
        }
        prepared = finalCheck
        try {
          assertCurrentExecution()
          assertElementActionCurrent(contents, elementId, target)
          // A hold keeps the press in flight for seconds; cancelling it mid-gesture must read as
          // an outcome that may have acted, never as a click that did not start.
          if (click.holdMs > 0) onActionOutcome?.({ status: 'pending' })
          await cdp.clickAt(contents, x, y, false, click, signal)
          trusted = true
          activation = 'native-pointer'
        } catch (error) {
          const nativePointer = { trusted: true, activation: 'native-pointer' }
          const rescued =
            navigationRescue(contents, epochAtDispatch, urlAtDispatch, nativePointer) ??
            closedTabRescue(error, nativePointer)
          if (rescued) return rescued
          throw new ToolError(
            `Native click dispatch failed (${getErrorMessage(error)}). The action was not retried because a partial pointer press may already have reached the page. Take a fresh snapshot before continuing.`
          )
        }
      } else {
        const finalSurface = await prepareElementSurface(target, elementId, executionDeadline)
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        const finalEmbedding = await assertFrameEmbeddingVisible(
          targetFrame,
          pointFromPrepared(finalSurface),
          executionDeadline
        )
        const finalTopPoint = finalEmbedding.point
        if (
          nativeFramePointReliable &&
          finalEmbedding.nativePointReliable &&
          preparedTopPoint &&
          finalTopPoint
        ) {
          if (
            Math.abs(finalTopPoint.x - preparedTopPoint.x) >= 1 ||
            Math.abs(finalTopPoint.y - preparedTopPoint.y) >= 1
          ) {
            throw new ToolError(
              'The framed click target moved during its final safety check. Take a fresh browser_snapshot and try again.'
            )
          }
          try {
            assertCurrentExecution()
            assertElementActionCurrent(contents, elementId, target)
            if (click.holdMs > 0) onActionOutcome?.({ status: 'pending' })
            await cdp.clickAt(contents, finalTopPoint.x, finalTopPoint.y, false, click, signal)
            trusted = true
            activation = 'native-pointer'
            prepared = finalSurface
          } catch (error) {
            const nativePointer = { trusted: true, activation: 'native-pointer' }
            const rescued =
              navigationRescue(contents, epochAtDispatch, urlAtDispatch, nativePointer) ??
              closedTabRescue(error, nativePointer)
            if (rescued) return rescued
            throw new ToolError(
              `Native framed click dispatch failed (${getErrorMessage(error)}). The action was not retried because a partial pointer press may already have reached the page. Take a fresh snapshot before continuing.`
            )
          }
        } else {
          if (!isPrimaryClick(click)) {
            throw new ToolError(
              'This framed control has no reliable pointer position, so only a plain left click can activate it. Use browser_screenshot and browser_click_at for other buttons, click counts, holds, or modifiers.'
            )
          }
          const activationKey = prepared.activationKey
          if (prepared.focusSucceeded === true && typeof activationKey === 'string') {
            // Observation probes above give the app time to open a modal, move a
            // virtualized row, or cover a still-focused control. Keyboard
            // activation can otherwise fire through that overlay, so repeat the
            // target's own hit test and then verify its exact embedding point.
            const focusedFrame = contents.focusedFrame
            if (!frameIsWithin(focusedFrame, targetFrame)) {
              throw new ToolError(
                'The requested frame control lost focus before activation. Take a fresh browser_snapshot and try again.'
              )
            }
            const focusStatus = await execInPage(target, activeElementSecrecy, [elementId]).catch(
              () => 'opaque'
            )
            if (focusStatus === 'secret' || focusStatus === 'opaque') {
              throw new ToolError(PASSWORD_REFUSAL)
            }
            if (focusStatus !== 'safe') {
              throw new ToolError(
                'The requested control lost focus before activation. Take a fresh browser_snapshot and try again.'
              )
            }
            try {
              assertCurrentExecution()
              assertElementActionCurrent(contents, elementId, target)
              await dispatchKeyCombo(contents, parseKeyCombo(activationKey))
              trusted = true
              activation = 'native-keyboard'
            } catch (error) {
              const uncertain = error instanceof KeyDispatchError && error.keyDownDispatched
              throw new ToolError(
                uncertain
                  ? 'The frame activation key-down may have reached the control, but dispatch did not complete. It was not retried; inspect the page and take a fresh snapshot before continuing.'
                  : `Trusted frame activation failed (${getErrorMessage(error)}). Take a fresh snapshot before retrying.`
              )
            }
          } else {
            assertCurrentExecution()
            assertElementActionCurrent(contents, elementId, target)
            let synthetic: unknown
            try {
              synthetic = unwrapPageResult(
                await execInPage(
                  target,
                  clickElement,
                  [elementId, true, false],
                  true,
                  executionDeadline
                )
              )
            } catch (error) {
              // A synchronous form-submit navigation destroys the context
              // before the dispatch's return value crosses the bridge.
              const rescued = navigationRescue(contents, epochAtDispatch, urlAtDispatch, {
                trusted: false,
                activation: 'synthetic',
              })
              if (rescued) return rescued
              throw error
            }
            if (!isRecordLike(synthetic) || synthetic.dispatched !== true) {
              const rescued = navigationRescue(contents, epochAtDispatch, urlAtDispatch, {
                trusted: false,
                activation: 'synthetic',
              })
              if (rescued) return rescued
              throw new ToolError('The frame did not confirm synthetic click dispatch.')
            }
          }
        }
      }
      await sleep(150)
      const afterElement = await activeElementState(target)
      const afterPage = await pageActionState(target, false, elementId)
      const afterTopPage = observeTopPage ? await pageActionState(contents) : afterPage
      const afterTopElement = observeTopPage ? await activeElementState(contents) : afterElement
      const observation = pageEffect(beforePage, afterPage, beforeElement, afterElement)
      const topObservation = observeTopPage
        ? pageEffect(beforeTopPage, afterTopPage, beforeTopElement, afterTopElement)
        : observation
      const activeTab = session.automationTab()
      const tabChanged = activeTab?.id !== clickedTab.id
      const effect = {
        ...observation.effect,
        ...(!observeTopPage
          ? {}
          : Object.fromEntries(
              Object.entries(topObservation.effect).map(([key, value]) => [
                `top${key[0].toUpperCase()}${key.slice(1)}`,
                value,
              ])
            )),
        tabChanged,
      }
      // Page-read URLs go blind when the click navigated and the origin
      // context died: the after-state reads {} and urlChanged computes false
      // for a maximally successful click. The driver-level epoch/URL survive
      // the teardown, so fold them in.
      const navigatedByDriver =
        !contents.isDestroyed() &&
        (navigationEpoch(contents) !== epochAtDispatch || contents.getURL() !== urlAtDispatch)
      const clickEffectObserved =
        observation.effect.urlChanged ||
        observation.effect.dialogChanged ||
        observation.effect.popupChanged ||
        observation.effect.targetChanged ||
        (prepared.editable === true && observation.effect.focusChanged)
      const topClickEffectObserved =
        observeTopPage &&
        (topObservation.effect.urlChanged ||
          topObservation.effect.dialogChanged ||
          topObservation.effect.popupChanged ||
          topObservation.effect.targetChanged)
      const effectObserved =
        clickEffectObserved || topClickEffectObserved || tabChanged || navigatedByDriver
      const possibleEffectObserved =
        observation.possibleEffectObserved ||
        topObservation.possibleEffectObserved ||
        tabChanged ||
        navigatedByDriver
      const dialogs = Array.from(
        new Set([
          ...(Array.isArray(afterPage.dialogs) ? afterPage.dialogs.map(String) : []),
          ...(Array.isArray(afterTopPage.dialogs) ? afterTopPage.dialogs.map(String) : []),
        ])
      )
      const navigated =
        observation.effect.urlChanged ||
        topObservation.effect.urlChanged ||
        tabChanged ||
        navigatedByDriver
      // Only a dialog that ARRIVED with the navigation obstructs it. Comparing
      // against the union of what was already open stops the false positive
      // that fires on every SPA route change under a persistent `role=dialog`
      // (a cookie banner, a side drawer, an emoji picker) — those are not
      // blocking anything, and reporting them made successful clicks read as
      // failures.
      const dialogsBefore = new Set([
        ...(Array.isArray(beforePage.dialogs) ? beforePage.dialogs.map(String) : []),
        ...(Array.isArray(beforeTopPage.dialogs) ? beforeTopPage.dialogs.map(String) : []),
      ])
      const newDialogs = dialogs.filter((dialog) => !dialogsBefore.has(dialog))
      const obstructedAfterNavigation = navigated && newDialogs.length > 0
      const notes: string[] = []
      if (obstructedAfterNavigation) {
        notes.push(`The page navigated, but a dialog opened above it (${newDialogs.join(', ')}).`)
      }
      if (!effectObserved) {
        notes.push(
          possibleEffectObserved
            ? 'Only background DOM/title churn followed the click; inspect the page before treating it as successful.'
            : 'No strong observable page change followed the click; inspect the page before treating it as successful.'
        )
      }
      return {
        dispatched: true,
        trusted,
        activation,
        element: prepared.element,
        refRecovered: prepared.refRecovered === true,
        ...(typeof prepared.clickedThrough === 'string'
          ? { clickedThrough: prepared.clickedThrough }
          : {}),
        effectObserved,
        possibleEffectObserved,
        effect,
        dialogs,
        obstructedAfterNavigation,
        ...(tabChanged && activeTab
          ? { activeTab: { tabId: activeTab.id, url: tabForAgent(activeTab.view.webContents).url } }
          : {}),
        ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
      }
    }

    case 'browser_batch': {
      const actions = parseBatchActions(params)
      const results: { index: number; tool: BrowserToolName; result: unknown }[] = []
      const stopped = (
        stoppedIndex: number,
        stoppedBy: 'failure' | 'page-change',
        error: string
      ) => ({
        completed: false,
        completedCount: results.length,
        stoppedIndex,
        stoppedBy,
        error,
        results,
      })
      for (const [index, action] of actions.entries()) {
        let tab: ReturnType<typeof session.requireAutomationTab>
        let epoch: number
        let url: string
        let snapshotValid: boolean
        let result: unknown
        // An action may dispatch input before it returns, so a cancelled or timed-out batch must
        // never read as not started once any action has begun.
        onActionOutcome?.({ status: 'pending' })
        try {
          tab = session.requireAutomationTab()
          epoch = navigationEpoch(tab.view.webContents)
          url = tab.view.webContents.getURL()
          snapshotValid = driverScopeState().snapshotTabId === tab.id
          result = await executeToolInner(
            action.tool,
            action.args,
            assertCurrentExecution,
            executionDeadline,
            invocationEpoch,
            signal
          )
        } catch (error) {
          return stopped(
            index,
            'failure',
            `Action ${index} (${action.tool}) failed: ${getErrorMessage(error)} Earlier actions already took effect.`
          )
        }
        results.push({ index, tool: action.tool, result })
        if (index === actions.length - 1) break
        if (
          session.automationTab()?.id !== tab.id ||
          navigationEpoch(tab.view.webContents) !== epoch ||
          tab.view.webContents.getURL() !== url ||
          (snapshotValid && driverScopeState().snapshotTabId !== tab.id)
        ) {
          return stopped(
            index + 1,
            'page-change',
            `Action ${index} (${action.tool}) changed the page, so the remaining actions did not run. Inspect the page before continuing.`
          )
        }
      }
      return { completed: true, completedCount: results.length, results }
    }

    case 'browser_fill_form': {
      const fields = parseFormFields(params)
      const contents = session.requireAutomationTab().view.webContents
      const epoch = navigationEpoch(contents)
      const url = contents.getURL()
      const state = driverScopeState()
      const tabIds = session
        .getTabsState()
        .tabs.map((tab) => tab.tabId)
        .join(',')
      const downloadIds = session
        .getBrowserDownloadsState(session.getBrowserScopeId())
        .downloads.map((download) => download.id)
        .join(',')
      const noticeCount = state.pendingNotices.length
      const deadline = Math.min(executionDeadline ?? Number.POSITIVE_INFINITY, Date.now() + 18_000)
      const results: Record<string, unknown>[] = []
      let stoppedIndex = 0
      let dispatchStarted = false
      const readField = async (field: FormField) => {
        const target = pageTargetForElement(field.elementId)
        if (target !== contents)
          throw new ToolError(
            'Form batches require top-page fields; use individual tools for framed fields.'
          )
        const readback = toRecord(
          unwrapPageResult(
            await execInPage(
              contents,
              readFormFieldState,
              [
                field.elementId,
                field.kind,
                field.kind === 'text'
                  ? field.text
                  : field.kind === 'select'
                    ? field.value
                    : field.checked,
              ],
              false,
              deadline
            )
          )
        )
        if (typeof readback.error === 'string') throw new ToolError(readback.error)
        if (typeof readback.matchesRequested !== 'boolean')
          throw new ToolError('The form field could not be verified.')
        return readback
      }
      const readBoundary = async () => {
        const boundary = toRecord(
          await execInPage(contents, readPageActionState, [], false, deadline)
        )
        if (
          !Array.isArray(boundary.dialogs) ||
          !Array.isArray(boundary.popups) ||
          boundary.observationTruncated === true
        ) {
          throw new ToolError(
            'The page state could not be fully verified for form filling. Use individual field tools.'
          )
        }
        return JSON.stringify([boundary.url, boundary.dialogs, boundary.popups])
      }
      const assertBoundary = () => {
        assertCurrentExecution()
        if (Date.now() >= deadline) throw new ToolError('Form filling reached its time limit.')
        assertActiveContents(contents, epoch)
        if (
          contents.getURL() !== url ||
          session
            .getTabsState()
            .tabs.map((tab) => tab.tabId)
            .join(',') !== tabIds ||
          state.pendingNotices.length !== noticeCount ||
          session
            .getBrowserDownloadsState(session.getBrowserScopeId())
            .downloads.map((download) => download.id)
            .join(',') !== downloadIds
        ) {
          throw new ToolError(
            'The page, tabs, dialogs, or downloads changed during form filling. Inspect the page before continuing.'
          )
        }
      }
      try {
        assertBoundary()
        const initialBoundary = await readBoundary()
        for (const [index, field] of fields.entries()) {
          stoppedIndex = index
          await readField(field)
          assertBoundary()
        }
        for (const [index, field] of fields.entries()) {
          stoppedIndex = index
          assertBoundary()
          if ((await readBoundary()) !== initialBoundary)
            throw new ToolError('A dialog, popup, or page transition interrupted form filling.')
          const before = await readField(field)
          assertBoundary()
          if (before.matchesRequested !== true) {
            dispatchStarted = true
            await executeToolInner(
              field.kind === 'text'
                ? 'browser_type'
                : field.kind === 'select'
                  ? 'browser_select_option'
                  : 'browser_set_checked',
              field.kind === 'text'
                ? { elementId: field.elementId, text: field.text }
                : field.kind === 'select'
                  ? { elementId: field.elementId, value: field.value }
                  : { elementId: field.elementId, checked: field.checked },
              assertBoundary,
              deadline,
              invocationEpoch
            )
          }
          assertBoundary()
          const readback = await readField(field)
          results.push({
            index,
            elementId: field.elementId,
            kind: field.kind,
            verified: readback.matchesRequested === true,
            ...omit(readback, ['matchesRequested', 'focused']),
          })
          if (readback.matchesRequested !== true)
            throw new ToolError(
              'The field did not retain the requested value. Inspect its readback before continuing.'
            )
          if (
            field.kind === 'text' &&
            before.matchesRequested !== true &&
            readback.focused !== true
          )
            throw new ToolError(
              'Focus moved away from the typed field. Inspect the page before continuing.'
            )
          if ((await readBoundary()) !== initialBoundary)
            throw new ToolError('A dialog, popup, or page transition interrupted form filling.')
          assertBoundary()
        }
        for (const [index, field] of fields.entries()) {
          stoppedIndex = index
          const readback = await readField(field)
          results[index] = {
            ...results[index],
            verified: readback.matchesRequested === true,
            ...omit(readback, ['matchesRequested', 'focused']),
          }
          assertBoundary()
          if (readback.matchesRequested !== true)
            throw new ToolError(
              'A previously filled field changed. Inspect the partial result before continuing.'
            )
        }
        if ((await readBoundary()) !== initialBoundary)
          throw new ToolError('A dialog, popup, or page transition interrupted form filling.')
        assertBoundary()
        return { completed: true, completedCount: fields.length, results }
      } catch (error) {
        try {
          assertCurrentExecution()
        } catch (stop) {
          // Reaching a refused page still leaves the fields already filled to report.
          if (!(stop instanceof SimPageRefusal)) throw stop
        }
        return {
          completed: false,
          completedCount: results.filter((result) => result.verified === true).length,
          stoppedIndex,
          results,
          error: getErrorMessage(error),
          doNotRetry: dispatchStarted,
          note: 'Earlier fields may already have taken effect. Inspect the readbacks and take a fresh snapshot before deciding which remaining fields to fill. Form filling is not atomic.',
        }
      }
    }

    case 'browser_type': {
      const elementId = requireNum(params, 'elementId')
      const text = params.text
      if (typeof text !== 'string') throw new ToolError('Missing required parameter "text"')
      const submit = params.submit === true
      const contents = session.requireAutomationTab().view.webContents
      const target = pageTargetForElement(elementId)
      const targetFrame = frameExecutionTarget(target, contents)

      // Native path: focus + select current content, then insert through the
      // IME pipeline so the text REPLACES what's there — the only write path
      // code editors (CodeMirror/Monaco) honor. The DOM selection set by the
      // page function covers plain fields; the real select-all keystroke
      // right after covers editors that track selection in their own model
      // (their keymaps handle it synchronously, where DOM-selection sync is
      // async and can lose a race with the insert). Falls back to the
      // synthetic value-setter when CDP is unavailable.
      assertCurrentExecution()
      assertElementActionCurrent(contents, elementId, target)
      // The settle grace covers a composer whose real contenteditable mounts a
      // beat after the surrounding view renders (Slack); nothing has been
      // dispatched yet, so reprobing is safe.
      const initialSurface = await prepareTypingSurface(
        target,
        elementId,
        true,
        executionDeadline,
        SETTLE_GRACE_MS
      )
      assertCurrentExecution()
      assertElementActionCurrent(contents, elementId, target)
      if (targetFrame) {
        await assertFrameEmbeddingVisible(
          targetFrame,
          pointFromPrepared(initialSurface),
          executionDeadline
        )
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
      }
      // A structured field, or the fallback below, takes its text by script without keystrokes.
      cdp.notifyAgentTyping(contents)
      const valueInput = initialSurface.valueInput === true
      let trusted = !valueInput
      let nativeInserted = false
      let nativeInsertAttempted = false
      try {
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        if (!valueInput) {
          await dispatchKeyCombo(
            contents,
            parseKeyCombo(process.platform === 'darwin' ? 'Cmd+A' : 'Control+A')
          )
        }
        // The guard above vetted the element we asked to focus, but the insert
        // below goes wherever focus actually is now, a round trip later. Login
        // forms that auto-advance from username to password move it in exactly
        // that window, so re-check the real target before sending text.
        // Deliberately after the select-all rather than before it: this needs
        // to sit as close to the write as possible. The cost is that a field
        // which stole focus may end up with its contents selected — it is
        // never read, and nothing is inserted into it.
        const beforePage = await pageActionState(target, true, elementId)
        const beforeElement = await activeElementState(target)
        const beforeTopPage = targetFrame ? await pageActionState(contents, true) : beforePage
        const beforeTopElement = targetFrame ? await activeElementState(contents) : beforeElement
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        const finalSurface = await prepareTypingSurface(target, elementId, false, executionDeadline)
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        if (targetFrame) {
          await assertFrameEmbeddingVisible(
            targetFrame,
            pointFromPrepared(finalSurface),
            executionDeadline
          )
          assertCurrentExecution()
          assertElementActionCurrent(contents, elementId, target)
        }
        if (targetFrame && !frameIsWithin(contents.focusedFrame, targetFrame)) {
          throw new ToolError(
            'The requested field lost frame focus before text insertion. Take a fresh browser_snapshot and try again.'
          )
        }
        if (targetFrame) {
          // Parent-frame hit testing can trigger app work. Verify the exact
          // focused editable once more without moving focus, and refuse if its
          // child-frame point changed while the embedding was inspected.
          const finalFocusSurface = await prepareTypingSurface(
            target,
            elementId,
            false,
            executionDeadline
          )
          if (
            Math.abs((finalFocusSurface.x as number) - (finalSurface.x as number)) >= 1 ||
            Math.abs((finalFocusSurface.y as number) - (finalSurface.y as number)) >= 1
          ) {
            throw new ToolError(
              'The requested field moved before text insertion. Take a fresh browser_snapshot and try again.'
            )
          }
        }
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        if ((finalSurface.valueInput === true) !== valueInput) {
          throw new ToolError('The field type changed before input. Take a fresh browser_snapshot.')
        }
        nativeInsertAttempted = true
        if (valueInput) {
          const written = unwrapPageResult(
            await execInPage(
              target,
              setFocusedInputValue,
              [elementId, text],
              false,
              executionDeadline
            ).catch((error) => {
              throw new ToolError(
                `The structured field write did not acknowledge completion (${getErrorMessage(error)}). It may have reached the field and was not retried; inspect the page before continuing.`
              )
            })
          )
          if (!isRecordLike(written) || written.dispatched !== true) {
            throw new ToolError(
              'The field did not acknowledge the value write. Inspect it before retrying.'
            )
          }
        } else {
          await cdp.insertText(contents, text)
        }
        nativeInserted = true

        let submitted = false
        let submitDispatched = false
        let submitUncertain = false
        let submissionEffectObserved = false
        let submitNote = ''
        if (submit) {
          // Establish a post-type baseline so a field value change cannot be
          // mistaken for proof that Enter submitted anything.
          await sleep(25)
          const beforeSubmitPage = await pageActionState(target, true, elementId)
          const beforeSubmitElement = await activeElementState(target)
          const beforeSubmitTopPage = targetFrame
            ? await pageActionState(contents, true)
            : beforeSubmitPage
          const beforeSubmitTopElement = targetFrame
            ? await activeElementState(contents)
            : beforeSubmitElement
          const frameStillFocused =
            !targetFrame || frameIsWithin(contents.focusedFrame, targetFrame)
          const submitFocus = frameStillFocused
            ? await execInPage(
                target,
                focusElementForTyping,
                [elementId, false],
                false,
                executionDeadline
              ).catch(() => null)
            : null
          const submitFocusError =
            isRecordLike(submitFocus) && typeof submitFocus.error === 'string'
              ? submitFocus.error
              : ''
          if (!isRecordLike(submitFocus) || submitFocus.focused !== true) {
            submitNote =
              submitFocusError === 'password' || !submitFocus
                ? 'Text was entered, but Enter was withheld because focus moved to an uninspectable or secret field.'
                : 'Text was entered, but Enter was withheld because the requested field lost focus.'
          } else {
            try {
              assertCurrentExecution()
              assertElementActionCurrent(contents, elementId, target)
              await dispatchKeyCombo(contents, parseKeyCombo('Enter'))
              submitDispatched = true
            } catch (error) {
              submitUncertain = error instanceof KeyDispatchError && error.keyDownDispatched
              submitNote = submitUncertain
                ? 'Enter key-down may have reached the page, but dispatch did not complete; submission is uncertain and was not retried.'
                : `Text was entered, but Enter dispatch failed (${getErrorMessage(error)}).`
            }
            await sleep(25)
            const afterSubmitElement = await activeElementState(target)
            const afterSubmitPage = await pageActionState(target, false, elementId)
            const submitObservation = pageEffect(
              beforeSubmitPage,
              afterSubmitPage,
              beforeSubmitElement,
              afterSubmitElement
            )
            const afterSubmitTopPage = targetFrame
              ? await pageActionState(contents)
              : afterSubmitPage
            const afterSubmitTopElement = targetFrame
              ? await activeElementState(contents)
              : afterSubmitElement
            const submitTopObservation = targetFrame
              ? pageEffect(
                  beforeSubmitTopPage,
                  afterSubmitTopPage,
                  beforeSubmitTopElement,
                  afterSubmitTopElement
                )
              : submitObservation
            submissionEffectObserved =
              submitObservation.effectObserved || submitTopObservation.effectObserved
            submitted = submitDispatched && submissionEffectObserved
          }
        }
        await sleep(50)
        const state = await activeElementState(target)
        const afterPage = await pageActionState(target, false, elementId)
        const observation = pageEffect(beforePage, afterPage, beforeElement, state)
        const afterTopPage = targetFrame ? await pageActionState(contents) : afterPage
        const afterTopElement = targetFrame ? await activeElementState(contents) : state
        const topObservation = targetFrame
          ? pageEffect(beforeTopPage, afterTopPage, beforeTopElement, afterTopElement)
          : observation
        const combinedObservation = {
          effectObserved: observation.effectObserved || topObservation.effectObserved,
          possibleEffectObserved:
            observation.possibleEffectObserved || topObservation.possibleEffectObserved,
          effect: {
            ...observation.effect,
            ...(targetFrame
              ? Object.fromEntries(
                  Object.entries(topObservation.effect).map(([key, value]) => [
                    `top${key[0].toUpperCase()}${key.slice(1)}`,
                    value,
                  ])
                )
              : {}),
          },
        }
        const notes: string[] = []
        if (typeof initialSurface.coveredBy === 'string') {
          notes.push(
            `The field is covered by ${initialSurface.coveredBy}, so the text went in through keyboard focus.`
          )
        }
        if (submitNote) notes.push(submitNote)
        if (!combinedObservation.effectObserved) {
          notes.push(
            combinedObservation.possibleEffectObserved
              ? 'Only weak background churn followed the text dispatch; inspect the field before treating it as changed.'
              : 'The field readback did not change after text dispatch; inspect it before treating the type as successful.'
          )
        }
        return {
          dispatched: true,
          trusted,
          replacedExisting: true,
          submitRequested: submit,
          submitDispatched,
          submitted,
          submitUncertain,
          submissionEffectObserved,
          ...state,
          ...combinedObservation,
          ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
        }
      } catch (error) {
        // A refusal is a decision, not a CDP failure — it must not be retried
        // through the synthetic path.
        if (error instanceof ToolError) throw error
        if (nativeInserted) {
          throw new ToolError(
            `Text was inserted, but post-input verification failed (${getErrorMessage(error)}). The write was not retried; inspect the field before continuing.`
          )
        }
        if (nativeInsertAttempted) {
          throw new ToolError(
            `Native text dispatch did not acknowledge completion (${getErrorMessage(error)}). The write may have reached the field and was not retried; inspect it before continuing.`
          )
        }
        trusted = false
        const beforePage = await pageActionState(target, true, elementId)
        const beforeElement = await activeElementState(target)
        const beforeTopPage = targetFrame ? await pageActionState(contents, true) : beforePage
        const beforeTopElement = targetFrame ? await activeElementState(contents) : beforeElement
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        const fallbackSurface = await prepareElementSurface(target, elementId, executionDeadline)
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        if (targetFrame) {
          await assertFrameEmbeddingVisible(
            targetFrame,
            pointFromPrepared(fallbackSurface),
            executionDeadline
          )
          assertCurrentExecution()
          assertElementActionCurrent(contents, elementId, target)
        }
        const fallback = unwrapPageResult(
          await execInPage(
            target,
            typeIntoElement,
            [elementId, text, submit],
            true,
            executionDeadline
          )
        )
        if (!isRecordLike(fallback) || fallback.dispatched !== true) {
          throw new ToolError('Synthetic typing did not report a completed field write.')
        }
        await sleep(50)
        const state = await activeElementState(target)
        const afterPage = await pageActionState(target, false, elementId)
        const observation = pageEffect(beforePage, afterPage, beforeElement, state)
        const afterTopPage = targetFrame ? await pageActionState(contents) : afterPage
        const afterTopElement = targetFrame ? await activeElementState(contents) : state
        const topObservation = targetFrame
          ? pageEffect(beforeTopPage, afterTopPage, beforeTopElement, afterTopElement)
          : observation
        const combinedObservation = {
          effectObserved: observation.effectObserved || topObservation.effectObserved,
          possibleEffectObserved:
            observation.possibleEffectObserved || topObservation.possibleEffectObserved,
          effect: {
            ...observation.effect,
            ...(targetFrame
              ? Object.fromEntries(
                  Object.entries(topObservation.effect).map(([key, value]) => [
                    `top${key[0].toUpperCase()}${key.slice(1)}`,
                    value,
                  ])
                )
              : {}),
          },
        }
        return {
          ...fallback,
          trusted,
          ...state,
          ...combinedObservation,
          submitRequested: submit,
          submitDispatched: fallback.submitDispatched === true,
          submitted: false,
          submitUncertain: false,
          submissionEffectObserved: false,
          ...(!combinedObservation.effectObserved
            ? {
                note: 'Synthetic typing produced no strong field/page change; inspect before continuing.',
              }
            : submit
              ? {
                  note: 'Text changed and Enter was dispatched synthetically, but submission was not independently proven; inspect the page.',
                }
              : {}),
        }
      }
    }

    case 'browser_press_key': {
      const requestedKey = requireStr(params, 'key')
      const combo = parseKeyCombo(requestedKey)
      const repeat = num(params, 'repeat') ?? 1
      if (!Number.isInteger(repeat) || repeat < 1 || repeat > MAX_KEY_REPEAT) {
        throw new ToolError(`repeat must be a whole number from 1 to ${MAX_KEY_REPEAT}.`)
      }
      const contents = session.requireAutomationTab().view.webContents
      const pressedNavigationEpoch = navigationEpoch(contents)
      let target: PageExecutionTarget = focusedPageTarget(contents)
      let pressedFrameEpoch =
        target === contents ? undefined : frameNavigationEpoch(contents, target as WebFrameMain)
      // Pasting would move the user's clipboard into the page, where the next
      // snapshot reports it as an ordinary field value — clipboards routinely
      // hold a password copied out of a password manager. Copy and cut would
      // overwrite whatever the user had there.
      if (comboTouchesClipboard(combo)) {
        throw new ToolError(
          'Refusing to use a clipboard shortcut. The clipboard belongs to the user and may ' +
            'hold credentials. Use browser_type to enter text.'
        )
      }
      let beforePage = await pageActionState(target, true)
      let beforeElement = await activeElementState(target)
      // Focus can move while the two observation probes above run. Re-resolve
      // the actual focused frame and install a fresh baseline there if needed,
      // then make the secrecy probe the final round trip before CDP dispatch.
      const dispatchTarget = focusedPageTarget(contents)
      if (dispatchTarget !== target) {
        target = dispatchTarget
        pressedFrameEpoch =
          target === contents ? undefined : frameNavigationEpoch(contents, target as WebFrameMain)
        beforePage = await pageActionState(target, true)
        beforeElement = await activeElementState(target)
      }
      const pressTargetFrame = frameExecutionTarget(target, contents)
      const beforeTopPage = pressTargetFrame ? await pageActionState(contents, true) : beforePage
      const beforeTopElement = pressTargetFrame ? await activeElementState(contents) : beforeElement
      const secrecy = await execInPage(target, activeElementSecrecy, []).catch(() => 'opaque')
      if (secrecy === 'secret') {
        throw new ToolError(PASSWORD_REFUSAL)
      }
      const opaqueSafeKeys = new Set([
        'Escape',
        'Tab',
        'ArrowUp',
        'ArrowDown',
        'ArrowLeft',
        'ArrowRight',
        'Home',
        'End',
        'PageUp',
        'PageDown',
      ])
      const safeForOpaqueFocus =
        opaqueSafeKeys.has(combo.key) && !combo.ctrl && !combo.meta && !combo.alt
      if (secrecy === 'opaque' && !safeForOpaqueFocus) {
        throw new ToolError(
          'Focus is inside a cross-origin frame whose contents cannot be inspected, so this ' +
            'keystroke could mutate or activate a password field. Ask the user to type in the visible ' +
            'browser, then take a fresh browser_snapshot.'
        )
      }
      let trusted = true
      let fallbackState: Record<string, unknown> = {}
      let pressesDispatched = 0
      try {
        for (; pressesDispatched < repeat; pressesDispatched++) {
          // A repeated key must never carry on into a credential field focus has reached.
          if (
            pressesDispatched > 0 &&
            (await execInPage(target, activeElementSecrecy, []).catch(() => 'opaque')) === 'secret'
          ) {
            throw new ToolError(PASSWORD_REFUSAL)
          }
          assertCurrentExecution()
          assertActiveContents(contents, pressedNavigationEpoch)
          assertFocusedTargetUnchanged(contents, target, pressedFrameEpoch)
          await dispatchKeyCombo(contents, combo)
        }
      } catch (error) {
        if (pressesDispatched > 0) {
          throw new ToolError(
            `Pressed ${requestedKey} ${pressesDispatched} of ${repeat} times before the page stopped accepting it (${getErrorMessage(error)}). Inspect the page before continuing.`
          )
        }
        if (error instanceof ToolError) throw error
        if (error instanceof KeyDispatchError && error.keyDownDispatched) {
          throw new ToolError(
            'The key-down may have reached the page but dispatch did not complete. The keystroke was not retried to avoid a duplicate action; inspect the page before continuing.'
          )
        }
        trusted = false
        // CDP unavailable (debugger detached): synthetic DOM fallback. It
        // cannot trigger default editing actions, so say so in the result.
        assertCurrentExecution()
        assertActiveContents(contents, pressedNavigationEpoch)
        assertFocusedTargetUnchanged(contents, target, pressedFrameEpoch)
        const fallbackSecrecy = await execInPage(target, activeElementSecrecy, []).catch(
          () => 'opaque'
        )
        if (fallbackSecrecy === 'secret') throw new ToolError(PASSWORD_REFUSAL)
        if (fallbackSecrecy === 'opaque' && !safeForOpaqueFocus) {
          throw new ToolError(
            'Focus became uninspectable before synthetic key dispatch; the key was withheld.'
          )
        }
        assertCurrentExecution()
        assertActiveContents(contents, pressedNavigationEpoch)
        assertFocusedTargetUnchanged(contents, target, pressedFrameEpoch)
        const fallback = unwrapPageResult(
          await execInPage(
            target,
            pressKeyOnPage,
            [combo.key, combo.code, combo.keyCode, combo.ctrl, combo.meta, combo.shift, combo.alt],
            true,
            executionDeadline
          )
        )
        if (
          !isRecordLike(fallback) ||
          fallback.pressed !== combo.key ||
          typeof fallback.target !== 'string'
        ) {
          throw new ToolError('The page did not confirm synthetic key dispatch.')
        }
        fallbackState = fallback
      }
      await sleep(150)
      const state = await activeElementState(target)
      const afterPage = await pageActionState(target)
      const observation = pageEffect(beforePage, afterPage, beforeElement, state)
      const afterTopPage = pressTargetFrame ? await pageActionState(contents) : afterPage
      const afterTopElement = pressTargetFrame ? await activeElementState(contents) : state
      const topObservation = pressTargetFrame
        ? pageEffect(beforeTopPage, afterTopPage, beforeTopElement, afterTopElement)
        : observation
      const combinedEffect = {
        ...observation.effect,
        ...(pressTargetFrame
          ? Object.fromEntries(
              Object.entries(topObservation.effect).map(([key, value]) => [
                `top${key[0].toUpperCase()}${key.slice(1)}`,
                value,
              ])
            )
          : {}),
      }
      const scrollKey =
        combo.key === 'PageUp' ||
        combo.key === 'PageDown' ||
        combo.key === 'ArrowUp' ||
        combo.key === 'ArrowDown' ||
        combo.key === 'Home' ||
        combo.key === 'End' ||
        combo.key === ' '
      const effectObserved =
        observation.effectObserved ||
        topObservation.effectObserved ||
        (scrollKey && (observation.effect.scrollChanged || topObservation.effect.scrollChanged))
      const possibleEffectObserved =
        effectObserved ||
        observation.possibleEffectObserved ||
        topObservation.possibleEffectObserved ||
        observation.effect.scrollChanged ||
        topObservation.effect.scrollChanged
      const dialogs = Array.from(
        new Set([
          ...(Array.isArray(afterPage.dialogs) ? afterPage.dialogs.map(String) : []),
          ...(Array.isArray(afterTopPage.dialogs) ? afterTopPage.dialogs.map(String) : []),
        ])
      )
      const notes: string[] = []
      if (!trusted) {
        notes.push('Delivered as a synthetic page event; editing shortcuts may not take effect.')
      }
      if (!effectObserved) {
        notes.push(
          observation.possibleEffectObserved
            ? 'Only background DOM/title churn followed the keystroke; the page may not support that shortcut.'
            : 'No strong observable page change followed the keystroke; the page may not support that shortcut.'
        )
      }
      return {
        ...fallbackState,
        pressed: requestedKey,
        ...(repeat > 1 ? { repeat: trusted ? repeat : 1 } : {}),
        primaryModifier: process.platform === 'darwin' ? 'Cmd' : 'Control',
        trusted,
        ...state,
        effect: combinedEffect,
        effectObserved,
        possibleEffectObserved,
        dialogs,
        ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
      }
    }

    case 'browser_scroll': {
      const direction = requireStr(params, 'direction')
      if (!['up', 'down', 'left', 'right'].includes(direction)) {
        throw new ToolError('Scroll direction must be "up", "down", "left", or "right".')
      }
      const contents = session.requireAutomationTab().view.webContents
      const elementId = num(params, 'elementId')
      const target =
        elementId !== undefined ? pageTargetForElement(elementId) : focusedPageTarget(contents)
      const targetFrame = frameExecutionTarget(target, contents)
      assertCurrentExecution()
      if (elementId !== undefined) assertElementActionCurrent(contents, elementId, target)
      else assertActiveContents(contents)
      if (targetFrame) {
        await assertFrameEmbeddingVisible(targetFrame, undefined, executionDeadline)
        assertCurrentExecution()
        if (elementId !== undefined) assertElementActionCurrent(contents, elementId, target)
        else assertActiveContents(contents)
      }
      const scrolled = unwrapPageResult(
        await execInPage(
          target,
          scrollPage,
          [direction, num(params, 'amount'), elementId],
          false,
          executionDeadline
        )
      )
      if (
        !isRecordLike(scrolled) ||
        typeof scrolled.movedBy !== 'number' ||
        !Number.isFinite(scrolled.movedBy)
      ) {
        throw new ToolError('The page did not return a valid scroll result.')
      }
      const { cursorAt, ...result } = scrolled
      // A framed page reports a point in its own viewport, not the tab's.
      if (
        !targetFrame &&
        isRecordLike(cursorAt) &&
        typeof cursorAt.x === 'number' &&
        typeof cursorAt.y === 'number'
      ) {
        cdp.notifyAgentPointer(contents, { x: cursorAt.x, y: cursorAt.y }, false)
      }
      return result
    }

    case 'browser_select_option': {
      const values = params.values
      if (values !== undefined && params.value !== undefined) {
        throw new ToolError('Provide value or values, not both.')
      }
      if (
        values !== undefined &&
        (!Array.isArray(values) ||
          values.length > 100 ||
          values.some((value) => typeof value !== 'string'))
      ) {
        throw new ToolError('values must be an array of at most 100 strings.')
      }
      const selection = values === undefined ? requireStr(params, 'value') : (values as string[])
      const contents = session.requireAutomationTab().view.webContents
      const elementId = requireNum(params, 'elementId')
      const target = pageTargetForElement(elementId)
      const targetFrame = frameExecutionTarget(target, contents)
      assertCurrentExecution()
      assertElementActionCurrent(contents, elementId, target)
      let surface = await prepareElementSurface(target, elementId, executionDeadline)
      assertCurrentExecution()
      assertElementActionCurrent(contents, elementId, target)
      let selectPoint = targetFrame ? undefined : pointFromPrepared(surface)
      if (targetFrame) {
        await assertFrameEmbeddingVisible(
          targetFrame,
          pointFromPrepared(surface),
          executionDeadline
        )
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        // Parent-frame hit testing can itself trigger app work. Re-resolve the
        // target and verify the exact point once more immediately before the
        // DOM selection write.
        surface = await prepareElementSurface(target, elementId, executionDeadline)
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        const embedding = await assertFrameEmbeddingVisible(
          targetFrame,
          pointFromPrepared(surface),
          executionDeadline
        )
        selectPoint = embedding.nativePointReliable ? embedding.point : undefined
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
      }
      if (selectPoint) cdp.notifyAgentPointer(contents, selectPoint, true)
      const selected = unwrapPageResult(
        await execInPage(
          target,
          selectOptionInElement,
          [elementId, selection],
          false,
          executionDeadline
        )
      )
      if (
        !isRecordLike(selected) ||
        typeof selected.selected !== 'string' ||
        typeof selected.value !== 'string'
      ) {
        throw new ToolError('The page did not confirm the requested dropdown selection.')
      }
      await sleep(50)
      const state = unwrapPageResult(await execInPage(target, readSelectElementState, [elementId]))
      const selectedValues = selected.values
      const readbackValues = isRecordLike(state) ? state.values : undefined
      const selectedLabels = selected.labels
      const readbackLabels = isRecordLike(state) ? state.labels : undefined
      const effectObserved =
        isRecordLike(state) &&
        selected.selected === state.selected &&
        selected.value === state.value &&
        (!Array.isArray(selectedValues) ||
          (Array.isArray(readbackValues) &&
            selectedValues.length === readbackValues.length &&
            selectedValues.every((value, index) => value === readbackValues[index]) &&
            Array.isArray(selectedLabels) &&
            Array.isArray(readbackLabels) &&
            selectedLabels.length === readbackLabels.length &&
            selectedLabels.every((label, index) => label === readbackLabels[index])))
      return {
        ...selected,
        effectObserved,
        readback: state,
        ...(!effectObserved
          ? { note: 'The dropdown did not retain the requested option; inspect before continuing.' }
          : {}),
      }
    }

    case 'browser_set_checked': {
      const elementId = requireNum(params, 'elementId')
      if (typeof params.checked !== 'boolean') {
        throw new ToolError('Missing required boolean parameter "checked"')
      }
      const checked = params.checked
      const target = pageTargetForElement(elementId)
      const before = toRecord(
        unwrapPageResult(
          await execInPage(target, readCheckableElementState, [elementId], false, executionDeadline)
        )
      )
      if (before.checked === checked) {
        return {
          checked,
          changed: false,
          dispatched: false,
          element: before.kind,
          refRecovered: before.refRecovered === true,
        }
      }
      if (before.disabled === true) throw new ToolError('That control is disabled.')
      if (before.readOnly === true) throw new ToolError('That control is read-only.')
      if (
        !checked &&
        (before.kind === 'input:radio' ||
          before.kind === 'role:radio' ||
          before.kind === 'role:menuitemradio')
      ) {
        throw new ToolError('Radio buttons cannot be unchecked directly. Select another option.')
      }

      const clickResult = toRecord(
        await executeToolInner(
          'browser_click',
          { elementId },
          assertCurrentExecution,
          executionDeadline,
          invocationEpoch
        )
      )
      const readbackDeadline = Math.min(
        Date.now() + SETTLE_GRACE_MS,
        executionDeadline ?? Number.POSITIVE_INFINITY
      )
      let after: Record<string, unknown>
      for (;;) {
        assertCurrentExecution()
        after = toRecord(
          unwrapPageResult(
            await execInPage(
              target,
              readCheckableElementState,
              [elementId],
              false,
              executionDeadline
            )
          )
        )
        if (after.checked === checked) break
        if (Date.now() + SETTLE_PROBE_INTERVAL_MS > readbackDeadline) {
          throw new ToolError(
            'The control did not reach the requested checked state. Take a fresh browser_snapshot and inspect the page.'
          )
        }
        await sleep(SETTLE_PROBE_INTERVAL_MS)
      }
      return {
        checked,
        changed: true,
        dispatched: clickResult.dispatched === true,
        trusted: clickResult.trusted === true,
        element: after.kind,
        refRecovered: before.refRecovered === true || after.refRecovered === true,
      }
    }

    case 'browser_hover': {
      const contents = session.requireAutomationTab().view.webContents
      if (params.elementId === undefined) {
        const hoverNavigationEpoch = navigationEpoch(contents)
        const x = requireNum(params, 'x')
        const y = requireNum(params, 'y')
        const path = pointerPath(params)
        if (path.via.length === 0 && path.durationMs !== null) {
          throw new ToolError(
            'durationMs paces a hover route; pass via points for the pointer to travel through.'
          )
        }
        assertCurrentExecution()
        assertActiveContents(contents, hoverNavigationEpoch)
        const pointTarget = unwrapPageResult(
          await execInPage(contents, describePointTarget, [x, y], false, executionDeadline)
        )
        if (!isRecordLike(pointTarget) || pointTarget.found !== true) {
          throw new ToolError(NOTHING_RENDERED_AT_POINT)
        }
        const beforePage = await pageActionState(contents, true)
        const beforeElement = await activeElementState(contents)
        assertCurrentExecution()
        assertActiveContents(contents, hoverNavigationEpoch)
        await cdp.movePointer(contents, path, { x, y }, signal)
        await sleep(150)
        const afterElement = await activeElementState(contents)
        const afterPage = await pageActionState(contents)
        const observation = pageEffect(beforePage, afterPage, beforeElement, afterElement)
        const effectObserved =
          observation.effect.urlChanged ||
          observation.effect.dialogChanged ||
          observation.effect.popupChanged
        return {
          hovered: true,
          x,
          y,
          trusted: true,
          effect: observation.effect,
          possibleEffectObserved: observation.possibleEffectObserved,
          effectObserved,
          ...(!effectObserved
            ? {
                note: observation.possibleEffectObserved
                  ? 'The page changed while the pointer moved; confirm the intended effect with browser_snapshot or browser_screenshot.'
                  : 'No tooltip, menu, or other strong hover effect was observed.',
              }
            : {}),
        }
      }
      if ('via' in params || 'durationMs' in params) {
        throw new ToolError(
          'via and durationMs apply to a coordinate hover; pass x and y instead of elementId.'
        )
      }
      const elementId = requireNum(params, 'elementId')
      const target = pageTargetForElement(elementId)
      const targetFrame = frameExecutionTarget(target, contents)
      let beforePage = await pageActionState(target, true, elementId)
      let beforeElement = await activeElementState(target)
      let beforeTopPage = targetFrame ? await pageActionState(contents, true) : beforePage
      let beforeTopElement = targetFrame ? await activeElementState(contents) : beforeElement
      // Preparing the surface scrolls the element into view, so a baseline
      // taken before it always reports scrollChanged — the tool's own probe,
      // not the hover's effect. That pinned every unproductive hover to
      // "background churn" instead of the honest "nothing happened", and hid
      // real scrolling caused by the hover itself. Re-baseline once the scroll
      // has settled and before the pointer moves.
      const rebaseline = async (): Promise<void> => {
        beforePage = await pageActionState(target, true, elementId)
        beforeElement = await activeElementState(target)
        beforeTopPage = targetFrame ? await pageActionState(contents, true) : beforePage
        beforeTopElement = targetFrame ? await activeElementState(contents) : beforeElement
      }
      let trusted = false
      let result: unknown
      if (!targetFrame) {
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        let prepared = await prepareElementSurface(target, elementId, executionDeadline, true)
        await rebaseline()
        let stable = false
        for (let attempt = 0; attempt < 2; attempt++) {
          assertCurrentExecution()
          assertElementActionCurrent(contents, elementId, target)
          await cdp.moveMouse(contents, prepared.x as number, prepared.y as number)
          const checked = await prepareElementSurface(target, elementId, executionDeadline, true)
          stable =
            Math.abs((checked.x as number) - (prepared.x as number)) < 1 &&
            Math.abs((checked.y as number) - (prepared.y as number)) < 1
          prepared = checked
          if (stable) break
        }
        if (!stable) {
          throw new ToolError(
            'The hover target kept moving or was replaced. Take a fresh browser_snapshot and try again.'
          )
        }
        result = { hovered: true, element: prepared.element, refRecovered: prepared.refRecovered }
        trusted = true
      } else {
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        let surface = await prepareElementSurface(target, elementId, executionDeadline, true)
        await rebaseline()
        assertCurrentExecution()
        assertElementActionCurrent(contents, elementId, target)
        let embedding = await assertFrameEmbeddingVisible(
          targetFrame,
          pointFromPrepared(surface),
          executionDeadline
        )
        if (embedding.nativePointReliable && embedding.point) {
          let topPoint = embedding.point
          let stable = false
          for (let attempt = 0; attempt < 2; attempt++) {
            assertCurrentExecution()
            assertElementActionCurrent(contents, elementId, target)
            await cdp.moveMouse(contents, topPoint.x, topPoint.y)
            const checked = await prepareElementSurface(target, elementId, executionDeadline, true)
            embedding = await assertFrameEmbeddingVisible(
              targetFrame,
              pointFromPrepared(checked),
              executionDeadline
            )
            const checkedPoint = embedding.point
            stable = Boolean(
              embedding.nativePointReliable &&
              checkedPoint &&
              Math.abs(checkedPoint.x - topPoint.x) < 1 &&
              Math.abs(checkedPoint.y - topPoint.y) < 1
            )
            surface = checked
            if (checkedPoint) topPoint = checkedPoint
            if (stable) break
          }
          if (!stable) {
            throw new ToolError(
              'The framed hover target kept moving or was replaced. Take a fresh browser_snapshot and try again.'
            )
          }
          result = {
            hovered: true,
            element: surface.element,
            refRecovered: surface.refRecovered,
          }
          trusted = true
        } else {
          assertCurrentExecution()
          assertElementActionCurrent(contents, elementId, target)
          surface = await prepareElementSurface(target, elementId, executionDeadline, true)
          await assertFrameEmbeddingVisible(
            targetFrame,
            pointFromPrepared(surface),
            executionDeadline
          )
          assertCurrentExecution()
          assertElementActionCurrent(contents, elementId, target)
          result = unwrapPageResult(
            await execInPage(target, hoverElement, [elementId], false, executionDeadline)
          )
        }
      }
      if (!isRecordLike(result) || result.hovered !== true) {
        throw new ToolError('The page did not confirm hover dispatch.')
      }
      await sleep(150)
      const afterElement = await activeElementState(target)
      const afterPage = await pageActionState(target, false, elementId)
      const observation = pageEffect(beforePage, afterPage, beforeElement, afterElement)
      const afterTopPage = targetFrame ? await pageActionState(contents) : afterPage
      const afterTopElement = targetFrame ? await activeElementState(contents) : afterElement
      const topObservation = targetFrame
        ? pageEffect(beforeTopPage, afterTopPage, beforeTopElement, afterTopElement)
        : observation
      const effectObserved =
        observation.effect.urlChanged ||
        observation.effect.dialogChanged ||
        observation.effect.popupChanged ||
        observation.effect.targetChanged ||
        topObservation.effect.urlChanged ||
        topObservation.effect.dialogChanged ||
        topObservation.effect.popupChanged ||
        topObservation.effect.targetChanged
      const possibleEffectObserved =
        observation.possibleEffectObserved || topObservation.possibleEffectObserved
      const effect = {
        ...observation.effect,
        ...(targetFrame
          ? Object.fromEntries(
              Object.entries(topObservation.effect).map(([key, value]) => [
                `top${key[0].toUpperCase()}${key.slice(1)}`,
                value,
              ])
            )
          : {}),
      }
      return {
        ...result,
        trusted,
        effect,
        possibleEffectObserved,
        effectObserved,
        ...(!effectObserved
          ? {
              // A capped scan cannot claim nothing appeared: overlays are
              // commonly portalled to the END of <body>, which is exactly the
              // part a truncated walk misses. Say so instead of reporting a
              // partial look with full confidence.
              note:
                afterPage.observationTruncated === true ||
                afterTopPage.observationTruncated === true
                  ? 'This page is too large to scan completely, so a tooltip or menu that opened may not have been seen. Confirm with browser_snapshot or browser_screenshot before concluding the hover did nothing.'
                  : possibleEffectObserved
                    ? 'Only background DOM/title churn followed the hover; a tooltip/menu was not confirmed.'
                    : 'No tooltip, menu, focus, or other strong hover effect was observed.',
            }
          : {}),
      }
    }

    case 'browser_click_at': {
      const clickedTab = session.requireAutomationTab()
      const contents = clickedTab.view.webContents
      const x = requireNum(params, 'x')
      const y = requireNum(params, 'y')
      const click = pointerClick(params)
      const clickNavigationEpoch = navigationEpoch(contents)
      const urlAtDispatch = contents.getURL()
      assertCurrentExecution()
      assertActiveContents(contents)
      const pointTarget = unwrapPageResult(
        await execInPage(contents, describePointTarget, [x, y], false, executionDeadline)
      )
      if (!isRecordLike(pointTarget) || pointTarget.found !== true) {
        throw new ToolError(NOTHING_RENDERED_AT_POINT)
      }
      if (pointTarget.fileInput === true) {
        throw new ToolError(FILE_INPUT_REFUSAL)
      }
      const beforePage = await pageActionState(contents, true)
      const beforeElement = await activeElementState(contents)
      assertCurrentExecution()
      assertActiveContents(contents, clickNavigationEpoch)
      if (click.holdMs > 0) onActionOutcome?.({ status: 'pending' })
      try {
        await cdp.clickAt(contents, x, y, true, click, signal)
      } catch (error) {
        const nativePointer = { trusted: true, activation: 'native-pointer' }
        const rescued =
          navigationRescue(contents, clickNavigationEpoch, urlAtDispatch, nativePointer) ??
          closedTabRescue(error, nativePointer)
        if (rescued) return rescued
        throw new ToolError(
          `Native click dispatch failed (${getErrorMessage(error)}). The action was not retried because a partial pointer press may already have reached the page. Take a fresh snapshot before continuing.`
        )
      }
      await sleep(150)
      const afterElement = await activeElementState(contents)
      const afterPage = await pageActionState(contents)
      const observation = pageEffect(beforePage, afterPage, beforeElement, afterElement)
      const activeTab = session.automationTab()
      const tabChanged = activeTab?.id !== clickedTab.id
      // targetChanged is deliberately absent: this tool has no elementId, so
      // pageActionState captures no targetState and the term could only ever
      // be false. Listing it read as coverage this tool does not have.
      const effectObserved =
        observation.effect.urlChanged ||
        observation.effect.dialogChanged ||
        observation.effect.popupChanged ||
        (pointTarget.editable === true && observation.effect.focusChanged) ||
        tabChanged
      const dialogs = Array.isArray(afterPage.dialogs) ? afterPage.dialogs.map(String) : []
      const notes: string[] = []
      if (pointTarget.secret === true) {
        notes.push(
          'The point resolves to a password field. Focusing it is fine, but typing there is refused. If your tools include one that signs in with a login the user saved, use it on this field; otherwise ask the user to enter credentials in the visible browser, then take a fresh browser_snapshot.'
        )
      }
      if (pointTarget.crossOriginFrame === true) {
        notes.push(
          'The point lands inside an embedded frame that could not be inspected; the click was dispatched but its target is unverified.'
        )
      }
      if (!effectObserved) {
        notes.push(
          observation.possibleEffectObserved || tabChanged
            ? 'Only background DOM/title churn followed the click; inspect the page before treating it as successful.'
            : 'No strong observable page change followed the click; inspect the page before treating it as successful.'
        )
      }
      return {
        dispatched: true,
        trusted: true,
        activation: 'native-pointer',
        clickedAt: { x, y },
        clickCount: click.clickCount,
        target: pointTarget.element,
        targetCursor: pointTarget.cursor,
        effectObserved,
        possibleEffectObserved: observation.possibleEffectObserved || tabChanged,
        effect: { ...observation.effect, tabChanged },
        dialogs,
        ...(tabChanged && activeTab
          ? { activeTab: { tabId: activeTab.id, url: tabForAgent(activeTab.view.webContents).url } }
          : {}),
        ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
      }
    }

    case 'browser_insert_text': {
      const text = requireStr(params, 'text')
      const submit = params.submit === true
      const contents = session.requireAutomationTab().view.webContents
      const insertNavigationEpoch = navigationEpoch(contents)
      const target: PageExecutionTarget = focusedPageTarget(contents)
      const secrecy = await execInPage(target, activeElementSecrecy, []).catch(() => 'opaque')
      if (secrecy === 'secret') throw new ToolError(PASSWORD_REFUSAL)
      if (secrecy === 'opaque') {
        throw new ToolError(
          'Focus is inside a cross-origin frame whose contents cannot be inspected, so this ' +
            'insertion could reach a password field. Ask the user to type in the visible browser, then ' +
            'take a fresh browser_snapshot.'
        )
      }
      const focusState = unwrapPageResult(
        await execInPage(target, describeFocusedEditable, [], false, executionDeadline)
      )
      if (!isRecordLike(focusState) || focusState.editable !== true) {
        const reason = isRecordLike(focusState) ? String(focusState.reason || '') : ''
        // Name the element that actually held focus. Without it the agent
        // cannot tell "I focused the wrong thing" from "this tool cannot type
        // here", and it retries variations of the same failing approach.
        const focused = isRecordLike(focusState)
          ? [
              focusState.focusedTag ? `<${String(focusState.focusedTag)}>` : '',
              focusState.focusedRole ? `role="${String(focusState.focusedRole)}"` : '',
              focusState.contentEditable && focusState.contentEditable !== 'unset'
                ? `contenteditable="${String(focusState.contentEditable)}"`
                : '',
            ]
              .filter(Boolean)
              .join(' ')
          : ''
        throw new ToolError(
          reason === 'none'
            ? 'No element is focused. Click the field first (browser_click or browser_click_at), then insert text.'
            : `The focused element does not accept text${reason ? ` (${reason})` : ''}${
                focused ? `; focus is on ${focused}` : ''
              }. Click the field you want to type into, then insert text.`
        )
      }
      const beforePage = await pageActionState(target, true)
      const beforeElement = await activeElementState(target)
      // Observe the TOP document too when typing inside a frame. A submit that
      // navigates the top page is invisible to a frame-scoped observation, so a
      // successful send reported effectObserved: false. Newly reachable now
      // that the focus check descends into frames at all.
      const insertInFrame = target !== contents
      const beforeTopPage = insertInFrame ? await pageActionState(contents, true) : beforePage
      assertCurrentExecution()
      assertActiveContents(contents, insertNavigationEpoch)
      assertFocusedTargetUnchanged(contents, target)
      try {
        await cdp.insertText(contents, text)
      } catch (error) {
        throw new ToolError(
          `Native text insertion failed (${getErrorMessage(error)}). Take a fresh snapshot before retrying.`
        )
      }
      let submitDispatched = false
      if (submit) {
        await sleep(25)
        assertCurrentExecution()
        assertActiveContents(contents, insertNavigationEpoch)
        try {
          await dispatchKeyCombo(contents, parseKeyCombo('Enter'))
          submitDispatched = true
        } catch {
          // Reported below through submitDispatched: false.
        }
      }
      await sleep(150)
      const state = await activeElementState(target)
      const afterPage = await pageActionState(target)
      const observation = pageEffect(beforePage, afterPage, beforeElement, state)
      const topObservation = insertInFrame
        ? pageEffect(beforeTopPage, await pageActionState(contents, true), beforeElement, state)
        : observation
      const effect: Record<string, boolean> = {
        ...observation.effect,
        urlChanged: observation.effect.urlChanged || topObservation.effect.urlChanged,
        dialogChanged: observation.effect.dialogChanged || topObservation.effect.dialogChanged,
      }
      // targetChanged is deliberately absent: this tool has no elementId, so
      // pageActionState captures no targetState and the term could only ever
      // be false. Listing it read as coverage this tool does not have.
      const effectObserved = effect.fieldChanged || effect.urlChanged || effect.dialogChanged
      return {
        dispatched: true,
        trusted: true,
        kind: focusState.kind,
        insertedChars: text.length,
        ...state,
        effectObserved,
        possibleEffectObserved:
          observation.possibleEffectObserved || topObservation.possibleEffectObserved,
        effect,
        submitRequested: submit,
        submitDispatched,
        ...(focusState.kind === 'canvas' || focusState.kind === 'textbox-role'
          ? {
              note: 'The focused editor is canvas/model-backed, so field readback cannot confirm the text — verify visually with browser_screenshot.',
            }
          : !effectObserved
            ? {
                note: 'Insertion produced no observable field or page change; inspect the page before continuing.',
              }
            : {}),
      }
    }

    case 'browser_drag': {
      const draggedTab = session.requireAutomationTab()
      const contents = draggedTab.view.webContents
      const dragNavigationEpoch = navigationEpoch(contents)
      const path = pointerPath(params)

      const resolveEndpoint = async (
        which: 'from' | 'to'
      ): Promise<{ x: number; y: number; element?: string }> => {
        const elementId = num(params, `${which}ElementId`)
        if (elementId !== undefined) {
          const target = pageTargetForElement(elementId)
          if (frameExecutionTarget(target, contents)) {
            throw new ToolError(
              `Dragging elements inside embedded frames is not supported. Use ${which}X/${which}Y viewport coordinates instead.`
            )
          }
          const prepared = unwrapPageResult(
            await execInPageWithSettleGrace(
              target,
              clickElement,
              [elementId, false, false],
              executionDeadline
            )
          )
          if (
            !isRecordLike(prepared) ||
            typeof prepared.x !== 'number' ||
            typeof prepared.y !== 'number'
          ) {
            throw new ToolError(`Could not resolve the ${which} element for the drag.`)
          }
          return {
            x: prepared.x,
            y: prepared.y,
            ...(typeof prepared.element === 'string' ? { element: prepared.element } : {}),
          }
        }
        const pointX = num(params, `${which}X`)
        const pointY = num(params, `${which}Y`)
        if (pointX === undefined || pointY === undefined) {
          throw new ToolError(
            `Provide either ${which}ElementId or both ${which}X and ${which}Y for the drag ${which === 'from' ? 'source' : 'target'}.`
          )
        }
        const probe = unwrapPageResult(
          await execInPage(
            contents,
            describePointTarget,
            [pointX, pointY],
            false,
            executionDeadline
          )
        )
        if (!isRecordLike(probe) || probe.found !== true) {
          throw new ToolError(
            `Nothing is rendered at the ${which} point. Coordinates are CSS pixels in the current viewport — when reading them off a browser_screenshot, follow its caption's X/Y coordinate mapping and crop origin.`
          )
        }
        return {
          x: pointX,
          y: pointY,
          ...(typeof probe.element === 'string' ? { element: probe.element } : {}),
        }
      }

      assertCurrentExecution()
      assertActiveContents(contents)
      const from = await resolveEndpoint('from')
      const to = await resolveEndpoint('to')
      if (path.via.length === 0 && Math.abs(from.x - to.x) < 1 && Math.abs(from.y - to.y) < 1) {
        throw new ToolError('The drag source and target are the same point; nothing to drag.')
      }
      const beforePage = await pageActionState(contents, true)
      const beforeElement = await activeElementState(contents)
      assertCurrentExecution()
      assertActiveContents(contents, dragNavigationEpoch)
      let interception: { nativeDragIntercepted: boolean }
      try {
        interception = await cdp.dragPointer(contents, from, to, path, signal)
      } catch (error) {
        throw new ToolError(
          `Native drag dispatch failed (${getErrorMessage(error)}). The pointer may have been mid-drag; take a fresh snapshot to see the page's current state before retrying.`
        )
      }
      await sleep(200)
      const afterElement = await activeElementState(contents)
      const afterPage = await pageActionState(contents)
      const observation = pageEffect(beforePage, afterPage, beforeElement, afterElement)
      // targetChanged is deliberately absent: this tool has no elementId, so
      // pageActionState captures no targetState and the term could only ever be
      // false. domChanged IS trusted here — unlike every other tool — because a
      // drop that reorders a list may change nothing else observable.
      const effectObserved =
        observation.effect.domChanged ||
        observation.effect.urlChanged ||
        observation.effect.dialogChanged ||
        observation.effect.scrollChanged
      const dialogs = Array.isArray(afterPage.dialogs) ? afterPage.dialogs.map(String) : []
      return {
        dispatched: true,
        trusted: true,
        nativeHtml5Drag: interception.nativeDragIntercepted,
        from,
        to,
        effectObserved,
        possibleEffectObserved: observation.possibleEffectObserved,
        effect: observation.effect,
        dialogs,
        ...(!effectObserved
          ? {
              note: 'No observable page change followed the drag. Verify with browser_snapshot or browser_screenshot; some drop targets only commit on their own animation frame.',
            }
          : {}),
      }
    }

    case 'browser_zoom': {
      const action = requireStr(params, 'action')
      if (action !== 'in' && action !== 'out' && action !== 'reset') {
        throw new ToolError('Zoom action must be "in", "out", or "reset".')
      }
      const contents = session.requireAutomationTab().view.webContents
      const current = contents.getZoomFactor()
      const next =
        action === 'reset' ? BASE_ZOOM_FACTOR : steppedZoomFactor(current, action === 'in' ? 1 : -1)
      invalidateSnapshot()
      contents.setZoomFactor(next)
      await sleep(100)
      return { action, zoomPercent: zoomPercentOf(contents.getZoomFactor()) }
    }

    case 'browser_fill_saved_login': {
      const elementId = requireNum(params, 'elementId')
      const target = pageTargetForElement(elementId)
      const contents = session.requireAutomationTab().view.webContents
      // The browser preload, which does the fill, runs only in the top document.
      if (target !== contents) {
        throw new ToolError(
          'That field is inside an embedded frame, where saved logins cannot be filled. Ask the user to sign in in the visible browser, then take a fresh browser_snapshot.'
        )
      }
      const coordinator = fillCoordinator()
      if (!coordinator) throw new ToolError('Saved logins are unavailable in this browser.')
      const focusField = async () => {
        const focused = toRecord(
          await execInPage(target, focusLoginField, [elementId], false, executionDeadline)
        )
        if (focused.error !== 'not-login-field') unwrapPageResult(focused)
        if (focused.focused !== true) {
          throw new ToolError(
            'That element is not a username, email, or password field that can take focus. Target the sign-in form field itself.'
          )
        }
        assertCurrentExecution()
        // The page fills the login itself, so no keystroke announces it.
        cdp.notifyAgentTyping(contents)
      }
      return describeSavedLoginResult(
        await coordinator.signInForAgent(contents, session.getBrowserScopeId(), {
          focusField,
          usernameHint: str(params, 'username'),
          signal,
          deadline: executionDeadline,
        })
      )
    }

    case 'browser_request_takeover': {
      // The reason renders in the chat's tool row, not here — but require it
      // so the model always tells the user why control was handed over.
      requireStr(params, 'reason')
      return await runTakeover(str(params, 'purpose'), invocationEpoch)
    }

    default: {
      const exhaustive: never = tool
      throw new ToolError(`Unknown tool: ${String(exhaustive)}`)
    }
  }
}

/**
 * Attaches auto-handled page-state notices (currently dismissed dialogs) to
 * the outgoing result so the model learns what happened without a dedicated
 * tool.
 */
function withNotices(result: unknown): unknown {
  const state = driverScopeState()
  if (state.pendingNotices.length === 0) return result
  const notices = state.pendingNotices
  state.pendingNotices = []
  if (isRecordLike(result)) {
    return { ...(result as Record<string, unknown>), notices }
  }
  return { value: result, notices }
}

/** Quiet time after the user's last click or keystroke before the agent takes the page back. */
const USER_TAKEOVER_IDLE_MS = 4_000
/** The longest an action waits for the user to finish; past it, the action does not run. */
const USER_TAKEOVER_MAX_WAIT_MS = 30_000
const USER_KEPT_WORKING =
  'Not run: the user kept working in this page, so this browser action never started and nothing was sent to the page. Tell the user in chat that you stopped because they were using this page, and ask whether they are done or what they want next. When you continue, take a fresh look at the page first.'
const USER_TOOK_OVER_MID_ACTION =
  'Stopped: the user started working in this page, so this browser action stopped before sending its next input. Earlier steps may have taken effect. Tell the user in chat that you stopped because they started using this page, then take a fresh look at the page before continuing, or ask what they want if their change conflicts with the task.'

function isUserWorkingInPage(): boolean {
  const since = session.msSinceUserIntervention()
  return since !== null && since < USER_TAKEOVER_IDLE_MS
}

/**
 * The user and the agent never act in the same page at once. While the user is clicking, typing
 * or scrolling in the tab the agent drives, the agent's next action waits, marked as needing
 * attention, and resumes once the user has left the page alone for a few seconds.
 */
async function yieldToUser(
  toolCallId: string | undefined,
  signal: AbortSignal,
  maxWaitMs: number
): Promise<void> {
  session.setAutomationNeedsAttention(true)
  logger.info('Browser automation yielding to the user', { toolCallId })
  // Bounded well inside the action's own deadline, so a user who keeps working gets the model a
  // clear "not run" rather than a timeout with an unknown outcome.
  const deadline = Date.now() + maxWaitMs
  try {
    while (isUserWorkingInPage()) {
      if (Date.now() >= deadline) throw new ToolError(USER_KEPT_WORKING)
      await interruptibleSleep(250, signal)
      if (signal.aborted) throw new ToolError('This browser action was cancelled.')
    }
  } finally {
    session.setAutomationNeedsAttention(false)
  }
  logger.info('Browser automation resumed after the user stopped', { toolCallId })
}

export async function executeTool(
  scopeId: string,
  tool: BrowserToolName,
  params: Record<string, unknown>,
  toolCallId?: string,
  authorizationBoundary?: BrowserToolQueueBoundary
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const resolvedScopeId = resolveDriverScopeId(scopeId)
  if (authorizationBoundary) {
    releaseBrowserToolQueueBoundary(authorizationBoundary)
    if (!isBrowserToolQueueBoundaryCurrent(authorizationBoundary)) {
      return {
        ok: false,
        error: 'This browser action was cancelled before it started.',
      }
    }
  }
  if (session.isBrowserScopeSuspended(resolvedScopeId)) {
    return {
      ok: false,
      error: 'This task browser is suspended until the task is reopened.',
    }
  }
  if (activeBrowserToolAdmissions.size >= BROWSER_TOOL_ADMISSION_LIMITS.process) {
    return {
      ok: false,
      error: 'Sim already has too many browser actions queued. Wait for earlier actions to finish.',
    }
  }
  const state = driverScopeState(resolvedScopeId)
  /**
   * The tab the agent drives: passwords the user entered there are struck from the result too.
   * None once the scope is disposed, which must not be touched again.
   */
  const agentTab = () =>
    state.disposed
      ? undefined
      : session.withBrowserScope(resolvedScopeId, () => session.automationTab())?.view.webContents
  if (state.toolAdmissions.size >= BROWSER_TOOL_ADMISSION_LIMITS.perScope) {
    return {
      ok: false,
      error:
        'This task browser already has too many actions queued. Wait for earlier actions to finish.',
    }
  }
  const admission = reserveBrowserToolAdmission(state)
  let admissionReleased = false
  const releaseAdmission = () => {
    if (admissionReleased) return
    admissionReleased = true
    releaseBrowserToolAdmission(state, admission)
  }
  const queuedAt = Date.now()
  let queueWaitExpired = false
  let queueWaitTimeoutId: ReturnType<typeof setTimeout> | undefined
  const queueWaitTimeout = new Promise<never>((_resolve, reject) => {
    queueWaitTimeoutId = setTimeout(() => {
      queueWaitExpired = true
      reject(
        new ToolError(
          'This browser action waited too long for earlier browser work and was cancelled before it started.'
        )
      )
    }, BROWSER_TOOL_QUEUE_WAIT_TIMEOUT_MS)
  })
  try {
    state.activationOnly = false
    const invocationEpoch = ++state.toolInvocationEpoch
    const queueCancellationEpoch = state.toolQueueCancellationEpoch
    const run = async () => {
      clearTimeout(queueWaitTimeoutId)
      const queueWaitMs = Date.now() - queuedAt
      const executionStartedAt = Date.now()
      if (
        queueWaitExpired ||
        state.disposed ||
        (authorizationBoundary && !isBrowserToolQueueBoundaryCurrent(authorizationBoundary)) ||
        queueCancellationEpoch !== state.toolQueueCancellationEpoch ||
        isToolCallCancelled(toolCallId)
      ) {
        throw new ToolError('This browser action was cancelled before it started.')
      }
      session.withBrowserScope(resolvedScopeId, () => {
        const automation = session.automationTab()
        if (automation && session.hasPendingPageDialog(automation.view.webContents)) {
          throw new ToolError(
            'The user is answering a dialog on this page. Wait for their answer before using it.'
          )
        }
      })
      state.activeToolCallId = toolCallId ?? null
      state.agentActing = false
      const executionController = new AbortController()
      let cancelActiveExecution: () => void = () => {}
      const cancellation = new Promise<never>((_resolve, reject) => {
        cancelActiveExecution = () => {
          executionController.abort()
          reject(new ToolError('This browser action was cancelled.'))
        }
      })
      // A cancel while the action still waits for the user rejects this before anything races it.
      cancellation.catch(() => {})
      state.activeToolCancel = cancelActiveExecution
      return await session.withBrowserScope(resolvedScopeId, async () => {
        logger.info('Executing browser tool', {
          tool,
          toolCallId,
          scopeId: resolvedScopeId,
          queueWaitMs,
        })
        const keepHiddenPageActive = tool !== 'browser_request_takeover'
        if (keepHiddenPageActive) {
          session.setAutomationActive(true)
        }
        try {
          // Only an action yields to the user working in the page; reading it cannot collide.
          const yieldsToUser =
            tool !== 'browser_request_takeover' && !BROWSER_TOOL_OBSERVES_ONLY[tool]
          const watchdogMs = browserToolWatchdogMs(tool, params)
          // The waits for the user and for a first page spend the action's own budget: the client
          // times the call as queue plus watchdog, so time spent before acting cannot be extra.
          const executionDeadline = watchdogMs === null ? undefined : Date.now() + watchdogMs
          if (yieldsToUser && isUserWorkingInPage()) {
            await yieldToUser(
              toolCallId,
              executionController.signal,
              watchdogMs === null
                ? USER_TAKEOVER_MAX_WAIT_MS
                : Math.min(USER_TAKEOVER_MAX_WAIT_MS, Math.floor(watchdogMs / 2))
            )
          }
          const firstPage = BROWSER_TOOL_USES_PAGE[tool]
            ? firstPageLoad(
                executionController.signal,
                watchdogMs === null
                  ? NAVIGATION_TIMEOUT_MS
                  : Math.min(NAVIGATION_TIMEOUT_MS, Math.floor(watchdogMs / 2))
              )
            : null
          if (firstPage) {
            // Raced with the cancellation so its rejection is observed; a cancel aborts the wait
            // before it rejects, which is why the abort is checked again afterwards.
            await Promise.race([firstPage, cancellation])
            if (executionController.signal.aborted) {
              throw new ToolError('This browser action was cancelled.')
            }
          }
          if (yieldsToUser) {
            state.agentActing = true
            // A list the user left open would take the agent's Enter for a login choice.
            const automation = session.automationTab()
            if (automation) fillCoordinator()?.dismissPickerIn(automation.view.webContents)
          }
          const response = dialogResponse(tool, params)
          state.dialogResponse = response
            ? { contents: session.requireAutomationTab().view.webContents, response }
            : null
          const executionEpoch = ++state.toolExecutionEpoch
          // Checked right before each input the action sends: a user who starts working in the
          // page mid-action (between a batch's steps, during a click's target probes) wins it.
          // The pre-action waits can spend the whole budget; the watchdog's timer only fires once
          // the action yields, so an input dispatched before then must check the deadline itself.
          const assertCurrentExecution = (
            // Scrolling sends no click or key, and a long file cannot be read without it.
            use: AgentPageUse = BROWSER_TOOL_OBSERVES_ONLY[tool] || tool === 'browser_scroll'
              ? 'read'
              : 'act'
          ) => {
            if (
              state.toolExecutionEpoch !== executionEpoch ||
              (executionDeadline !== undefined && Date.now() >= executionDeadline)
            ) {
              throw new ToolError('This browser action expired before it could dispatch input.')
            }
            if (yieldsToUser && isUserWorkingInPage()) {
              throw new ToolError(USER_TOOK_OVER_MID_ACTION)
            }
            if (BROWSER_TOOL_USES_PAGE[tool]) {
              const page = session.automationTab()?.view.webContents
              if (page) assertAgentMayUse(page, use)
            }
          }
          const assertMayObserve = () => assertCurrentExecution('read')
          let actionOutcome: BrowserActionOutcome | undefined
          const execution = withPostActionObservation(
            tool,
            params,
            async (actionParams) => {
              assertCurrentExecution()
              const result = await executeToolInner(
                tool,
                actionParams,
                assertCurrentExecution,
                executionDeadline,
                invocationEpoch,
                executionController.signal,
                (outcome) => {
                  actionOutcome = outcome
                }
              )
              // A read returns the page itself, which may have moved on while it ran.
              if (BROWSER_TOOL_OBSERVES_ONLY[tool]) assertCurrentExecution()
              if (observeRequest(tool, params) !== undefined) {
                actionOutcome = { status: 'acknowledged', result }
              }
              return result
            },
            async (query) => {
              await waitForDomQuiet(
                session.requireAutomationTab().view.webContents,
                executionController.signal,
                executionDeadline
              )
              assertMayObserve()
              if (executionController.signal.aborted) {
                throw new ToolError(
                  'This browser action was cancelled before it could observe the page.'
                )
              }
              return executeToolInner(
                query === undefined ? 'browser_snapshot' : 'browser_find',
                query === undefined ? {} : { query },
                assertMayObserve,
                executionDeadline,
                invocationEpoch,
                executionController.signal
              )
            },
            assertMayObserve
          )
          const cancellableExecution = Promise.race([execution, cancellation])
          const guardedExecution =
            executionDeadline === undefined
              ? cancellableExecution
              : raceAgainstWatchdog(
                  cancellableExecution,
                  Math.max(0, executionDeadline - Date.now()),
                  () => {
                    executionController.abort()
                    if (state.toolExecutionEpoch === executionEpoch) state.toolExecutionEpoch++
                    if (
                      tool === 'browser_snapshot' ||
                      tool === 'browser_open_url' ||
                      tool === 'browser_find' ||
                      observeRequest(tool, params) !== undefined
                    ) {
                      invalidateSnapshot(state)
                    }
                  }
                )
          let observedResult: unknown
          try {
            observedResult = await guardedExecution
          } catch (error) {
            if (!actionOutcome) {
              if (observeRequest(tool, params) !== undefined) cancelPendingSnapshotCapture(state)
              throw error
            }
            invalidateSnapshot(state)
            observedResult =
              actionOutcome.status === 'pending'
                ? {
                    outcomeUnknown: true,
                    doNotRetry: true,
                    error: getErrorMessage(error),
                    note: 'The action may already have run. Inspect the page before repeating it.',
                  }
                : withFailedPostActionObservation(actionOutcome.result, error)
          }
          const result = withNotices(observedResult)
          logger.info('Browser tool completed', {
            tool,
            toolCallId,
            scopeId: resolvedScopeId,
            queueWaitMs,
            executionMs: Date.now() - executionStartedAt,
          })
          return result
        } finally {
          state.dialogResponse = null
          executionController.abort()
          if (keepHiddenPageActive && !state.disposed) {
            session.setAutomationActive(false)
          }
          if (state.activeToolCancel === cancelActiveExecution) {
            state.activeToolCallId = null
            state.activeToolCancel = null
            state.agentActing = false
          }
        }
      })
    }

    const settled = state.toolQueue.then(run, run)
    state.toolQueue = settled.catch(() => {})
    settled.then(releaseAdmission, releaseAdmission)
    try {
      return {
        ok: true,
        result: sanitizeBrowserResult(await Promise.race([settled, queueWaitTimeout]), agentTab()),
      }
    } catch (error) {
      // The watchdog cannot cancel an in-flight renderer promise. Invalidate its
      // capture token before releasing the queue so a late snapshot cannot
      // overwrite refs belonging to a newer tab or snapshot.
      if (tool === 'browser_snapshot' || tool === 'browser_open_url' || tool === 'browser_find') {
        invalidateSnapshot(state)
      }
      const message = String(
        sanitizeBrowserResult(getErrorMessage(error), agentTab(), undefined, 0, 'error')
      )
      logger.warn('Browser tool failed', {
        tool,
        toolCallId,
        scopeId: resolvedScopeId,
        totalMs: Date.now() - queuedAt,
        error: message,
      })
      return { ok: false, error: message }
    }
  } finally {
    clearTimeout(queueWaitTimeoutId)
    if (!queueWaitExpired) releaseAdmission()
  }
}

/**
 * Cancels one exact browser tool, including a cancellation that arrives while
 * its authorization IPC is still in flight. The bounded tombstone lets that
 * later invocation observe the stop without retaining call ids indefinitely.
 */
export function cancelTool(scopeId: string, toolCallId: string): boolean {
  pruneCancelledToolCallIds()
  cancelledToolCallIds.set(toolCallId, Date.now() + CANCELLED_TOOL_TTL_MS)
  pruneCancelledToolCallIds()

  const resolvedScopeId = resolveDriverScopeId(scopeId)
  const state = driverScopeStates.get(resolvedScopeId)
  if (!state || state.activeToolCallId !== toolCallId) return true

  state.toolInvocationEpoch++
  state.toolExecutionEpoch++
  state.activeToolCancel?.()
  void session.withBrowserScope(resolvedScopeId, () => {
    session.setAutomationActive(false)
    session.setAutomationNeedsAttention(false)
  })
  return true
}

/** Cancels the active tool and every older invocation already queued for this scope. */
export function cancelActiveTool(scopeId: string): boolean {
  const resolvedScopeId = resolveDriverScopeId(scopeId)
  const cancelledPendingAuthorization = cancelPendingBrowserToolQueueBoundaries(resolvedScopeId)
  const state = driverScopeStates.get(resolvedScopeId)
  if (!state) return cancelledPendingAuthorization
  state.toolQueueCancellationEpoch++
  const toolCallId = state.activeToolCallId
  return toolCallId ? cancelTool(resolvedScopeId, toolCallId) : cancelledPendingAuthorization
}

/** Browser-chrome commands from the panel header; fire-and-forget. */
export async function handlePanelAction(
  scopeId: string,
  action: BrowserPanelAction
): Promise<void> {
  const resolvedScopeId = resolveDriverScopeId(scopeId)
  if (session.isBrowserScopeSuspended(resolvedScopeId)) return
  return await session.withBrowserScope(resolvedScopeId, async () => {
    // The question card on the chat's takeover tool row hands control back to the
    // agent. Meaningful only while a takeover is actually waiting.
    if (action.action === 'takeover-done') {
      const state = driverScopeState()
      if (state.takeoverActive) {
        session.returnAutomationTabToAgent()
        state.takeoverResponse =
          typeof action.takeoverResponse === 'string' && action.takeoverResponse.trim()
            ? action.takeoverResponse.trim()
            : null
        state.takeoverDone = true
      }
      return
    }
    if (action.action === 'respond-media-permission') {
      if (typeof action.requestId === 'string' && typeof action.allowed === 'boolean') {
        await session.respondToMediaPermission(action.requestId, action.allowed)
      }
      return
    }
    if (action.action === 'enable-page-dialogs') {
      session.enablePageDialogs()
      if (action.pagePrompts === true) session.enablePagePrompts()
      return
    }
    if (action.action === 'respond-prompt') {
      respondToPagePrompt(session.getBrowserScopeId(), action)
      return
    }
    if (action.action === 'respond-dialog') {
      if (typeof action.requestId === 'string' && typeof action.allowed === 'boolean') {
        session.respondToPageDialog(action.requestId, action.allowed)
      }
      return
    }
    if (action.action === 'respond-site-permission') {
      /** Older renderers can still send a response to the retired task-navigation prompt. */
      return
    }
    // Navigate bootstraps the session: the user can open the panel manually
    // (before the agent ever touched the browser) and drive it from the URL
    // bar. The other chrome actions need an existing page.
    if (action.action === 'navigate') {
      if (typeof action.url === 'string' && /^https?:\/\//i.test(action.url)) {
        session.claimActiveTabForUser()
        const contents = session.tabForNavigation(
          session.ensureTab().view.webContents,
          action.url,
          { agentOwned: false }
        )
        const url = action.url
        session.navigateForUser(contents, () => {
          session.prepareExplicitNavigation(contents)
          void contents.loadURL(url).catch(() => {})
        })
        session.focusPageForUser(contents)
      }
      return
    }
    if (action.action === 'switch-tab') {
      if (typeof action.tabId === 'string') {
        session.switchTab(action.tabId, { claim: action.claim !== false })
      }
      return
    }
    if (action.action === 'close-tab') {
      if (typeof action.tabId === 'string') {
        session.closeTab(action.tabId)
      }
      return
    }
    if (action.action === 'set-audio-muted') {
      if (typeof action.tabId === 'string' && typeof action.muted === 'boolean') {
        session.setTabAudioMuted(action.tabId, action.muted)
      }
      return
    }
    if (action.action === 'ask-about-page') {
      const tab = session.activeTab()
      if (tab) await session.addPageToChat(tab.view.webContents)
      return
    }
    session.claimActiveTabForUser()
    const tab = session.activeTab()
    if (!tab) return
    const contents = tab.view.webContents
    switch (action.action) {
      case 'reload':
        session.navigateForUser(contents, () => session.reloadPage(contents))
        return
      case 'stop':
        contents.stop()
        return
      case 'back':
        session.navigateForUser(contents, () => session.goBack(contents))
        return
      case 'forward':
        session.navigateForUser(contents, () => session.goForward(contents))
        return
      case 'print':
        contents.print({ printBackground: true })
        return
      case 'zoom-in':
        contents.setZoomFactor(steppedZoomFactor(contents.getZoomFactor(), 1))
        return
      case 'zoom-out':
        contents.setZoomFactor(steppedZoomFactor(contents.getZoomFactor(), -1))
        return
      case 'zoom-reset':
        contents.setZoomFactor(BASE_ZOOM_FACTOR)
        return
      default:
        return
    }
  })
}
