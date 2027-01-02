/**
 * Shared types for the Sim browser agent — the agent browser built into the
 * Sim desktop app.
 *
 * The Sim web app (renderer) invokes browser tools through the desktop
 * preload bridge (`window.simDesktop.browserAgent`); the Electron main
 * process executes them against a dedicated, persistent-profile browser view
 * that is embedded INSIDE the main Sim window, positioned exactly over the
 * chat's browser panel. The panel is therefore natively interactive — the
 * user clicks and types into the real page, no frame streaming or synthetic
 * input. Both sides consume this package for tool identity, shared timeout
 * policy, and bridge envelopes. Individual tool parameters and results are
 * still validated by the desktop driver rather than statically mapped here.
 *
 * Current tool names mirror the mothership worker's tool catalog
 * (`worker/packages/contracts/tool-catalog-v1.json`, with desktop tool
 * definitions in `worker/apps/server/src/protocol/desktop-tools.ts`, in the
 * mothership repo). This package also retains retired names needed to replay
 * persisted chat history.
 * The catalog is the source of truth for what the model can call; this package
 * is the source of truth for how current and compatible legacy calls travel to
 * the desktop main process.
 */

export const CURRENT_BROWSER_TOOL_NAMES = [
  'browser_navigate',
  'browser_open_url',
  'browser_go_back',
  'browser_go_forward',
  'browser_reload',
  'browser_open_tab',
  'browser_switch_tab',
  'browser_close_tab',
  'browser_list_tabs',
  'browser_list_sessions',
  'browser_list_downloads',
  'browser_save_download',
  'browser_wait_for',
  'browser_snapshot',
  'browser_find',
  'browser_read_text',
  'browser_screenshot',
  'browser_extract',
  'browser_click',
  'browser_click_at',
  'browser_type',
  'browser_fill_form',
  'browser_batch',
  'browser_insert_text',
  'browser_press_key',
  'browser_scroll',
  'browser_select_option',
  'browser_set_checked',
  'browser_upload_file',
  'browser_hover',
  'browser_drag',
  'browser_zoom',
  'browser_fill_saved_login',
] as const

export type CurrentBrowserToolName = (typeof CURRENT_BROWSER_TOOL_NAMES)[number]

const RETIRED_BROWSER_TOOL_NAMES = ['browser_request_takeover'] as const

const BROWSER_TOOL_NAMES = [...CURRENT_BROWSER_TOOL_NAMES, ...RETIRED_BROWSER_TOOL_NAMES] as const

export type BrowserToolName = (typeof BROWSER_TOOL_NAMES)[number]

const BROWSER_WAIT_FOR_DEFAULT_TIMEOUT_MS = 10_000
const BROWSER_WAIT_FOR_MAX_TIMEOUT_MS = 120_000
/** Covers the desktop's wait grace and the snapshot a wait ends with (25s), plus transport. */
const BROWSER_WAIT_FOR_RENDERER_GRACE_MS = 30_000
export const BROWSER_TOOL_AUTHORIZATION_TIMEOUT_MS = 8_000
export const BROWSER_NAVIGATION_NATIVE_WATCHDOG_MS = 60_000
export const BROWSER_TOOL_QUEUE_WAIT_TIMEOUT_MS = BROWSER_NAVIGATION_NATIVE_WATCHDOG_MS
const BROWSER_RENDERER_TRANSPORT_GRACE_MS = 2_000
const BROWSER_NAVIGATION_RENDERER_TIMEOUT_MS =
  BROWSER_TOOL_AUTHORIZATION_TIMEOUT_MS +
  BROWSER_TOOL_QUEUE_WAIT_TIMEOUT_MS +
  BROWSER_NAVIGATION_NATIVE_WATCHDOG_MS +
  BROWSER_RENDERER_TRANSPORT_GRACE_MS

/**
 * The desktop exchanges browser-agent file bytes with the app here: POST streams a file named by
 * a claimed `browser_upload_file` call, PUT stores a completed download for `browser_save_download`.
 */
