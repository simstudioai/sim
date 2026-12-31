import { AsyncLocalStorage } from 'node:async_hooks'
import { existsSync, rmSync, statSync } from 'node:fs'
import { lstat, readdir, rename, rm, statfs, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type {
  BrowserDataKind,
  BrowserFindRequest,
  BrowserFindResult,
  BrowserMediaDevice,
  BrowserMediaPermissionRequest,
  BrowserOmniboxFocusMode,
  BrowserPageDialog,
  BrowserPageIssue,
  BrowserTabsState,
  BrowserTabState,
  BrowserTheme,
} from '@sim/browser-protocol'
import { googleSearchUrl } from '@sim/browser-protocol'
import type {
  BrowserAddToChatPayload,
  BrowserDownloadInfo,
  BrowserDownloadsState,
  BrowserPageReference,
  DesktopAppearanceTheme,
  DesktopZoomPercent,
} from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { backoffWithJitter } from '@sim/utils/retry'
import { truncateAtCodePoint } from '@sim/utils/string'
import type {
  BrowserWindow,
  BrowserWindowConstructorOptions,
  ClearStorageDataOptions,
  CookiesSetDetails,
  DownloadItem,
  Input,
  MenuItemConstructorOptions,
  NavigationEntry,
  Referrer,
  Session,
  WebContents,
  WebContentsViewConstructorOptions,
} from 'electron'
import {
  app,
  Menu,
  session as electronSession,
  shell,
  systemPreferences,
  WebContentsView,
} from 'electron'
import {
  hasBeforeUnloadListener,
  hasSessionStorage,
  isDispatchingAgentInput,
} from '@/main/browser-agent/cdp'
import {
  attachAgentContextMenu,
  BASE_ZOOM_FACTOR,
  type PageNavigation,
  steppedZoomFactor,
} from '@/main/browser-agent/context-menu'
import type { BrowserCookieSignal } from '@/main/browser-agent/known-sessions'
import {
  cancelPagePrompts,
  handleSelectPasskeyAccount,
  noteMainFrameNavigation,
  pagePromptForContents,
  resetPagePromptDecisions,
  setPagePromptHost,
} from '@/main/browser-agent/page-prompts'
import {
  activatePanelScope,
  detachIfAttached,
  initPanel,
  isPanelVisible,
  layout,
  migratePanelScope,
  PAGE_CANVAS_COLOR,
  panelUpdateAllowed,
  panelWindow,
  setAgentView,
} from '@/main/browser-agent/panel'
import {
  agentAppOrigin,
  type BrowserPermissionHandlers,
  isAgentWebContents,
  registerAgentNavigation,
  registerAgentWebContents,
} from '@/main/browser-agent/registry'
import { explainRefusedNavigation, handleBrowserRequest } from '@/main/browser-agent/request-policy'
import {
  keepSessionCookiesAcrossRestarts,
  withSessionCookieLifetime,
} from '@/main/browser-agent/session-cookies'
import { describeTabForAgent, isAccountDownload } from '@/main/browser-agent/sim-pages'
import { clearHostVerdictCache } from '@/main/browser-agent/url-guard'
import { agentSecrets } from '@/main/browser-credentials/agent-secrets'
import { attachClientHints } from '@/main/client-hints'
import type { BrowserSessionSnapshot } from '@/main/desktop-chat-session-store'
import { suggestedFilename, uniqueDownloadPath } from '@/main/downloads'
import { withinWindow } from '@/main/input-activity'
import { isAppOrigin, isBlankPopupUrl, parseHttpUrl } from '@/main/navigation'
import { quarantineDownload } from '@/main/quarantine'
import {
  type FocusedResourceShortcut,
  isResourceTabSelectionShortcut,
  type ResourceTabSelectionShortcut,
  resourceTabTargetIndex,
  zoomActionForShortcut,
} from '@/main/resource-shortcuts'
import type { PageKey } from '@/shared/page-keys'

const logger = createLogger('BrowserAgentSession')

/** Dedicated cookie jar for the agent browser; `persist:` = survives restarts. */
const AGENT_PARTITION = 'persist:sim-browser-agent'

/** The existing app session is borrowed only by views confined to this origin. */
export interface BrowserAppSession {
  origin: string
  session: Session
}

let browserAppSession: BrowserAppSession | undefined
const configuredDownloadSessions = new WeakSet<Session>()
const configuredPasskeySessions = new WeakSet<Session>()
/** The tab each source's last cross-session load moved to; its own tab when it moved in place. */
const routedNavigations = new WeakMap<WebContents, AgentTab>()

class SessionError extends Error {}

export interface AgentTab {
  id: string
  scopeId: string
  view: WebContentsView
  /**
   * The page a saved or unloaded tab shows once it loads. Until then its view has never
   * navigated, so it has no renderer process: only the shown tab and the agent's target load.
   */
  pendingRestoreUrl?: string
  pendingRestore?: PendingTabRestore
  /** Back/forward history, with scroll and form state, that an unloaded tab loads back into. */
  restoreHistory?: { entries: NavigationEntry[]; index: number }
  /** The title an unloaded tab keeps listing until it loads again. */
  restoreTitle?: string
  /** The user muted the tab; kept here so a replacement view stays muted. */
  muted?: boolean
  /** Last time the tab was on screen; idle unloading counts from here or the agent's last action. */
  lastShownAt: number
  /**
   * Last key or click the user gave the page. A page edited since it loaded stays loaded: a
   * click can pick a file or build state that restoring the history cannot bring back.
   */
  lastUserInputAt?: number
  /** The document (by commit time) that answered the unload probe with possible unsaved work. */
  keptLoadedDocumentAt?: number
  pageIssue?: BrowserPageIssue
  recoveringUnresponsive?: boolean
  pendingMediaPermission?: PendingMediaPermission
  /**
   * Find and ask-about-page keys waiting on the page's word: `run` acts on one
   * unless the page kept it, and its timer runs it when the page never says.
   */
  pendingPageKeys?: Partial<Record<PageKey, PendingPageKey>>
  mediaPermissionGrant?: MediaPermissionGrant
  lastRealUserGestureAt?: number
  /**
   * Last real click or keypress in this tab. Unlike the media gesture, a document load keeps it:
   * a click on an app link starts a navigation, clearing that one, before the launch request.
   */
  lastUserActivationAt?: number
  /** When the current document committed; activation before it belonged to another page. */
  documentCommittedAt?: number
  /** The activation a popup last used up; see popupHasActivation. */
  popupActivationSpentAt?: number
  /** Last click or keypress the agent dispatched; activation belongs to whoever acted last. */
  lastAgentInputAt?: number
  /**
   * Last time an agent tool drove this tab, including actions that reach the page without native
   * input (a scripted select, a fill): stamped when a tool run starts driving the tab and again
   * when it stops (the run ends or moves to another tab). Ends silent media re-grants.
   */
  lastAgentActionAt?: number
  /** The tab whose page opened this one; agent work returns there when this tab closes. */
  openerTabId?: string
  /** Closing this tab while active shows its opener, until the user switches tabs (as in Chrome). */
  returnToOpenerOnClose?: boolean
  /**
   * A sign-in hop: a crossing or popup window from Sim put this tab on another site, so a sign-in
   * return into Sim replaces it in place instead of leaving it behind.
   */
  routeHop?: boolean
  /** A user action asked for this page to take focus once it is on screen. */
  pendingUserFocus?: boolean
  /** The panel hid this page while it held focus; it takes focus back if nothing else did. */
  refocusAfterHide?: boolean
  /** Electron owns the native alert or confirm until CDP reports it closed. */
  nativePageDialogOpen?: boolean
  /** A leave-site decision that waits on the user, and how to answer it. */
  pageDialog?: { request: BrowserPageDialog; respond: (accept: boolean) => void }
  /** Replays the user's browser-chrome navigation if the page asks before unloading. */
  pendingLeave?: () => unknown
  /** The user chose Leave; the replayed navigation must not ask again. */
  allowNextUnload?: boolean
}

/**
 * Whether a tab view's page is gone. Electron drops a view's contents while tearing it down,
 * before the 'destroyed' handler unlists the tab, so a missing contents counts as closed.
 */
function isViewClosed(view: WebContentsView): boolean {
  const contents: WebContents | undefined = view.webContents
  return !contents || contents.isDestroyed()
}

/** A closed tab, as Reopen Closed Tab brings it back. */
interface ClosedTab {
  url: string
  history?: { entries: NavigationEntry[]; index: number }
}

interface PendingPageKey {
  timer: ReturnType<typeof setTimeout>
  run: () => void
}

interface PendingMediaPermission {
  request: BrowserMediaPermissionRequest
  documentUrl: string
  callback: (permissionGranted: boolean) => void
  timeout: ReturnType<typeof setTimeout>
}

interface MediaPermissionGrant {
  origin: string
  devices: Set<BrowserMediaDevice>
  /** When the user last allowed a device; agent input after it ends silent re-grants. */
  grantedAt: number
}

export interface BrowserSessionPersistence {
  load: (scopeId: string) => BrowserSessionSnapshot | null
  save: (scopeId: string, snapshot: BrowserSessionSnapshot) => boolean
  migrateScope: (fromScopeId: string, toScopeId: string) => boolean
  disposeScope: (scopeId: string) => void
}

export interface BrowserDownloadSettings {
  /** Resolves the current destination when a download starts. */
  getDirectory: () => string
  /** Overrides the destination filesystem's available-byte lookup. */
  getFreeDiskBytes?: (directory: string) => number | Promise<number>
  /** Overrides asynchronous destination collision checks. */
  pathExists?: (path: string) => boolean | Promise<boolean>
  /** Overrides the move of a completed staging file to its final name. */
  moveFile?: (from: string, to: string) => Promise<void>
  /** Overrides the exclusive creation of a download's destination placeholder. */
  claimFile?: (path: string) => Promise<void>
}

export interface AgentSessionEvents {
  /** The native page moved or its visibility changed. */
  onPanelGeometryChanged?: () => void
  /** The browser session ended (all tabs gone). */
  onSessionClosed: () => void
  /** A newly created tab's WebContents, for the driver to instrument. */
  onTabCreated: (contents: WebContents) => void
  /**
   * A tab navigated, including in-page. Anything bound to the previous
   * document — notably a pending credential fill — must be invalidated.
   * `sameDocument` lets the credential preload republish state that survived
   * the navigation instead of waiting for a full reload.
   */
  onTabNavigated: (contents: WebContents, sameDocument: boolean) => void
  /** A tab's WebContents is going away, so per-tab state can be dropped. */
  onTabClosed: (contents: WebContents) => void
  /** The active tab changed (new tab, switch, close). */
  onActiveTabChanged: (contents: WebContents) => void
  /** The active tab's recoverable page state changed without a navigation. */
  onPageStateChanged: (contents: WebContents) => void
  /** The tab list or active tab changed. */
  onTabsChanged: () => void
  /** Sim's appearance preference changed for an existing tab. */
  onTabThemeChanged: (contents: WebContents, theme: BrowserTheme) => void
  /** A download started, progressed, or finished inside one chat's browser. */
  onDownloadsChanged?: (state: BrowserDownloadsState) => void
  /** Something a page tried that the agent should learn from its next result in this chat. */
  onAgentNotice?: (notice: string) => void
}

/**
 * Bounds reports are a LEASE, not a one-shot: the renderer re-reports the
 * panel rect continuously while the panel is visible, and the view is hidden
 * when the lease expires. This is the liveness guard — a renderer that
 * reloads, crashes, or hard-navigates never gets to send "hide", so the view
 * must never outlive the reports.
 */
const MAX_RECENTLY_CLOSED_TABS = 10
/** History entries a closed tab keeps on each side of its page, as Chrome's tab restore does. */
const MAX_CLOSED_TAB_HISTORY_SIDE = 6
const MAX_LIVE_TABS_PER_SCOPE = 32
const MAX_LIVE_TABS_GLOBAL = 96
/**
 * Admission reserves active downloads' remaining bytes so concurrent downloads
 * cannot collectively consume the disk floor. A download of unknown size (most
 * generated exports) reserves only a small headroom; the progress check, which
 * re-reads free space as bytes land, stops it once the floor is reached.
 */
const MAX_BROWSER_DOWNLOAD_BYTES = 2 * 1024 ** 3
const UNKNOWN_SIZE_DOWNLOAD_RESERVATION_BYTES = 64 * 1024 ** 2
const MAX_ACTIVE_BROWSER_DOWNLOADS_PER_SCOPE = 2
const MAX_ACTIVE_BROWSER_DOWNLOADS_GLOBAL = 6
const MIN_BROWSER_DOWNLOAD_FREE_DISK_BYTES = 1024 ** 3
const BROWSER_DOWNLOAD_DISK_CHECK_INTERVAL_MS = 1_000
const BROWSER_DOWNLOAD_DISK_CHECK_TIMEOUT_MS = 5_000
const BROWSER_DOWNLOAD_PATH_ALLOCATION_TIMEOUT_MS = 5_000
const MAX_TAB_RESTORE_CONCURRENCY = 4
const TAB_RESTORE_TIMEOUT_MS = 20_000
/**
 * A tab nobody has seen or driven for this long gives its renderer back, as Chrome's Memory
 * Saver does; it stays listed and reloads when shown. Checked every sweep interval and whenever
 * the user moves to another chat.
 */
const IDLE_TAB_UNLOAD_MS = 30 * 60_000
const IDLE_TAB_SWEEP_INTERVAL_MS = 60_000
/** How long a page has to answer {@link holdsUnrestorableState} before it is kept loaded. */
const PAGE_STATE_PROBE_TIMEOUT_MS = 2_000
const MEDIA_PERMISSION_GESTURE_WINDOW_MS = 10_000
/** How long the page has to say whether it kept a key; its own handlers run well inside it. */
const PAGE_KEY_TIMEOUT_MS = 500
const MEDIA_PERMISSION_PROMPT_TIMEOUT_MS = 30_000
/** A hung page still gets attached to chat, just without its selection. */
const PAGE_SELECTION_READ_TIMEOUT_MS = 500
/** Matches the chat's selection limit, so a select-all on a long page still attaches. */
const MAX_CHAT_SELECTION_LENGTH = 100_000
/** A page title rides along as the chat mention's label, which the chat caps well above this. */
const MAX_CHAT_PAGE_TITLE_LENGTH = 200
/** A world of Sim's own, so a page that overrides `getSelection` cannot change what is read. */
const PAGE_SELECTION_WORLD_ID = 1_001
/** Chromium's transient user activation lifetime. */
const USER_ACTIVATION_WINDOW_MS = 5_000

type BrowserShortcut =
  'focus-omnibox' | 'new-tab' | 'close-tab' | 'find' | 'reload' | 'hard-reload' | UserOnlyShortcut

type UserOnlyShortcut =
  | 'back'
  | 'forward'
  | 'previous-tab'
  | 'next-tab'
  | 'stop'
  | 'ask-about-page'
  | 'print'
  | 'find-next'
  | 'find-previous'
/** Shortcuts that move the user's history, tabs, or load; keystrokes the agent sends never trigger them. */
const USER_ONLY_SHORTCUTS: ReadonlySet<BrowserShortcut> = new Set<UserOnlyShortcut>([
  'back',
  'forward',
  'previous-tab',
  'next-tab',
  'stop',
  'ask-about-page',
  'print',
  'find-next',
  'find-previous',
])

function isUserOnlyShortcut(shortcut: BrowserShortcut): shortcut is UserOnlyShortcut {
  return USER_ONLY_SHORTCUTS.has(shortcut)
}

type BrowserShortcutInput = Pick<
  Input,
  'type' | 'key' | 'code' | 'isAutoRepeat' | 'isComposing' | 'shift' | 'control' | 'alt' | 'meta'
>

/**
 * Resolves browser-level shortcuts using Command on macOS and Control
 * elsewhere, following Chrome's bindings. Composing and repeated keystrokes,
 * and every other Alt chord, stay with the page.
 *
 * Reload resolves here, from the page's own keystroke, rather than through the
 * application menu: the menu can only guess which surface owns focus, and a
 * wrong guess reloads all of Sim instead of the page.
 *
 * `stop` is any bare Escape; only a loading page acts on it, and the page
 * still receives the key. Ctrl+Tab cycles tabs with Control on macOS too, as
 * Chrome does.
 */
function browserShortcutForInput(
  input: BrowserShortcutInput,
  platform: NodeJS.Platform = process.platform
): BrowserShortcut | null {
  if (input.type !== 'keyDown' || input.isAutoRepeat || input.isComposing) return null
  const isMac = platform === 'darwin'
  const primaryModifier = isMac ? input.meta : input.control
  const otherModifier = isMac ? input.control : input.meta

  if (input.alt) {
    if (input.shift || otherModifier) return null
    if (!isMac && !input.control && input.key.toLowerCase() === 'd') return 'focus-omnibox'
    const arrow = input.key === 'ArrowLeft' ? 'left' : input.key === 'ArrowRight' ? 'right' : null
    if (!arrow) return null
    // As in Chrome, these win even inside a text field.
    if (isMac) {
      if (!input.meta) return null
      return arrow === 'left' ? 'previous-tab' : 'next-tab'
    }
    if (input.control) return null
    return arrow === 'left' ? 'back' : 'forward'
  }
  if (input.key === 'Escape' && !input.shift && !input.control && !input.meta) return 'stop'
  if (input.key === 'Tab' && input.control && !input.meta) {
    return input.shift ? 'previous-tab' : 'next-tab'
  }
  if (input.key === 'F5' && !otherModifier) {
    if (input.shift || input.control) return 'hard-reload'
    return input.meta ? null : 'reload'
  }
  if (!isMac && !input.control && !input.meta) {
    if (input.key === 'F3') return input.shift ? 'find-previous' : 'find-next'
    if (input.key === 'F6' && !input.shift) return 'focus-omnibox'
  }
  if (!primaryModifier || otherModifier) return null

  if (!isMac && !input.shift && (input.key === 'PageUp' || input.key === 'PageDown')) {
    return input.key === 'PageUp' ? 'previous-tab' : 'next-tab'
  }
  const key = input.key.toLowerCase()
  if (key === 'r') return input.shift ? 'hard-reload' : 'reload'
  if (key === 'g') return input.shift ? 'find-previous' : 'find-next'
  if (input.shift) {
    if (!isMac) return null
    // Physical key: Shift turns the bracket into a brace on most layouts.
    if (input.code === 'BracketLeft') return 'previous-tab'
    if (input.code === 'BracketRight') return 'next-tab'
    return null
  }
  switch (key) {
    case 'l':
      return 'focus-omnibox'
    case 't':
      return 'new-tab'
    case 'w':
      return 'close-tab'
    case 'f':
      return 'find'
    case 'e':
      return 'ask-about-page'
    case 'p':
      return 'print'
    default:
      return null
  }
}

interface BrowserScopeState {
  tabs: AgentTab[]
  recentlyClosedTabs: ClosedTab[]
  activeTabId: string | null
  automationTabId: string | null
  visibleTabUserSelected: boolean
  nextTabId: number
  /** True until anything beyond scope activation inspects or materializes this state. */
  activationOnly: boolean
  restored: boolean
  restoring: boolean
  lastPersistedSnapshot: string | null
  focusedBrowserTabId: string | null
  focusedBrowserClearTimer: ReturnType<typeof setTimeout> | null
  /**
   * Renderer-drawn browser chrome (omnibox, toolbar, a New Tab or error page)
   * owns the user's interaction. Those surfaces hide the native page, so this
   * is the only evidence the Browser is the shortcut target while they show.
   */
  browserChromeFocused: boolean
  /** The renderer shows page dialogs, so the user can be asked instead of the shell answering. */
  pageDialogsEnabled: boolean
  /** The renderer shows sign-in and app-launch prompts; until then the shell refuses them. */
  pagePromptsEnabled: boolean
  automationActive: boolean
  /** The tab the last automation policy left unthrottled for the agent, to stamp when it stops. */
  agentDrivenTabId: string | null
  automationNeedsAttention: boolean
  /**
   * Tab a find is currently running on. Tracked because the find outlives the
   * call that started it — Chromium keeps the highlights until it is told to
   * stop, so leaving a tab (or navigating it) has to clear the find explicitly
   * or the old matches stay lit under a match count that no longer describes
   * anything on screen.
   */
  findingTabId: string | null
  findingRequestId: number | null
  /** What that find is looking for, so the page's own find-next key can step it. */
  findingQuery: string
  /**
   * When the user last clicked, scrolled or typed in the tab the agent drives, and in which tab:
   * activity in a tab the agent no longer drives (closed, replaced) holds nothing up.
   */
  userIntervention: { tabId: string; at: number } | null
}

function createBrowserScopeState(): BrowserScopeState {
  return {
    tabs: [],
    recentlyClosedTabs: [],
    activeTabId: null,
    automationTabId: null,
    visibleTabUserSelected: false,
    nextTabId: 1,
    activationOnly: true,
    restored: false,
    restoring: false,
    lastPersistedSnapshot: null,
    focusedBrowserTabId: null,
    focusedBrowserClearTimer: null,
    browserChromeFocused: false,
    pageDialogsEnabled: false,
    pagePromptsEnabled: false,
    automationActive: false,
    agentDrivenTabId: null,
    automationNeedsAttention: false,
    findingTabId: null,
    findingRequestId: null,
    findingQuery: '',
    userIntervention: null,
  }
}

function liveBrowserTabCount(): number {
  let count = 0
  for (const state of browserScopeStates.values()) count += state.tabs.length
  return count
}

function hasTabCapacity(): boolean {
  return tabs.length < MAX_LIVE_TABS_PER_SCOPE && liveBrowserTabCount() < MAX_LIVE_TABS_GLOBAL
}

function assertTabCapacity(): void {
  if (tabs.length >= MAX_LIVE_TABS_PER_SCOPE) {
    throw new SessionError(`A task browser can have at most ${MAX_LIVE_TABS_PER_SCOPE} open tabs.`)
  }
  if (liveBrowserTabCount() >= MAX_LIVE_TABS_GLOBAL) {
    throw new SessionError(
      `Sim can have at most ${MAX_LIVE_TABS_GLOBAL} live browser tabs. Close a tab in another task and try again.`
    )
  }
}

const browserScopeStorage = new AsyncLocalStorage<string>()
const browserScopeStates = new Map<string, BrowserScopeState>()
const browserScopeAliases = new Map<string, string>()
/**
 * Soft-deleted tasks retain an encrypted descriptor but must not be
 * materialized by a stale renderer heartbeat or panel action in another
 * window. Only an explicit task activation clears this process-local
 * tombstone.
 */
const suspendedBrowserScopes = new Set<string>()
let activeBrowserScopeId: string | null = null

export function resolveBrowserScopeId(scopeId: string): string {
  let resolved = scopeId
  const visited = new Set<string>()
  while (browserScopeAliases.has(resolved) && !visited.has(resolved)) {
    visited.add(resolved)
    resolved = browserScopeAliases.get(resolved) as string
  }
  return resolved
}

export function getBrowserScopeId(): string {
  const scopeId = browserScopeStorage.getStore() ?? activeBrowserScopeId
  if (!scopeId) throw new SessionError('No browser chat scope is active.')
  return resolveBrowserScopeId(scopeId)
}

export function getActiveBrowserScopeId(): string | null {
  return activeBrowserScopeId ? resolveBrowserScopeId(activeBrowserScopeId) : null
}

function browserScopeState(scopeId = getBrowserScopeId()): BrowserScopeState {
  const resolved = resolveBrowserScopeId(scopeId)
  let state = browserScopeStates.get(resolved)
  if (!state) {
    state = createBrowserScopeState()
    browserScopeStates.set(resolved, state)
  }
  return state
}

export function withBrowserScope<T>(scopeId: string, fn: () => T): T {
  return browserScopeStorage.run(resolveBrowserScopeId(scopeId), fn)
}

function bindToBrowserScope<Args extends unknown[], Result>(
  scopeId: string,
  fn: (...args: Args) => Result
): (...args: Args) => Result {
  return (...args) => withBrowserScope(scopeId, () => fn(...args))
}

/**
 * Array proxy retained to keep the tab-management code readable while every
 * operation resolves against the AsyncLocalStorage-bound chat scope.
 */
function scopedArray<Key extends 'tabs' | 'recentlyClosedTabs'>(key: Key): BrowserScopeState[Key] {
  return new Proxy([] as unknown[], {
    get: (_target, property) => {
      const array = browserScopeState()[key] as unknown[]
      const value = Reflect.get(array, property, array)
      return typeof value === 'function' ? value.bind(array) : value
    },
    set: (_target, property, value) =>
      Reflect.set(browserScopeState()[key] as unknown[], property, value),
  }) as BrowserScopeState[Key]
}

const tabs = scopedArray('tabs')
const recentlyClosedTabs = scopedArray('recentlyClosedTabs')
const currentScope = new Proxy({} as BrowserScopeState, {
  get: (_target, property) =>
    browserScopeState()[
      property as keyof BrowserScopeState
    ] as BrowserScopeState[keyof BrowserScopeState],
  set: (_target, property, value) => {
    Reflect.set(browserScopeState(), property, value)
    return true
  },
})
/**
 * Per-session rather than a single boolean: a process-wide flag would make the
 * SECOND partition ever configured silently skip every hardening step below —
 * a failure that type-checks and passes tests.
 */
const configuredPartitions = new WeakSet<Session>()
let events: AgentSessionEvents | null = null
let getMainWindow: () => BrowserWindow | null = () => null
let browserSessionPersistence: BrowserSessionPersistence | null = null
let browserDownloadSettings: BrowserDownloadSettings | null = null
/** Raw Sim preference; `system` remains dynamic as the OS theme changes. */
let browserTheme: BrowserTheme = 'system'
let browserAppTheme: BrowserTheme = 'system'
let browserAppearanceTheme: DesktopAppearanceTheme = 'app'
let browserDefaultZoom: DesktopZoomPercent = 100
type TrackedBrowserDownload = BrowserDownloadInfo & {
  /**
   * Holds the user's account data, so the agent may not save it into the workspace. Absent on
   * downloads saved before Sim recorded it, which the agent may not save either.
   */
  accountData?: boolean
  savePath?: string
  interruptionReason?: string
}
type BrowserFinishedDownload = Omit<TrackedBrowserDownload, 'state'> & {
  state: Exclude<BrowserDownloadInfo['state'], 'progressing'>
  savePath: string
}

interface ActiveBrowserDownload {
  directory: string
  download: TrackedBrowserDownload
  item: DownloadItem
  diskCheckInFlight: boolean
  lastDiskCheckAt: number
  /**
   * Set when the admission check resumes the paused item. Progress checks wait for it, since one
   * in flight would make admission return early and leave the item paused for good.
   */
  admitted: boolean
  /**
   * Electron's download delegate opens a native Save dialog unless a path is
   * set before `will-download` returns, so bytes land in this randomly named
   * dot-file (hidden on POSIX) and move to the asynchronously allocated
   * `savePath` on completion.
   */
  stagingPath: string
  /** The reserved final destination, once allocation has chosen one. */
  savePath?: string
  /**
   * The empty file claiming `savePath` on disk while bytes stage, as Firefox does, so another
   * program choosing a name sees it taken; the completed file replaces it.
   */
  placeholderPath?: string
  /**
   * Set while the placeholder write is in flight. The name stays reserved in process until it
   * settles, so teardown cannot hand the name to a newer download that the write then beats.
   */
  claimingDestination?: boolean
  /** Settles with the final destination, or null when allocation failed. */
  destination: Promise<string | null>
  /** Set once Electron reports the item done, so a late disk check never resumes or cancels it. */
  finished: boolean
  scopeId: string
  terminal: boolean
  limitReason?: string
}

const activeDownloadPaths = new Map<string, ActiveBrowserDownload>()

interface PendingTabRestore {
  generation: number
  tab: AgentTab
  url: string
  ready: Promise<boolean>
  resolveReady: (loaded: boolean) => void
  started: boolean
  settled: boolean
  cancelLoad?: () => void
}

const browserDownloadsByScope = new Map<string, TrackedBrowserDownload[]>()
const activeBrowserDownloads = new Set<ActiveBrowserDownload>()
/** Tabs waiting for a restore slot, the most recently requested first. */
const queuedTabRestores: PendingTabRestore[] = []
const activeTabRestores = new Set<PendingTabRestore>()
let tabRestoreGeneration = 0
let idleTabSweepTimer: ReturnType<typeof setInterval> | null = null
let idleTabSweepRunning = false

/** Mirrors the compact recent-downloads panel used by mainstream browsers. */
const MAX_RECENT_FINISHED_DOWNLOADS = 5

function browserDownloadsState(scopeId: string): BrowserDownloadsState {
  const resolved = resolveBrowserScopeId(scopeId)
  return {
    scopeId: resolved,
    downloads: (browserDownloadsByScope.get(resolved) ?? []).map(
      ({
        savePath: _savePath,
        interruptionReason: _interruptionReason,
        accountData: _accountData,
        ...item
      }) => ({ ...item })
    ),
  }
}

function publishBrowserDownloads(scopeId: string): void {
  events?.onDownloadsChanged?.(browserDownloadsState(scopeId))
}

function trimBrowserDownloads(scopeId: string): void {
  const downloads = browserDownloadsByScope.get(scopeId)
  if (!downloads) return
  let finished = 0
  browserDownloadsByScope.set(
    scopeId,
    downloads.filter((download) => {
      if (download.state === 'progressing') return true
      finished += 1
      return finished <= MAX_RECENT_FINISHED_DOWNLOADS
    })
  )
}

function updateDownloadProgress(download: BrowserDownloadInfo, item: DownloadItem): void {
  download.receivedBytes = Math.max(0, item.getReceivedBytes())
  download.totalBytes = Math.max(0, item.getTotalBytes())
}

function activeBrowserDownloadCount(scopeId?: string): number {
  if (!scopeId) return activeBrowserDownloads.size
  const resolved = resolveBrowserScopeId(scopeId)
  let count = 0
  for (const active of activeBrowserDownloads) {
    if (resolveBrowserScopeId(active.scopeId) === resolved) count += 1
  }
  return count
}

/** Agent-browser downloads still receiving bytes, which a restart would cut off. */
export function countProgressingBrowserDownloads(): number {
  let count = 0
  for (const active of activeBrowserDownloads) {
    if (active.download.state === 'progressing') count += 1
  }
  return count
}

function withTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
  timeoutMessage: string,
  onTimeout?: () => void
): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined
  const expiry = new Promise<never>((_resolve, reject) => {
    timeout = setTimeout(() => {
      onTimeout?.()
      reject(new Error(timeoutMessage))
    }, timeoutMs)
  })
  return Promise.race([operation, expiry]).finally(() => clearTimeout(timeout))
}