export const BROWSER_FILE_TRANSFER_PATH = '/api/desktop/tool/file'
/** Per-file byte ceiling for browser uploads and saved downloads, enforced on both sides. */
export const BROWSER_FILE_TRANSFER_MAX_BYTES = 100 * 1024 * 1024
/** Files one `browser_upload_file` call may attach. */
export const BROWSER_UPLOAD_MAX_FILES = 10

/**
 * Normalizes the model-visible `browser_wait_for.timeoutMs` consistently in
 * the renderer and desktop main process.
 */
export function normalizeBrowserWaitForTimeoutMs(value: unknown): number {
  const parsed =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && value.trim() !== ''
        ? Number(value)
        : Number.NaN
  if (!Number.isFinite(parsed) || parsed <= 0) return BROWSER_WAIT_FOR_DEFAULT_TIMEOUT_MS
  return Math.min(parsed, BROWSER_WAIT_FOR_MAX_TIMEOUT_MS)
}

/** Client execution budget, including authorization, native queueing, and result delivery. */
export function browserToolRendererTimeoutMs(
  tool: CurrentBrowserToolName,
  params: Record<string, unknown> = {}
): number {
  switch (tool) {
    case 'browser_navigate':
    case 'browser_open_url':
    case 'browser_go_back':
    case 'browser_go_forward':
    case 'browser_reload':
    case 'browser_open_tab':
    case 'browser_switch_tab':
    case 'browser_upload_file':
    case 'browser_save_download':
    case 'browser_batch':
    case 'browser_fill_saved_login': // May wait on the user to allow signing in to the site.
      return BROWSER_NAVIGATION_RENDERER_TIMEOUT_MS
    case 'browser_wait_for':
      return (
        BROWSER_TOOL_QUEUE_WAIT_TIMEOUT_MS +
        normalizeBrowserWaitForTimeoutMs(params.timeoutMs) +
        BROWSER_WAIT_FOR_RENDERER_GRACE_MS
      )
    default:
      return BROWSER_TOOL_QUEUE_WAIT_TIMEOUT_MS + 30_000
  }
}

const BROWSER_THEMES = ['system', 'light', 'dark'] as const

/** Sim appearance preference mirrored into browser-tab media queries. */
export type BrowserTheme = (typeof BROWSER_THEMES)[number]

/** How a native browser shortcut should focus Sim's renderer-owned omnibox. */
export type BrowserOmniboxFocusMode = 'select' | 'clear'

const BROWSER_TOOL_NAME_SET: ReadonlySet<string> = new Set(BROWSER_TOOL_NAMES)
const CURRENT_BROWSER_TOOL_NAME_SET: ReadonlySet<string> = new Set(CURRENT_BROWSER_TOOL_NAMES)
const BROWSER_THEME_SET: ReadonlySet<string> = new Set(BROWSER_THEMES)

export function isBrowserToolName(name: string): name is BrowserToolName {
  return BROWSER_TOOL_NAME_SET.has(name)
}

/** True only for browser tools the current model catalog may execute. */
export function isCurrentBrowserToolName(name: string): name is CurrentBrowserToolName {
  return CURRENT_BROWSER_TOOL_NAME_SET.has(name)
}

/**
 * Which browser tools only observe the page (read it, list it, wait on it) and never act on it.
 * Repeating one cannot cause a side effect, and one can never collide with what the user is doing.
 */
export const BROWSER_TOOL_OBSERVES_ONLY = {
  browser_navigate: false,
  browser_open_url: false,
  browser_go_back: false,
  browser_go_forward: false,
  browser_reload: false,
  browser_open_tab: false,
  browser_switch_tab: false,
  browser_close_tab: false,
  browser_list_tabs: true,
  browser_list_sessions: true,
  browser_list_downloads: true,
  browser_save_download: false,
  browser_wait_for: true,
  browser_snapshot: true,
  browser_find: true,
  browser_read_text: true,
  browser_screenshot: true,
  browser_extract: true,
  browser_click: false,
  browser_click_at: false,
  browser_type: false,
  browser_fill_form: false,
  browser_batch: false,
  browser_insert_text: false,
  browser_press_key: false,
  browser_scroll: false,
  browser_select_option: false,
  browser_set_checked: false,
  browser_upload_file: false,
  browser_hover: false,
  browser_drag: false,
  browser_zoom: false,
  browser_fill_saved_login: false,
  browser_request_takeover: false,
} as const satisfies Readonly<Record<BrowserToolName, boolean>>

export function isBrowserTheme(value: unknown): value is BrowserTheme {
  return typeof value === 'string' && BROWSER_THEME_SET.has(value)
}

/** The result of one browser tool invocation, as returned over the bridge. */
export interface BrowserToolResponse {
  ok: boolean
  result?: unknown
  error?: string
}

/**
 * Where the browser panel currently sits inside the Sim window, in CSS
 * pixels relative to the page viewport. The main process positions the
 * embedded browser view over this rect; null means the panel is not visible
 * and the view should be hidden.
 */
export interface BrowserPanelBounds {
  x: number
  y: number
  width: number
  height: number
}

/**
 * How the panel's rect derives from the window's viewport, so the shell can
 * re-evaluate it during a live window resize instead of holding a measured
 * rect that is one frame stale.
 *
 * The renderer declares the rule; the shell only evaluates it. That direction
 * matters: the shell once *assumed* a rule (right-anchored at constant width)
 * and was wrong by half the window's travel whenever the panel was fractional.
 *
 * `widthRatio` is the only thing the shell cannot work out for itself, so it is
 * the only rule carried here. Everything else — the width residual, the right
 * inset, the top and bottom insets — the shell derives from the rect reported
 * alongside this, measured at exactly the viewport below.
 */
export interface BrowserPanelAnchor {
  /** Viewport size (CSS px) the companion rect was measured at. */
  viewportWidth: number
  viewportHeight: number
  /**
   * How much the panel's width changes per pixel of viewport width: 0.5 while
   * the panel takes half the chat area, 1 while it takes all of it (expanded, or
   * on a phone).
   *
   * A rate, deliberately, not a share of the viewport — the panel is part of a
   * parent box that excludes the sidebar, so its width is not 0.5 * viewport.
   * The rate is what holds regardless, because that sidebar is a constant across
   * a window resize, and the residual the shell derives absorbs the difference.
   */
  widthRatio: number
}

/**
 * How the shell returns a snapshot's pixels. A shell that predates `png`
 * ignores the request and returns `dataUrl`.
 */
export type BrowserPanelSnapshotEncoding = 'data-url' | 'png'

/**
 * Pixel-exact browser frame displayed during a renderer-owned toolbar menu.
 * The native page stays visible until this frame has painted, then the shell
 * hides it without changing its bounds or compositor attachment.
 */
export interface BrowserPanelSnapshot {
  /** The frame as a data URL; absent when `png` carries it. */
  dataUrl?: string
  /** The frame's lossless PNG bytes, when the caller asked for `png` encoding. */
  png?: Uint8Array<ArrayBuffer>
  tabId: string
  zoomPercent: number
  /** Chat scope that owns the captured tab. */
  scopeId: string
  /**
   * Exact native-view rectangle in the Sim renderer's viewport CSS pixels.
   *
   * The native surface is integer-positioned in Electron DIP, while its React
   * host can end on fractional CSS pixels. Rendering the replacement at this
   * viewport rectangle avoids clipping or stretching it to the host box.
   * Optional for compatibility with installed shells from before this field.
   */
  viewportBounds?: BrowserPanelBounds
}

/**
 * Browser-chrome commands from the panel header (URL bar, back/forward,
 * reload), the resource tab strip (`switch-tab`, `close-tab`), plus the legacy
 * `takeover-done` action retained for persisted `browser_request_takeover`
 * cards. Page interactions need no protocol — the user acts on the real
 * embedded page directly, and its right-click menu is native and lives
 * entirely in the shell.
 */