async function browserDownloadFreeDiskBytes(directory: string): Promise<number | null> {
  try {
    const configured = browserDownloadSettings?.getFreeDiskBytes?.(directory)
    // Blocks free right now. macOS also counts purgeable space (what Finder shows as available),
    // which only a native volume query reports, so this estimate errs low there.
    const lookup =
      configured === undefined
        ? statfs(directory).then((stats) => stats.bavail * stats.bsize)
        : Promise.resolve(configured)
    const available = await withTimeout(
      lookup,
      BROWSER_DOWNLOAD_DISK_CHECK_TIMEOUT_MS,
      'Browser download disk-space check timed out'
    )
    if (!Number.isFinite(available) || available < 0) return null
    return Math.min(Number.MAX_SAFE_INTEGER, Math.floor(available))
  } catch (error) {
    logger.warn('Could not determine free disk space for agent browser download', {
      error: getErrorMessage(error),
    })
    return null
  }
}

function browserDownloadSizeLimitReason(): string {
  return `Stopped: exceeds the ${formatBrowserDownloadBytes(MAX_BROWSER_DOWNLOAD_BYTES)} download limit`
}

function browserDownloadDiskLimitReason(): string {
  return `Stopped: not enough disk space to finish safely while keeping ${formatBrowserDownloadBytes(MIN_BROWSER_DOWNLOAD_FREE_DISK_BYTES)} free`
}

function downloadRemainingReservation(item: DownloadItem): number {
  const receivedBytes = Math.max(0, item.getReceivedBytes())
  const totalBytes = Math.max(0, item.getTotalBytes())
  if (totalBytes <= 0) return UNKNOWN_SIZE_DOWNLOAD_RESERVATION_BYTES
  return Math.max(0, totalBytes - receivedBytes)
}

function activeDownloadReservations(through?: ActiveBrowserDownload): number {
  let reservedBytes = 0
  for (const active of activeBrowserDownloads) {
    if (!active.limitReason) {
      reservedBytes += downloadRemainingReservation(active.item)
    }
    if (active === through) break
  }
  return reservedBytes
}

function browserDownloadAdmissionReason(scopeId: string, item: DownloadItem): string | null {
  if (Math.max(0, item.getTotalBytes()) > MAX_BROWSER_DOWNLOAD_BYTES) {
    return browserDownloadSizeLimitReason()
  }
  if (activeBrowserDownloadCount(scopeId) >= MAX_ACTIVE_BROWSER_DOWNLOADS_PER_SCOPE) {
    return `Stopped: this task already has ${MAX_ACTIVE_BROWSER_DOWNLOADS_PER_SCOPE} downloads in progress`
  }
  if (activeBrowserDownloadCount() >= MAX_ACTIVE_BROWSER_DOWNLOADS_GLOBAL) {
    return `Stopped: Sim already has ${MAX_ACTIVE_BROWSER_DOWNLOADS_GLOBAL} browser downloads in progress`
  }
  return null
}

function browserDownloadSizeLimitReasonForItem(item: DownloadItem): string | null {
  if (
    Math.max(0, item.getReceivedBytes()) > MAX_BROWSER_DOWNLOAD_BYTES ||
    Math.max(0, item.getTotalBytes()) > MAX_BROWSER_DOWNLOAD_BYTES
  ) {
    return browserDownloadSizeLimitReason()
  }
  return null
}

function createTrackedBrowserDownload(
  item: DownloadItem,
  contents: WebContents,
  state: BrowserDownloadInfo['state'],
  interruptionReason?: string
): TrackedBrowserDownload {
  const filename = suggestedFilename(item.getFilename(), item.getMimeType())
  return {
    id: generateId(),
    filename,
    state,
    receivedBytes: Math.max(0, item.getReceivedBytes()),
    totalBytes: Math.max(0, item.getTotalBytes()),
    startedAt: new Date().toISOString(),
    interruptionReason,
    accountData: isAccountDownload(item, contents, browserAppSession?.origin),
  }
}

function recordBrowserDownload(scopeId: string, download: TrackedBrowserDownload): void {
  browserDownloadsByScope.set(scopeId, [download, ...(browserDownloadsByScope.get(scopeId) ?? [])])
  trimBrowserDownloads(scopeId)
  publishBrowserDownloads(scopeId)
}

function cancelBrowserDownloadForLimit(active: ActiveBrowserDownload, reason: string): void {
  if (active.limitReason) return
  active.limitReason = reason
  active.download.interruptionReason = reason
  active.download.state = 'interrupted'
  try {
    active.item.cancel()
  } catch (error) {
    logger.warn('Could not cancel an agent browser download after a safety limit', {
      error: getErrorMessage(error),
    })
  }
}

function publishActiveBrowserDownload(active: ActiveBrowserDownload): void {
  const liveScopeId = resolveBrowserScopeId(active.scopeId)
  if (
    suspendedBrowserScopes.has(liveScopeId) ||
    !browserScopeStates.has(liveScopeId) ||
    !browserDownloadsByScope.get(liveScopeId)?.includes(active.download)
  ) {
    return
  }
  publishBrowserDownloads(liveScopeId)
}

/** A disk probe that resolves after its download finished or stopped must not cancel it. */
function isDiskCheckStale(active: ActiveBrowserDownload): boolean {
  return (
    active.terminal ||
    active.finished ||
    Boolean(active.limitReason) ||
    !activeBrowserDownloads.has(active)
  )
}

function checkBrowserDownloadDiskSpace(
  active: ActiveBrowserDownload,
  check: 'admission' | 'progress',
  now = Date.now()
): void {
  if (active.terminal || active.finished || active.limitReason || active.diskCheckInFlight) return
  if (
    check === 'progress' &&
    now - active.lastDiskCheckAt < BROWSER_DOWNLOAD_DISK_CHECK_INTERVAL_MS
  ) {
    return
  }

  active.lastDiskCheckAt = now
  active.diskCheckInFlight = true
  void browserDownloadFreeDiskBytes(active.directory)
    .then((freeDiskBytes) => {
      if (isDiskCheckStale(active)) return
      const requiredFreeDiskBytes =
        MIN_BROWSER_DOWNLOAD_FREE_DISK_BYTES +
        activeDownloadReservations(check === 'admission' ? active : undefined)
      if (freeDiskBytes === null) {
        cancelBrowserDownloadForLimit(active, 'Stopped: available disk space could not be checked')
        publishActiveBrowserDownload(active)
        return
      }
      if (freeDiskBytes < requiredFreeDiskBytes) {
        cancelBrowserDownloadForLimit(active, browserDownloadDiskLimitReason())
        publishActiveBrowserDownload(active)
        return
      }
      if (check === 'admission' && active.download.state === 'progressing') {
        active.admitted = true
        active.item.resume()
      }
    })
    .catch((error) => {
      if (isDiskCheckStale(active)) return
      logger.warn('Could not complete an agent browser download disk-space check', {
        error: getErrorMessage(error),
      })
      cancelBrowserDownloadForLimit(active, 'Stopped: available disk space could not be checked')
      publishActiveBrowserDownload(active)
    })
    .finally(() => {
      active.diskCheckInFlight = false
    })
}

function releaseActiveBrowserDownload(active: ActiveBrowserDownload): void {
  if (active.terminal) return
  active.terminal = true
  activeBrowserDownloads.delete(active)
  if (!active.claimingDestination) releaseActiveBrowserDownloadPath(active)
  // Once Electron reports the item done, the move owns the placeholder until it settles.
  if (!active.finished) removeBrowserDownloadPlaceholder(active)
}

function releaseActiveBrowserDownloadPath(
  active: ActiveBrowserDownload,
  savePath = active.savePath
): void {
  if (savePath && activeDownloadPaths.get(savePath) === active) {
    activeDownloadPaths.delete(savePath)
  }
}

function removeBrowserDownloadFile(active: ActiveBrowserDownload, path: string): void {
  void rm(path, { force: true }).catch((error) => {
    logger.warn('Could not remove a staged agent browser download', {
      error: getErrorMessage(error),
      filename: active.download.filename,
    })
  })
}

/**
 * Removes the destination placeholder at most once: after that the name is free, and a later
 * download may already have claimed it.
 */
function removeBrowserDownloadPlaceholder(active: ActiveBrowserDownload): void {
  const { placeholderPath } = active
  if (!placeholderPath) return
  active.placeholderPath = undefined
  removeBrowserDownloadFile(active, placeholderPath)
}

/**
 * Only Sim names files this way: `.sim-download-` plus a generateShortId(), and Chromium's
 * `.crdownload` partial beside it.
 */
const STAGING_FILE_PATTERN = /^\.sim-download-[A-Za-z0-9_-]{21}(?:\.crdownload)?$/

/**
 * How long a staging file must sit untouched before it counts as abandoned. A shorter cutoff
 * could delete an in-flight download of this run or of the other release channel, which
 * stages into the same Downloads folder.
 */
const ABANDONED_STAGING_AGE_MS = 24 * 60 * 60 * 1000

/**
 * Deletes staging files an earlier run left when it quit or crashed mid-download. Files modified
 * since `before` may belong to a download still in progress, so they stay.
 */
async function removeStaleBrowserDownloadStaging(
  directories: readonly string[],
  before: number
): Promise<void> {
  for (const directory of directories) {
    let names: string[]
    try {
      names = await readdir(directory)
    } catch {
      continue
    }
    for (const name of names) {
      if (!STAGING_FILE_PATTERN.test(name)) continue
      const path = join(directory, name)
      try {
        const stats = await lstat(path)
        if (stats.isFile() && stats.mtimeMs < before) await rm(path, { force: true })
      } catch (error) {
        logger.warn('Could not remove a stale agent browser download staging file', {
          error: getErrorMessage(error),
        })
      }
    }
  }
}

/**
 * Deletes what unfinished downloads hold on disk, synchronously, since quitting will not wait
 * for the `done` events that normally clean up. Finished downloads are mid-move and keep theirs.
 */
function discardUnfinishedBrowserDownloadsForQuit(): void {
  for (const active of activeBrowserDownloads) {
    if (active.finished) continue
    const { stagingPath, placeholderPath } = active
    active.placeholderPath = undefined
    for (const path of [stagingPath, `${stagingPath}.crdownload`, placeholderPath]) {
      if (!path) continue
      try {
        rmSync(path, { force: true })
      } catch (error) {
        logger.warn('Could not remove an unfinished agent browser download on quit', {
          error: getErrorMessage(error),
          filename: active.download.filename,
        })
      }
    }
  }
  cancelActiveBrowserDownloads()
}

/**
 * The chosen download folder, or the system Downloads folder while the chosen one is missing
 * (an unplugged drive, a deleted folder) so downloads keep working until it is back.
 */
function browserDownloadDirectory(): string | undefined {
  const configured = browserDownloadSettings?.getDirectory()
  if (!configured) return configured
  try {
    if (statSync(configured).isDirectory()) return configured
  } catch {}
  logger.warn('Agent browser download folder is missing, saving to Downloads instead')
  return app.getPath('downloads')
}

/** Removes a failed download's staging file and its destination placeholder. */
function discardStagedBrowserDownload(active: ActiveBrowserDownload): void {
  removeBrowserDownloadFile(active, active.stagingPath)
  removeBrowserDownloadPlaceholder(active)
}

function createEmptyFileExclusively(path: string): Promise<void> {
  return writeFile(path, '', { flag: 'wx' })
}

/** Claims the allocated destination with an empty file; throws if anything already holds it. */
async function claimBrowserDownloadDestination(
  active: ActiveBrowserDownload,
  savePath: string
): Promise<void> {
  await (browserDownloadSettings?.claimFile ?? createEmptyFileExclusively)(savePath)
  active.placeholderPath = savePath
}

/**
 * Errors a just-written file raises while antivirus or indexing briefly holds it open (Windows);
 * Chromium retries its own final download rename on these too.
 */
const TRANSIENT_MOVE_ERROR_CODES = new Set(['EACCES', 'EBUSY', 'EPERM'])
const STAGED_DOWNLOAD_MOVE_ATTEMPTS = 5

/** Moves a completed staging file to its final name; resolves to that name. */
async function moveStagedBrowserDownload(active: ActiveBrowserDownload): Promise<string> {
  const destination = await active.destination
  if (!destination || active.limitReason || active.terminal) {
    throw new Error(
      active.limitReason ?? 'Stopped: the download destination could not be prepared safely'
    )
  }
  const moveFile = browserDownloadSettings?.moveFile ?? rename
  for (let attempt = 1; ; attempt++) {
    try {
      await moveFile(active.stagingPath, destination)
      // The name now holds the finished file, which no cleanup may remove as a placeholder.
      active.placeholderPath = undefined
      return destination
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code
      if (
        attempt < STAGED_DOWNLOAD_MOVE_ATTEMPTS &&
        code !== undefined &&
        TRANSIENT_MOVE_ERROR_CODES.has(code)
      ) {
        await sleep(backoffWithJitter(attempt, null, { baseMs: 100, maxMs: 1_000 }))
        continue
      }
      logger.warn('Could not move a finished agent browser download to its destination', {
        error: getErrorMessage(error),
        filename: active.download.filename,
      })
      throw new Error('Stopped: the finished download could not be moved to its destination')
    }
  }
}

function finishBrowserDownload(active: ActiveBrowserDownload): void {
  const { download } = active
  const liveScopeId = resolveBrowserScopeId(active.scopeId)
  if (
    suspendedBrowserScopes.has(liveScopeId) ||
    !browserScopeStates.has(liveScopeId) ||
    !browserDownloadsByScope.get(liveScopeId)?.includes(download)
  ) {
    return
  }
  trimBrowserDownloads(liveScopeId)
  publishBrowserDownloads(liveScopeId)
  withBrowserScope(liveScopeId, persistBrowserSession)
  if (download.state === 'completed') {
    logger.info('Agent browser download completed', { filename: download.filename })
    if (process.platform === 'darwin' && download.savePath) {
      app.dock?.downloadFinished(download.savePath)
    }
  } else if (download.state === 'interrupted') {
    logger.warn('Agent browser download interrupted', {
      filename: download.filename,
      reason: download.interruptionReason,
    })
  }
}

function cancelActiveBrowserDownloads(scopeId?: string): void {
  const resolvedScopeId = scopeId === undefined ? null : resolveBrowserScopeId(scopeId)
  const downloads = [...activeBrowserDownloads].filter(
    (active) =>
      resolvedScopeId === null || resolveBrowserScopeId(active.scopeId) === resolvedScopeId
  )
  for (const active of downloads) releaseActiveBrowserDownload(active)
  const cancelledDownloads = new Set(downloads.map((active) => active.download))
  for (const [downloadScopeId, trackedDownloads] of browserDownloadsByScope) {
    if (resolvedScopeId !== null && resolveBrowserScopeId(downloadScopeId) !== resolvedScopeId) {
      continue
    }
    const retainedDownloads = trackedDownloads.filter(
      (download) => !cancelledDownloads.has(download)
    )
    if (retainedDownloads.length > 0) {
      browserDownloadsByScope.set(downloadScopeId, retainedDownloads)
    } else {
      browserDownloadsByScope.delete(downloadScopeId)
    }
  }
  for (const active of downloads) {
    try {
      active.item.cancel()
    } catch (error) {
      logger.warn('Could not cancel an active browser download while tearing down the session', {
        error: getErrorMessage(error),
      })
    }
  }
}

function isFinishedBrowserDownload(
  download: TrackedBrowserDownload
): download is BrowserFinishedDownload {
  return download.state !== 'progressing' && typeof download.savePath === 'string'
}

/** Returns safe metadata only; local paths stay in the Electron main process. */
export function getBrowserDownloadsState(scopeId: string): BrowserDownloadsState {
  return browserDownloadsState(scopeId)
}