export interface BrowserPanelAction {
  action:
    | 'navigate'
    | 'reload'
    /** Stops the active tab's load. Renderers send it only to shells that list it in `optionalPanelActions`. */
    | 'stop'
    | 'back'
    | 'forward'
    /** Fallback for installed shells that predate the acknowledged `openTab` bridge call. */
    | 'new-tab'
    | 'switch-tab'
    | 'close-tab'
    | 'print'
    | 'zoom-in'
    | 'zoom-out'
    | 'zoom-reset'
    | 'respond-media-permission'
    /** Compatibility response for installed shells with the retired navigation gate. */
    | 'respond-site-permission'
    | 'takeover-done'
    /**
     * Declares that this renderer shows page dialogs. Until it arrives, the
     * shell keeps answering them itself, so an older renderer never leaves a
     * page blocked on a dialog nobody can see. With `pagePrompts`, it also
     * declares {@link BrowserPageState.prompt} and
     * {@link BrowserPageState.appLaunchNotice}; without it the shell cancels
     * those requests at once.
     */
    | 'enable-page-dialogs'
    /** Answers {@link BrowserPageState.dialog}; `allowed` is Leave. */
    | 'respond-dialog'
    /**
     * Answers {@link BrowserPageState.prompt} or {@link BrowserPageState.appLaunchNotice}
     * with `response`. Installed shells without page prompts never emit one to answer.
     */
    | 'respond-prompt'
    /** Mutes or unmutes the tab named by `tabId`; `muted` is the new state. */
    | 'set-audio-muted'
    /**
     * Attaches the active page, and its current text selection if any, to the
     * owning chat through the add-to-chat event.
     */
    | 'ask-about-page'
  /** Absolute URL for `navigate` (typed into the panel's URL bar). */
  url?: string
  /** Stable tab id for `switch-tab`, `close-tab`, and `set-audio-muted`. */
  tabId?: string
  /**
   * `switch-tab` only: false when the switch mirrors a selection made outside
   * the page (the resource strip), so it must not count as the user claiming
   * the page from the agent. Older shells treat every switch as a claim.
   */
  claim?: boolean
  /** Optional free-text instruction submitted with `takeover-done`. */
  takeoverResponse?: string
  /** Exact pending permission request or dialog being answered. */
  requestId?: string
  /** User decision for a permission or dialog response. */
  allowed?: boolean
  /** `enable-page-dialogs` only: this renderer also shows page prompts. */
  pagePrompts?: boolean
  /** `respond-prompt` only: the user's answer. */
  response?: BrowserPagePromptResponse
  /** `set-audio-muted` only: whether the tab should be muted. */
  muted?: boolean
}

/**
 * The user's answer to a {@link BrowserPagePrompt} or {@link BrowserAppLaunchNotice}.
 * Anything but an accepted answer of the request's own kind is a refusal.
 */
export type BrowserPagePromptResponse =
  /**
   * `remember` marks a deliberate refusal the shell may keep for the site, such as
   * "Don't send" on a certificate picker; closing the prompt omits it and only cancels.
   */
  | { allowed: false; remember?: boolean }
  | { allowed: true; kind: 'http-auth'; username: string; password: string }
  | { allowed: true; kind: 'passkey-account' | 'client-certificate'; choiceId: string }
  /** `alwaysAllow` stops asking for this site and app until restart. */
  | { allowed: true; kind: 'external-app'; alwaysAllow: boolean }
  | { allowed: true; kind: 'app-launch-notice' }

/**
 * Credentials requested by a server for a top-level page, or by a proxy.
 * Shown only for the tab whose navigation was challenged.
 */
export interface BrowserHttpAuthPrompt {
  requestId: string
  kind: 'http-auth'
  /** Scheme, host, and port of the server, or host and port of a proxy. */
  origin: string
  proxy: boolean
  /** The credentials would cross an unencrypted connection. */
  insecure: boolean
  /** The previous credentials were rejected. */
  retry: boolean
}

interface BrowserPasskeyAccount {
  /** The credential id the shell resolves the choice by. */
  id: string
  name: string
  displayName: string
}

/** A passkey sign-in asking which of the authenticator's accounts to use. */
export interface BrowserPasskeyPrompt {
  requestId: string
  kind: 'passkey-account'
  relyingPartyId: string
  accounts: BrowserPasskeyAccount[]
}

interface BrowserClientCertificate {
  /** Certificate fingerprint; the shell resolves the choice by it. */
  id: string
  subject: string
  issuer: string
  /** Expiry, in milliseconds since the epoch. */
  expiresAt: number
}

/** A site asking which client certificate, if any, identifies the user. */
export interface BrowserClientCertificatePrompt {
  requestId: string
  kind: 'client-certificate'
  /** Host and port of the server asking. */
  host: string
  certificates: BrowserClientCertificate[]
}

/** A page the user just interacted with asks to open another app. */
export interface BrowserExternalAppPrompt {
  requestId: string
  kind: 'external-app'
  /** Origin of the page that asked. */
  origin: string
  /** The app the operating system would open. */
  appName: string
  /** Only secure origins may be remembered. */
  canAlwaysAllow: boolean
}

/** A decision the page is waiting on, owned by the user and never by the agent. */
export type BrowserPagePrompt =
  | BrowserHttpAuthPrompt
  | BrowserPasskeyPrompt
  | BrowserClientCertificatePrompt
  | BrowserExternalAppPrompt

/**
 * A page asked to open another app without a recent click in it. Shown
 * passively; nothing opens unless the user chooses Open.
 */
export interface BrowserAppLaunchNotice {
  requestId: string
  origin: string
  appName: string
}

/** A leave-site decision awaiting the user's answer in browser chrome. */
export interface BrowserPageDialog {
  requestId: string
  kind: 'beforeunload'
}

export type BrowserMediaDevice = 'microphone' | 'camera'

/** One document-scoped media request awaiting an explicit user decision. */
export interface BrowserMediaPermissionRequest {
  requestId: string
  origin: string
  devices: BrowserMediaDevice[]
}

/** Legacy navigation request emitted only by installed shells with per-task site consent. */
export interface BrowserSitePermissionRequest {
  requestId: string
  /** Exact tab whose suspended request will be resumed or cancelled. */
  tabId: string
  /** Destination origin only; credentials, paths, query strings, and fragments are excluded. */
  origin: string
}

/** Live state of the active page, pushed to the panel header. */
export interface BrowserPageState {
  tabId: string
  /** Chat scope that owns this page. */
  scopeId: string
  url: string
  title: string
  loading: boolean
  canGoBack: boolean
  canGoForward: boolean
  /** Recoverable problem replacing the native page surface. Optional for older shells. */
  issue?: BrowserPageIssue
  /** Main-frame media request awaiting a renderer-owned permission prompt. */
  mediaPermissionRequest?: BrowserMediaPermissionRequest
  /** Legacy request from installed shells that still require a site-origin prompt. */
  sitePermissionRequest?: BrowserSitePermissionRequest
  /** Page dialog awaiting the user's answer. Optional for older shells. */
  dialog?: BrowserPageDialog
  /** Sign-in or app-launch decision awaiting the user. Optional for older shells. */
  prompt?: BrowserPagePrompt
  /** Passive offer to open another app. Optional for older shells. */
  appLaunchNotice?: BrowserAppLaunchNotice
}

/**
 * A page load Sim refused on purpose: an address on a private or internal
 * network, one carrying a password the agent filled, or a form (or a redirect
 * that keeps its body) sent between Sim and another site, which run in
 * separate browser sessions.
 */
export type BrowserNavigationRefusal =
  'private-network' | 'password-in-address' | 'cross-session-form'

/** A recoverable top-level page problem rendered by Sim instead of a blank native view. */
export type BrowserPageIssue =
  | {
      kind: 'load-error'
      /** Chromium network error number, such as -102 for connection refused. */
      code: number
      /** Chromium network error name, such as ERR_CONNECTION_REFUSED. */
      description: string
      /** The attempted URL, which may never have committed in WebContents. */
      url: string
      /**
       * Why Sim itself refused the load, when it did. Optional for older shells,
       * which report the refusal only as ERR_BLOCKED_BY_CLIENT.
       */
      refusal?: BrowserNavigationRefusal
    }
  | {
      kind: 'crashed'
      /** Chromium renderer exit reason, such as crashed or oom. */
      reason: string
      url: string
    }
  | {
      kind: 'unresponsive'
      url: string
    }

/**
 * One find-in-page request against the active tab. Backed by Chromium's own
 * find, so behaviour matches Chrome exactly — this only carries the query and
 * which way to step.
 */