/** Human-readable byte count for the native recent-downloads menu. */
function formatBrowserDownloadBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB'] as const
  const unitIndex = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** unitIndex
  return `${value >= 10 || unitIndex === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[unitIndex]}`
}

function downloadMenuDetail(download: TrackedBrowserDownload): string {
  const received = formatBrowserDownloadBytes(download.receivedBytes)
  if (download.state === 'progressing') {
    return download.totalBytes > 0
      ? `${received} / ${formatBrowserDownloadBytes(download.totalBytes)}`
      : `${received} · Downloading`
  }
  if (download.state === 'interrupted') {
    return `${received} · ${download.interruptionReason ?? 'Failed'}`
  }
  if (download.state === 'cancelled') return `${received} · Cancelled`
  return received
}

/** Opens above the native page, unlike renderer popovers beneath a WebContentsView. */
export function showBrowserDownloadsMenu(
  scopeId: string,
  ownerWindow: BrowserWindow,
  anchor: { x: number; y: number }
): boolean {
  if (ownerWindow.isDestroyed()) return false
  const resolved = resolveBrowserScopeId(scopeId)
  const downloads = browserDownloadsByScope.get(resolved) ?? []
  const template: MenuItemConstructorOptions[] =
    downloads.length === 0
      ? [{ label: 'No downloads yet', enabled: false }]
      : downloads.map((download) => {
          const revealable =
            download.state === 'completed' &&
            typeof download.savePath === 'string' &&
            existsSync(download.savePath)
          return {
            label: download.filename,
            sublabel: downloadMenuDetail(download),
            enabled: revealable,
            click: revealable
              ? () => {
                  showBrowserDownloadInFolder(resolved, download.id)
                }
              : undefined,
          }
        })
  Menu.buildFromTemplate(template).popup({
    window: ownerWindow,
    x: Math.round(anchor.x),
    y: Math.round(anchor.y),
  })
  return true
}

/** A finished download of this scope whose file is still on disk. */
export function completedBrowserDownload(
  scopeId: string,
  downloadId: string
): { filename: string; savePath: string; accountData?: boolean } | null {
  const download = browserDownloadsByScope
    .get(resolveBrowserScopeId(scopeId))
    ?.find((candidate) => candidate.id === downloadId)
  if (
    !download ||
    download.state !== 'completed' ||
    typeof download.savePath !== 'string' ||
    !existsSync(download.savePath)
  ) {
    return null
  }
  const { filename, savePath, accountData } = download
  return { filename, savePath, accountData }
}

/** Reveals a completed download without launching the downloaded file. */
export function showBrowserDownloadInFolder(scopeId: string, downloadId: string): boolean {
  const download = completedBrowserDownload(scopeId, downloadId)
  if (!download) return false
  shell.showItemInFolder(download.savePath)
  return true
}

/**
 * Returns the module to the state it had before any session ran.
 *
 * {@link initSession} names itself as the session boundary but set three of
 * these fields and left the rest, so a second call would inherit the first
 * session's tab id counter, theme, restore latch and persisted-list
 * digest — the last of which would then suppress the new session's first save
 * as an unchanged write. Nothing re-inits in production today, which is
 * exactly why the gap stayed invisible, and why the tests had to reset the
 * whole MODULE (`vi.resetModules()`, which the root CLAUDE.md forbids) just to
 * get a clean one.
 */
function resetSessionState(): void {
  for (const scopeId of browserScopeStates.keys()) {
    withBrowserScope(scopeId, closeLiveTabs)
  }
  browserScopeStates.clear()
  browserScopeAliases.clear()
  suspendedBrowserScopes.clear()
  activeBrowserScopeId = null
  browserSessionPersistence = null
  browserDownloadSettings = null
  browserTheme = 'system'
  browserAppTheme = 'system'
  browserAppearanceTheme = 'app'
  browserDefaultZoom = 100
  browserDownloadsByScope.clear()
  cancelActiveBrowserDownloads()
  tabRestoreGeneration += 1
  queuedTabRestores.length = 0
  activeTabRestores.clear()
  if (idleTabSweepTimer !== null) {
    clearInterval(idleTabSweepTimer)
    idleTabSweepTimer = null
  }
  activatePanelScope(null)
}

export function initSession(
  handlers: AgentSessionEvents,
  mainWindowProvider: () => BrowserWindow | null,
  persistence?: BrowserSessionPersistence,
  downloadSettings?: BrowserDownloadSettings,
  appSession?: BrowserAppSession
): void {
  resetSessionState()
  browserAppSession = appSession
  events = handlers
  getMainWindow = mainWindowProvider
  browserSessionPersistence = persistence ?? null
  browserDownloadSettings = downloadSettings ?? null
  const downloadDirectories = new Set([app.getPath('downloads')])
  const configuredDownloadDirectory = downloadSettings?.getDirectory()
  if (configuredDownloadDirectory) downloadDirectories.add(configuredDownloadDirectory)
  void removeStaleBrowserDownloadStaging(
    [...downloadDirectories],
    Date.now() - ABANDONED_STAGING_AGE_MS
  )
  setPagePromptHost({
    tabContext: (contents) => {
      const scoped = scopedTabForContents(contents)
      if (!scoped) return null
      const { scopeId, tab } = scoped
      const onScreen = tabIsOnScreen(scopeId, tab)
      const agentActedLast =
        isDispatchingAgentInput(contents) ||
        (tab.lastAgentInputAt !== undefined &&
          tab.lastAgentInputAt >= (tab.lastUserActivationAt ?? 0) &&
          withinWindow(tab.lastAgentInputAt, USER_ACTIVATION_WINDOW_MS))
      const userAt = tab.lastUserActivationAt
      return {
        scopeId,
        promptsEnabled: browserScopeStates.get(scopeId)?.pagePromptsEnabled === true,
        onScreen,
        userActivated:
          onScreen &&
          userAt !== undefined &&
          userAt > Math.max(tab.documentCommittedAt ?? 0, tab.lastAgentInputAt ?? 0) &&
          withinWindow(userAt, USER_ACTIVATION_WINDOW_MS),
        agentActedLast,
        agentDrives: withBrowserScope(scopeId, () => agentOwnsPopupFrom(contents)),
      }
    },
    publish: (contents) => {
      const scopeId = browserScopeIdForContents(contents)
      if (scopeId) withBrowserScope(scopeId, () => events?.onPageStateChanged(contents))
    },
    focus: (contents) => {
      const scoped = scopedTabForContents(contents)
      const win = panelWindow()
      if (scoped && tabIsOnScreen(scoped.scopeId, scoped.tab) && win && !win.isDestroyed()) {
        win.webContents.focus()
      }
    },
    noticeForAgent: (contents, notice) => {
      const scopeId = browserScopeIdForContents(contents)
      if (scopeId) withBrowserScope(scopeId, () => events?.onAgentNotice?.(notice))
    },
  })
  initPanel({
    onGeometryChanged: () => events?.onPanelGeometryChanged?.(),
    getMainWindow: () => getMainWindow(),
    activeTab: () => {
      const scopeId = getActiveBrowserScopeId()
      return scopeId ? withBrowserScope(scopeId, activeTab) : null
    },
    restoreActiveScope: () => {
      const scopeId = getActiveBrowserScopeId()
      if (!scopeId) return
      withBrowserScope(scopeId, restoreBrowserSession)
    },
    onViewShown: (view) => {
      const scopeId = browserScopeIdForView(view)
      if (scopeId) withBrowserScope(scopeId, () => noteViewShown(view))
    },
    onFocusedViewHiding: (view) => {
      const scopeId = browserScopeIdForView(view)
      if (scopeId) withBrowserScope(scopeId, () => noteFocusedViewHiding(view))
    },
    restoreTabThrottling: (view) => {
      const scopeId = browserScopeIdForView(view)
      if (scopeId) withBrowserScope(scopeId, applyAutomationTabPolicy)
    },
    onViewDetached: (view) => {
      if (!view) return
      const scopeId = browserScopeIdForView(view)
      if (scopeId) {
        withBrowserScope(scopeId, () => {
          clearFocusedBrowserTab(tabs.find((tab) => tab.view === view)?.id)
        })
      }
    },
  })
  idleTabSweepTimer = setInterval(() => void unloadIdleTabs(), IDLE_TAB_SWEEP_INTERVAL_MS)
}

export function browserScopeIdForContents(contents: WebContents): string | null {
  for (const [scopeId, state] of browserScopeStates) {
    if (state.tabs.some((tab) => tab.view.webContents === contents)) return scopeId
  }
  return null
}

function browserScopeIdForView(view: WebContentsView): string | null {
  for (const [scopeId, state] of browserScopeStates) {
    if (state.tabs.some((tab) => tab.view === view)) return scopeId
  }
  return null
}

/**
 * Selects which chat owns the single native compositor. Scope state remains
 * live while hidden; only its view is detached until that chat is activated.
 */
export function activateBrowserScope(scopeId: string): string {
  const resolved = resolveBrowserScopeId(scopeId)
  suspendedBrowserScopes.delete(resolved)
  browserScopeState(resolved)
  const changed = getActiveBrowserScopeId() !== resolved
  activeBrowserScopeId = resolved
  activatePanelScope(resolved)
  if (changed) {
    // Its selected page may have been unloaded while the chat was in the background.
    withBrowserScope(resolved, () => {
      const active = activeTab()
      if (active) noteTabSelected(active)
    })
    void unloadIdleTabs()
  }
  return resolved
}

export function isBrowserScopeSuspended(scopeId: string): boolean {
  return suspendedBrowserScopes.has(resolveBrowserScopeId(scopeId))
}

/**
 * Whether a destination exists only because the renderer activated its chat.
 *
 * Activation deliberately stays lazy, so this state carries no browser
 * ownership of its own and may safely be replaced by a pending chat adopting
 * the same durable id.
 */
function isActivationOnlyBrowserScope(scopeId: string): boolean {
  const state = browserScopeStates.get(resolveBrowserScopeId(scopeId))
  return (
    state?.activationOnly === true &&
    state.tabs.length === 0 &&
    state.recentlyClosedTabs.length === 0 &&
    state.activeTabId === null &&
    state.automationTabId === null &&
    state.nextTabId === 1 &&
    !state.restoring
  )
}

/**
 * Retags a pending-new-chat scope once the server assigns the durable chat id.
 * Aliasing keeps callbacks captured before the migration on the same state.
 */
export function migrateBrowserScope(fromScopeId: string, toScopeId: string): boolean {
  const from = resolveBrowserScopeId(fromScopeId)
  const to = resolveBrowserScopeId(toScopeId)
  if (from === to) return true
  const state = browserScopeStates.get(from)
  const destinationState = browserScopeStates.get(to)
  if (destinationState) {
    if (!isActivationOnlyBrowserScope(to)) return false
    try {
      /**
       * An activated-but-unhydrated durable scope may still own a persisted
       * strip from an earlier app run. That is material state and must win.
       */
      if (browserSessionPersistence?.load(to)) return false
    } catch (error) {
      logger.warn('Could not inspect persisted browser chat session before migration', {
        error: getErrorMessage(error),
      })
      return false
    }
  }

  try {
    if (browserSessionPersistence) {
      if (!browserSessionPersistence.migrateScope(from, to)) return false
    }
  } catch (error) {
    logger.warn('Could not migrate persisted browser chat session', {
      error: getErrorMessage(error),
    })
    return false
  }
  if (state) {
    browserScopeStates.delete(from)
    if (destinationState) browserScopeStates.delete(to)
    browserScopeStates.set(to, state)
    for (const tab of state.tabs) tab.scopeId = to
  } else if (destinationState) {
    browserScopeStates.delete(to)
  }
  const sourceDownloads = browserDownloadsByScope.get(from)
  if (sourceDownloads) {
    const destinationDownloads = browserDownloadsByScope.get(to) ?? []
    browserDownloadsByScope.set(to, [...sourceDownloads, ...destinationDownloads])
    browserDownloadsByScope.delete(from)
    trimBrowserDownloads(to)
    publishBrowserDownloads(to)
  }
  browserScopeAliases.set(from, to)
  if (
    (activeBrowserScopeId && resolveBrowserScopeId(activeBrowserScopeId) === to) ||
    activeBrowserScopeId === from
  ) {
    activeBrowserScopeId = to
  }
  migratePanelScope(from, to)
  return true
}

/** Destroys one chat's live browser state without touching the shared profile. */
export function disposeBrowserScope(scopeId: string): void {
  const resolved = resolveBrowserScopeId(scopeId)
  if (resolved !== scopeId) {
    suspendedBrowserScopes.delete(scopeId)
    browserDownloadsByScope.delete(scopeId)
    try {
      browserSessionPersistence?.disposeScope(scopeId)
    } catch (error) {
      logger.warn('Could not dispose persisted browser chat session', {
        error: getErrorMessage(error),
      })
    }
    return
  }
  browserDownloadsByScope.delete(resolved)
  cancelActiveBrowserDownloads(resolved)

  suspendedBrowserScopes.delete(resolved)
  const state = browserScopeStates.get(resolved)
  if (state) {
    withBrowserScope(resolved, () => {
      closeLiveTabs()
      events?.onTabsChanged()
      events?.onSessionClosed()
    })
    browserScopeStates.delete(resolved)
  }
  for (const [alias, target] of browserScopeAliases) {
    if (alias === resolved || resolveBrowserScopeId(target) === resolved) {
      browserScopeAliases.delete(alias)
    }
  }
  try {
    browserSessionPersistence?.disposeScope(resolved)
  } catch (error) {
    logger.warn('Could not dispose persisted browser chat session', {
      error: getErrorMessage(error),
    })
  }
  if (getActiveBrowserScopeId() === resolved) {
    activeBrowserScopeId = null
    activatePanelScope(null)
  }
}

/**
 * Saves and tears down one durable chat's live views without deleting its
 * descriptor. Reopening the chat creates fresh WebContents from that snapshot.
 *
 * No empty-strip/session-closed events are published: soft deletion removes
 * the resource's UI separately, and those events would overwrite its retained
 * renderer descriptor before the chat can be restored.
 *
 * The persist is best-effort: suspension accompanies chat deletion, and a
 * descriptor that could not be saved must never leave the deleted chat's
 * pages loaded invisibly. A restore after a failed save falls back to the
 * last successfully saved descriptor.
 */
export function suspendBrowserScope(scopeId: string): boolean {
  const resolved = resolveBrowserScopeId(scopeId)
  const state = browserScopeStates.get(resolved)
  if (!state) {
    suspendedBrowserScopes.add(resolved)
    cancelActiveBrowserDownloads(resolved)
    return true
  }

  withBrowserScope(resolved, () => {
    if (hasSession()) persistBrowserSession()
    suspendedBrowserScopes.add(resolved)
    cancelActiveBrowserDownloads(resolved)
    closeLiveTabs()
  })

  browserScopeStates.delete(resolved)
  if (getActiveBrowserScopeId() === resolved) {
    activeBrowserScopeId = null
    activatePanelScope(null)
  }
  return true
}

/**
 * Accepts only what is safe to navigate back to later: http(s), no embedded
 * credentials, bounded length. Closed and duplicated tab locations outlive
 * the navigation that produced them and must not revive a `user:pass@host`
 * URL.
 */
function sanitizeRestorableUrl(candidate: unknown): string | null {
  if (typeof candidate !== 'string' || candidate.length > 8_192) return null
  if (candidate === 'about:blank') return candidate
  try {
    const url = new URL(candidate)
    if ((url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password) {
      return url.href
    }
  } catch {}
  return null
}

function tabUrl(tab: AgentTab): string {
  return tab.pendingRestoreUrl || tab.view.webContents.getURL() || 'about:blank'
}

function browserSessionSnapshot(): BrowserSessionSnapshot {
  const liveTabs = tabs.filter((tab) => !isViewClosed(tab.view))
  const activeIndex = liveTabs.findIndex((tab) => tab.id === currentScope.activeTabId)
  const downloads = (browserDownloadsByScope.get(getBrowserScopeId()) ?? [])
    .filter(isFinishedBrowserDownload)
    .slice(0, MAX_RECENT_FINISHED_DOWNLOADS)
    .map(({ interruptionReason: _interruptionReason, ...download }) => ({ ...download }))
  return {
    v: 1,
    tabs: liveTabs.map((tab) => ({ url: tabUrl(tab) })),
    activeIndex,
    downloads,
  }
}

/**
 * Saves the complete tab strip for this chat. Hydration is transactional:
 * creating each WebContents must not write a series of one-tab prefixes over
 * the complete snapshot that is still being restored.
 */
function persistBrowserSession(): boolean {
  if (!currentScope.restored || currentScope.restoring) return false
  const snapshot = browserSessionSnapshot()
  const fingerprint = JSON.stringify(snapshot)
  if (fingerprint === currentScope.lastPersistedSnapshot) return true

  try {
    if (
      browserSessionPersistence &&
      !browserSessionPersistence.save(getBrowserScopeId(), snapshot)
    ) {
      return false
    }
    currentScope.lastPersistedSnapshot = fingerprint
    return true
  } catch (error) {
    logger.warn('Could not persist browser chat session', {
      error: getErrorMessage(error),
    })
    return false
  }
}

/** Read cookie metadata from the dedicated profile without exposing values. */
export async function listAgentCookieSignals(): Promise<BrowserCookieSignal[]> {
  const cookies = await electronSession.fromPartition(AGENT_PARTITION).cookies.get({})
  return cookies.flatMap(({ domain }) => (typeof domain === 'string' ? [{ domain }] : []))
}

/**
 * Writes imported cookies into the dedicated profile.
 *
 * Electron's cookie API is deliberately the only writer: Chromium owns the
 * destination store's format, and editing that SQLite file directly would
 * couple Sim to internals it does not control and risk corrupting the profile.
 * It is also the enforcement point — Chromium rejects a cookie whose
 * attributes are inconsistent (`SameSite=None` without `Secure`, a domain the
 * URL cannot set), so a row that would only import under weaker terms fails
 * here and is counted rather than being quietly relaxed.
 *
 * Failures are per-cookie: one rejected cookie must not cost the user the
 * rest. Nothing about a cookie is logged. Session cookies get the bounded
 * lifetime from {@link withSessionCookieLifetime} so they survive a restart.
 */
export async function importAgentCookies(
  cookies: CookiesSetDetails[]
): Promise<{ imported: number; failed: number }> {
  const jar = electronSession.fromPartition(AGENT_PARTITION).cookies
  const nowSeconds = Date.now() / 1000
  let imported = 0
  let failed = 0
  for (const cookie of cookies) {
    try {
      await jar.set(withSessionCookieLifetime(cookie, nowSeconds))
      imported += 1
    } catch {
      failed += 1
    }
  }
  if (imported > 0) await jar.flushStore()
  return { imported, failed }
}

/**
 * The single site permission a browsing surface cannot withhold: the one every
 * "Copy" button on the web goes through. Blanket-denying it made
 * `navigator.clipboard.writeText` reject with `NotAllowedError`, so those
 * buttons did nothing at all — no error, no copied text — while the legacy
 * `document.execCommand('copy')` path kept working, which is why only some
 * sites looked broken.
 *
 * Granting it hands the page no reach it lacked: Chromium still requires the
 * document to be focused and to hold a transient user activation, and a
 * sanitized write only places text the page already renders onto the clipboard.
 * Reading stays denied — that is the direction that would leak whatever the
 * user last copied from anywhere else.
 */
const ALLOWED_SITE_PERMISSIONS = new Set(['clipboard-sanitized-write'])

async function ensureOsMediaAccess(devices: readonly BrowserMediaDevice[]): Promise<boolean> {
  if (process.platform !== 'darwin') return true
  for (const device of devices) {
    if (systemPreferences.getMediaAccessStatus(device) === 'granted') continue
    const granted = await systemPreferences.askForMediaAccess(device).catch(() => false)
    if (!granted) return false
  }
  return true
}

function mediaOrigin(candidate: unknown): string | null {
  if (typeof candidate !== 'string' || candidate.length > 8_192) return null
  try {
    const url = new URL(candidate)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.origin : null
  } catch {
    return null
  }
}

function requestedMediaDevices(candidate: unknown): BrowserMediaDevice[] | null {
  if (!Array.isArray(candidate) || candidate.length === 0) return null
  const devices = new Set<BrowserMediaDevice>()
  for (const type of candidate) {
    if (type === 'audio') devices.add('microphone')
    else if (type === 'video') devices.add('camera')
    else return null
  }
  return [...devices]
}

function scopedTabForContents(contents: WebContents): { scopeId: string; tab: AgentTab } | null {
  const scopeId = browserScopeIdForContents(contents)
  if (!scopeId) return null
  const tab = browserScopeStates
    .get(scopeId)
    ?.tabs.find((candidate) => candidate.view.webContents === contents)
  return tab ? { scopeId, tab } : null
}

function tabIsOnScreen(scopeId: string, tab: AgentTab): boolean {
  return (
    resolveBrowserScopeId(scopeId) === getActiveBrowserScopeId() &&
    browserScopeStates.get(scopeId)?.activeTabId === tab.id &&
    isPanelVisible()
  )
}

/** The user can see this tab: on screen, not hidden by a modal, in the focused Sim window. */
function tabIsInFrontOfUser(scopeId: string, tab: AgentTab): boolean {
  const win = panelWindow()
  return (
    tabIsOnScreen(scopeId, tab) &&
    tab.view.getVisible() &&
    Boolean(win && !win.isDestroyed() && win.isFocused())
  )
}

function mediaRequestIsUserInitiated(scopeId: string, tab: AgentTab): boolean {
  return (
    tabIsInFrontOfUser(scopeId, tab) &&
    tab.view.webContents.isFocused() &&
    typeof tab.lastRealUserGestureAt === 'number' &&
    withinWindow(tab.lastRealUserGestureAt, MEDIA_PERMISSION_GESTURE_WINDOW_MS)
  )
}

function settleMediaPermission(tab: AgentTab, allowed: boolean): boolean {
  const pending = tab.pendingMediaPermission
  if (!pending) return false
  tab.pendingMediaPermission = undefined
  clearTimeout(pending.timeout)
  try {
    pending.callback(allowed)
  } catch (error) {
    logger.warn('Could not answer a browser media permission request', {
      error: getErrorMessage(error),
    })
  }
  return true
}

function revokeTabMediaPermissions(tab: AgentTab, publish = true): void {
  tab.mediaPermissionGrant = undefined
  endTabMediaPrompt(tab, publish)
}

/**
 * Refuses a pending prompt and forgets the click that could start another, while the origin
 * keeps what the user already allowed: a call survives a switch to another tab and back.
 */
function endTabMediaPrompt(tab: AgentTab, publish = true): void {
  const hadPrompt = settleMediaPermission(tab, false)
  tab.lastRealUserGestureAt = undefined
  if (hadPrompt && publish) publishPageIssue(tab)
}

/**
 * Whether the user already allowed every requested device for this origin in this tab, as Chrome
 * answers a page that asks again mid-call (a device switch, a camera toggle). Only while the tab
 * is in front of the user: Sim shows no capture indicator, so a background tab or hidden panel
 * must not start capturing unseen. Never on the agent's behalf: once the agent has acted in the
 * tab, the user's grant no longer answers alone.
 */
function mediaAlreadyGranted(
  contents: WebContents,
  scopeId: string,
  tab: AgentTab,
  origin: string,
  devices: readonly BrowserMediaDevice[]
): boolean {
  const grant = tab.mediaPermissionGrant
  const scope = browserScopeStates.get(scopeId)
  const agentDriving = scope?.automationActive === true && scope.automationTabId === tab.id
  return Boolean(
    grant &&
    grant.origin === origin &&
    devices.every((device) => grant.devices.has(device)) &&
    !agentDriving &&
    tabIsInFrontOfUser(scopeId, tab) &&
    !isDispatchingAgentInput(contents) &&
    Math.max(tab.lastAgentInputAt ?? 0, tab.lastAgentActionAt ?? 0) < grant.grantedAt &&
    (process.platform !== 'darwin' ||
      devices.every((device) => systemPreferences.getMediaAccessStatus(device) === 'granted'))
  )
}

/** Pending prompt metadata for the renderer-owned permission bubble. */
export function mediaPermissionRequestForContents(
  contents: WebContents
): BrowserMediaPermissionRequest | undefined {
  return tabForContents(contents)?.pendingMediaPermission?.request
}

/** Applies the user's response only to the exact live document that requested it. */
export async function respondToMediaPermission(requestId: string, allowed: boolean): Promise<void> {
  const tab = activeTab()
  const pending = tab?.pendingMediaPermission
  if (!tab || !pending || pending.request.requestId !== requestId) return

  if (!allowed) {
    settleMediaPermission(tab, false)
    publishPageIssue(tab)
    return
  }

  const contents = tab.view.webContents
  const currentOrigin = mediaOrigin(contents.getURL())
  if (
    currentOrigin !== pending.request.origin ||
    contents.getURL() !== pending.documentUrl ||
    getBrowserScopeId() !== getActiveBrowserScopeId() ||
    !isPanelVisible()
  ) {
    settleMediaPermission(tab, false)
    publishPageIssue(tab)
    return
  }

  const osAllowed = await ensureOsMediaAccess(pending.request.devices)
  if (
    tab.pendingMediaPermission !== pending ||
    isViewClosed(tab.view) ||
    mediaOrigin(contents.getURL()) !== pending.request.origin ||
    contents.getURL() !== pending.documentUrl ||
    tab.id !== currentScope.activeTabId ||
    getBrowserScopeId() !== getActiveBrowserScopeId() ||
    !isPanelVisible()
  ) {
    if (tab.pendingMediaPermission === pending) {
      settleMediaPermission(tab, false)
      publishPageIssue(tab)
    }
    return
  }

  if (osAllowed) {
    const kept =
      tab.mediaPermissionGrant?.origin === pending.request.origin
        ? tab.mediaPermissionGrant.devices
        : []
    tab.mediaPermissionGrant = {
      origin: pending.request.origin,
      devices: new Set([...kept, ...pending.request.devices]),
      grantedAt: Date.now(),
    }
  }
  settleMediaPermission(tab, osAllowed)
  publishPageIssue(tab)
}

const browserPermissions: BrowserPermissionHandlers = {
  request: (contents, permission, callback, details) => {
    if (permission === 'media') {
      const scoped = scopedTabForContents(contents)
      const request = details as {
        isMainFrame?: boolean
        mediaTypes?: readonly string[]
        requestingUrl?: string
        securityOrigin?: string
      }
      const devices = requestedMediaDevices(request.mediaTypes)
      const requestingOrigin = mediaOrigin(request.requestingUrl)
      const securityOrigin = mediaOrigin(request.securityOrigin)
      const currentOrigin = mediaOrigin(contents.getURL())
      if (
        !scoped ||
        request.isMainFrame !== true ||
        !devices ||
        !requestingOrigin ||
        (securityOrigin !== null && securityOrigin !== requestingOrigin) ||
        currentOrigin !== requestingOrigin
      ) {
        callback(false)
        return
      }
      if (mediaAlreadyGranted(contents, scoped.scopeId, scoped.tab, requestingOrigin, devices)) {
        callback(true)
        return
      }
      if (!mediaRequestIsUserInitiated(scoped.scopeId, scoped.tab)) {
        callback(false)
        return
      }

      settleMediaPermission(scoped.tab, false)
      const prompt: BrowserMediaPermissionRequest = {
        requestId: generateId(),
        origin: requestingOrigin,
        devices,
      }
      scoped.tab.pendingMediaPermission = {
        request: prompt,
        documentUrl: contents.getURL(),
        callback,
        timeout: setTimeout(
          bindToBrowserScope(scoped.scopeId, () => {
            if (scoped.tab.pendingMediaPermission?.request.requestId !== prompt.requestId) return
            settleMediaPermission(scoped.tab, false)
            publishPageIssue(scoped.tab)
          }),
          MEDIA_PERMISSION_PROMPT_TIMEOUT_MS
        ),
      }
      const win = panelWindow()
      if (win && !win.isDestroyed()) win.webContents.focus()
      withBrowserScope(scoped.scopeId, () => publishPageIssue(scoped.tab))
      return
    }
    // Blink asks only after a click or key, and the view keeps the window as it
    // is; Electron never settles a refused request, blocking every later one.
    if (permission === 'fullscreen') {
      callback(Boolean(scopedTabForContents(contents)))
      return
    }
    callback(ALLOWED_SITE_PERMISSIONS.has(permission))
  },
  check: (contents, permission, requestingOrigin, details) => {
    if (permission === 'media') {
      if (!contents || details.isMainFrame !== true) return false
      const scoped = scopedTabForContents(contents)
      const checkedOrigins = [
        mediaOrigin(details.securityOrigin),
        mediaOrigin(requestingOrigin),
        mediaOrigin(details.requestingUrl),
      ].filter((origin): origin is string => origin !== null)
      const currentOrigin = mediaOrigin(contents.getURL())
      const device =
        details.mediaType === 'audio'
          ? 'microphone'
          : details.mediaType === 'video'
            ? 'camera'
            : null
      return Boolean(
        scoped &&
        device &&
        currentOrigin &&
        checkedOrigins.length > 0 &&
        checkedOrigins.every((origin) => origin === currentOrigin) &&
        mediaAlreadyGranted(contents, scoped.scopeId, scoped.tab, currentOrigin, [device])
      )
    }
    return ALLOWED_SITE_PERMISSIONS.has(permission)
  },
}

/**
 * Default-deny hardening for the agent partition. Site permissions remain
 * denied apart from ALLOWED_SITE_PERMISSIONS. Media is granted only after a
 * renderer-owned, document-scoped prompt validates the requesting origin,
 * active visible tab, recent native user input, and operating-system grant;
 * the tab keeps it for that document's origin until a document load, and a
 * repeat request reuses it only while the tab is in front of the user.
 * Uploads use Chromium's native file chooser and downloads are saved into the
 * device-level browser download directory.
 */
function configureAgentPartition(ses: Session): void {
  if (configuredPartitions.has(ses)) return
  configuredPartitions.add(ses)
  keepSessionCookiesAcrossRestarts(ses)
  attachClientHints(ses)
  configureBrowserPasskeys(ses)
  ses.setPermissionRequestHandler(browserPermissions.request)
  ses.setPermissionCheckHandler(browserPermissions.check)
  ses.webRequest.onBeforeRequest((details, callback) => {
    handleBrowserRequest(details, callback)
  })
  configureBrowserDownloads(ses)
}

/**
 * Passkey account choice for browser tabs. The borrowed app session gets the
 * listener too, so the handler cancels requests from any non-browser contents.
 */
function configureBrowserPasskeys(ses: Session): void {
  if (configuredPasskeySessions.has(ses)) return
  configuredPasskeySessions.add(ses)
  ses.on('select-webauthn-account', handleSelectPasskeyAccount)
}

/** Borrowing app authentication must not replace its permission or request handlers. */
function configureBrowserDownloads(ses: Session): void {
  if (configuredDownloadSessions.has(ses)) return
  configuredDownloadSessions.add(ses)
  ses.on('will-download', (_event, item, contents) => {
    if (!isAgentWebContents(contents)) return
    const directory = browserDownloadDirectory()
    if (!directory) {
      logger.warn('Agent browser download has no configured destination')
      item.cancel()
      return
    }
    const scopeId = browserScopeIdForContents(contents) ?? getActiveBrowserScopeId()
    if (!scopeId) {
      item.cancel()
      return
    }
    const admissionReason = browserDownloadAdmissionReason(scopeId, item)
    if (admissionReason) {
      item.cancel()
      const rejected = createTrackedBrowserDownload(item, contents, 'interrupted', admissionReason)
      recordBrowserDownload(scopeId, rejected)
      withBrowserScope(scopeId, persistBrowserSession)
      logger.warn('Agent browser download rejected by a safety limit', {
        filename: rejected.filename,
        reason: admissionReason,
      })
      return
    }

    const download = createTrackedBrowserDownload(item, contents, 'progressing')
    const { filename } = download
    const failDownloadSetup = (reason: string, message: string, error: unknown) => {
      download.interruptionReason = reason
      download.state = 'interrupted'
      try {
        item.cancel()
      } catch (cancelError) {
        logger.warn('Could not cancel an agent browser download after setup failed', {
          error: getErrorMessage(cancelError),
          filename,
        })
      }
      recordBrowserDownload(scopeId, download)
      withBrowserScope(scopeId, persistBrowserSession)
      logger.warn(message, { error: getErrorMessage(error), filename })
    }
    // Paused before the staging path is set, so a failure here leaves no file behind.
    try {
      item.pause()
    } catch (error) {
      failDownloadSetup(
        'Stopped: the download could not be paused for a disk-space safety check',
        'Agent browser download could not be paused for admission',
        error
      )
      return
    }
    const stagingPath = join(directory, `.sim-download-${generateShortId()}`)
    try {
      item.setSavePath(stagingPath)
    } catch (error) {
      failDownloadSetup(
        'Stopped: the download destination could not be prepared safely',
        'Could not set the staging destination for an agent browser download',
        error
      )
      return
    }
    const active: ActiveBrowserDownload = {
      directory,
      download,
      item,
      diskCheckInFlight: false,
      lastDiskCheckAt: 0,
      admitted: false,
      stagingPath,
      /** Replaced below by the allocation, whose callbacks need this record to exist first. */
      destination: Promise.resolve(null),
      finished: false,
      scopeId,
      terminal: false,
    }
    activeBrowserDownloads.add(active)
    recordBrowserDownload(scopeId, download)
    logger.info('Agent browser download started', { filename })
    item.on('updated', (_updatedEvent, state) => {
      updateDownloadProgress(download, item)
      if (state === 'interrupted') {
        // Chromium resumes transient failures itself; one it leaves to the user never emits
        // 'done', so it would hold its slot, placeholder and staging file indefinitely.
        if (item.canResume()) {
          cancelBrowserDownloadForLimit(
            active,
            'Stopped: the download was interrupted before it finished'
          )
        } else download.state = 'interrupted'
      } else {
        const limitReason = browserDownloadSizeLimitReasonForItem(item)
        if (limitReason) cancelBrowserDownloadForLimit(active, limitReason)
        else {
          download.state = 'progressing'
          if (active.admitted) checkBrowserDownloadDiskSpace(active, 'progress')
        }
      }

      const liveScopeId = resolveBrowserScopeId(scopeId)
      if (
        suspendedBrowserScopes.has(liveScopeId) ||
        !browserScopeStates.has(liveScopeId) ||
        !browserDownloadsByScope.get(liveScopeId)?.includes(download)
      ) {
        return
      }
      publishBrowserDownloads(liveScopeId)
    })
    item.once('done', (_doneEvent, state) => {
      active.finished = true
      updateDownloadProgress(download, item)
      if (state !== 'completed' || active.limitReason || active.terminal) {
        releaseActiveBrowserDownload(active)
        discardStagedBrowserDownload(active)
        download.savePath = active.savePath
        download.state = active.limitReason ? 'interrupted' : state
        finishBrowserDownload(active)
        return
      }
      // Before the rename, which keeps the marks, so the file never sits at its name without them.
      void quarantineDownload(active.stagingPath, item, (text) =>
        agentSecrets.redact(text, contents)
      )
        .then(() => moveStagedBrowserDownload(active))
        .then(
          (savePath) => {
            download.savePath = savePath
            download.state = 'completed'
          },
          (error: unknown) => {
            discardStagedBrowserDownload(active)
            download.savePath = active.savePath
            download.interruptionReason = getErrorMessage(error)
            download.state = 'interrupted'
          }
        )
        .finally(() => {
          releaseActiveBrowserDownload(active)
          finishBrowserDownload(active)
        })
    })
    let allocationExpired = false
    const allocationLive = () =>
      !allocationExpired &&
      !active.terminal &&
      !active.limitReason &&
      activeBrowserDownloads.has(active)
    const allocation = uniqueDownloadPath(directory, filename, {
      isActive: allocationLive,
      pathExists: browserDownloadSettings?.pathExists,
      reservePath: (candidate) => {
        if (!allocationLive() || activeDownloadPaths.has(candidate)) return false
        activeDownloadPaths.set(candidate, active)
        active.savePath = candidate
        return true
      },
    }).then(async (savePath) => {
      if (!savePath || !allocationLive()) return savePath
      active.claimingDestination = true
      try {
        await claimBrowserDownloadDestination(active, savePath)
      } finally {
        active.claimingDestination = false
        if (!allocationLive()) {
          removeBrowserDownloadPlaceholder(active)
          releaseActiveBrowserDownloadPath(active, savePath)
        }
      }
      return savePath
    })
    active.destination = withTimeout(
      allocation,
      BROWSER_DOWNLOAD_PATH_ALLOCATION_TIMEOUT_MS,
      'Browser download path allocation timed out',
      () => {
        allocationExpired = true
      }
    )
      .then((savePath) => {
        if (active.terminal || !activeBrowserDownloads.has(active)) {
          releaseActiveBrowserDownloadPath(active, savePath ?? undefined)
          return null
        }
        if (!savePath) {
          cancelBrowserDownloadForLimit(
            active,
            'Stopped: a safe non-conflicting download filename could not be allocated'
          )
          publishActiveBrowserDownload(active)
          return null
        }
        checkBrowserDownloadDiskSpace(active, 'admission')
        return savePath
      })
      .catch((error) => {
        if (active.terminal || !activeBrowserDownloads.has(active)) return null
        logger.warn('Could not allocate an agent browser download destination', {
          error: getErrorMessage(error),
          filename,
        })
        cancelBrowserDownloadForLimit(
          active,
          'Stopped: the download destination could not be prepared safely'
        )
        publishActiveBrowserDownload(active)
        return null
      })
  })
}

/**
 * Hands keyboard focus to a page the user just navigated or opened, the way
 * Chrome focuses the content after an omnibox Enter. Tab views never focus
 * themselves on navigation, so this is the only path that moves focus into a
 * page. A view that is not on screen yet takes focus when it is first shown.
 */
export function focusPageForUser(contents: WebContents): void {
  const tab = tabForContents(contents)
  if (!tab) return
  tab.pendingUserFocus = true
  applyPendingUserFocus(tab.view)
}

/** The panel shows this view, so its tab is not idle. */
function noteViewShown(view: WebContentsView): void {
  const tab = tabs.find((entry) => entry.view === view)
  if (tab) tab.lastShownAt = Date.now()
  applyPendingUserFocus(view)
  applyRefocusAfterHide(view)
}

/**
 * The panel is about to hide the page that holds keyboard focus, and a hidden
 * view loses it. Only while the user is in this window, so a background window
 * is never brought forward.
 */
function noteFocusedViewHiding(view: WebContentsView): void {
  const tab = tabs.find((entry) => entry.view === view)
  if (tab && panelWindow()?.isFocused()) tab.refocusAfterHide = true
}

/**
 * Gives focus back to a page the panel hid while it held focus, unless the
 * user moved focus elsewhere meanwhile (the window's renderer, another tab,
 * another app).
 */
function applyRefocusAfterHide(view: WebContentsView): void {
  const tab = tabs.find((entry) => entry.view === view)
  if (!tab?.refocusAfterHide) return
  tab.refocusAfterHide = false
  const win = panelWindow()
  if (!win || tab !== activeTab() || isViewClosed(view) || !win.isFocused()) return
  if (getBrowserScopeId() !== getActiveBrowserScopeId()) return
  if (win.webContents.isFocused()) return
  view.webContents.focus()
}

function applyPendingUserFocus(view: WebContentsView): void {
  const tab = activeTab()
  if (!tab?.pendingUserFocus || tab.view !== view || isViewClosed(view)) return
  // A renderer modal can hide the view while the panel keeps its bounds.
  if (!view.getVisible() || !isPanelVisible()) return
  if (getBrowserScopeId() !== getActiveBrowserScopeId()) return
  tab.pendingUserFocus = false
  view.webContents.focus()
}

/** Lets this scope's renderer show page dialogs from now on. */
export function enablePageDialogs(): void {
  currentScope.pageDialogsEnabled = true
}

/** Lets this scope's renderer show sign-in and app-launch prompts from now on. */
export function enablePagePrompts(): void {
  currentScope.pagePromptsEnabled = true
}

/**
 * Whether a dialog on this tab is the user's to answer: the renderer can show
 * it, the page is on screen, and it is the user's page rather than the agent's.
 * Everything else keeps the shell answering, so the user is never asked about
 * work they did not start and a hidden page is never left blocked.
 */
function userOwnsPageDialogs(tab: AgentTab): boolean {
  const contents = tab.view.webContents
  if (!currentScope.pageDialogsEnabled || contents.isDestroyed()) return false
  if (tab.id !== currentScope.activeTabId || !isPanelVisible()) return false
  if (getBrowserScopeId() !== getActiveBrowserScopeId()) return false
  if (isDispatchingAgentInput(contents)) return false
  if (automationTab()?.id !== tab.id) return true
  return automationTabClaimedByUser() && !currentScope.automationActive
}

function holdPageDialogForUser(tab: AgentTab, respond: (accept: boolean) => void): void {
  if (tab.pageDialog) answerPageDialog(tab, false)
  tab.pageDialog = { request: { requestId: generateId(), kind: 'beforeunload' }, respond }
  // The renderer's modal now holds the decision. A reload pressed from the page keeps keyboard
  // focus in the native view the modal hides, where Escape and Enter would never reach it;
  // answering returns focus to the page (focusAfterPageDialog).
  const win = panelWindow()
  if (win && !win.isDestroyed()) win.webContents.focus()
  events?.onPageStateChanged(tab.view.webContents)
}

function answerPageDialog(tab: AgentTab, accept: boolean): void {
  const dialog = tab.pageDialog
  if (!dialog) return
  tab.pageDialog = undefined
  if (!isViewClosed(tab.view)) events?.onPageStateChanged(tab.view.webContents)
  dialog.respond(accept)
}

/** Lets Electron display a single native alert or confirm for the user. */
export function claimUserDialog(contents: WebContents): boolean {
  const tab = tabForContents(contents)
  if (!tab || !tab.view.getVisible() || !userOwnsPageDialogs(tab)) return false
  tab.nativePageDialogOpen = true
  return true
}

function invalidatePageDialog(tab: AgentTab): void {
  const hadPageDialog = Boolean(tab.pageDialog)
  tab.pendingLeave = undefined
  tab.allowNextUnload = false
  tab.pageDialog = undefined
  if (hadPageDialog && !isViewClosed(tab.view)) {
    events?.onPageStateChanged(tab.view.webContents)
  }
}

/** Clears native dialog ownership after the user answers or the page closes it. */
export function notePageDialogClosed(contents: WebContents): void {
  const tab = tabForContents(contents)
  if (!tab?.nativePageDialogOpen) return
  tab.nativePageDialogOpen = false
  focusAfterPageDialog(tab)
}

/** Prevents automation from answering or replacing a decision the user owns. */
export function hasPendingPageDialog(contents: WebContents): boolean {
  const tab = tabForContents(contents)
  return Boolean(tab?.nativePageDialogOpen || tab?.pageDialog)
}

function focusAfterPageDialog(tab: AgentTab): void {
  const contents = tab.view.webContents
  if (
    !contents.isDestroyed() &&
    tab.id === currentScope.activeTabId &&
    getBrowserScopeId() === getActiveBrowserScopeId() &&
    isPanelVisible()
  ) {
    focusPageForUser(contents)
  }
}

/** The user's answer to the exact dialog the renderer showed. */
export function respondToPageDialog(requestId: string, accept: boolean): void {
  const tab = tabs.find((entry) => entry.pageDialog?.request.requestId === requestId)
  if (!tab) return
  focusAfterPageDialog(tab)
  answerPageDialog(tab, accept)
}

/** The dialog on this page awaiting the user's answer, if any. */
export function pageDialogForContents(contents: WebContents): BrowserPageDialog | undefined {
  return tabForContents(contents)?.pageDialog?.request
}

/**
 * Whether the user decides this unload: true once a prompt holds the user's
 * browser-chrome navigation, which is then cancelled until they choose Leave.
 */
export function claimUserLeave(contents: WebContents): boolean {
  const tab = tabForContents(contents)
  if (!tab || tab.allowNextUnload) return false
  if (tab.pageDialog?.request.kind === 'beforeunload') return true
  const leave = tab.pendingLeave
  tab.pendingLeave = undefined
  if (!leave || !userOwnsPageDialogs(tab)) return false
  holdPageDialogForUser(tab, (accept) => {
    if (!accept) return
    tab.allowNextUnload = true
    leave()
  })
  return true
}

/**
 * Runs a navigation the user started from browser chrome. If the page asks
 * before unloading, the navigation is held and replayed once the user agrees.
 * `navigate` returns false when there was nothing to traverse.
 */
export function navigateForUser(contents: WebContents, navigate: () => unknown): void {
  const tab = tabForContents(contents)
  if (tab && currentScope.pageDialogsEnabled) tab.pendingLeave = navigate
  // Nothing to traverse (Back with no history): no unload will ask, so a later
  // page-initiated navigation must not replay this one.
  if (navigate() === false && tab) tab.pendingLeave = undefined
}

function focusRendererOmnibox(mode: BrowserOmniboxFocusMode): void {
  if (getBrowserScopeId() !== getActiveBrowserScopeId()) return
  const win = panelWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.focus()
  win.webContents.send('browser-agent:focus-omnibox', mode, getBrowserScopeId())
}

function tabForContents(contents: WebContents): AgentTab | null {
  return tabs.find((tab) => tab.view.webContents === contents) ?? null
}

function publishPageIssue(tab: AgentTab, focusRecovery = false): void {
  events?.onTabsChanged()
  if (tab.id !== currentScope.activeTabId) return
  // Recovery moves focus to the renderer's issue page only when the failed page
  // held it; the user typing in chat keeps their caret.
  const pageHadFocus =
    !currentScope.browserChromeFocused &&
    (currentScope.focusedBrowserTabId === tab.id ||
      (!isViewClosed(tab.view) && tab.view.webContents.isFocused()))
  if (
    focusRecovery &&
    pageHadFocus &&
    getBrowserScopeId() === getActiveBrowserScopeId() &&
    isPanelVisible()
  ) {
    const win = panelWindow()
    if (win && !win.isDestroyed()) win.webContents.focus()
  }
  events?.onPageStateChanged(tab.view.webContents)
}

/** Returns the recoverable problem currently replacing a tab's native page. */
export function pageIssueForContents(contents: WebContents): BrowserPageIssue | undefined {
  return tabForContents(contents)?.pageIssue
}

/** Records a failed main-frame navigation without losing the last committed page. */
export function recordPageLoadFailure(
  contents: WebContents,
  issue: Extract<BrowserPageIssue, { kind: 'load-error' }>
): void {
  noteMainFrameNavigation(contents, null)
  const tab = tabForContents(contents)
  if (!tab) return
  tab.pageIssue = explainRefusedNavigation(contents, issue)
  publishPageIssue(tab, true)
}

/** Clears transient recovery state when Chromium begins loading a new document. */
export function notePageLoadStarted(contents: WebContents): void {
  const tab = tabForContents(contents)
  if (!tab) return
  const changed = Boolean(tab.pageIssue)
  tab.pageIssue = undefined
  if (changed) publishPageIssue(tab)
}

/**
 * Traverses backward through native history. A failed load commits an error
 * entry of its own, as in Chrome, so Back leaves it for the page before it and
 * Forward retries it.
 */
export function goBack(contents: WebContents): boolean {
  if (!tabForContents(contents) || !contents.navigationHistory.canGoBack()) return false
  prepareExplicitNavigation(contents)
  contents.navigationHistory.goBack()
  return true
}

/** Traverses forward through native history, retrying a failed entry it reaches. */
export function goForward(contents: WebContents): boolean {
  if (!tabForContents(contents) || !contents.navigationHistory.canGoForward()) return false
  prepareExplicitNavigation(contents)
  contents.navigationHistory.goForward()
  return true
}

/** Retries the appropriate recovery path for a failed, crashed, or hung page. */
export function reloadPage(contents: WebContents): void {
  const tab = tabForContents(contents)
  // A saved or unloaded tab has nothing to reload yet: load what it holds instead.
  if (tab?.pendingRestoreUrl && !tab.pageIssue) {
    promotePendingTabRestore(tab)
    return
  }
  prepareExplicitNavigation(contents)
  const issue = tab?.pageIssue
  if (issue?.kind === 'load-error') {
    void contents.loadURL(issue.url).catch(() => {})
    return
  }
  if (issue?.kind === 'unresponsive' && tab) {
    tab.recoveringUnresponsive = true
    contents.forcefullyCrashRenderer()
    return
  }
  contents.reload()
}

/**
 * Reloads past the HTTP cache, the browser's Shift-reload. A failed or hung
 * page takes the plain reload's recovery instead: a load error retries the
 * URL that failed, which need not be the committed page, and a hung renderer
 * must be restarted, since reloading it in place waits on the hung page.
 */
function hardReloadPage(contents: WebContents): void {
  const tab = tabForContents(contents)
  const issue = tab?.pageIssue
  if (issue?.kind === 'load-error' || issue?.kind === 'unresponsive' || tab?.pendingRestoreUrl) {
    reloadPage(contents)
    return
  }
  prepareExplicitNavigation(contents)
  contents.reloadIgnoringCache()
}

/** A browser-chrome history move or reload, held for the page's leave-site question. */
function userNavigate(contents: WebContents, kind: PageNavigation): void {
  navigateForUser(contents, () =>
    kind === 'back'
      ? goBack(contents)
      : kind === 'forward'
        ? goForward(contents)
        : reloadPage(contents)
  )
}

/** Moves one tab's history, or selects a tab relative to it in the strip. */
function runTabShortcut(
  tab: AgentTab,
  shortcut: 'back' | 'forward' | ResourceTabSelectionShortcut
): void {
  if (shortcut === 'back' || shortcut === 'forward') {
    userNavigate(tab.view.webContents, shortcut)
    return
  }
  const targetIndex = resourceTabTargetIndex(
    shortcut,
    tabs.length,
    tabs.findIndex((entry) => entry.id === tab.id)
  )
  const target = targetIndex === null ? null : tabs[targetIndex]
  if (target) {
    switchTab(target.id)
    target.view.webContents.focus()
  }
}

/** App renderers that attach whole pages to their chat, until their next full page load. */
const pageToChatSubscribers = new WeakSet<WebContents>()
const pageToChatWatched = new WeakSet<WebContents>()

/** The app renderer in `contents` attaches whole pages; an older one never says so. */
export function notePageToChatSubscriber(contents: WebContents): void {
  pageToChatSubscribers.add(contents)
  if (pageToChatWatched.has(contents)) return
  pageToChatWatched.add(contents)
  // A reload can bring up an app version that no longer listens.
  contents.on('did-navigate', () => pageToChatSubscribers.delete(contents))
}

/**
 * Hands the page itself to its chat, as a selection when text is selected on it.
 * The selection is read from the top-level document only.
 */
export async function addPageToChat(contents: WebContents): Promise<void> {
  const selection = await withTimeout(
    contents.executeJavaScriptInIsolatedWorld(PAGE_SELECTION_WORLD_ID, [
      { code: 'String(getSelection() ?? "")' },
    ]),
    PAGE_SELECTION_READ_TIMEOUT_MS,
    'Reading the page selection timed out'
  )
    .then((value: unknown) => (typeof value === 'string' ? value : ''))
    .catch(() => '')
  if (contents.isDestroyed()) return
  if (selection.trim()) {
    addSelectionToChat(contents, selection)
    return
  }
  const target = chatTargetFor(contents)
  // Its own channel: renderers older than whole-page asks never subscribe to it, so
  // they cannot turn the page into an empty selection their chat would reject, and
  // their window is left where it was.
  if (!target || !pageToChatSubscribers.has(target.win.webContents)) return
  target.win.webContents.focus()
  target.win.webContents.send('browser-agent:add-page-to-chat', target.page)
}

/** Hands selected page text to the exact app window and chat hosting its tab. */
function addSelectionToChat(contents: WebContents, selection: string): void {
  const text = truncateAtCodePoint(
    agentSecrets.redact(selection, contents),
    MAX_CHAT_SELECTION_LENGTH,
    ''
  )
  const target = text.trim() ? chatTargetFor(contents) : null
  if (!target) return
  const payload: BrowserAddToChatPayload = { text, ...target.page }
  target.win.webContents.focus()
  target.win.webContents.send('browser-agent:add-to-chat', payload)
}

/** The visible window and page identity a chat attachment for this tab goes to. */
function chatTargetFor(
  contents: WebContents
): { win: BrowserWindow; page: BrowserPageReference } | null {
  if (getBrowserScopeId() !== getActiveBrowserScopeId()) return null
  const tab = tabs.find((entry) => entry.view.webContents === contents)
  const win = panelWindow()
  if (!tab || !win || win.isDestroyed()) return null
  // What goes to the chat reaches the model, so it carries no password entered there.
  const url = agentSecrets.redact(contents.getURL(), contents)
  const title = truncateAtCodePoint(
    agentSecrets.redact(contents.getTitle().trim(), contents),
    MAX_CHAT_PAGE_TITLE_LENGTH,
    ''
  )
  return {
    win,
    page: {
      tabId: tab.id,
      scopeId: getBrowserScopeId(),
      ...(/^https?:\/\//i.test(url) ? { url } : {}),
      ...(title ? { title } : {}),
    },
  }
}

/**
 * Opens the renderer's find bar and moves keyboard focus to it. The bar is
 * docked browser chrome rather than an overlay on the page, so the native page
 * remains visible while the search controls are open.
 */
function openRendererFind(): void {
  if (getBrowserScopeId() !== getActiveBrowserScopeId()) return
  const win = panelWindow()
  if (!win || win.isDestroyed()) return
  win.webContents.focus()
  win.webContents.send('browser-agent:open-find', getBrowserScopeId())
}

/**
 * Gives the page the user's find, ask-about-page, print or find-next key first, as Chrome does:
 * a document editor's own binding (Docs find and print, Notion's inline code on Mod+E) keeps it, and Sim acts
 * only when the page leaves it alone. The browser preload reports that from the top-level
 * document. With focus inside a web frame the preload never sees the key, so the frame (Docs
 * types into one) is left to handle it; a built-in viewer's frame, such as the PDF viewer's, has
 * no bindings of its own and gets Sim's.
 */
function awaitPageKey(tab: AgentTab, key: PageKey, run: () => void): void {
  const pending = (tab.pendingPageKeys ??= {})
  clearTimeout(pending[key]?.timer)
  const timer = setTimeout(
    bindToBrowserScope(tab.scopeId, () => {
      delete pending[key]
      const contents = tab.view.webContents
      if (contents.isDestroyed()) return
      const frame = contents.focusedFrame
      if (frame?.parent && /^https?:/.test(frame.origin)) return
      run()
    }),
    PAGE_KEY_TIMEOUT_MS
  )
  pending[key] = { timer, run }
}

/** The page's answer to the user's pending key: `handled` when one of its listeners kept it. */
export function notePageKeyFromPage(contents: WebContents, key: PageKey, handled: boolean): void {
  const scoped = scopedTabForContents(contents)
  const pending = scoped?.tab.pendingPageKeys?.[key]
  if (!scoped || !pending) return
  clearTimeout(pending.timer)
  delete scoped.tab.pendingPageKeys?.[key]
  if (!handled) withBrowserScope(scoped.scopeId, pending.run)
}

function openFindForTab(tab: AgentTab): void {
  if (tab.id === currentScope.activeTabId) openRendererFind()
}

/**
 * Drops a tab's highlights and stops treating it as the tab being searched.
 * Leaves the renderer's bar alone — emptying the find box and searching a
 * different tab both end a find while the user is still typing in the bar.
 */
function stopFindOnTab(tabId: string | null): void {
  if (tabId === null) return
  const tab = tabs.find((entry) => entry.id === tabId)
  if (tab && !isViewClosed(tab.view)) {
    tab.view.webContents.stopFindInPage('clearSelection')
  }
  if (currentScope.findingTabId === tabId) {
    currentScope.findingTabId = null
    currentScope.findingRequestId = null
    currentScope.findingQuery = ''
  }
}

/**
 * Stops the find and dismisses the renderer's bar, for when the page it was
 * run against is gone — a navigation or a tab switch. Chrome dismisses find on
 * navigation too, and a count for the previous document is worse than no bar.
 */
function dismissFind(tabId: string | null): void {
  if (tabId === null) return
  const wasFinding = currentScope.findingTabId === tabId
  stopFindOnTab(tabId)
  if (!wasFinding || getBrowserScopeId() !== getActiveBrowserScopeId()) return
  const win = panelWindow()
  if (win && !win.isDestroyed()) {
    win.webContents.send('browser-agent:close-find', getBrowserScopeId())
  }
}

/**
 * Runs Chromium's own find against the active tab. An empty query stops the
 * find rather than searching for nothing, matching what emptying Chrome's find
 * box does — the bar stays open and ready for the next query.
 */
export function findInActiveTab(request: BrowserFindRequest): void {
  const tab = activeTab()
  if (!tab) return
  if (request.query === '') {
    stopFindOnTab(tab.id)
    return
  }
  // A find started on another tab has to go before this one begins, or its
  // highlights survive on a page the user can no longer see them on.
  if (currentScope.findingTabId !== null && currentScope.findingTabId !== tab.id) {
    stopFindOnTab(currentScope.findingTabId)
  }
  currentScope.findingTabId = tab.id
  currentScope.findingQuery = request.query
  currentScope.findingRequestId = tab.view.webContents.findInPage(request.query, {
    forward: request.forward,
    // Electron's name is misleading: true begins a new finding session, while
    // false advances the session already running.
    findNext: request.newSession,
  })
}

/**
 * Stops the running find.
 *
 * `focusPage` distinguishes the user dismissing the bar — where focus is being
 * pulled out from under them and Chrome leaves it on the page — from the bar
 * merely unmounting because the browser panel went away. Only the renderer can
 * tell those apart: the panel's own teardown reports bounds after its
 * children's cleanups run, so by the time this is reached the panel still
 * looks visible either way, and focusing the page on teardown would drag the
 * user back to a browser they just navigated away from.
 */
export function stopFindInActiveTab(focusPage: boolean): void {
  stopFindOnTab(currentScope.findingTabId)
  if (!focusPage) return
  // Deliberately the ACTIVE tab, not whichever tab was being searched: there is
  // often no search running at all (the bar was opened and closed without a
  // query, or the box was emptied first, both of which clear the searched tab).
  // Keying focus off the search left those cases with focus on the input that
  // just unmounted, which lands on <body> — from there the page cannot receive
  // the next Mod+F for the shell to intercept, and the renderer's own handler
  // is scoped to the panel, so find became unopenable until something else was
  // clicked.
  const tab = activeTab()
  if (tab) tab.view.webContents.focus()
}

/**
 * Whether this document may open a popup: the user's click or key on it, or the
 * agent's own input, within Chromium's activation lifetime. Electron has no
 * popup blocker, so without this a page could open tabs in a loop on load and
 * pull focus to each one; Chrome blocks those too.
 */
function popupHasActivation(contents: WebContents): boolean {
  const tab = tabForContents(contents)
  if (!tab) return false
  const spentBefore = Math.max(tab.documentCommittedAt ?? 0, tab.popupActivationSpentAt ?? 0)
  const unspent = [tab.lastUserActivationAt, tab.lastAgentInputAt].filter(
    (at): at is number =>
      at !== undefined && at > spentBefore && withinWindow(at, USER_ACTIVATION_WINDOW_MS)
  )
  if (unspent.length === 0) return false
  // One popup per click, as Chrome consumes the activation, so a click cannot open a burst. The
  // click's own time is what is spent, so the next click counts even within the same millisecond.
  tab.popupActivationSpentAt = Math.max(...unspent)
  return true
}

/**
 * Records a scripted click or key the agent gave the page a gesture for, as
 * its dispatched input is recorded, so the popup it opens is allowed.
 */
export function noteAgentGesture(contents: WebContents): void {
  const tab = tabForContents(contents)
  if (tab) tab.lastAgentInputAt = Date.now()
}

/** The document a refused popup was last logged for, so a page opening them in a loop logs once. */
const loggedPopupBlocks = new WeakMap<WebContents, number>()

function notePopupBlocked(contents: WebContents): void {
  const committedAt = tabForContents(contents)?.documentCommittedAt ?? 0
  if (loggedPopupBlocks.get(contents) === committedAt) return
  loggedPopupBlocks.set(contents, committedAt)
  logger.info('Blocked a popup the page opened without a user gesture')
}

/** Whether a popup can become an opener-keeping tab: blank (Chromium puts it in the opener's session) or same-session http(s), within the tab limits. */
function canAdoptPopup(opener: WebContents, url: string): boolean {
  if (!hasTabCapacity()) return false
  if (isBlankPopupUrl(url)) return true
  if (!/^https?:\/\//i.test(url)) return false
  return (
    !browserAppSession ||
    isAppOrigin(url, browserAppSession.origin) === Boolean(agentAppOrigin(opener))
  )
}

/** Registers a page-opened window as a tab that remembers its opener. */
function adoptPopupTab(
  opener: WebContents,
  url: string,
  popup: PopupWindowOptions,
  {
    agentOwned,
    background,
    referrer,
  }: { agentOwned: boolean; background: boolean; referrer?: Referrer }
): WebContents {
  const openerTabId = tabForContents(opener)?.id
  const tab = openLinkTab(opener, url, { agentOwned, background }, popup)
  tab.openerTabId = openerTabId
  tab.returnToOpenerOnClose = true
  const contents = tab.view.webContents
  // A background-tab disposition defers creation, so Chromium supplies no contents to adopt.
  if (!popup.webContents && !isBlankPopupUrl(url)) {
    void contents.loadURL(url, { httpReferrer: referrer }).catch(() => {})
  }
  return contents
}

/**
 * Creates the tab a link in `opener` opens. The user's Cmd/middle-click keeps
 * their page in front, as in Chrome; a foreground tab the user opened takes focus.
 */
function openLinkTab(
  opener: WebContents,
  url: string,
  disposition: { agentOwned: boolean; background: boolean },
  popupOptions?: PopupWindowOptions
): AgentTab {
  const tab = addLinkTab(url, disposition, popupOptions && { opener, options: popupOptions })
  agentSecrets.carryInAddress(opener, tab.view.webContents, url)
  return tab
}

function addLinkTab(
  url: string,
  { agentOwned, background }: { agentOwned: boolean; background: boolean },
  popup?: AdoptedPopup
): AgentTab {
  if (agentOwned) return addAutomationTab(url, popup)
  if (background) {
    restoreBrowserSession()
    return addTabInternal({ activate: false, url, popup })
  }
  const tab = addTab(url, popup)
  focusPageForUser(tab.view.webContents)
  return tab
}

/**
 * Opens a link from `opener`'s page in another tab of this browser. Shared by the
 * window.open interception and the page's right-click menu — both have to stay
 * inside the browser resource rather than spawn a native window, and both are
 * reached from an untrusted page, so the scheme is checked here once.
 */
function openTabWithUrl(
  opener: WebContents,
  url: string,
  {
    agentOwned,
    background = false,
    referrer,
  }: { agentOwned: boolean; background?: boolean; referrer?: Referrer }
): AgentTab | undefined {
  if (!parseHttpUrl(url)) return undefined
  try {
    const tab = openLinkTab(opener, url, { agentOwned, background })
    void tab.view.webContents.loadURL(url, { httpReferrer: referrer }).catch(() => {})
    return tab
  } catch (error) {
    logger.warn('Could not open a link in a new browser tab', {
      error: getErrorMessage(error),
    })
  }
}

/**
 * The options Electron hands `createWindow`. Its typings omit the Chromium-created `webContents`
 * the documented adoption pattern forwards (absent only for a deferred background-tab popup).
 */
type PopupWindowOptions = BrowserWindowConstructorOptions & WebContentsViewConstructorOptions

/** A page-opened window becoming a tab, with the page that opened it. */
interface AdoptedPopup {
  opener: WebContents
  options: PopupWindowOptions
}

/**
 * Creates a tab's view. `popup` adopts a page-opened window's WebContents, which Chromium created
 * with the opener's (identical) web preferences, so the opener relationship and its session stay
 * intact; a deferred popup without one gets a fresh view in the opener's session. Callers only
 * adopt popups that are blank or whose URL belongs to the opener's session.
 */
function createTabView(url?: string, popup?: AdoptedPopup): WebContentsView {
  let appSession: BrowserAppSession | undefined
  if (popup) {
    // A popup follows its opener's session (Chromium creates it there); a blank URL names no origin.
    const popupSession = popup.options.webContents?.session ?? popup.opener.session
    if (browserAppSession && popupSession === browserAppSession.session) {
      appSession = browserAppSession
    }
  } else if (url && browserAppSession && isAppOrigin(url, browserAppSession.origin)) {
    appSession = browserAppSession
  }
  const scopeId = getBrowserScopeId()
  const view = popup?.options.webContents
    ? new WebContentsView(popup.options)
    : createFreshTabView(appSession)
  try {
    /** Detached tabs must lay out before a foreground panel owns their native view. */
    const [width, height] = getMainWindow()?.getContentSize() ?? [1280, 720]
    view.setBounds({ x: 0, y: 0, width: Math.max(1, width), height: Math.max(1, height) })
    return initializeTabView(view, scopeId, appSession?.origin)
  } catch (error) {
    if (!isViewClosed(view)) view.webContents.close()
    throw error
  }
}

/**
 * Preferences every tab needs, popups Chromium creates included.
 * `focusOnNavigation`: Electron focuses a page on every main-frame commit, even
 * a hidden agent tab, which steals the caret from chat; focus follows explicit
 * user actions instead (see focusPageForUser).
 * `disableHtmlFullscreenWindowResize`: a page's fullscreen fills the browser
 * panel, never the Sim window.
 * `safeDialogs`: the user's alerts are native sheets on the Sim window, so a
 * page that alerts in a loop would hold it; from the second one the sheet
 * offers to stop the page's dialogs, as Chrome does.
 * `FileSystemAccessLocal`: Electron grants a picked file only through the
 * permission check, which tabs deny, so `showOpenFilePicker` failed after the
 * user chose a file. Without it sites fall back to `<input type=file>`.
 */
const AGENT_TAB_WEB_PREFERENCES = {
  focusOnNavigation: false,
  disableHtmlFullscreenWindowResize: true,
  safeDialogs: true,
  safeDialogsMessage: 'Prevent this page from creating additional dialogs',
  disableBlinkFeatures: 'FileSystemAccessLocal',
} as const

function createFreshTabView(appSession: BrowserAppSession | undefined): WebContentsView {
  return new WebContentsView({
    webPreferences: {
      ...(appSession ? { session: appSession.session } : { partition: AGENT_PARTITION }),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      // Electron's plugin switch only admits its internal plugins; the built-in
      // PDF viewer is one, and without it a PDF renders as an empty frame.
      plugins: true,
      // A minimal, isolated preload that reports login-form presence and
      // performs user-authorized credential fills. It exposes nothing to the
      // page, and runs in the top-level frame only.
      preload: join(__dirname, 'browser-preload.cjs'),
      // Throttled by default: a hidden tab should idle. The one exception is
      // the active tab while a tool waits on it, applied explicitly by
      // applyAutomationTabPolicy — never blanket across every tab.
      backgroundThrottling: true,
      ...AGENT_TAB_WEB_PREFERENCES,
      // Off elsewhere: Chromium would download Hunspell dictionaries.
      spellcheck: process.platform === 'darwin',
      // The default every origin this tab visits starts at; a per-origin zoom
      // the user sets from the page menu still wins and still persists.
      zoomFactor: getBrowserDefaultZoomFactor(),
    },
  })
}

function initializeTabView(
  view: WebContentsView,
  scopeId: string,
  appOrigin?: string
): WebContentsView {
  view.setBackgroundColor(PAGE_CANVAS_COLOR)
  const contents = view.webContents
  registerAgentWebContents(contents, appOrigin, browserPermissions)
  if (appOrigin) {
    configureBrowserDownloads(contents.session)
    configureBrowserPasskeys(contents.session)
  } else configureAgentPartition(contents.session)
  // A sign-in comes back to Sim through a redirect or an authorization response; a link does not.
  let redirectedTo: string | undefined
  contents.on('did-start-navigation', ({ isMainFrame, isSameDocument }) => {
    if (isMainFrame && !isSameDocument) redirectedTo = undefined
  })
  contents.on('did-redirect-navigation', ({ isMainFrame, url }) => {
    if (isMainFrame) redirectedTo = url
  })
  const routeNavigation = (url: string, method: string): boolean => {
    if (!/^https?:\/\//i.test(url) || !browserAppSession) return false
    const wantsAppSession = isAppOrigin(url, browserAppSession.origin)
    if (wantsAppSession === Boolean(appOrigin)) {
      routedNavigations.delete(contents)
      return false
    }
    /** Never turn a form POST or a method-preserving redirect into a GET in another session. */
    if (method !== 'GET') return true
    try {
      return withBrowserScope(scopeId, () =>
        routeToOtherSession(contents, url, url === redirectedTo || isAuthorizationResponse(url))
      )
    } catch (error) {
      logger.warn('Could not route browser navigation to its session', {
        error: getErrorMessage(error),
      })
      return true
    }
  }
  registerAgentNavigation(contents, routeNavigation)
  attachAgentContextMenu(contents, {
    addToChat: (text) =>
      withBrowserScope(scopeId, () => {
        addSelectionToChat(contents, text)
      }),
    openTab: (url, referrer) =>
      withBrowserScope(scopeId, () =>
        openTabWithUrl(contents, url, { agentOwned: false, background: true, referrer })
      ),
    searchWeb: (query) =>
      withBrowserScope(scopeId, () =>
        openTabWithUrl(contents, googleSearchUrl(query), { agentOwned: false })
      ),
    defaultZoomFactor: getBrowserDefaultZoomFactor,
    history: () =>
      withBrowserScope(scopeId, () => ({
        canGoBack: contents.navigationHistory.canGoBack(),
        canGoForward: contents.navigationHistory.canGoForward(),
      })),
    navigate: (kind) => withBrowserScope(scopeId, () => userNavigate(contents, kind)),
  })
  // Electron turns pinch-to-zoom off; Chrome allows magnifying up to 3x and never below the layout.
  void contents.setVisualZoomLevelLimits(1, 3).catch(() => {})
  // Pasting from the page menu edits the page without a keystroke.
  contents.on(
    'context-menu',
    bindToBrowserScope(scopeId, (_event, params) => {
      const tab = tabs.find((entry) => entry.view === view)
      if (tab && params.isEditable) tab.lastUserInputAt = Date.now()
    })
  )
  // Chromium leaves Control-wheel zoom to the embedder; step the page menu's ladder.
  contents.on(
    'zoom-changed',
    bindToBrowserScope(scopeId, (_event, direction) => {
      contents.setZoomFactor(
        steppedZoomFactor(contents.getZoomFactor(), direction === 'in' ? 1 : -1)
      )
    })
  )

  contents.on(
    'focus',
    bindToBrowserScope(scopeId, () => {
      if (currentScope.focusedBrowserClearTimer !== null) {
        clearTimeout(currentScope.focusedBrowserClearTimer)
        currentScope.focusedBrowserClearTimer = null
      }
      const tab = tabs.find((entry) => entry.view.webContents === contents)
      // A tab the user cannot see never keeps keyboard focus. Chromium focuses
      // a page opened without an opener (a target=_blank link) while creating
      // it, before the tab is even listed. Hand focus back to the visible page
      // the user was in, or else to Sim, once that focus call has returned, or
      // Chromium finishes it over the top.
      if (!tab || tab.id !== currentScope.activeTabId) {
        const active = activeTab()
        const returnTo =
          active &&
          !currentScope.browserChromeFocused &&
          currentScope.focusedBrowserTabId === active.id
            ? active
            : null
        setImmediate(
          bindToBrowserScope(scopeId, () => {
            const current = tabs.find((entry) => entry.view.webContents === contents)
            const win = panelWindow()
            if (current?.id === currentScope.activeTabId || !win || win.isDestroyed()) return
            if (contents.isDestroyed() || !contents.isFocused()) return
            if (returnTo?.id === currentScope.activeTabId && !isViewClosed(returnTo.view)) {
              returnTo.view.webContents.focus()
            } else {
              win.webContents.focus()
            }
          })
        )
        return
      }
      currentScope.focusedBrowserTabId = tab.id
    })
  )
  contents.on(
    'before-mouse-event',
    bindToBrowserScope(scopeId, (_event, mouse) => {
      if (!['mouseDown', 'contextMenu', 'mouseWheel'].includes(mouse.type)) return
      const tab = tabs.find((entry) => entry.view.webContents === contents)
      if (isDispatchingAgentInput(contents)) {
        if (tab && mouse.type === 'mouseDown') tab.lastAgentInputAt = Date.now()
        return
      }
      if (tab && tab.id === currentScope.automationTabId) noteUserIntervention(tab.id)
      if (tab && mouse.type === 'mouseDown') tab.lastUserInputAt = Date.now()
      if (tab?.id === currentScope.activeTabId) {
        currentScope.visibleTabUserSelected = true
        if (mouse.type === 'mouseDown') {
          tab.lastRealUserGestureAt = Date.now()
          tab.lastUserActivationAt = tab.lastRealUserGestureAt
        }
      }
    })
  )
  contents.on(
    'blur',
    bindToBrowserScope(scopeId, () => {
      const tab = tabs.find((entry) => entry.view.webContents === contents)
      if (!tab || currentScope.focusedBrowserTabId !== tab.id) return
      if (currentScope.focusedBrowserClearTimer !== null) {
        clearTimeout(currentScope.focusedBrowserClearTimer)
      }
      // Electron can emit blur while resolving an application-menu accelerator.
      // Defer the clear for one event-loop turn so the synchronous menu callback
      // can still identify which native tab owned the keystroke.
      currentScope.focusedBrowserClearTimer = setTimeout(
        bindToBrowserScope(scopeId, () => {
          currentScope.focusedBrowserClearTimer = null
          if (currentScope.focusedBrowserTabId === tab.id && !contents.isFocused()) {
            currentScope.focusedBrowserTabId = null
          }
        }),
        0
      )
    })
  )

  // Popups become internal tabs, never native windows; adopting Chromium's own
  // WebContents keeps window.opener for sign-in popups that post back to it.
  contents.setWindowOpenHandler((details) =>
    withBrowserScope(scopeId, () => {
      const agentOwned = agentOwnsPopupFrom(contents)
      if (!popupHasActivation(contents)) {
        notePopupBlocked(contents)
        return { action: 'deny' }
      }
      const background = details.disposition === 'background-tab'
      // Its request would be refused too; denied here, the address never reaches the tab strip.
      if (agentSecrets.watches(contents) && agentSecrets.contains(details.url))
        return { action: 'deny' }
      const adopt = canAdoptPopup(contents, details.url)
      // Only Chromium can carry a form POST with its initiator; never reissue one as a GET.
      if (details.postBody && (!adopt || background)) {
        logger.warn('Refused a form POST into a new browser tab')
        return { action: 'deny' }
      }
      if (!adopt) {
        const tab = openTabWithUrl(contents, details.url, {
          agentOwned,
          background,
          referrer: details.referrer,
        })
        // A Sim page's popup window onto another site is a sign-in window, as an adopted one is.
        const opener = tabForContents(contents)
        if (tab && opener && appOrigin && details.disposition === 'new-window') {
          tab.openerTabId = opener.id
          tab.returnToOpenerOnClose = true
          tab.routeHop = true
        }
        return { action: 'deny' }
      }
      return {
        action: 'allow',
        outlivesOpener: true,
        // Chromium creates a popup's contents from these, not from createFreshTabView.
        overrideBrowserWindowOptions: { webPreferences: AGENT_TAB_WEB_PREFERENCES },
        createWindow: (options) =>
          withBrowserScope(scopeId, () =>
            adoptPopupTab(contents, details.url, options, {
              agentOwned,
              background,
              referrer: details.referrer,
            })
          ),
      }
    })
  )

  // A page can call window.resizeTo/window.moveTo, and Electron otherwise
  // applies that request to the BrowserWindow which owns this view. Controlled
  // pages must never be able to move or resize the Sim desktop window.
  contents.on('content-bounds-updated', (event) => {
    event.preventDefault()
  })

  // A beforeunload is decided twice, by whichever answer lands first: here
  // (preventDefault lets the unload proceed) and by the CDP dialog. Both ask
  // claimUserLeave, so agent work and page-initiated navigations proceed, and a
  // navigation the user started from browser chrome is cancelled and replayed
  // only once the user chooses to leave.
  contents.on(
    'will-prevent-unload',
    bindToBrowserScope(scopeId, (event) => {
      if (!claimUserLeave(contents)) event.preventDefault()
    })
  )
  contents.on(
    'render-process-gone',
    bindToBrowserScope(scopeId, (_event, details) => {
      const tab = tabs.find((entry) => entry.view === view)
      if (!tab) return
      tab.nativePageDialogOpen = false
      invalidatePageDialog(tab)
      cancelPagePrompts(contents)
      if (tab.recoveringUnresponsive) {
        tab.recoveringUnresponsive = false
        contents.reload()
        return
      }
      dismissFind(tab.id)
      revokeTabMediaPermissions(tab, false)
      tab.pageIssue = {
        kind: 'crashed',
        reason: details.reason,
        url: tab.pendingRestoreUrl || contents.getURL(),
      }
      logger.warn('Browser tab renderer exited', { reason: details.reason })
      publishPageIssue(tab, true)
    })
  )
  contents.on(
    'unresponsive',
    bindToBrowserScope(scopeId, () => {
      const tab = tabs.find((entry) => entry.view === view)
      if (!tab || tab.pageIssue?.kind === 'crashed') return
      dismissFind(tab.id)
      revokeTabMediaPermissions(tab, false)
      tab.pageIssue = {
        kind: 'unresponsive',
        url: tab.pendingRestoreUrl || contents.getURL(),
      }
      publishPageIssue(tab, true)
    })
  )
  contents.on(
    'responsive',
    bindToBrowserScope(scopeId, () => {
      const tab = tabs.find((entry) => entry.view === view)
      if (!tab || tab.pageIssue?.kind !== 'unresponsive') return
      tab.pageIssue = undefined
      publishPageIssue(tab)
    })
  )
  contents.on(
    'before-input-event',
    bindToBrowserScope(scopeId, (event, input) => {
      const tab = tabs.find((entry) => entry.view === view)
      const agentInput = isDispatchingAgentInput(contents)
      if (agentInput && input.type === 'keyDown' && tab) tab.lastAgentInputAt = Date.now()
      if (
        !agentInput &&
        input.type === 'keyDown' &&
        tab &&
        tab.id === currentScope.automationTabId
      ) {
        noteUserIntervention(tab.id)
      }
      if (!agentInput && tab?.id === currentScope.activeTabId) {
        currentScope.visibleTabUserSelected = true
        if (input.type === 'keyDown' && !input.isAutoRepeat) {
          tab.lastRealUserGestureAt = Date.now()
          tab.lastUserActivationAt = tab.lastRealUserGestureAt
        }
      }
      const shortcut = browserShortcutForInput(input)
      if (!shortcut) {
        // A key the page receives (paste included), not a shortcut, may be editing what it holds.
        if (input.type === 'keyDown' && tab) tab.lastUserInputAt = Date.now()
        return
      }
      if (isUserOnlyShortcut(shortcut)) {
        if (agentInput || !tab) return
        if (shortcut === 'stop') {
          if (contents.isLoadingMainFrame()) contents.stop()
          return
        }
        if (shortcut === 'ask-about-page') {
          awaitPageKey(tab, 'e', () => void addPageToChat(contents))
          return
        }
        if (shortcut === 'print') {
          awaitPageKey(tab, 'p', () => contents.print({ printBackground: true }))
          return
        }
        if (shortcut === 'find-next' || shortcut === 'find-previous') {
          // Only a find running on this page claims the key; otherwise it is the page's.
          if (tab.id !== currentScope.findingTabId) return
          const step = () => {
            // The user may have moved the find to another tab while the page had the key.
            if (tab.id !== currentScope.findingTabId || tab.id !== currentScope.activeTabId) return
            findInActiveTab({
              query: currentScope.findingQuery,
              forward: shortcut === 'find-next',
              newSession: false,
            })
          }
          // F3 is no page key; Mod+G is, as an editor's go-to-line or its own find next.
          if (input.key === 'F3') {
            event.preventDefault()
            step()
          } else {
            awaitPageKey(tab, 'g', step)
          }
          return
        }
        event.preventDefault()
        runTabShortcut(tab, shortcut)
        return
      }
      // The agent's keys never pull the user's focus into Sim's address bar.
      if (shortcut === 'focus-omnibox' && agentInput) return
      if (shortcut === 'find' && !agentInput && tab) {
        awaitPageKey(tab, 'f', () => openFindForTab(tab))
        return
      }

      event.preventDefault()
      if (shortcut === 'focus-omnibox') {
        focusRendererOmnibox('select')
        return
      }
      if (shortcut === 'find') {
        openRendererFind()
        return
      }
      if (shortcut === 'new-tab') {
        addTab()
        focusRendererOmnibox('clear')
        return
      }
      if (shortcut === 'reload') {
        userNavigate(contents, 'reload')
        return
      }
      if (shortcut === 'hard-reload') {
        navigateForUser(contents, () => hardReloadPage(contents))
        return
      }

      if (tab) closeTabFromUser(tab.id)
    })
  )
  contents.on(
    'found-in-page',
    bindToBrowserScope(scopeId, (_event, result) => {
      const tab = tabs.find((entry) => entry.view === view)
      // Counts from a tab the user has already left would relabel the bar for
      // whatever page is on screen now.
      if (
        !tab ||
        tab.id !== currentScope.findingTabId ||
        result.requestId !== currentScope.findingRequestId ||
        getBrowserScopeId() !== getActiveBrowserScopeId()
      ) {
        return
      }
      const win = panelWindow()
      if (!win || win.isDestroyed()) return
      const payload: BrowserFindResult = {
        activeMatchOrdinal: result.activeMatchOrdinal,
        matches: result.matches,
        final: result.finalUpdate,
      }
      win.webContents.send('browser-agent:find-result', payload, getBrowserScopeId())
    })
  )
  // A document load replaces what the find was pointing at. Same-document
  // route changes do not, and Chromium keeps the highlights across them, so
  // only real navigations dismiss the bar.
  contents.on(
    'did-start-navigation',
    bindToBrowserScope(scopeId, (details) => {
      if (!details.isMainFrame || details.isSameDocument) return
      const tab = tabs.find((entry) => entry.view === view)
      if (!tab) return
      dismissFind(tab.id)
      // Keys belonged to the page being left; they cannot act on the next one.
      for (const pending of Object.values(tab.pendingPageKeys ?? {})) clearTimeout(pending.timer)
      tab.pendingPageKeys = undefined
    })
  )
  // A tab persists its latest top-level location, including user-driven
  // navigations that do not pass through the driver.
  contents.on(
    'did-navigate',
    bindToBrowserScope(scopeId, () => {
      const tab = tabs.find((entry) => entry.view.webContents === contents)
      if (tab) {
        clearPendingRestore(tab)
        tab.documentCommittedAt = Date.now()
      }
      noteMainFrameNavigation(contents, null)
      persistBrowserSession()
    })
  )
  contents.on('did-redirect-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument)
      noteMainFrameNavigation(contents, details.url)
  })
  // An aborted navigation (ERR_ABORTED) reports no failure the driver records; once nothing is
  // loading, no top-level request is pending, so a later frame cannot pass for it.
  contents.on('did-stop-loading', () => noteMainFrameNavigation(contents, null))

  contents.on(
    'did-start-navigation',
    bindToBrowserScope(scopeId, (details) => {
      if (!details.isMainFrame) return
      if (!details.isSameDocument) {
        cancelPagePrompts(contents)
        noteMainFrameNavigation(contents, details.url)
      }
      const tab = tabForContents(contents)
      if (!tab) return
      invalidatePageDialog(tab)
    })
  )
  contents.on(
    'did-navigate-in-page',
    bindToBrowserScope(scopeId, (_event, _url, isMainFrame) => {
      if (isMainFrame) persistBrowserSession()
    })
  )
  // Both document loads and same-document route changes invalidate anything
  // bound to the previous page: a single-page app can replace a login form
  // with another site's UI without ever loading a new document. Media is the
  // exception: a call page routes between screens without leaving the call, so
  // a same-document route change keeps the grant and the click that asked for it.
  contents.on(
    'did-start-navigation',
    bindToBrowserScope(scopeId, (details) => {
      if (!details.isMainFrame) return
      const tab = tabs.find((entry) => entry.view === view)
      if (tab) {
        if (!details.isSameDocument) revokeTabMediaPermissions(tab)
        else if (settleMediaPermission(tab, false)) publishPageIssue(tab)
      }
      events?.onTabNavigated(contents, false)
    })
  )
  contents.on(
    'did-navigate',
    bindToBrowserScope(scopeId, () => events?.onTabNavigated(contents, false))
  )
  contents.on(
    'did-navigate-in-page',
    bindToBrowserScope(scopeId, (_event, _url, isMainFrame) => {
      if (isMainFrame) events?.onTabNavigated(contents, true)
    })
  )
  contents.on(
    'destroyed',
    bindToBrowserScope(scopeId, () => {
      // closeTab unlists a tab before closing it, so a listed tab here closed itself
      // (window.close() at the end of a sign-in popup). Electron has already dropped
      // the view's contents, so remove it without touching them.
      const tab = tabs.find((entry) => entry.view === view)
      if (tab) removeTab(tab, null)
      cancelPagePrompts(contents)
      events?.onTabClosed(contents)
    })
  )

  events?.onTabCreated(contents)
  return view
}

/** True while any tab exists. */
export function hasSession(): boolean {
  return tabs.some((tab) => !isViewClosed(tab.view))
}

/**
 * Keeps the ACTIVE tab responsive during an agent action, then returns it to
 * normal background throttling.
 *
 * Only the active tab, deliberately. The agent drives one tab at a time — the
 * active one — possibly while the panel is hidden and even that view is
 * detached, so it is the only tab that must not be throttled mid-tool. Waking
 * every tab, as this once did, meant an agent run kept all N-1 background
 * renderers at full speed for the length of the run, which is the browser
 * side of the multi-tab lag. Nothing depends on a background tab staying
 * awake: switching to one activates it (and re-applies this) before any tool
 * touches it, and network loading is not throttled anyway.
 */
export function setAutomationActive(active: boolean): void {
  if (currentScope.automationActive === active) return
  currentScope.automationActive = active
  applyAutomationTabPolicy()
  events?.onTabsChanged()
}

export function setAutomationNeedsAttention(needsAttention: boolean): void {
  if (currentScope.automationNeedsAttention === needsAttention) return
  currentScope.automationNeedsAttention = needsAttention
  events?.onTabsChanged()
}

/**
 * Unthrottles the automation tab while automation is active, throttles every other tab, and
 * keeps the automation tab composited while no panel shows it. Call after anything that changes
 * which tab the agent drives, so neither follows a stale tab.
 */
function applyAutomationTabPolicy(): void {
  const driven = currentScope.automationActive ? automationTab() : null
  const now = Date.now()
  const previouslyDriven = tabs.find((tab) => tab.id === currentScope.agentDrivenTabId)
  if (previouslyDriven) previouslyDriven.lastAgentActionAt = now
  if (driven) driven.lastAgentActionAt = now
  currentScope.agentDrivenTabId = driven?.id ?? null
  for (const tab of tabs) {
    if (isViewClosed(tab.view)) continue
    const exempt = currentScope.automationActive && tab.id === currentScope.automationTabId
    tab.view.webContents.setBackgroundThrottling(!exempt)
  }
  setAgentView(getBrowserScopeId(), automationTab()?.view ?? null)
}

/** A closed target must not transfer its activity marker to a replacement tab. */
function clearAutomationIndicatorsForTab(tabId: string): void {
  if (currentScope.automationTabId !== tabId) return
  currentScope.automationActive = false
  currentScope.automationNeedsAttention = false
}

/** Applies Sim's raw appearance preference to every current and future tab's `prefers-color-scheme`. */
function setBrowserTheme(theme: BrowserTheme): void {
  if (browserTheme === theme) return
  browserTheme = theme
  for (const scopeId of browserScopeStates.keys()) {
    withBrowserScope(scopeId, () => {
      for (const tab of tabs) {
        if (!isViewClosed(tab.view)) {
          events?.onTabThemeChanged(tab.view.webContents, theme)
        }
      }
    })
  }
}

/** Records Sim's theme and applies it only while the browser is set to follow Sim. */
export function setBrowserAppTheme(theme: BrowserTheme): void {
  browserAppTheme = theme
  if (browserAppearanceTheme === 'app') setBrowserTheme(theme)
}

/** Resolves the persisted browser choice against the latest theme reported by Sim. */
export function setBrowserAppearanceTheme(theme: DesktopAppearanceTheme): void {
  browserAppearanceTheme = theme
  setBrowserTheme(theme === 'app' ? browserAppTheme : theme)
}

/** Converts the user-facing percentage into Chromium's panel-relative factor. */
export function getBrowserDefaultZoomFactor(): number {
  return BASE_ZOOM_FACTOR * (browserDefaultZoom / 100)
}

/**
 * Retains the default zoom for future tabs and moves current tabs still at the old default; a
 * zoom the user set on a page stays, as in Chrome.
 */
export function setBrowserDefaultZoom(zoom: DesktopZoomPercent): void {
  const previousFactor = getBrowserDefaultZoomFactor()
  browserDefaultZoom = zoom
  const factor = getBrowserDefaultZoomFactor()
  for (const scopeId of browserScopeStates.keys()) {
    withBrowserScope(scopeId, () => {
      for (const tab of tabs) {
        const contents = tab.view.webContents
        if (contents.isDestroyed()) continue
        if (Math.abs(contents.getZoomFactor() - previousFactor) < 0.001) {
          contents.setZoomFactor(factor)
        }
      }
    })
  }
}

export function getBrowserTheme(): BrowserTheme {
  return browserTheme
}

/** The active tab, creating the first tab when none exist. */
export function ensureTab(): AgentTab {
  restoreBrowserSession()
  let active = activeTab()
  if (!active) {
    active = addTabInternal()
  }
  return active
}

/** The active tab without creating one. */
export function requireTab(): AgentTab {
  restoreBrowserSession()
  const active = activeTab()
  if (!active) {
    throw new SessionError('No page is open yet — call browser_navigate or browser_open_tab first.')
  }
  return active
}

interface AddTabOptions {
  activate?: boolean
  notify?: boolean
  url?: string
  popup?: AdoptedPopup
}

function addTabInternal({
  activate = true,
  notify = true,
  url,
  popup,
}: AddTabOptions = {}): AgentTab {
  assertTabCapacity()
  const previousActiveTab = activeTab()
  const transferBrowserFocus =
    activate &&
    (currentScope.focusedBrowserTabId !== null ||
      tabs.some((tab) => tab.view.webContents.isFocused()))
  const tab: AgentTab = {
    id: String(currentScope.nextTabId++),
    scopeId: getBrowserScopeId(),
    view: createTabView(url, popup),
    lastShownAt: Date.now(),
  }
  tabs.push(tab)
  if (currentScope.automationTabId === null) currentScope.automationTabId = tab.id
  if (activate || currentScope.activeTabId === null) {
    if (previousActiveTab && previousActiveTab.id !== tab.id) {
      endTabMediaPrompt(previousActiveTab, false)
    }
    currentScope.activeTabId = tab.id
    applyAutomationTabPolicy()
    if (!currentScope.restoring) layout()
    if (transferBrowserFocus) currentScope.focusedBrowserTabId = tab.id
    if (notify && !currentScope.restoring) events?.onActiveTabChanged(tab.view.webContents)
  }
  if (notify && !currentScope.restoring) {
    persistBrowserSession()
    events?.onTabsChanged()
  }
  return tab
}

function closeTabAfterFailedRestore(tab: AgentTab): void {
  try {
    revokeTabMediaPermissions(tab, false)
  } catch (error) {
    logger.warn('Could not revoke media permissions after browser restore failed', {
      error: getErrorMessage(error),
    })
  }
  try {
    detachIfAttached(tab.view)
  } catch (error) {
    logger.warn('Could not detach browser tab after browser restore failed', {
      error: getErrorMessage(error),
    })
  }
  try {
    if (!isViewClosed(tab.view)) tab.view.webContents.close()
  } catch (error) {
    logger.warn('Could not close browser tab after browser restore failed', {
      error: getErrorMessage(error),
    })
  }
}

function isPendingTabRestoreLive(pending: PendingTabRestore): boolean {
  if (pending.generation !== tabRestoreGeneration) return false
  const state = browserScopeStates.get(resolveBrowserScopeId(pending.tab.scopeId))
  return Boolean(
    state?.tabs.includes(pending.tab) &&
    !isViewClosed(pending.tab.view) &&
    pending.tab.pendingRestoreUrl === pending.url
  )
}

/** The tab now shows a page of its own; nothing saved or unloaded is waiting to load into it. */
function clearPendingRestore(tab: AgentTab): void {
  tab.pendingRestoreUrl = undefined
  tab.restoreHistory = undefined
  tab.restoreTitle = undefined
}

function loadPendingTabRestore(pending: PendingTabRestore): Promise<boolean> {
  if (!isPendingTabRestoreLive(pending)) return Promise.resolve(false)
  const { tab } = pending
  const contents = tab.view.webContents
  const history = tab.restoreHistory
  return new Promise((resolve) => {
    let settled = false
    const finish = (loaded: boolean) => {
      if (settled) return
      settled = true
      clearTimeout(timeout)
      pending.cancelLoad = undefined
      if (isPendingTabRestoreLive(pending)) {
        // A failed history restore may have left an error entry; the retry loads the URL afresh.
        if (loaded) clearPendingRestore(tab)
        else tab.restoreHistory = undefined
      }
      resolve(loaded)
    }
    const stopLoad = (timedOut: boolean) => {
      try {
        if (!contents.isDestroyed()) contents.stop()
      } catch (error) {
        logger.warn('Could not stop a deferred browser tab restore', {
          error: getErrorMessage(error),
        })
      } finally {
        if (timedOut && isPendingTabRestoreLive(pending)) {
          withBrowserScope(tab.scopeId, () => {
            recordPageLoadFailure(contents, {
              kind: 'load-error',
              code: -7,
              description: 'ERR_TIMED_OUT',
              url: pending.url,
            })
          })
        }
        finish(false)
      }
    }
    pending.cancelLoad = () => stopLoad(false)
    const timeout = setTimeout(() => stopLoad(true), TAB_RESTORE_TIMEOUT_MS)
    try {
      // An unloaded tab gets its whole history back, as Chrome restores a discarded tab.
      const load = history ? restoreTabHistory(contents, history) : contents.loadURL(pending.url)
      void Promise.resolve(load).then(
        () => finish(true),
        () => finish(false)
      )
    } catch {
      finish(false)
    }
  })
}

/**
 * Loads a tab's saved history back. Electron's `navigationHistory.restore` swaps the tab's
 * user-agent override for one without client-hint metadata (electron/electron#55246), which
 * empties `navigator.userAgentData` in the restored page while its requests still carry the
 * hints. Setting the same user agent again as the restored page's navigation starts puts the
 * metadata back; Chromium takes a user-agent change made there without reloading the page.
 */
async function restoreTabHistory(
  contents: WebContents,
  history: NonNullable<AgentTab['restoreHistory']>
): Promise<void> {
  const userAgent = contents.getUserAgent()
  const reapply = ({
    isMainFrame,
    isSameDocument,
  }: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
    if (!isMainFrame || isSameDocument) return
    contents.removeListener('did-start-navigation', reapply)
    contents.setUserAgent(userAgent)
  }
  contents.on('did-start-navigation', reapply)
  try {
    await contents.navigationHistory.restore(history)
  } finally {
    contents.removeListener('did-start-navigation', reapply)
  }
}

function createPendingTabRestore(tab: AgentTab, url: string): PendingTabRestore {
  let resolveReady = (_loaded: boolean) => {}
  const ready = new Promise<boolean>((resolve) => {
    resolveReady = resolve
  })
  const pending: PendingTabRestore = {
    generation: tabRestoreGeneration,
    tab,
    url,
    ready,
    resolveReady,
    started: false,
    settled: false,
  }
  tab.pendingRestore = pending
  return pending
}

function settlePendingTabRestore(pending: PendingTabRestore, loaded = false): void {
  if (pending.settled) return
  pending.settled = true
  if (pending.tab.pendingRestore === pending) pending.tab.pendingRestore = undefined
  pending.resolveReady(loaded)
}

function startTabRestore(pending: PendingTabRestore): void {
  pending.started = true
  activeTabRestores.add(pending)
  void loadPendingTabRestore(pending)
    .then((loaded) => settlePendingTabRestore(pending, loaded))
    .finally(() => {
      if (pending.generation !== tabRestoreGeneration) return
      activeTabRestores.delete(pending)
      drainTabRestores()
    })
}

/**
 * Bounds concurrent restores process-wide, so flicking through many saved
 * tabs cannot start them all at once. A hung load frees its slot at its
 * timeout.
 */
function drainTabRestores(): void {
  while (activeTabRestores.size < MAX_TAB_RESTORE_CONCURRENCY) {
    const pending = queuedTabRestores.shift()
    if (!pending) return
    if (!isPendingTabRestoreLive(pending)) {
      settlePendingTabRestore(pending)
      continue
    }
    startTabRestore(pending)
  }
}

/**
 * A tab just became the shown page or the agent's target: load it if it is
 * saved or unloaded, and, as in Chrome, reload a page whose renderer died
 * while it was out of sight.
 */
function noteTabSelected(tab: AgentTab): void {
  promotePendingTabRestore(tab)
  if (tab.pageIssue?.kind === 'crashed') reloadPage(tab.view.webContents)
}

/**
 * Loads a saved or unloaded tab because it is on screen or the agent targets
 * it. The latest request goes first: it is the page someone is waiting on.
 */
function promotePendingTabRestore(tab: AgentTab): PendingTabRestore | undefined {
  const url = tab.pendingRestoreUrl
  if (!url || url === 'about:blank') return undefined
  const pending = tab.pendingRestore ?? createPendingTabRestore(tab, url)
  if (pending.started) return pending
  const queueIndex = queuedTabRestores.indexOf(pending)
  if (queueIndex >= 0) queuedTabRestores.splice(queueIndex, 1)
  queuedTabRestores.unshift(pending)
  drainTabRestores()
  return pending
}

function discardPendingTabRestore(tab: AgentTab): void {
  for (let index = queuedTabRestores.length - 1; index >= 0; index -= 1) {
    if (queuedTabRestores[index]?.tab === tab) queuedTabRestores.splice(index, 1)
  }
  const pending = tab.pendingRestore
  if (!pending) return
  pending.cancelLoad?.()
  settlePendingTabRestore(pending)
}

/**
 * Whether a tab may give its renderer back. Never the agent's target, the
 * page on screen, a page playing sound or holding a camera or microphone, a
 * page waiting on the user (a dialog or prompt), a page someone typed into or
 * clicked since it loaded, a popup or the page that opened it (they talk through
 * `window.opener`), or any page of a chat with a download in progress.
 */
function canUnloadTab(tab: AgentTab, now: number): boolean {
  const scopeId = resolveBrowserScopeId(tab.scopeId)
  const state = browserScopeStates.get(scopeId)
  if (!state?.tabs.includes(tab) || state.restoring) return false
  if (tab.id === state.automationTabId) return false
  if (tab.id === state.activeTabId && scopeId === getActiveBrowserScopeId()) return false
  if (now - Math.max(tab.lastShownAt, tab.lastAgentActionAt ?? 0) < IDLE_TAB_UNLOAD_MS) return false
  if (tab.pendingRestoreUrl !== undefined || tab.pendingRestore || tab.pageIssue) return false
  if (tab.nativePageDialogOpen || tab.pageDialog) return false
  if (tab.pendingMediaPermission || tab.mediaPermissionGrant) return false
  // The agent fills fields without key events, so any page it clicked or typed in counts too.
  const lastEditAt = Math.max(tab.lastUserInputAt ?? 0, tab.lastAgentInputAt ?? 0)
  if (lastEditAt > (tab.documentCommittedAt ?? 0)) return false
  if (tab.keptLoadedDocumentAt === (tab.documentCommittedAt ?? 0)) return false
  if (state.tabs.some((entry) => entry.id === tab.openerTabId || entry.openerTabId === tab.id)) {
    return false
  }
  if (activeBrowserDownloadCount(scopeId) > 0) return false
  const contents = tab.view.webContents
  if (contents.isDestroyed() || contents.isLoading() || contents.isCurrentlyAudible()) return false
  if (pagePromptForContents(contents)) return false
  const url = sanitizeRestorableUrl(contents.getURL())
  return url !== null && url !== 'about:blank'
}

/**
 * Whether the page holds state a fresh view cannot restore: a beforeunload listener
 * (unsaved work) or `sessionStorage`, which belongs to the old view and often holds a
 * sign-in. A failed or unanswered probe counts as yes.
 */
function holdsUnrestorableState(contents: WebContents): Promise<boolean> {
  const probes = Promise.all([hasBeforeUnloadListener(contents), hasSessionStorage(contents)])
  return withTimeout(probes, PAGE_STATE_PROBE_TIMEOUT_MS, 'The page did not answer the state probe')
    .then((answers) => answers.includes(true))
    .catch(() => true)
}

/** A page's back/forward list, with scroll and form state, as a fresh view loads it back. */
function liveHistory(contents: WebContents): NonNullable<AgentTab['restoreHistory']> {
  return {
    entries: contents.navigationHistory.getAllEntries(),
    index: contents.navigationHistory.getActiveIndex(),
  }
}

/**
 * Swaps an idle tab's view for one that has never navigated, which has no
 * renderer process, and closes the old page. The tab stays listed with its
 * URL and title and loads its history back when it is shown or the agent
 * targets it, as Chrome restores a discarded tab.
 */
function unloadTab(tab: AgentTab): void {
  const contents = tab.view.webContents
  const url = contents.getURL()
  const restoreHistory = liveHistory(contents)
  const restoreTitle = contents.getTitle()
  dismissFind(tab.id)
  // A tab's URL always belongs to the session its view was created in.
  replaceTabView(tab, url)
  tab.pendingRestoreUrl = url
  tab.restoreHistory = restoreHistory
  tab.restoreTitle = restoreTitle
  events?.onTabsChanged()
}

/**
 * Gives a tab a fresh view in the session `url` belongs to and closes its old page, a turn later
 * when the old page's own request is still on the stack.
 */
function replaceTabView(tab: AgentTab, url: string, closeLater = false): WebContentsView {
  const previous = tab.view
  const view = createTabView(url)
  if (tab.muted) view.webContents.setAudioMuted(true)
  detachIfAttached(previous)
  tab.view = view
  agentSecrets.moveUserEntries(previous.webContents, view.webContents)
  if (closeLater) setImmediate(() => previous.webContents.close())
  else previous.webContents.close()
  return view
}

/** Unloads every tab idle past {@link IDLE_TAB_UNLOAD_MS}, one at a time. */
async function unloadIdleTabs(): Promise<void> {
  if (idleTabSweepRunning) return
  idleTabSweepRunning = true
  try {
    const now = Date.now()
    const candidates = [...browserScopeStates.values()].flatMap((state) =>
      state.tabs.filter((tab) => canUnloadTab(tab, now))
    )
    for (const tab of candidates) {
      const contents = tab.view.webContents
      if (await holdsUnrestorableState(contents)) {
        // Asked once per page: probing again would wake the renderer every sweep.
        tab.keptLoadedDocumentAt = tab.documentCommittedAt ?? 0
        continue
      }
      // The tab may have been shown, typed into, or closed while the page answered.
      if (tab.view.webContents !== contents || !canUnloadTab(tab, Date.now())) {
        continue
      }
      withBrowserScope(tab.scopeId, () => unloadTab(tab))
    }
  } catch (error) {
    logger.warn('Could not unload idle browser tabs', { error: getErrorMessage(error) })
  } finally {
    idleTabSweepRunning = false
  }
}

export async function waitForPendingTabRestore(tab: AgentTab): Promise<boolean> {
  const pending = promotePendingTabRestore(tab)
  return pending ? await pending.ready : true
}

/** Whether a page committed in `contents`, so a user could come back to it. */
function hasCommittedPage(contents: WebContents): boolean {
  const url = contents.getURL()
  return url !== '' && url !== 'about:blank'
}

/** Gives a tab the view of the session `url` belongs to, keeping its id, opener and place. */
function moveTabToSession(tab: AgentTab, url: string, closeLater = false): WebContents {
  const view = replaceTabView(tab, url, closeLater)
  applyAutomationTabPolicy()
  layout()
  // A background tab changing session leaves the page in front, and the agent's view of it, as is.
  if (tab.id === currentScope.activeTabId) events?.onActiveTabChanged(view.webContents)
  else events?.onTabsChanged()
  return view.webContents
}

/** Opens `url` in a tab of its own session that returns to `source` when closed, as a popup does. */
function openRoutedTab(source: AgentTab, url: string, agentOwned: boolean): AgentTab {
  const contents = source.view.webContents
  const target = agentOwned ? addAutomationTab(url) : addTab(url)
  target.openerTabId = source.id
  target.returnToOpenerOnClose = true
  routedNavigations.set(contents, target)
  agentSecrets.carryInAddress(contents, target.view.webContents, url)
  return target
}

/** An OAuth authorization response (RFC 6749 §4.1.2), which some providers return by script. */
function isAuthorizationResponse(url: string): boolean {
  const params = parseHttpUrl(url)?.searchParams
  return Boolean(params?.has('state') && (params.has('code') || params.has('error')))
}

/**
 * Takes a GET that crosses the session boundary out of `contents`, loading it in the other
 * session. A tab with nothing to come back to (no page yet, or a sign-in hop returning to Sim)
 * changes session in place, keeping its id and opener, so a flow that bounces between Sim and a
 * provider leaves no tab behind. Any other tab keeps its page and history and
 * opens the URL in a tab that returns to it when closed. Stopping the source ends its load as a
 * plain abort: refusing the request instead would commit an error entry at the URL that moved.
 */
function routeToOtherSession(contents: WebContents, url: string, signInReturn: boolean): boolean {
  const tab = tabForContents(contents)
  if (!tab) return false
  const leavingSim = Boolean(agentAppOrigin(contents))
  if (hasCommittedPage(contents) && !(tab.routeHop && signInReturn)) {
    const target = openRoutedTab(tab, url, agentOwnsPopupFrom(contents))
    target.routeHop = leavingSim
    contents.stop()
    void target.view.webContents.loadURL(url).catch(() => {})
    return true
  }
  contents.stop()
  clearPendingRestore(tab)
  discardPendingTabRestore(tab)
  const target = moveTabToSession(tab, url, true)
  routedNavigations.set(contents, tab)
  // A Sim popup heading to another site is a sign-in window; a blank tab of the user's own is not.
  tab.routeHop = leavingSim && (tab.routeHop || Boolean(tab.openerTabId))
  void target.loadURL(url).catch(() => {})
  return true
}

/**
 * The tab an explicit navigation to `url` from `contents` belongs in. A tab with no page yet
 * changes session in place; any other keeps its page and history and opens `url` in a new tab.
 */
export function tabForNavigation(
  contents: WebContents,
  url: string,
  options: { agentOwned?: boolean } = {}
): WebContents {
  const tab = tabForContents(contents)
  if (!tab || !browserAppSession) return contents
  const wantsAppSession = isAppOrigin(url, browserAppSession.origin)
  if (wantsAppSession === Boolean(agentAppOrigin(contents))) return contents
  if (!hasCommittedPage(contents)) return moveTabToSession(tab, url)
  return openRoutedTab(tab, url, options.agentOwned ?? agentOwnsPopupFrom(contents)).view
    .webContents
}

/** The contents a routed load continued in, so a caller waits for that page instead. */
export function navigationTarget(contents: WebContents): WebContents {
  let current = contents
  for (let count = 0; count < 20; count++) {
    const target = routedNavigations.get(current)
    if (!target || isViewClosed(target.view)) return current
    current = target.view.webContents
  }
  throw new SessionError('Too many browser session redirects.')
}

/** Prevents a delayed restore slot from overwriting a newer explicit navigation. */
export function prepareExplicitNavigation(contents: WebContents): void {
  routedNavigations.delete(contents)
  const tab = tabForContents(contents)
  if (!tab) return
  tab.routeHop = undefined
  clearPendingRestore(tab)
  discardPendingTabRestore(tab)
}

/** Marks the visible page as user-selected without blocking automation on it. */
export function claimActiveTabForUser(): AgentTab | null {
  const tab = activeTab()
  if (!tab) return null
  currentScope.visibleTabUserSelected = true
  return tab
}

/** The user just acted in the page the agent drives; the agent yields until they stop. */
function noteUserIntervention(tabId: string): void {
  currentScope.userIntervention = { tabId, at: Date.now() }
}

/** How long ago the user last acted in the tab the agent drives now, or null if never. */
export function msSinceUserIntervention(): number | null {
  const intervention = currentScope.userIntervention
  if (!intervention || intervention.tabId !== currentScope.automationTabId) return null
  return Math.max(0, Date.now() - intervention.at)
}

/** Explicit hand-back after takeover lets automation resume in the same page. */
export function returnAutomationTabToAgent(): void {
  currentScope.userIntervention = null
  if (currentScope.activeTabId === currentScope.automationTabId) {
    currentScope.visibleTabUserSelected = false
  }
}

export function restoreBrowserSession(): void {
  if (isBrowserScopeSuspended(getBrowserScopeId())) {
    throw new SessionError('This task browser is suspended until the task is reopened.')
  }
  if (currentScope.restored) return

  const scopeId = getBrowserScopeId()
  let snapshot: BrowserSessionSnapshot | null = null
  if (browserSessionPersistence) {
    try {
      snapshot = browserSessionPersistence.load(scopeId)
    } catch (error) {
      logger.warn('Could not restore browser chat session', {
        error: getErrorMessage(error),
      })
    }
  }
  // Every chat is hydrated as soon as it is opened so its pages can be listed
  // as tabs. Only a chat that actually had pages holds browser state of its
  // own; one without stays replaceable by a pending chat adopting its id.
  if (snapshot) currentScope.activationOnly = false

  const selectedIndexes = new Set<number>()
  if (snapshot) {
    if (snapshot.tabs[snapshot.activeIndex]) selectedIndexes.add(snapshot.activeIndex)
    for (
      let index = 0;
      index < snapshot.tabs.length && selectedIndexes.size < MAX_LIVE_TABS_PER_SCOPE;
      index++
    ) {
      selectedIndexes.add(index)
    }
  }
  const selectedEntries = snapshot
    ? [...selectedIndexes]
        .sort((left, right) => left - right)
        .map((index) => ({ entry: snapshot.tabs[index], sourceIndex: index }))
    : []
  const availableSlots = Math.max(0, MAX_LIVE_TABS_GLOBAL - liveBrowserTabCount())
  if (selectedEntries.length > availableSlots) {
    throw new SessionError(
      `Sim can have at most ${MAX_LIVE_TABS_GLOBAL} live browser tabs. Close a tab in another task and try again.`
    )
  }

  const state = browserScopeState(scopeId)
  const previousState = {
    tabs: [...state.tabs],
    activeTabId: state.activeTabId,
    automationTabId: state.automationTabId,
    nextTabId: state.nextTabId,
    restored: state.restored,
    lastPersistedSnapshot: state.lastPersistedSnapshot,
  }
  const previousDownloads = browserDownloadsByScope.get(scopeId)
  const restoredTabs: AgentTab[] = []
  state.restoring = true
  try {
    if (snapshot) {
      browserDownloadsByScope.set(
        scopeId,
        snapshot.downloads.map((download) => ({ ...download }))
      )
      for (const { entry } of selectedEntries) {
        const tab = addTabInternal({ activate: false, notify: false, url: entry.url })
        tab.pendingRestoreUrl = entry.url
        restoredTabs.push(tab)
      }
      const restoredActiveIndex = selectedEntries.findIndex(
        ({ sourceIndex }) => sourceIndex === snapshot.activeIndex
      )
      state.activeTabId = restoredTabs[restoredActiveIndex]?.id ?? restoredTabs[0]?.id ?? null
      state.automationTabId = state.activeTabId
      state.lastPersistedSnapshot = JSON.stringify(browserSessionSnapshot())
    }

    state.restored = true
  } catch (error) {
    for (const tab of restoredTabs) closeTabAfterFailedRestore(tab)
    state.tabs = previousState.tabs
    state.activeTabId = previousState.activeTabId
    state.automationTabId = previousState.automationTabId
    state.nextTabId = previousState.nextTabId
    state.restored = previousState.restored
    state.lastPersistedSnapshot = previousState.lastPersistedSnapshot
    if (previousDownloads) browserDownloadsByScope.set(scopeId, previousDownloads)
    else browserDownloadsByScope.delete(scopeId)
    applyAutomationTabPolicy()
    throw error
  } finally {
    state.restoring = false
  }

  applyAutomationTabPolicy()
  if (snapshot) publishBrowserDownloads(scopeId)
  // Only the selected page, which is also the agent's target, loads now; every
  // other saved tab loads when it is shown or the agent switches to it.
  const active = activeTab()
  if (active) {
    promotePendingTabRestore(active)
    layout()
    events?.onActiveTabChanged(active.view.webContents)
    events?.onTabsChanged()
  }
}

export function addTab(url?: string, popup?: AdoptedPopup): AgentTab {
  restoreBrowserSession()
  currentScope.visibleTabUserSelected = true
  return addTabInternal({ url, popup })
}

/**
 * Opens a tab for agent work in the background. Which page is visible is the
 * renderer's decision: every page is a resource tab there, and it shows the
 * agent's tab or badges it depending on what the user is doing.
 */
export function addAutomationTab(url?: string, popup?: AdoptedPopup): AgentTab {
  restoreBrowserSession()
  const tab = addTabInternal({ activate: false, notify: false, url, popup })
  currentScope.automationTabId = tab.id
  applyAutomationTabPolicy()
  persistBrowserSession()
  events?.onTabsChanged()
  return tab
}

/** Agent target, creating or adopting a page without changing visible selection. */
export function ensureAutomationTab(): AgentTab {
  restoreBrowserSession()
  let tab = automationTab()
  if (tab) return tab
  tab = activeTab()
  if (tab) {
    currentScope.automationTabId = tab.id
    noteTabSelected(tab)
    applyAutomationTabPolicy()
    events?.onTabsChanged()
    return tab
  }
  return addAutomationTab()
}

/** Current agent target without creating one. */
export function requireAutomationTab(): AgentTab {
  restoreBrowserSession()
  const tab = automationTab()
  if (!tab) {
    throw new SessionError('No page is open yet — call browser_navigate or browser_open_tab first.')
  }
  return tab
}

/**
 * What Reopen Closed Tab brings back: the page the tab showed, which is the failed address when
 * an error page was up, and the restorable history around it.
 */
function closedTabOf(tab: AgentTab, contents: WebContents): ClosedTab {
  const url = sanitizeRestorableUrl(tab.pageIssue?.url ?? tabUrl(tab)) ?? 'about:blank'
  const full = tab.pendingRestoreUrl ? tab.restoreHistory : liveHistory(contents)
  const active = full?.entries[full.index]
  if (!full || !active) return { url }
  const entries = full.entries
    .slice(
      Math.max(0, full.index - MAX_CLOSED_TAB_HISTORY_SIDE),
      full.index + MAX_CLOSED_TAB_HISTORY_SIDE + 1
    )
    .filter((entry) => sanitizeRestorableUrl(entry.url) === entry.url)
  const index = entries.indexOf(active)
  return index < 0 ? { url } : { url, history: { entries, index } }
}

/** Restores the most recently closed regular tab for the current app session. */
export function reopenClosedTab(): AgentTab | null {
  restoreBrowserSession()
  const closed = recentlyClosedTabs.shift()
  if (!closed) return null

  currentScope.visibleTabUserSelected = true
  const { url, history } = closed
  const tab = addTabInternal({ url })
  if (url !== 'about:blank') {
    // No checkAgentUrl here, unlike the tool-driven navigations: the stored
    // URLs were already sanitized to http(s) on close, and the partition's
    // onBeforeRequest still runs the full DNS-resolving SSRF check on the
    // document load. Pre-checking would only buy a nicer error, and there is
    // no model to report one to — this path is a user keystroke.
    const contents = tab.view.webContents
    const load = history
      ? restoreTabHistory(contents, history).then(
          () => {
            // A page that failed before committing is not in the history; load it on top.
            if (history.entries[history.index].url !== url) return contents.loadURL(url)
          },
          (error: unknown) => {
            // A newer navigation (-3), a Stop or a closed tab (-2) ended the restore; leave it.
            const errno = (error as { errno?: unknown } | null)?.errno
            if (contents.isDestroyed() || errno === -3 || errno === -2) return
            // A history that no longer loads still reopens the page the tab showed.
            return contents.loadURL(url)
          }
        )
      : contents.loadURL(url)
    void load.catch(() => {})
  }
  return tab
}

/**
 * Shows a tab. `claim` records the visible page as the user's own; a switch
 * that only mirrors the renderer's strip selection passes false so the agent
 * can still close or adopt the page as its own.
 */
export function switchTab(tabId: string, { claim = true }: { claim?: boolean } = {}): AgentTab {
  restoreBrowserSession()
  const tab = tabs.find((entry) => entry.id === tabId)
  if (!tab) throw new SessionError(`No tab with id ${tabId} — call browser_list_tabs.`)
  // The find belongs to the page it was typed against, not to the browser.
  if (currentScope.findingTabId !== null && currentScope.findingTabId !== tab.id) {
    dismissFind(currentScope.findingTabId)
  }
  const transferBrowserFocus =
    currentScope.focusedBrowserTabId !== null ||
    tabs.some((entry) => entry.view.webContents.isFocused())
  const previousActiveTab = activeTab()
  if (previousActiveTab && previousActiveTab.id !== tab.id) {
    endTabMediaPrompt(previousActiveTab, false)
    previousActiveTab.pendingUserFocus = false
    previousActiveTab.refocusAfterHide = false
    for (const entry of tabs) entry.returnToOpenerOnClose = false
  }
  // The claim describes the page on screen, so a mirrored switch to another
  // page leaves that page unclaimed rather than inheriting the last one's.
  if (claim) currentScope.visibleTabUserSelected = true
  else if (currentScope.activeTabId !== tab.id) currentScope.visibleTabUserSelected = false
  currentScope.activeTabId = tab.id
  // Selecting the shown tab again retries a restore that failed; a crashed page reloads only on a change.
  if (previousActiveTab?.id !== tab.id) noteTabSelected(tab)
  else promotePendingTabRestore(tab)
  // Visible selection does not move the automation exemption; the user may
  // inspect another page while a tool continues in its background tab.
  applyAutomationTabPolicy()
  layout()
  if (transferBrowserFocus) currentScope.focusedBrowserTabId = tab.id
  persistBrowserSession()
  events?.onActiveTabChanged(tab.view.webContents)
  events?.onTabsChanged()
  return tab
}

/** Moves the agent cursor without moving or focusing the user's visible tab. */
export function switchAutomationTab(tabId: string): AgentTab {
  restoreBrowserSession()
  const tab = tabs.find((entry) => entry.id === tabId)
  if (!tab) throw new SessionError(`No tab with id ${tabId} — call browser_list_tabs.`)
  if (currentScope.automationTabId !== tab.id) noteTabSelected(tab)
  currentScope.automationTabId = tab.id
  applyAutomationTabPolicy()
  events?.onTabsChanged()
  return tab
}

/**
 * Moves a tab to a final list index. The renderer's resource strip owns tab
 * order; this keeps the native list — what restore and `browser_list_tabs`
 * report — in the same order.
 */
export function reorderTab(tabId: string, targetIndex: number): AgentTab {
  restoreBrowserSession()
  const currentIndex = tabs.findIndex((entry) => entry.id === tabId)
  if (currentIndex < 0) {
    throw new SessionError(`No tab with id ${tabId} — call browser_list_tabs.`)
  }
  const tab = tabs[currentIndex]
  const nextIndex = Math.max(0, Math.min(tabs.length - 1, Math.trunc(targetIndex)))
  if (nextIndex === currentIndex) return tab

  tabs.splice(currentIndex, 1)
  tabs.splice(nextIndex, 0, tab)
  persistBrowserSession()
  events?.onTabsChanged()
  return tab
}

/**
 * Closes a tab. When the agent closes its own working tab it moves on to the
 * neighbour so its next page tool has a target; a close the user made leaves
 * the agent cursor unset instead of announcing a page the agent never chose.
 */
export function closeTab(
  tabId: string,
  { adoptNeighborForAgent = false }: { adoptNeighborForAgent?: boolean } = {}
): void {
  restoreBrowserSession()
  const tab = tabs.find((entry) => entry.id === tabId)
  if (!tab) throw new SessionError(`No tab with id ${tabId} — call browser_list_tabs.`)
  removeTab(tab, tab.view.webContents, adoptNeighborForAgent)
}

/**
 * Unlists a tab and moves selection off it. `contents` is null when the page already
 * closed itself; the tab then leaves no reopenable history entry.
 */
function removeTab(
  tab: AgentTab,
  contents: WebContents | null,
  adoptNeighborForAgent = false
): void {
  const index = tabs.indexOf(tab)
  // Before the splice, while the tab is still resolvable, stop page-owned UI.
  if (contents) dismissFind(tab.id)
  clearAutomationIndicatorsForTab(tab.id)
  tabs.splice(index, 1)
  if (!contents) dismissFind(tab.id)
  discardPendingTabRestore(tab)
  revokeTabMediaPermissions(tab, false)
  if (contents) {
    recentlyClosedTabs.unshift(closedTabOf(tab, contents))
    if (recentlyClosedTabs.length > MAX_RECENTLY_CLOSED_TABS) {
      recentlyClosedTabs.length = MAX_RECENTLY_CLOSED_TABS
    }
  }
  const transferBrowserFocus =
    currentScope.focusedBrowserTabId === tab.id || Boolean(contents?.isFocused())
  clearFocusedBrowserTab(tab.id)
  detachIfAttached(tab.view)
  if (contents && !contents.isDestroyed()) contents.close()
  const opener = tabs.find((entry) => entry.id === tab.openerTabId)
  let selected: AgentTab | null = null
  if (currentScope.activeTabId === tab.id) {
    const returnTo = tab.returnToOpenerOnClose ? opener : undefined
    currentScope.activeTabId = (returnTo ?? tabs[index] ?? tabs[index - 1])?.id ?? null
    const active = activeTab()
    selected = active
    if (active) noteTabSelected(active)
    layout()
    if (active) {
      events?.onActiveTabChanged(active.view.webContents)
    }
  }
  if (currentScope.automationTabId === tab.id) {
    currentScope.automationTabId =
      opener?.id ?? (adoptNeighborForAgent ? ((tabs[index] ?? tabs[index - 1])?.id ?? null) : null)
    const adopted = automationTab()
    if (adopted && adopted !== selected) noteTabSelected(adopted)
    applyAutomationTabPolicy()
  }
  if (transferBrowserFocus) currentScope.focusedBrowserTabId = currentScope.activeTabId
  persistBrowserSession()
  events?.onTabsChanged()
  if (!hasSession()) {
    events?.onSessionClosed()
  }
}

/** Closes agent-owned work while protecting a visible tab the user claimed. */
export function closeAutomationTab(tabId: string): void {
  if (tabId === currentScope.activeTabId && currentScope.visibleTabUserSelected) {
    throw new SessionError(
      'That tab is currently being used by the user. Switch to another agent tab instead of closing it.'
    )
  }
  closeTab(tabId, { adoptNeighborForAgent: true })
}

/** The live page whose browser surface owns a menu accelerator. */
function focusedTabForShortcut(ownerWindow?: BrowserWindow | null): AgentTab | null {
  if (!panelUpdateAllowed(ownerWindow ?? undefined, getBrowserScopeId())) return null
  if (currentScope.browserChromeFocused) return activeTab()
  if (!isPanelVisible()) return null
  return (
    tabs.find(
      (tab) =>
        !isViewClosed(tab.view) &&
        (tab.id === currentScope.focusedBrowserTabId || tab.view.webContents.isFocused())
    ) ?? null
  )
}

/** The active tab while this window owns an on-screen browser panel. */
function visibleActiveTab(ownerWindow?: BrowserWindow | null): AgentTab | null {
  if (!isPanelVisible() || !panelUpdateAllowed(ownerWindow ?? undefined, getBrowserScopeId())) {
    return null
  }
  return activeTab()
}

/**
 * Claims a global resource shortcut only while this browser owns interaction.
 *
 * Returning true means the Browser claimed the keystroke, not necessarily
 * that state changed. In particular, an empty reopen history is still handled
 * here so Cmd-Shift-T cannot leak through to another resource.
 */
export function handleFocusedShortcut(
  shortcut: FocusedResourceShortcut,
  ownerWindow?: BrowserWindow | null
): boolean {
  // Accelerators and mouse buttons arrive before any chat has opened a browser.
  if (!getActiveBrowserScopeId()) return false
  // Tab-management accelerators belong to the visible Browser even after
  // focus moves into Sim chrome. Otherwise Cmd-T/Shift-T silently stop
  // behaving like browser shortcuts, and Cmd-W becomes especially unsafe.
  const visibleBrowserShortcut =
    shortcut === 'close-tab' || shortcut === 'new-tab' || shortcut === 'reopen-closed-tab'
  const shortcutTab =
    focusedTabForShortcut(ownerWindow) ??
    (visibleBrowserShortcut ? visibleActiveTab(ownerWindow) : null)
  if (!shortcutTab) return false

  if (isResourceTabSelectionShortcut(shortcut) || shortcut === 'back' || shortcut === 'forward') {
    runTabShortcut(shortcutTab, shortcut)
    return true
  }

  switch (shortcut) {
    case 'new-tab':
      addTab()
      focusRendererOmnibox('clear')
      return true
    case 'reopen-closed-tab': {
      const reopened = reopenClosedTab()
      reopened?.view.webContents.focus()
      return true
    }
    case 'close-tab':
      closeTabFromUser(shortcutTab.id)
      return true
    case 'reload-or-clear':
      userNavigate(shortcutTab.view.webContents, 'reload')
      return true
    case 'hard-reload': {
      const contents = shortcutTab.view.webContents
      navigateForUser(contents, () => hardReloadPage(contents))
      return true
    }
  }

  const zoomAction = zoomActionForShortcut(shortcut)
  const contents = shortcutTab.view.webContents
  const factor =
    zoomAction === 'reset'
      ? getBrowserDefaultZoomFactor()
      : steppedZoomFactor(contents.getZoomFactor(), zoomAction === 'in' ? 1 : -1)
  contents.setZoomFactor(factor)
  return true
}

/** Marks renderer-owned browser chrome as focused or releases browser focus. */
export function setPanelFocused(
  focused: boolean,
  ownerWindow?: BrowserWindow,
  scopeId = getBrowserScopeId()
): void {
  withBrowserScope(scopeId, () => {
    if (!panelUpdateAllowed(ownerWindow, getBrowserScopeId())) return
    if (!focused) {
      currentScope.browserChromeFocused = false
      for (const tab of tabs) tab.pendingUserFocus = false
      // The renderer reports losing focus when the user clicks into the native
      // page too; that page's own focus claim must survive the report.
      const claimed = tabs.find((tab) => tab.id === currentScope.focusedBrowserTabId)
      if (claimed && !isViewClosed(claimed.view) && claimed.view.webContents.isFocused()) {
        return
      }
      clearFocusedBrowserTab()
      return
    }
    currentScope.browserChromeFocused = true
    if (currentScope.focusedBrowserClearTimer !== null) {
      clearTimeout(currentScope.focusedBrowserClearTimer)
      currentScope.focusedBrowserClearTimer = null
    }
    currentScope.focusedBrowserTabId = activeTab()?.id ?? null
    currentScope.visibleTabUserSelected = true
  })
}

function clearFocusedBrowserTab(tabId?: string): void {
  if (tabId && currentScope.focusedBrowserTabId !== tabId) return
  if (currentScope.focusedBrowserClearTimer !== null) {
    clearTimeout(currentScope.focusedBrowserClearTimer)
    currentScope.focusedBrowserClearTimer = null
  }
  currentScope.focusedBrowserTabId = null
}

function closeTabFromUser(tabId: string): void {
  const closingLastTab = listTabs().length === 1
  closeTab(tabId)
  const active = activeTab()
  if (
    closingLastTab ||
    !active ||
    !(active.pendingRestoreUrl || active.view.webContents.getURL())
  ) {
    focusRendererOmnibox('clear')
    return
  }
  active.view.webContents.focus()
}

/** Destroys every live view and forgets which one was active. */
function closeLiveTabs(): void {
  dismissFind(currentScope.findingTabId)
  for (const tab of tabs.splice(0)) {
    discardPendingTabRestore(tab)
    revokeTabMediaPermissions(tab, false)
    detachIfAttached(tab.view)
    if (!isViewClosed(tab.view)) {
      tab.view.webContents.close()
    }
  }
  recentlyClosedTabs.length = 0
  currentScope.activeTabId = null
  currentScope.automationTabId = null
  currentScope.automationActive = false
  currentScope.automationNeedsAttention = false
  currentScope.visibleTabUserSelected = false
  currentScope.userIntervention = null
  clearFocusedBrowserTab()
}

/**
 * Persists and closes every live browser view without publishing an empty tab
 * strip or a session-closed event. This is the administrative shutdown path:
 * the renderer must keep its browser resource descriptor so it can remount and
 * lazily restore the saved strip after relaunch. Unfinished downloads stop and
 * leave no partial files behind.
 */
export function quiesceBrowserSessions(): void {
  for (const scopeId of browserScopeStates.keys()) {
    withBrowserScope(scopeId, () => {
      /**
       * A lazy activation has no live state to publish; saving its empty
       * in-memory shell would overwrite the durable strip it has not restored.
       */
      if (hasSession()) persistBrowserSession()
      closeLiveTabs()
    })
  }
  discardUnfinishedBrowserDownloadsForQuit()
}

/**
 * Ends the live session without touching the profile or the saved tab list on
 * disk, so the strip comes back intact next time. Turning the agent browser
 * off in settings runs this; a sign-out wipe runs {@link clearProfileStorage}.
 */
export function closeSession(): void {
  for (const scopeId of browserScopeStates.keys()) {
    withBrowserScope(scopeId, () => {
      closeLiveTabs()
      currentScope.restored = false
      currentScope.restoring = false
      currentScope.lastPersistedSnapshot = null
      currentScope.nextTabId = 1
      events?.onTabsChanged()
      events?.onSessionClosed()
    })
  }
  layout()
}

/**
 * Wipes the embedded browser's profile: open tabs, the in-memory list behind
 * Reopen Closed Tab, the saved tab lists, and all site data and cache in
 * the agent partition. Sim sign-out runs this so the next account signing in
 * on this machine cannot inherit the previous user's authenticated sessions,
 * saved tabs, or browsing trail.
 */
export async function clearProfileStorage(): Promise<void> {
  // Cached DNS verdicts are part of the browsing trail: without this a wipe
  // leaves up to the TTL of resolved-host classifications behind.
  clearHostVerdictCache()
  for (const scopeId of browserScopeStates.keys()) {
    withBrowserScope(scopeId, () => {
      closeLiveTabs()
      browserDownloadsByScope.delete(scopeId)
      // Stays true so a later restore cannot re-read the list being erased here.
      currentScope.restored = true
      currentScope.restoring = false
      currentScope.lastPersistedSnapshot = JSON.stringify({
        v: 1,
        tabs: [],
        activeIndex: -1,
        downloads: [],
      } satisfies BrowserSessionSnapshot)
      browserSessionPersistence?.save(scopeId, { v: 1, tabs: [], activeIndex: -1, downloads: [] })
      events?.onTabsChanged()
    })
  }
  browserDownloadsByScope.clear()
  cancelActiveBrowserDownloads()
  layout()

  const ses = electronSession.fromPartition(AGENT_PARTITION)
  // No `storages` filter: a profile wipe should leave nothing behind, and an
  // allowlist would silently miss whatever Chromium adds next.
  await ses.clearStorageData()
  await ses.clearCache()
  await clearBrowserSignIns(ses)
  await flushToDisk(ses)
}

/** Chromium writes deletions on its own schedule; a crash first would restore the sign-ins. */
async function flushToDisk(ses: Session): Promise<void> {
  ses.flushStorageData()
  await ses.cookies.flushStore()
}

/**
 * Sign-out forgets every HTTP credential Chromium cached for browser tabs, in the
 * borrowed app session too, and the remembered certificate and app-launch choices.
 */
async function clearBrowserSignIns(agentSession: Session): Promise<void> {
  resetPagePromptDecisions()
  await agentSession.clearAuthCache()
  await browserAppSession?.session.clearAuthCache()
}

/**
 * Site storage other than cookies. Named explicitly rather than by omission so
 * a new Chromium storage type is not silently swept into "site data" — the
 * whole-profile wipe is the one that deliberately takes everything.
 */
const SITE_DATA_STORAGES = [
  'filesystem',
  'indexdb',
  'localstorage',
  'shadercache',
  'serviceworkers',
  'cachestorage',
] as const

/**
 * Erases selected kinds of browsing data without ending the session.
 *
 * Unlike {@link clearProfileStorage} this leaves tabs open and the saved strip
 * intact: the user asked to clear data, not to close their browser. Saved
 * passwords live in a separate vault and are never touched here.
 */
export async function clearAgentData(kinds: readonly BrowserDataKind[]): Promise<void> {
  const ses = electronSession.fromPartition(AGENT_PARTITION)
  const storages: NonNullable<ClearStorageDataOptions['storages']> = []
  if (kinds.includes('cookies')) storages.push('cookies')
  if (kinds.includes('site-data')) storages.push(...SITE_DATA_STORAGES)

  if (storages.length > 0) {
    await ses.clearStorageData({ storages })
    await flushToDisk(ses)
  }
  if (kinds.includes('cookies')) {
    await ses.clearAuthCache()
    resetPagePromptDecisions(ses)
  }
  if (kinds.includes('cache')) {
    await ses.clearCache()
    // Resolved-host verdicts are a cache too, and a user clearing the cache
    // means all of it.
    clearHostVerdictCache()
  }
}

export function listTabs(): BrowserTabState[] {
  return tabs
    .filter((tab) => !isViewClosed(tab.view))
    .map((tab) => {
      const issue = tab.pageIssue
      const contents = tab.view.webContents
      return {
        tabId: tab.id,
        title: issue?.kind === 'load-error' ? '' : (tab.restoreTitle ?? contents.getTitle()),
        url: issue?.url || tab.pendingRestoreUrl || contents.getURL(),
        loading: issue ? false : contents.isLoadingMainFrame(),
        active: tab.id === currentScope.activeTabId,
        ...(issue ? { issue } : {}),
        ...(contents.isCurrentlyAudible() ? { audible: true } : {}),
        ...(contents.isAudioMuted() ? { muted: true } : {}),
      }
    })
}

/** Mutes or unmutes one tab from its speaker icon in the tab strip. */
export function setTabAudioMuted(tabId: string, muted: boolean): void {
  const tab = tabs.find((entry) => entry.id === tabId)
  if (!tab || tab.view.webContents.isDestroyed()) return
  tab.muted = muted
  tab.view.webContents.setAudioMuted(muted)
  events?.onTabsChanged()
}

export function getTabsState(): BrowserTabsState {
  return {
    scopeId: getBrowserScopeId(),
    tabs: listTabs(),
    activeTabId: activeTab()?.id ?? null,
    automationTabId: automationTab()?.id ?? null,
    automationActive: currentScope.automationActive,
    automationNeedsAttention: currentScope.automationNeedsAttention,
  }
}

/**
 * Tool-facing tab list whose active marker follows the agent cursor. Each tab's title and address
 * are struck of the passwords that apply to that tab, since a password the user entered applies
 * only where it was entered.
 */
export function getAutomationTabsState(): BrowserTabsState {
  const automationTabId = automationTab()?.id ?? null
  const contentsById = new Map(tabs.map((tab) => [tab.id, tab.view.webContents]))
  return {
    scopeId: getBrowserScopeId(),
    tabs: listTabs().map((tab) => {
      const source = contentsById.get(tab.tabId)
      const shown = describeTabForAgent(
        {
          url: agentSecrets.redact(tab.url, source),
          title: agentSecrets.redact(tab.title, source),
        },
        source,
        browserAppSession?.origin
      )
      return {
        ...tab,
        ...shown,
        ...(tab.issue ? { issue: { ...tab.issue, url: shown.url } } : {}),
        active: tab.tabId === automationTabId,
      }
    }),
    activeTabId: automationTabId,
    automationTabId,
    automationActive: currentScope.automationActive,
    automationNeedsAttention: currentScope.automationNeedsAttention,
  }
}

/** Explicit non-hydrating alias for IPC paths that only need cached live state. */
export function peekTabsState(): BrowserTabsState {
  return getTabsState()
}

export function activeTab(): AgentTab | null {
  const tab = tabs.find((entry) => entry.id === currentScope.activeTabId) ?? null
  if (!tab || isViewClosed(tab.view)) return null
  return tab
}

export function automationTab(): AgentTab | null {
  const tab = tabs.find((entry) => entry.id === currentScope.automationTabId) ?? null
  if (!tab || isViewClosed(tab.view)) return null
  return tab
}

/**
 * Whether the user has interacted with the visible tab while it is also the
 * agent's automation tab. Governs panel-level ownership only — popup
 * adoption and protection against the agent closing the tab out from under
 * the user. It must never gate agent input: the user clicking or typing in
 * the panel does not revoke the agent's ability to act there.
 */
export function automationTabClaimedByUser(): boolean {
  return (
    currentScope.visibleTabUserSelected &&
    currentScope.activeTabId !== null &&
    currentScope.activeTabId === currentScope.automationTabId
  )
}

/** Keeps page-created tabs with the input owner that opened them. */
function agentOwnsPopupFrom(contents: WebContents): boolean {
  if (isDispatchingAgentInput(contents)) return true
  if (automationTab()?.view.webContents !== contents) return false
  if (automationTabClaimedByUser()) return false
  return currentScope.automationActive
}