export interface BrowserFindRequest {
  query: string
  /**
   * True starts a fresh search and highlights every match; false steps to the
   * next/previous match of the search already running. This deliberately names
   * Electron's otherwise-confusing `findNext` option by what it actually does.
   */
  newSession: boolean
  /** Direction for a follow-up step. Ignored when starting a fresh search. */
  forward: boolean
}

/**
 * Match counts for the running find, pushed as Chromium resolves them. The
 * counts are asynchronous and arrive in several updates per request, so the
 * renderer must not expect one reply per {@link BrowserFindRequest}.
 */
export interface BrowserFindResult {
  /** 1-based index of the highlighted match, or 0 before one is chosen. */
  activeMatchOrdinal: number
  /** Total matches on the page; 0 means the query is not present. */
  matches: number
  /**
   * Whether the find has settled. Chromium streams provisional counts while a
   * long page is still being scanned; only a final update is worth showing as
   * a definitive "no results".
   */
  final: boolean
}

/** Summary of one live page in the desktop agent browser. */
export interface BrowserTabState {
  tabId: string
  url: string
  title: string
  loading: boolean
  active: boolean
  /** Recoverable problem currently replacing this tab's native page surface. */
  issue?: BrowserPageIssue
  /** The page is playing sound. Optional for older shells. */
  audible?: boolean
  /** The user muted this tab. Optional for older shells. */
  muted?: boolean
}

/** Complete live tab list pushed by the desktop shell. */
export interface BrowserTabsState {
  tabs: BrowserTabState[]
  activeTabId: string | null
  /** Tab currently driven by the agent when it differs from the user's visible tab. */
  automationTabId?: string | null
  /** True while a browser tool is actively driving that tab. */
  automationActive?: boolean
  /** True while automation is paused for the user on this tab. */
  automationNeedsAttention?: boolean
  /** Chat scope that owns this tab set. */
  scopeId: string
}

/**
 * Why the desktop shell believes a website may have an authenticated session.
 * Neither signal is proof: the live page must always be checked before acting.
 */
export type BrowserSessionEvidence = 'sign-in-completed' | 'cookies'

/**
 * Privacy-preserving summary of one possible authenticated website. Cookie
 * names, values, paths, account identifiers, and page history never cross the
 * desktop bridge.
 */
export interface BrowserKnownSession {
  hostname: string
  evidence: BrowserSessionEvidence
  lastObservedAt: string
}

export interface BrowserKnownSessionsState {
  sessions: BrowserKnownSession[]
}

/**
 * Recently visited websites, newest first: hostname, visit time, whether the last visit was over
 * plain HTTP (`insecure`, set only when true), and its port when it wasn't the scheme's default
 * (absent from shells that predate it). Paths, titles, and session evidence never cross the
 * desktop bridge.
 */
export interface BrowserRecentSitesState {
  sites: Array<{ hostname: string; lastVisitedAt: string; insecure?: boolean; port?: number }>
}

/** Longest query sent to search; Google ignores anything past its own limit anyway. */
const MAX_SEARCH_QUERY_LENGTH = 2_048

/** The Google results page the omnibox and the page menu both search. */
export function googleSearchUrl(query: string): string {
  let cut = query.trim().slice(0, MAX_SEARCH_QUERY_LENGTH)
  // A lone high surrogate left by the cut would make encodeURIComponent throw.
  if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
  return `https://www.google.com/search?q=${encodeURIComponent(cut)}`
}

export const BROWSER_DATA_KINDS = ['cookies', 'site-data', 'cache'] as const

/**
 * A kind of browsing data the user can clear independently.
 *
 * Downloads are deliberately absent because their files and per-chat transfer
 * history have a separate lifecycle from Chromium browsing-data removal.
 * Saved passwords are absent too — they are a separate, explicit action.
 */
export type BrowserDataKind = (typeof BROWSER_DATA_KINDS)[number]

const BROWSER_DATA_KIND_SET: ReadonlySet<string> = new Set(BROWSER_DATA_KINDS)

export function isBrowserDataKind(value: unknown): value is BrowserDataKind {
  return typeof value === 'string' && BROWSER_DATA_KIND_SET.has(value)
}
