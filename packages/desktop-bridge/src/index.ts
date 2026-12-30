import type {
  ComputerUseNativeError,
  ComputerUseResult,
  ComputerUseWithAppCommandsInput,
} from './computer-use.generated'
import type { DesktopLocalFileRequest, DesktopLocalFileResponse } from './local-files'

export type {
  DesktopLocalFileEntry,
  DesktopLocalFileManifest,
  DesktopLocalFileRead,
  DesktopLocalFileRequest,
  DesktopLocalFileResponse,
} from './local-files'

import type {
  BrowserDataKind,
  BrowserFindRequest,
  BrowserFindResult,
  BrowserKnownSessionsState,
  BrowserOmniboxFocusMode,
  BrowserPageState,
  BrowserPanelAction,
  BrowserPanelAnchor,
  BrowserPanelBounds,
  BrowserPanelSnapshot,
  BrowserPanelSnapshotEncoding,
  BrowserTabsState,
  BrowserTheme,
  BrowserToolName,
  BrowserToolResponse,
} from '@sim/browser-protocol'
import type {
  ScopedTerminalCommandEvent,
  ScopedTerminalTabsState,
  TerminalOperation,
  TerminalStartOptions,
  TerminalToolArgs,
  TerminalToolResponse,
} from '@sim/terminal-protocol'

const PENDING_DESKTOP_SCOPE_PREFIX = 'pending:' as const

/** Renderer budget for native authorization, app approval, queueing, and execution. */
export const COMPUTER_USE_TOOL_TIMEOUT_MS = 90_000

/** Native work is bound to the server-authorized chat and tool call. */
export interface ComputerUseActivity {
  toolCallId: string
  scopeId: string
  bundleId?: string
  appName?: string
  action: string
  startedAt: number
  stopShortcutAvailable?: boolean
}

/** Device permissions are independent of the server rollout flag. */
export interface ComputerUseStatus {
  supported: boolean
  enabled: boolean
  /** The app-data permissions are absent in shells without app commands. */
  permissions: {
    accessibility: boolean
    screenCapture: boolean
    reminders?: boolean
    calendars?: boolean
    contacts?: boolean
  }
  activeAction: ComputerUseActivity | null
  /** Whether a first use of each app needs approval; absent in older shells, which always ask. */
  askForApps?: boolean
}

export interface ComputerUseAppPermission {
  bundleId: string
  displayName: string
}

/** Preserve native dispatch certainty as data across Electron's error serialization boundary. */
export interface ComputerUseToolFailure {
  kind: 'error'
  error: ComputerUseNativeError
}

/** Only validated helper replies may carry a confirmed pre-dispatch failure. */
export class ComputerUseError extends Error {
  constructor(readonly details: ComputerUseNativeError) {
    super(details.message)
    this.name = 'ComputerUseError'
  }
}

/** The macOS privacy permissions Computer Use can ask for. */
export const COMPUTER_USE_PERMISSIONS = [
  'accessibility',
  'screenCapture',
  'reminders',
  'calendars',
  'contacts',
] as const
export type ComputerUsePermission = (typeof COMPUTER_USE_PERMISSIONS)[number]

export function isComputerUsePermission(value: unknown): value is ComputerUsePermission {
  return COMPUTER_USE_PERMISSIONS.some((permission) => permission === value)
}

/** What the calling web app can parse in a Computer Use reply. */
export interface ComputerUseExecuteOptions {
  nodeState?: boolean
}

/** Optional so a new web deployment remains compatible with older desktop shells. */
interface SimDesktopComputerUseApi {
  /**
   * An element keeps its id across observations of the same app process, so an action's observation
   * can list only what changed. Absent in older shells, whose ids are positional.
   */
  stableElementIds?: true
  /** The computer tool accepts typed app commands (reminders); absent in older shells. */
  appCommands?: true
  /** Current activity without starting the helper; absent in older shells. */
  getActivity?(): Promise<ComputerUseActivity | null>
  getStatus(): Promise<ComputerUseStatus>
  setEnabled(enabled: boolean): Promise<ComputerUseStatus>
  requestPermission(permission: ComputerUsePermission): Promise<ComputerUseStatus>
  /** Absent in older shells, which always ask before a first use of each app. */
  setAskForApps?(ask: boolean): Promise<ComputerUseStatus>
  listAppPermissions(): Promise<ComputerUseAppPermission[]>
  revokeApp(bundleId: string): Promise<void>
  /**
   * `options.nodeState` says this web app parses nodes' selected, expanded and checked fields; without
   * it a newer shell leaves them out, so an older (self-hosted) web app's strict parse still accepts
   * the reply. Older shells ignore the argument.
   */
  executeTool(
    toolCallId: string,
    params: ComputerUseWithAppCommandsInput,
    options?: ComputerUseExecuteOptions
  ): Promise<ComputerUseResult | ComputerUseToolFailure>
  cancel(toolCallId?: string): Promise<void>
  onActivity(callback: (activity: ComputerUseActivity | null) => void): () => void
}

/** Boolean results preserve compatibility with older installed desktop shells. */
export type TerminalPasteResult = boolean | 'too-large'

const DESKTOP_SCOPE_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const PENDING_DESKTOP_SCOPE_PATTERN = /^pending:[A-Za-z0-9_-]{1,128}$/

/** True for a durable chat id or the provisional id used while creating one. */
export function isDesktopScopeId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    (DESKTOP_SCOPE_PATTERN.test(value) || PENDING_DESKTOP_SCOPE_PATTERN.test(value))
  )
}

export function isPendingDesktopScopeId(scopeId: string): boolean {
  return scopeId.startsWith(PENDING_DESKTOP_SCOPE_PREFIX)
}

/**
 * The agent-terminal surface of the preload bridge. Real PTYs run in the
 * Electron main process; the renderer paints their bytes with xterm.js and
 * forwards keystrokes back. Several terminals can be open at once, each its own
 * shell, and the user and the agent share them — so working directory and
 * environment stay consistent between the two.
 */
export interface SimDesktopTerminalApi {
  /**
   * Materializes a chat's saved shells without opening one for a chat that
   * had none. Optional for compatibility with installed shells that only
   * restored when the terminal panel started.
   */
  restoreScope?(scopeId: string): Promise<ScopedTerminalTabsState>
  /**
   * Opens the first terminal, or adopts the chat's saved shells. Only shells
   * without {@link restoreScope} still expose it; newer ones restore on
   * activation and open shells one at a time.
   */
  start?(options: TerminalStartOptions, scopeId: string): Promise<ScopedTerminalTabsState>
  /**
   * Execute one terminal operation. Resolves with the outcome; never rejects
   * for tool-level failures (those ride `ok: false`).
   */
  executeTool(
    toolCallId: string,
    operation: TerminalOperation,
    args: TerminalToolArgs,
    scopeId: string
  ): Promise<TerminalToolResponse>
  /** Forward the user's keystrokes to one terminal's PTY. */
  write(terminalId: string, data: string, scopeId: string): void
  /**
   * Paste the system clipboard into one terminal's PTY.
   *
   * The text is read in the main process rather than handed over by the caller:
   * Electron removed the `clipboard` module from renderers precisely so page
   * content cannot reach the clipboard, and it means a compromised renderer can
   * only replay what the user already copied instead of choosing the bytes.
   * Resolves false when the clipboard held nothing to paste.
   */
  paste(terminalId: string, scopeId: string): Promise<TerminalPasteResult>
  resize(terminalId: string, cols: number, rows: number, scopeId: string): void
  /** Open an additional terminal and make it active. */
  openTerminal(cwd: string | undefined, scopeId: string): Promise<ScopedTerminalTabsState>
  /**
   * Show a terminal. `claim: false` mirrors a resource-strip selection without
   * recording the shell as the user's own; older shells treat every switch as a claim.
   */
  switchTerminal(
    terminalId: string,
    scopeId: string,
    options?: { claim?: boolean }
  ): Promise<ScopedTerminalTabsState>
  /** Move a terminal to its final position. Optional for older installed shells. */
  reorderTerminal?(
    terminalId: string,
    targetIndex: number,
    scopeId: string
  ): Promise<ScopedTerminalTabsState>
  closeTerminal(terminalId: string, scopeId: string): Promise<ScopedTerminalTabsState>
  getTabs(scopeId: string): Promise<ScopedTerminalTabsState>
  /** Makes a chat's terminal group the renderer-visible group. */
  activateScope(scopeId: string): Promise<ScopedTerminalTabsState>
  /** Moves a pending new-chat terminal group onto its assigned chat id. */
  migrateScope(fromScopeId: string, toScopeId: string): Promise<ScopedTerminalTabsState>
  /** Abandons a provisional new-chat terminal group and its fresh shells. */
  disposeScope(scopeId: string): Promise<boolean>
  /** Stops a soft-deleted chat's shells while retaining its restart descriptor. */
  suspendScope(scopeId: string): Promise<boolean>
  /** Subscribe to PTY output batches. Returns an unsubscribe function. */
  onData(callback: (terminalId: string, data: string, scopeId: string) => void): () => void
  /**
   * Everything already on a terminal's screen, for a new view to paint itself
   * from. Pulled per view so the repaint cannot be aimed at the wrong set of
   * subscribers, or at none at all.
   */
  getScrollback(terminalId: string, scopeId: string): Promise<string>
  /** Forget retained output for one terminal. */
  clearScrollback(terminalId: string, scopeId: string): Promise<boolean>
  /**
   * Reports whether the visible terminal panel owns resource shortcuts, so a
   * transient DOM blur cannot turn Cmd-W into a window-level command.
   */
  setFocused(focused: boolean, scopeId: string): void
  /** Reports whether this renderer is currently displaying the terminal resource. */
  setVisible?(visible: boolean, scopeId: string): void
  /**
   * The user finishing a handoff — the hand-back chip on the waiting tool row.
   */
  finishHandoff(terminalId: string, scopeId: string): void
  /** Subscribe to the open-terminal list and which one is active. */
  onTabs(callback: (state: ScopedTerminalTabsState) => void): () => void
  /** Subscribe to command start/end, used for agent attribution in the panel. */
  onCommand(callback: (event: ScopedTerminalCommandEvent) => void): () => void
  /** Subscribe to focus-routed terminal commands from desktop menu accelerators. */
  onShortcutCommand(
    callback: (command: TerminalShortcutCommand, scopeId: string, terminalId?: string) => void
  ): () => void
  /** Subscribe when the device-wide terminal zoom baseline changes. */
  onDefaultZoomChanged(callback: (zoom: DesktopZoomPercent) => void): () => void
  /** Subscribe when a task's live PTYs are stopped but its restart descriptor is retained. */
  onScopeSuspended(callback: (scopeId: string) => void): () => void
}

/**
 * The browser-agent surface of the preload bridge. Tools execute in the
 * Electron main process against the desktop app's built-in agent browser — a
 * persistent-profile browser view embedded in the main Sim window, positioned
 * over the chat's browser panel so the user interacts with the real page.
 */
export interface SimDesktopBrowserAgentApi {
  /** New shells can atomically force-hide a native page before renderer effects paint. */
  readonly supportsAtomicPanelOcclusion?: true
  /**
   * Panel actions newer than the original set that this shell handles. Older
   * shells ignore an unknown action, so the renderer only offers a control
   * that needs one when the shell lists it here.
   */
  readonly optionalPanelActions?: readonly BrowserPanelAction['action'][]
  /**
   * Present on shells that run `browser_fill_saved_login`, so the server offers
   * that tool only to them.
   */
  readonly savedLoginFill?: true
  /**
   * Confirms that this renderer can present and answer legacy site-origin prompts.
   * Only installed shells with the retired per-task navigation gate expose this.
   */
  registerSitePermissionPromptSupport?(): void
  /**
   * Execute one browser tool. Resolves with the tool's outcome; never
   * rejects for tool-level failures (those ride `ok: false`).
   */
  executeTool(
    toolCallId: string,
    tool: BrowserToolName,
    params: Record<string, unknown>,
    scopeId: string
  ): Promise<BrowserToolResponse>
  /** Cancel one exact in-flight tool. Optional for compatibility with older shells. */
  cancelTool?(toolCallId: string, scopeId: string): Promise<boolean>
  /** Cancel the currently active tool in a scope after renderer state was lost. */
  cancelActiveTool?(scopeId: string): Promise<boolean>
  /** Browser-chrome commands from the panel (URL bar, back, reload, takeover hand-back). */
  panelAction(action: BrowserPanelAction, scopeId: string): void
  /**
   * Create and activate a blank tab, returning the authoritative list.
   * Optional for compatibility with installed shells that predate acknowledged tab creation.
   */
  openTab?(scopeId: string): Promise<BrowserTabsState>
  /** Atomically creates a user-owned tab and grants/navigates its exact destination origin. */
  openUrl?(url: string, scopeId: string): Promise<BrowserTabsState>
  /** Makes a chat's browser tab set the renderer-visible set. */
  activateScope(scopeId: string): Promise<BrowserTabsState>
  /** Materializes a lazily activated chat's persisted tabs without showing its panel. */
  restoreScope(scopeId: string): Promise<BrowserTabsState>
  /** Moves a pending new-chat browser set onto its assigned chat id. */
  migrateScope(fromScopeId: string, toScopeId: string): Promise<BrowserTabsState>
  /** Abandons a provisional new-chat browser set and its local descriptor. */
  disposeScope(scopeId: string): Promise<boolean>
  /** Closes a soft-deleted chat's live pages while retaining its restart descriptor. */
  suspendScope(scopeId: string): Promise<boolean>
  /**
   * Move a live tab to a final list index, mirroring the resource strip.
   * Optional for compatibility with installed shells that predate strip-owned order.
   */
  reorderTab?(tabId: string, targetIndex: number, scopeId: string): void
  /**
   * Report where the browser panel sits in the window (CSS pixels relative
   * to the viewport), or null when the panel is hidden/unmounted. The main
   * process keeps the embedded view glued to this rect.
   *
   * `anchor` declares how that rect derives from the viewport so the shell can
   * re-evaluate it mid-resize rather than hold a stale rect; null falls back to
   * the measured rect alone.
   */
  setPanelBounds(
    bounds: BrowserPanelBounds | null,
    anchor: BrowserPanelAnchor | null,
    scopeId: string
  ): void
  /** Capture the current page before opening renderer-owned UI above it. */
  capturePanelSnapshot(
    scopeId: string,
    encoding?: BrowserPanelSnapshotEncoding
  ): Promise<BrowserPanelSnapshot | null>
  /** Hide/reveal the native page after its replacement frame has painted. */
  setPanelOccluded(occluded: boolean, scopeId: string, force?: boolean): Promise<boolean>
  /** Report whether renderer-owned browser chrome owns the user's interaction context. */
  setPanelFocused(focused: boolean, scopeId: string): void
  /** Mirror Sim's light/dark/system preference into embedded pages. */
  setTheme(theme: BrowserTheme): void
  /**
   * Focus requests emitted by native tabs for browser-level keyboard
   * shortcuts such as Mod+L and Mod+T.
   */
  onFocusOmnibox(callback: (mode: BrowserOmniboxFocusMode, scopeId: string) => void): () => void
  /**
   * Run Chromium's find-in-page against the active tab. Results do not come
   * back from this call — they stream through {@link onFindResult}.
   */
  find(request: BrowserFindRequest, scopeId: string): void
  /**
   * Stop the running find and clear its highlights. `focusPage` hands keyboard
   * focus back to the page, for the user dismissing the bar; omit it when the
   * bar is going away because the panel is.
   */
  stopFind(focusPage: boolean, scopeId: string): void
  /**
   * Mod+F pressed while the embedded page had focus, which the renderer never
   * sees as a key event. Opening the find bar is the renderer's job either
   * way, so both entry paths land on the same handler.
   */
  onOpenFind(callback: (scopeId: string) => void): () => void
  /**
   * The shell dismissing the find bar — the active tab navigated away from the
   * document the find was run against, or the user switched tabs.
   */
  onCloseFind(callback: (scopeId: string) => void): () => void
  /** Match counts for the running find, as Chromium resolves them. */
  onFindResult(callback: (result: BrowserFindResult, scopeId: string) => void): () => void
  /** Subscribe to live page state for the panel header. Returns an unsubscribe function. */
  onPageState(callback: (state: BrowserPageState) => void): () => void
  /** Read the current live tab list. */
  getTabsState(scopeId: string): Promise<BrowserTabsState>
  /** Read a privacy-preserving hint of websites that may have a usable session. */
  getKnownSessions(): Promise<BrowserKnownSessionsState>
  /**
   * Live search completions for the omnibox. Optional while installed shells
   * that predate search suggestions remain supported.
   */
  getSearchSuggestions?(query: string): Promise<string[]>
  /**
   * Erase browsing data from the dedicated profile and resolve the resulting
   * session list. Pass the kinds to clear; omit for all of them. Saved
   * passwords are never included — deleting those is a separate action.
   */
  clearBrowsingData(kinds?: readonly BrowserDataKind[]): Promise<BrowserKnownSessionsState>
  /** Recent downloads owned by one chat's isolated browser session. */
  getDownloadsState(scopeId: string): Promise<BrowserDownloadsState>
  /** Opens the native recent-downloads menu at a point in the app window. */
  showDownloadsMenu(anchor: { x: number; y: number }, scopeId: string): Promise<boolean>
  /** Opens the native browser overflow menu at a point in the app window. */
  showToolbarMenu(anchor: { x: number; y: number }, scopeId: string): Promise<boolean>
  /** Reveals one completed download in Finder or the platform file manager. */
  showDownloadInFolder(downloadId: string, scopeId: string): Promise<boolean>
  /** Subscribe to download starts, progress, and completion for the active chat. */
  onDownloadsState(callback: (state: BrowserDownloadsState) => void): () => void
  /** Subscribe to settings/navigation actions chosen from the native toolbar menu. */
  onToolbarCommand(callback: (command: BrowserToolbarCommand, scopeId: string) => void): () => void
  /** Subscribe when selected page text is attached to the owning chat input. */
  onAddToChat(callback: (payload: BrowserAddToChatPayload) => void): () => void
  /**
   * Subscribe when the user asks about a whole page with nothing selected.
   * Optional for installed shells that predate Ask About This Page.
   */
  onAddPageToChat?(callback: (page: BrowserPageReference) => void): () => void
  /** Subscribe when the device-level browser appearance preference changes. */
  onAppearanceThemeChanged(callback: (theme: DesktopAppearanceTheme) => void): () => void
  /** Subscribe to live tab-list changes. */
  onTabsState(callback: (state: BrowserTabsState) => void): () => void
  /**
   * Subscribe to session liveness changes (false when the browser session
   * ends). Returns an unsubscribe function.
   */
  onSessionStatus(callback: (alive: boolean, scopeId: string) => void): () => void
  /** Subscribe when a task's live pages close but its restart descriptor is retained. */
  onScopeSuspended(callback: (scopeId: string) => void): () => void
  /**
   * Subscribe to whether this window's panel is refused the native browser
   * because another window holds it. Optional for shells that predate it.
   */
  onPanelDisplaced?(callback: (displaced: boolean, scopeId: string) => void): () => void
}

type BrowserDownloadState = 'progressing' | 'completed' | 'interrupted' | 'cancelled'

/** Safe renderer metadata for a native browser download; host paths never cross the bridge. */
export interface BrowserDownloadInfo {
  id: string
  filename: string
  state: BrowserDownloadState
  receivedBytes: number
  totalBytes: number
  startedAt: string
}

/** The newest downloads for one browser scope, newest first. */
export interface BrowserDownloadsState {
  downloads: BrowserDownloadInfo[]
  scopeId: string
}

/** Renderer navigation requested by the native browser toolbar menu. */
export type BrowserToolbarCommand = 'browser-settings' | 'import' | 'passwords'

/** Live identity of one browser page, handed from the native browser to Sim. */
export interface BrowserPageReference {
  tabId: string
  /** Current public web address. Omitted for non-http(s) pages. */
  url?: string
  title?: string
  scopeId: string
}

/** Selected text and the page it came from. */
export interface BrowserAddToChatPayload extends BrowserPageReference {
  /** Selected page text, never empty. */
  text: string
}

/**
 * One browser profile found on this device.
 *
 * `id` is an opaque handle used to name the same profile back to the shell;
 * the shell resolves it against the profiles it discovered rather than
 * building a path from it. Host paths never cross this bridge.
 *
 */
export interface BrowserImportProfile {
  id: string
  /** Browser and profile together, e.g. `Arc · Microtrades`. */
  label: string
  /** Stable browser identifier, e.g. `chrome`, `arc`, `brave`. */
  browserId: string
  /** The browser's product name, e.g. `Arc`. */
  browserLabel: string
  /** The profile on its own, e.g. `Microtrades` or `Default`. */
  profileLabel: string
  /**
   * False for a browser that opens a handed-off page in whichever of its
   * profiles is in front (Arc, Dia), so a sign-in cannot be sent to one
   * profile and is offered once per browser. Absent on older shells, which
   * always open the chosen profile.
   */
  opensChosenProfile?: boolean
}

/**
 * Why an import could not run, as a coarse category. Deliberately free of
 * specifics: no host paths, profile paths, domains, or underlying OS errors.
 */
export type BrowserImportError =
  | 'unsupported-platform'
  | 'chrome-not-found'
  | 'keychain-unavailable'
  | 'keychain-item-missing'
  | 'profile-unreadable'
  | 'unsupported-schema'
  | 'nothing-imported'
  | 'vault-unavailable'
  | 'unknown'

/**
 * Outcome of a Chrome import: counts and a coarse error category only. Cookie
 * names, values, domains, and full URLs never cross the bridge — they never
 * leave the Electron main process at all.
 */
export interface BrowserImportResult {
  cookiesImported: number
  cookiesSkipped: number
  /** Present only when the import could not complete. */
  error?: BrowserImportError
}

/**
 * Local, user-initiated import of Chrome data into the built-in browser's
 * dedicated profile. macOS-only today; shells on platforms without a
 * supported importer omit the entire surface.
 *
 * The agent cannot reach this. Both methods are gated in the main process to
 * the Sim app origin, `importChromeCookies` additionally requires a live user
 * gesture, and no browser tool maps to either channel. Reading Chrome is
 * strictly read-only, and decrypted material stays in the main process.
 */
/** A site a previous import brought over, keyed by the hostname visited there. */
export interface BrowserSiteInfo {
  hostname: string
  /** Learned from the source browser's own page titles, not a built-in list. */
  name?: string
  /** The source browser's favicon, as a `data:` URL. */
  icon?: string
  /**
   * How much the site was used in the browser it came from — an aggregate for
   * ordering suggestions, never a visit time, a URL, or a sequence. Absent on
   * a record written before imports started counting.
   */
  visits?: number
  /** When Sim imported it; never the source browser's own last-visit time. */
  importedAt?: string
}

interface SimDesktopBrowserImportApi {
  /** Chrome profiles detected on this device; empty when none are readable. */
  listChromeProfiles(): Promise<BrowserImportProfile[]>
  /**
   * The sites previous imports brought over, so the omnibox has somewhere to
   * start on a browser that keeps no history of its own — and can offer
   * "Gmail" instead of `mail.google.com`.
   */
  listSites(): Promise<BrowserSiteInfo[]>
  /**
   * Copy one Chrome profile's cookies into the built-in browser, preserving
   * each cookie's security attributes. Requires an active user gesture in the
   * calling page. Resolves a count-only report; never rejects for import-level
   * failures (those ride the `error` category).
   */
  importChromeCookies(profileId?: string): Promise<BrowserImportResult>
  /**
   * Copy cookies and saved passwords in one action.
   *
   * A single call rather than two, because the macOS Keychain prompt can
   * outlive the page's transient user activation and a second gated call would
   * then be refused for a user who did nothing wrong. Each half reports its
   * own outcome, so one failing does not hide the other.
   *
   */
  importFromChrome(
    profileId?: string,
    policy?: BrowserCredentialConflictPolicy
  ): Promise<BrowserChromeImportResult>
  /**
   * Continue a sign-in in the user's own browser.
   *
   * Electron cannot complete some sign-ins that sites now prefer: iCloud
   * Keychain and Google Password Manager passkeys, the phone (hybrid/QR)
   * passkey flow, and PIN-protected security keys are Chrome-only, so the site
   * offers a passkey and then hangs. The user finishes there instead and brings
   * the session back. `continueSignIn` opens the active tab's page in the named
   * profile (the shell reads the address from the tab, never from the caller);
   * `bringSignInBack` imports only that page's registrable-domain cookies from
   * the same profile and reopens it. Both need a live user gesture; no browser
   * tool maps to any of these. Absent on older shells, which hide the feature.
   */
  continueSignIn?(profileId: string, scopeId: string): Promise<BrowserContinueSignInResult>
  /** Imports the chat's pending sign-in back. @see continueSignIn */
  bringSignInBack?(scopeId: string): Promise<BrowserBringBackResult>
  /** Drops the chat's pending sign-in. @see continueSignIn */
  cancelSignIn?(scopeId: string): Promise<void>
  /** The chat's pending sign-in, so a remounted panel can keep offering to bring it back. */
  getPendingSignIn?(scopeId: string): Promise<BrowserPendingSignIn | null>
}

/** Why a page could not be continued in another browser. */
export type BrowserContinueSignInError =
  'chrome-not-found' | 'unsupported-page' | 'launch-failed' | 'unknown'

/** A sign-in waiting in another browser to be brought back. */
export interface BrowserPendingSignIn {
  /** The registrable domain a bring-back imports, e.g. `amazon.com`. */
  site: string
  /** The browser it was continued in, e.g. `Chrome`. */
  browserLabel: string
  /**
   * True once a bring-back has imported the site. The handoff stays pending
   * until the user is done, so a sign-in the browser saved after an early
   * bring-back can still be brought back again. Absent on older shells.
   */
  broughtBack?: boolean
}

/**
 * A bring-back's import outcome. `retired` is true when a cancel, a newer
 * continue, or sign-out ended the handoff while it was being brought back:
 * nothing was written and the result should be ignored. Shells that keep the
 * handoff pending after a bring-back always set it; older shells omit it.
 */
export interface BrowserBringBackResult extends BrowserImportResult {
  retired?: boolean
}

/**
 * A page handed to another browser, or why it could not be. Neither is set when
 * a cancel or a newer continue retired the handoff while the browser launched.
 */
export interface BrowserContinueSignInResult {
  pending?: BrowserPendingSignIn
  error?: BrowserContinueSignInError
}

/** Both halves of a combined Chrome import, each with its own outcome. */
export interface BrowserChromeImportResult {
  cookies: BrowserImportResult
  passwords: BrowserPasswordImportResult
}

/** How an import should treat a credential that already exists for a site. */
export type BrowserCredentialConflictPolicy = 'keep-existing' | 'replace'

/**
 * Outcome of a password import. Counts and a coarse category only, exactly
 * like the cookie import — no origins, usernames, or passwords.
 */
export interface BrowserPasswordImportResult {
  passwordsAdded: number
  passwordsUpdated: number
  passwordsSkipped: number
  error?: BrowserImportError
}

/**
 * One saved credential as the management UI sees it. The password is
 * deliberately absent, and there is no bridge method that can produce it:
 * plaintext only ever travels from the vault to an authorized fill, inside the
 * main process.
 */
export interface BrowserCredentialMetadata {
  id: string
  origin: string
  username: string
  createdAt: string
  updatedAt: string
  source: 'chrome' | 'manual'
  /**
   * The site's icon as a `data:` URL, copied from the source browser's own
   * favicon store during import. Absent when that browser had no icon for the
   * site. Never fetched over the network — doing so would disclose the list of
   * sites the user has passwords for.
   */
  icon?: string
}

/** A saved login the user let the agent sign in with on its own site. No password. */
export interface BrowserAgentSignIn {
  origin: string
  credentialId: string
  username: string
}

/**
 * Whether the active browser tab is showing a login form that Sim holds a
 * credential for — just enough to decide whether to offer the fill affordance.
 *
 * Intentionally carries only the boolean and its opaque chat scope. Matching
 * accounts are requested separately and only in response to opening the
 * chooser, while password plaintext never crosses this bridge on the fill
 * path.
 */
export interface BrowserFillAvailability {
  available: boolean
  /** Chat scope owning the page whose availability was measured. */
  scopeId: string
}

/**
 * The saved-password surface for the built-in browser: an OS-encrypted local
 * vault plus a user-driven fill.
 *
 * The surface remains present when secure storage is unavailable and reports
 * that state through {@link SimDesktopBrowserCredentialsApi.isAvailable};
 * there is no plaintext fallback. The agent has no path to any of it:
 * management calls require the Sim app origin, filling additionally requires
 * a real user gesture, and no browser tool maps to these channels. The agent's
 * own `browser_fill_saved_login` runs entirely in the shell, behind a per-site
 * grant the user gives in a trusted prompt, and never returns a secret.
 */
interface SimDesktopBrowserCredentialsApi {
  /** False when OS-backed encryption is unavailable and passwords are disabled. */
  isAvailable(): Promise<boolean>
  /** Saved credentials, without passwords. */
  list(): Promise<BrowserCredentialMetadata[]>
  /** Forget one credential; resolves the remaining list. */
  forget(id: string): Promise<BrowserCredentialMetadata[]>
  /** Delete every saved password; resolves the resulting empty list. */
  forgetAll(): Promise<BrowserCredentialMetadata[]>
  /**
   * Reveal one saved password so the user can read it.
   *
   * This is the only method on the entire bridge that can produce password
   * plaintext, and it is heavily conditioned: it requires an active user
   * gesture, the shell prompts for Touch ID (or a native confirmation where
   * Touch ID is unavailable, including every Windows machine) on every call, and it returns exactly one
   * password. Resolves null when the user declines or the credential is gone.
   */
  reveal(id: string): Promise<string | null>
  /**
   * Copy one saved password to the clipboard. Same authorization as
   * {@link reveal}, but the password never enters the renderer: the shell
   * writes the clipboard itself and clears it again shortly after.
   *
   * Absent on Windows, where Clipboard History and the cloud clipboard keep a
   * copy that clearing the clipboard does not remove.
   */
  copy?(id: string): Promise<boolean>
  /**
   * Copy saved passwords out of a Chrome profile into the vault. Absent where
   * browser import is unavailable (everything but macOS).
   */
  importFromChrome?(
    profileId?: string,
    policy?: BrowserCredentialConflictPolicy
  ): Promise<BrowserPasswordImportResult>
  /**
   * Ask the shell to show its native credential chooser near a point in the
   * window. Requires a user gesture. The shell performs the fill itself when
   * the user picks an account — no password or credential id comes back here.
   */
  showChooser(anchor: { x: number; y: number }, scopeId: string): Promise<boolean>
  /** Password-free options for the active scoped login form. */
  listFillOptions(scopeId: string): Promise<BrowserCredentialMetadata[]>
  /**
   * Fill one option from the latest scoped list. Requires a live user gesture;
   * the password stays in the shell and resolves only whether a fill occurred.
   */
  fill(id: string, scopeId: string): Promise<boolean>
  /** Subscribe to whether the active tab can be filled. Replays the latest scoped value. */
  onFillAvailability(
    callback: (state: BrowserFillAvailability) => void,
    scopeId: string
  ): () => void
  /** Sites the user chose never to save a password for. Absent on older shells. */
  listNeverSaved?(): Promise<string[]>
  /** Offer to save passwords on a site again; resolves the remaining list. */
  allowSaving?(origin: string): Promise<string[]>
  /** Saved logins the agent may sign in with. Absent on older shells. */
  listAgentSignIns?(): Promise<BrowserAgentSignIn[]>
  /** Stop the agent signing in with one saved login; resolves the remaining list. */
  revokeAgentSignIn?(origin: string, credentialId: string): Promise<BrowserAgentSignIn[]>
}

export interface LocalFilesystemMount {
  id: string
  name: string
  uri: string
  /** True when the encrypted grant will be restored after restarting the desktop app. */
  remembered: boolean
}

export type LocalFilesystemEntryKind = 'file' | 'directory' | 'symlink' | 'other'

export interface LocalFilesystemEntry {
  name: string
  uri: string
  kind: LocalFilesystemEntryKind
  size?: number
  modifiedAt?: string
}

interface LocalFilesystemStat {
  name: string
  uri: string
  kind: LocalFilesystemEntryKind
  size: number
  modifiedAt: string
}

interface LocalFilesystemReadResult {
  uri: string
  content: string
  startLine: number
  endLine: number
  totalLines: number
}

export interface LocalFilesystemGrepMatch {
  uri: string
  line: number
  text: string
}

export type LocalFilesystemRequest =
  | { operation: 'mount_directory' }
  | { operation: 'list_mounts' }
  | { operation: 'forget_mount'; uri: string }
  | { operation: 'reveal_mount'; uri: string }
  | { operation: 'list'; uri: string; requestId?: string }
  | {
      operation: 'glob'
      uri: string
      pattern: string
      pathPrefix?: string
      requestId?: string
    }
  | {
      operation: 'read'
      uri: string
      startLine?: number
      lineCount?: number
      requestId?: string
    }
  | {
      operation: 'grep'
      uri: string
      query?: string
      pattern?: string
      include?: string
      caseSensitive?: boolean
      maxResults?: number
      outputMode?: 'content' | 'files_with_matches' | 'count'
      lineNumbers?: boolean
      context?: number
      requestId?: string
    }
  | { operation: 'stat'; uri: string; requestId?: string }
  | { operation: 'cancel'; requestId: string }

export type LocalFilesystemData =
  | { mount: LocalFilesystemMount | null; cancelled: boolean }
  | { mounts: LocalFilesystemMount[] }
  | { forgotten: boolean }
  | { revealed: boolean }
  | { entries: LocalFilesystemEntry[]; truncated: boolean }
  | { matches: LocalFilesystemGrepMatch[]; truncated: boolean }
  | { files: string[]; truncated: boolean }
  | { counts: Array<{ uri: string; count: number }>; truncated: boolean }
  | { cancelled: boolean }
  | LocalFilesystemReadResult
  | LocalFilesystemStat

export type LocalFilesystemResponse =
  | { ok: true; data: LocalFilesystemData }
  | {
      ok: false
      code:
        | 'INVALID_REQUEST'
        | 'INVALID_URI'
        | 'MOUNT_NOT_FOUND'
        | 'NOT_FOUND'
        | 'NOT_A_FILE'
        | 'NOT_A_DIRECTORY'
        | 'FILE_TOO_LARGE'
        | 'BINARY_FILE'
        | 'ACCESS_DENIED'
        | 'CANCELLED'
        | 'IO_ERROR'
      error: string
    }

/** Outcome of an OAuth connect handoff, pushed when the browser flow finishes. */
export interface DesktopOAuthConnectResult {
  ok: boolean
  /** Source request correlated by the shell, never taken from the browser callback. */
  sourceRequestId?: string
  /** A GitHub setup selection; consumers verify current access before using it. */
  credentialId?: string
  /** OAuth error slug forwarded from the provider callback, when the flow failed. */
  error?: string
  /**
   * Chat attempt correlated by the desktop handoff, or null for a non-chat
   * connect. Absent only on older desktop shells that predate correlation.
   */
  chatAttemptId?: string | null
}

/**
 * Optional scope for an OAuth connect handoff. Chip-initiated connects carry
 * the workspace (the browser flow creates the workspace connect draft
 * server-side) and, for reconnects, the credential to rebind. Modal-initiated
 * connects carry the exact draft the app already created.
 */
export interface DesktopOAuthConnectScope {
  workspaceId?: string
  credentialId?: string
  draftId?: string
  /** Mothership credential-chip attempt to echo on desktop completion. */
  chatAttemptId?: string
}

export interface TerminalThemePalette {
  background: string
  foreground: string
  cursor: string
  cursorAccent?: string
  selectionBackground: string
  selectionForeground?: string
  black: string
  red: string
  green: string
  yellow: string
  blue: string
  magenta: string
  cyan: string
  white: string
  brightBlack: string
  brightRed: string
  brightGreen: string
  brightYellow: string
  brightBlue: string
  brightMagenta: string
  brightCyan: string
  brightWhite: string
}

export const TERMINAL_THEME_ANSI_KEYS = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'brightBlack',
  'brightRed',
  'brightGreen',
  'brightYellow',
  'brightBlue',
  'brightMagenta',
  'brightCyan',
  'brightWhite',
] as const satisfies readonly (keyof TerminalThemePalette)[]

export const TERMINAL_LIGHT_THEME = {
  background: '#fefefe',
  foreground: '#1f2328',
  cursor: '#1f2328',
  selectionBackground: '#b4d5fe',
  black: '#24292e',
  red: '#d1242f',
  green: '#1a7f37',
  yellow: '#9a6700',
  blue: '#0969da',
  magenta: '#8250df',
  cyan: '#1b7c83',
  white: '#6e7781',
  brightBlack: '#57606a',
  brightRed: '#a40e26',
  brightGreen: '#1a7f37',
  brightYellow: '#633c01',
  brightBlue: '#218bff',
  brightMagenta: '#a475f9',
  brightCyan: '#3192aa',
  brightWhite: '#8c959f',
} as const satisfies TerminalThemePalette

export const TERMINAL_DARK_THEME = {
  background: '#1b1b1b',
  foreground: '#e6edf3',
  cursor: '#e6edf3',
  selectionBackground: '#264f78',
  black: '#484f58',
  red: '#ff7b72',
  green: '#3fb950',
  yellow: '#d29922',
  blue: '#58a6ff',
  magenta: '#bc8cff',
  cyan: '#39c5cf',
  white: '#b1bac4',
  brightBlack: '#6e7681',
  brightRed: '#ffa198',
  brightGreen: '#56d364',
  brightYellow: '#e3b341',
  brightBlue: '#79c0ff',
  brightMagenta: '#d2a8ff',
  brightCyan: '#56d4dd',
  brightWhite: '#f0f6fc',
} as const satisfies TerminalThemePalette

type TerminalThemeSource = 'terminal' | 'iterm2'

export interface TerminalSelectedProfile {
  /** Stable source profile id used to restore this selection. */
  id: string
  name: string
  source: TerminalThemeSource
  /**
   * Palette used when the source does not provide appearance-specific colors.
   * Ignored once both `lightPalette` and `darkPalette` are present.
   */
  palette: TerminalThemePalette
  /** Optional palette used while Sim is in light appearance. */
  lightPalette?: TerminalThemePalette
  /** Optional palette used while Sim is in dark appearance. */
  darkPalette?: TerminalThemePalette
}

export type TerminalThemeProfile = TerminalSelectedProfile

const TERMINAL_THEME_PALETTE_KEYS: readonly (keyof TerminalThemePalette)[] = [
  'background',
  'foreground',
  'cursor',
  'selectionBackground',
  ...TERMINAL_THEME_ANSI_KEYS,
]

const TERMINAL_THEME_OPTIONAL_PALETTE_KEYS = ['cursorAccent', 'selectionForeground'] as const

const TERMINAL_THEME_COLOR_PATTERN = /^#[0-9a-f]{6}$/i

function isTerminalThemeColor(value: unknown): value is string {
  return typeof value === 'string' && TERMINAL_THEME_COLOR_PATTERN.test(value)
}

function isTerminalThemePalette(value: unknown): value is TerminalThemePalette {
  if (typeof value !== 'object' || value === null) return false
  const palette = value as Partial<TerminalThemePalette>
  return (
    TERMINAL_THEME_PALETTE_KEYS.every((key) => isTerminalThemeColor(palette[key])) &&
    TERMINAL_THEME_OPTIONAL_PALETTE_KEYS.every(
      (key) => palette[key] === undefined || isTerminalThemeColor(palette[key])
    )
  )
}

export function isTerminalSelectedProfile(value: unknown): value is TerminalSelectedProfile {
  if (typeof value !== 'object' || value === null) return false
  const candidate = value as Partial<TerminalSelectedProfile>
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    candidate.id.length <= 300 &&
    typeof candidate.name === 'string' &&
    candidate.name.length > 0 &&
    candidate.name.length <= 200 &&
    (candidate.source === 'terminal' || candidate.source === 'iterm2') &&
    isTerminalThemePalette(candidate.palette) &&
    (candidate.lightPalette === undefined || isTerminalThemePalette(candidate.lightPalette)) &&
    (candidate.darkPalette === undefined || isTerminalThemePalette(candidate.darkPalette))
  )
}

/**
 * Copies only the known profile fields, so untrusted source output and stored
 * config never carry extra keys. The single definition of a profile's shape —
 * new palette slots are added here rather than at each call site.
 */
export function cloneTerminalSelectedProfile(
  profile: TerminalSelectedProfile
): TerminalSelectedProfile {
  return {
    id: profile.id,
    name: profile.name,
    source: profile.source,
    palette: { ...profile.palette },
    ...(profile.lightPalette ? { lightPalette: { ...profile.lightPalette } } : {}),
    ...(profile.darkPalette ? { darkPalette: { ...profile.darkPalette } } : {}),
  }
}

export interface DesktopPreferences {
  /** Allows authorized local file tools to run without per-folder approval on this device. */
  fullFileAccess?: boolean
  notificationsEnabled: boolean
  notificationSounds: boolean
  notificationsOnlyWhenUnfocused: boolean
  launchAtLogin: boolean
  autoDownloadUpdates: boolean
  /** Show the Sim status item (recent chats menu) in the macOS menu bar or the Windows system tray. */
  trayEnabled: boolean
  /** Let Chat drive the built-in agent browser on this device. */
  browserEnabled: boolean
  /** Whether typing in the omnibox may request live Google search completions. */
  browserSearchSuggestionsEnabled?: boolean
  /** Let Chat run commands in local shells. */
  terminalEnabled: boolean
  /**
   * Keep the machine awake while a chat runs desktop work in the background. Optional for
   * compatibility with installed shells that predate the background executor.
   */
  preventSleepWhileRunning?: boolean
  /**
   * Global shortcut that shows or hides the quick chat window, or null when it is off. Absent
   * on installed shells that predate quick chat.
   */
  quickChatShortcut?: QuickChatShortcut | null
  /** False when another app already holds `quickChatShortcut`, so pressing it reaches that app. */
  quickChatShortcutAvailable?: boolean
  /** Present only while this person can record meetings on this device. */
  meetingShortcuts?: Record<MeetingShortcutAction, DesktopMeetingShortcut>
  /**
   * Whether meeting voices are named after who Zoom, Meet or Teams shows speaking, and whether
   * macOS lets Sim read those apps. Present only on a Mac where this person can record meetings.
   */
  meetingSpeakerNames?: { enabled: boolean; allowed: boolean }
  /**
   * Appearance used by browser pages on this device. `app` follows Sim's
   * current preference; explicit values override it.
   */
  browserTheme: DesktopAppearanceTheme
  /** Default page zoom used by current and future built-in browser tabs. */
  browserDefaultZoom: DesktopZoomPercent
  /** Folder where the built-in browser saves downloads on this device. */
  browserDownloadDirectory: string
  /** Appearance used by terminal canvases on this device. */
  terminalTheme: TerminalAppearanceTheme
  /** Default canvas zoom used by current and future built-in terminal tabs. */
  terminalDefaultZoom: DesktopZoomPercent
}

/** Accelerators the meeting shortcuts can be bound to; the user picks them in desktop settings. */
export const MEETING_SHORTCUTS = {
  /** Starts or stops recording. */
  record: ['Control+Alt+R', 'Control+Shift+R', 'Control+Alt+Command+R'],
  /** Shrinks the meeting to its pill, then hides or shows that. */
  hide: ['Control+Alt+H', 'Control+Shift+H', 'Control+Alt+Command+H'],
} as const

export type MeetingShortcutAction = keyof typeof MEETING_SHORTCUTS
export type MeetingShortcut = (typeof MEETING_SHORTCUTS)[MeetingShortcutAction][number]

export function isMeetingShortcutAction(value: unknown): value is MeetingShortcutAction {
  return value === 'record' || value === 'hide'
}

export function isMeetingShortcut(
  action: MeetingShortcutAction,
  value: unknown
): value is MeetingShortcut {
  return (MEETING_SHORTCUTS[action] as readonly unknown[]).includes(value)
}

interface DesktopMeetingShortcut {
  shortcut: MeetingShortcut | null
  /** False when another app already holds the shortcut, so pressing it reaches that app. */
  available: boolean
}

/** Accelerators the quick chat window can be bound to; the user picks one in desktop settings. */
export const QUICK_CHAT_SHORTCUTS = [
  'Alt+Space',
  'CommandOrControl+Shift+Space',
  'CommandOrControl+Shift+J',
] as const

export type QuickChatShortcut = (typeof QUICK_CHAT_SHORTCUTS)[number]

export function isQuickChatShortcut(value: unknown): value is QuickChatShortcut {
  return (QUICK_CHAT_SHORTCUTS as readonly unknown[]).includes(value)
}

export const DESKTOP_ZOOM_PERCENTS = [67, 75, 80, 90, 100, 110, 125, 150, 175, 200] as const

export type DesktopZoomPercent = (typeof DESKTOP_ZOOM_PERCENTS)[number]

export function isDesktopZoomPercent(value: unknown): value is DesktopZoomPercent {
  return typeof value === 'number' && (DESKTOP_ZOOM_PERCENTS as readonly number[]).includes(value)
}

export type DesktopZoomAction = 'in' | 'out' | 'reset'

export type TerminalShortcutCommand = 'clear' | `zoom-${DesktopZoomAction}`

const DESKTOP_ZOOM_STEP_RATIO = 1.1

/**
 * Resolves a focus-routed zoom command on any numeric scale. Browser pages
 * pass Chromium factors, while terminals pass percentage scales; sharing the
 * ladder keeps their shortcuts consistent without coupling either surface to
 * the other's units.
 */
export function resolveDesktopZoom(
  current: number,
  action: DesktopZoomAction,
  defaultZoom: number,
  bounds: Readonly<{ min: number; max: number }>
): number {
  if (action === 'reset') return defaultZoom
  const base = Number.isFinite(current) && current > 0 ? current : defaultZoom
  const next = action === 'in' ? base * DESKTOP_ZOOM_STEP_RATIO : base / DESKTOP_ZOOM_STEP_RATIO
  return Math.min(bounds.max, Math.max(bounds.min, next))
}

const DESKTOP_APPEARANCE_THEMES = ['app', 'light', 'dark'] as const

export type DesktopAppearanceTheme = (typeof DESKTOP_APPEARANCE_THEMES)[number]

export function isDesktopAppearanceTheme(value: unknown): value is DesktopAppearanceTheme {
  return (
    typeof value === 'string' && (DESKTOP_APPEARANCE_THEMES as readonly string[]).includes(value)
  )
}

export type TerminalAppearanceTheme = DesktopAppearanceTheme | TerminalSelectedProfile

export function isTerminalAppearanceTheme(value: unknown): value is TerminalAppearanceTheme {
  return isDesktopAppearanceTheme(value) || isTerminalSelectedProfile(value)
}

/** Boolean preferences handled by the generic settings setter. */
export type DesktopPreferenceKey = {
  [K in keyof DesktopPreferences]-?: DesktopPreferences[K] extends boolean ? K : never
}[keyof DesktopPreferences]

export interface DesktopNotificationPayload {
  title: string
  body: string
  /** Optional in-app route opened when the notification is clicked. */
  route?: string
  /**
   * A chat that finished in the background. In "only when unfocused" mode such a notification is
   * held back only while the focused window shows its `route`; every other notification is held
   * back whenever the window is focused.
   */
  background?: boolean
}

/** Device-level settings owned by the desktop shell. */
interface SimDesktopSettingsApi {
  getPreferences(): Promise<DesktopPreferences>
  setPreference<K extends DesktopPreferenceKey>(
    key: K,
    value: DesktopPreferences[K]
  ): Promise<DesktopPreferences>
  /**
   * Controls whether partial omnibox queries may be sent to Google. Optional
   * for compatibility with installed shells that predate live suggestions.
   */
  setBrowserSearchSuggestionsEnabled?(enabled: boolean): Promise<DesktopPreferences>
  /**
   * Keeps the machine awake while a chat runs desktop work in the background. Optional for
   * compatibility with installed shells that predate the background executor.
   */
  setPreventSleepWhileRunning?(enabled: boolean): Promise<DesktopPreferences>
  /**
   * Binds the quick chat window to a global shortcut, or unbinds it with null. Optional for
   * installed shells that predate quick chat.
   */
  setQuickChatShortcut?(shortcut: QuickChatShortcut | null): Promise<DesktopPreferences>
  /** Binds a meeting shortcut, or unbinds it with null. Optional for shells without meetings. */
  setMeetingShortcut?(
    action: MeetingShortcutAction,
    shortcut: MeetingShortcut | null
  ): Promise<DesktopPreferences>
  /**
   * Names meeting voices after who the meeting app shows speaking, or stops. Turning it on asks
   * macOS for Accessibility access when Sim does not have it. Optional for shells without it.
   */
  setMeetingSpeakerNames?(enabled: boolean): Promise<DesktopPreferences>
  /** Optional for installed shells that predate the explicit full-file-access setting. */
  setFullFileAccess?(enabled: boolean): Promise<DesktopPreferences>
  /** Keeps settings in sync when folder consent changes access in the native shell. */
  onFullFileAccessChanged?(callback: (preferences: DesktopPreferences) => void): () => void
  notify(payload: DesktopNotificationPayload): Promise<boolean>
  /** Overrides the appearance requested by browser pages. */
  setBrowserTheme(theme: DesktopAppearanceTheme): Promise<DesktopPreferences>
  /** Sets the default page zoom for current and future browser tabs. */
  setBrowserDefaultZoom(zoom: DesktopZoomPercent): Promise<DesktopPreferences>
  /** Shows a native folder picker and persists the selected browser download location. */
  chooseBrowserDownloadDirectory(): Promise<DesktopPreferences | null>
  /** Overrides the terminal canvas appearance. */
  setTerminalTheme(theme: DesktopAppearanceTheme): Promise<DesktopPreferences>
  /** Sets the default canvas zoom for current and future terminal tabs. */
  setTerminalDefaultZoom(zoom: DesktopZoomPercent): Promise<DesktopPreferences>
}

interface SimDesktopTerminalThemesApi {
  listProfiles(): Promise<TerminalThemeProfile[]>
  selectProfile(profileId: string): Promise<DesktopPreferences | null>
}

/**
 * Where the shell's update pipeline currently is. `available` occurs when
 * automatic downloads are disabled or the shell requires a manual installer;
 * self-updating shells with automatic downloads enabled move to `downloading`.
 */
type DesktopUpdateStatus = 'idle' | 'checking' | 'available' | 'downloading' | 'ready' | 'error'

export interface DesktopUpdateState {
  status: DesktopUpdateStatus
  /** Version of the update being offered/downloaded/ready, when known. */
  version?: string
  /** Whole-number download progress (0-100) while `downloading`. */
  percent?: number
  /**
   * True when this shell cannot apply updates in place, such as an unsigned build
   * or an app running outside /Applications. `available` is then the terminal state
   * and the advance action opens the installer in the browser.
   */
  manual?: boolean
  /**
   * True when the organization manages updates (the `disableAutoUpdates`
   * managed preference): the shell never checks for or offers an update, so
   * `status` stays `idle`.
   */
  disabledByPolicy?: boolean
}

/** The shell updater surface. */
interface SimDesktopUpdatesApi {
  getState(): Promise<DesktopUpdateState>
  /**
   * Advances the pipeline: checks for an update, downloads an available
   * self-update, or opens an available manual installer.
   */
  check(): void
  /**
   * Installs a ready update or opens the installer for an available manual
   * update. A `mandatory` install never offers to wait, even for running work.
   * Shells that predate the option ignore it.
   */
  install(options?: { mandatory?: boolean }): void
  /** Subscribe to pipeline state changes. Returns an unsubscribe function. */
  onState(callback: (state: DesktopUpdateState) => void): () => void
}

export type DesktopCommand = 'toggle-sidebar' | 'open-search'

export interface DesktopWindowState {
  isFullScreen: boolean
}

export interface SimDesktopWindowStateApi {
  getState(): Promise<DesktopWindowState>
  onStateChange(callback: (state: DesktopWindowState) => void): () => void
}

/**
 * The Sim deployment an installed shell is pointed at. The bundle bakes only a
 * DEFAULT origin; navigation, CSP, cookie partition, and the update feed are
 * all derived from the configured one.
 */
export interface DesktopServerConfiguration {
  /** The origin the shell is currently pointed at. */
  origin: string
  /** The origin this build falls back to when nothing is stored. */
  defaultOrigin: string
  /**
   * Whether the configured origin is one of Sim's own deployments. Sim-operated
   * resources (the public status page) describe only those, so a self-hosted
   * shell must not be pointed at them.
   */
  isSimCloud: boolean
}

/** Outcome of a server change. On success the shell relaunches immediately. */
export type DesktopServerChangeResult =
  { ok: true; origin: string; unchanged: boolean } | { ok: false; error: string }

/**
 * Reading and changing the server origin. Exposed only to the shell's own
 * bundled `file:` pages: the surface that changes which server the app talks
 * to must stay reachable when that server cannot be reached at all, and must
 * never be drivable by a page the current server serves.
 */
interface SimDesktopServerApi {
  /** Opens the shell's native server-selection window. */
  open(): void
  getConfiguration(): Promise<DesktopServerConfiguration>
  /**
   * Validates and persists a new server origin, then relaunches the shell.
   * Resolves with an error message when the origin is rejected.
   */
  setOrigin(origin: string): Promise<DesktopServerChangeResult>
}

/** The device the desktop app registered for its background executor. */
export interface DesktopExecutorDevice {
  /** The install id Sim binds a turn to. */
  deviceId: string
  /** The executor protocol version Sim accepted at registration. */
  protocolVersion: number
}

/** The background executor in the desktop main process. */
interface SimDesktopExecutorApi {
  /** Null until the device registers, and whenever Sim reports the executor off. */
  getDevice(): Promise<DesktopExecutorDevice | null>
}

/** One side of a meeting: this Mac's microphone, or the sound of everyone else in the call. */
export type DesktopMeetingTrack = 'me' | 'others'

/**
 * - `starting`: being opened.
 * - `live`: being transcribed.
 * - `silent`: being transcribed, but what it hears is nothing: a microphone giving only zeros, or
 *   a meeting where neither track has heard anything to transcribe for a while.
 * - `reconnecting`: heard, but speech-to-text is out of reach.
 * - `untranscribed`: heard, but no speech-to-text session Sim gave has become ready for minutes.
 * - `failed`: not heard at all; the recording goes on with the other track.
 */
export type DesktopMeetingTrackStatus =
  'starting' | 'live' | 'silent' | 'reconnecting' | 'untranscribed' | 'failed'

/** Why a recording ended or paused by itself. */
export type DesktopMeetingNotice =
  | 'signed_out'
  | 'out_of_usage'
  | 'access_removed'
  | 'stopped_elsewhere'
  | 'deleted'
  | 'ended'
  | 'capture_failed'
  | 'time_limit'
  | 'call_ended'
  /** Paused because the Mac went to sleep, or stopped because it slept for long. */
  | 'sleep_paused'
  | 'sleep_stopped'
  /** Sent only by apps before 0.9.84, which paused when speech-to-text was out of reach. */
  | 'transcription_unavailable'

/** The meeting this Mac is recording, or the last one it recorded. */
export interface DesktopMeetingRecording {
  organizationId: string
  meetingId: string
  title: string
  /** `saving` while the Mac still holds lines Sim has not stored. */
  phase: 'recording' | 'paused' | 'saving' | 'stopped'
  startedAt: string
  /** Time since the meeting first started, when this state was sent, or up to its Stop. */
  elapsedMs: number
  /** Goes up each time the meeting is resumed after a stop. */
  capture: number
  tracks: Record<DesktopMeetingTrack, DesktopMeetingTrackStatus>
  /** Whether lines are reaching Sim; they are kept on this Mac until they do. */
  connection: 'online' | 'reconnecting'
  unsentLines: number
  /** This Mac cannot save those lines, so they are lost if Sim quits first. */
  cannotSave?: boolean
  notice: DesktopMeetingNotice | null
  /** `still_recording` is answered with `keepRecording`; `stopping_soon` only informs. */
  prompt: 'still_recording' | 'stopping_soon' | null
  /** Until when a stopped meeting can be resumed, or null when it cannot. */
  resumableUntil: string | null
}

/** Why a recording could not be started or resumed. */
export type DesktopMeetingRefusal =
  /** The person chose not to, when reminded to tell the others. */
  | 'cancelled'
  | 'already_recording'
  | 'recording_elsewhere'
  | 'not_resumable'
  | 'signed_out'
  | 'out_of_usage'
  | 'access_removed'
  | 'rate_limited'
  | 'offline'
  | 'failed'

export type DesktopMeetingActionResult =
  | { ok: true }
  | {
      ok: false
      reason: DesktopMeetingRefusal
      /** The recording in the way, for `recording_elsewhere`; start with `takeover` to end it. */
      activeMeeting?: {
        id: string
        title: string
        startedAt: string
        /**
         * Sent by the server. Apps from 0.9.84 take over a recording on their own Mac without
         * asking; older ones pass it to the page, which asks.
         */
        onThisDevice?: boolean
      }
    }

export interface DesktopMeetingStart {
  organizationId: string
  /** Ends the recording in the way. */
  takeover?: boolean
}

/** What the recorder hears, as it hears it. */
export type DesktopMeetingTranscriptEvent = { meetingId: string } & (
  | { type: 'partial'; track: DesktopMeetingTrack; text: string }
  | {
      type: 'line'
      seq: number
      capture: number
      kind: 'speech' | 'gap'
      track: DesktopMeetingTrack
      text: string
      startMs: number
      endMs: number
      /**
       * The number this line was first sent under, which Sim turned out to have another line under:
       * nothing sent under that one holds any more.
       */
      replacesSeq?: number
    }
  /** Who spoke a line already sent. */
  | { type: 'speaker'; seq: number; speakerLabel: string }
)

/** The microphones a meeting can hear the person through, as the app menu lists them. */
export interface DesktopMeetingMicrophones {
  /** What the recorder last found, and the chosen one though it is unplugged. */
  microphones: { deviceId: string; label: string }[]
  /** The chosen one's `deviceId`; null is this Mac's default. */
  chosen: string | null
}

/** What an organization says about recording its meetings. */
export interface DesktopMeetingPolicy {
  /** False when this person may not record. */
  canRecord: boolean
}

/**
 * Recording meetings on this Mac. One recording at a time, which no page owns or can interrupt.
 *
 * The shell itself shows the consent reminder, wherever a recording is started from; a page must
 * not show one of its own.
 */
interface SimDesktopMeetingsApi {
  /** The meeting being recorded, or the last one, as {@link SimDesktopMeetingsApi.onRecording} sends it. */
  getRecording(): Promise<DesktopMeetingRecording | null>
  getPolicy(organizationId: string): Promise<DesktopMeetingPolicy>
  /** Starts recording, once the person has answered the consent reminder. Call it from a click. */
  start(input: DesktopMeetingStart): Promise<DesktopMeetingActionResult>
  pause(): Promise<void>
  /**
   * Goes on after a pause, or after a stop while `resumableUntil` allows. Call it from a click.
   */
  resume(): Promise<DesktopMeetingActionResult>
  stop(): Promise<void>
  /** Answers the `still_recording` prompt. */
  keepRecording(): Promise<void>
  /** Opens a failed track again. */
  retryTrack(track: DesktopMeetingTrack): Promise<void>
  /**
   * Has Sim store what is being said right now, for a question about it. Takes a second at most,
   * and never fails: past that, the question goes without the last few words.
   */
  flush(): Promise<void>
  /** Opens the floating window of the meeting being recorded, or the last one. */
  openWindow(): Promise<void>
  /** Opens the macOS settings where Sim is allowed to hear the call. */
  openCallAudioSettings(): Promise<boolean>
  /** Opens the macOS settings where Sim is allowed to use the microphone. Absent on older apps. */
  openMicrophoneSettings?(): Promise<boolean>
  /** Absent on apps that offer the choice only in their menu. */
  getMicrophones?(): Promise<DesktopMeetingMicrophones>
  /** Hears the person through this microphone from now on; null is this Mac's default. */
  chooseMicrophone?(deviceId: string | null): Promise<void>
  onMicrophones?(callback: (microphones: DesktopMeetingMicrophones) => void): () => void
  onRecording(callback: (recording: DesktopMeetingRecording | null) => void): () => void
  onTranscript(callback: (event: DesktopMeetingTranscriptEvent) => void): () => void
}

/**
 * What a meeting's floating window can call, as `window.simMeetingWindow`. The window is a plain
 * client of Sim otherwise: it has no `window.simDesktop`.
 */
export interface SimMeetingWindowApi {
  meetings: SimDesktopMeetingsApi
  /** Hides the window, leaving the recording pill. The recording goes on. */
  minimize(): void
  /** Whether the window fills the right edge of the screen, rather than floating. */
  isDocked(): Promise<boolean>
  setDocked(docked: boolean): void
  /** Marks the pill until the window is next opened, because an answer came while it was hidden. */
  answerArrived(): void
  /**
   * Shows the meeting's page in Sim's main window, opening one if there is none, and closes this
   * window. Optional so a new web deployment remains compatible with older desktop shells.
   */
  openMeeting?(): void
}

/** The operating systems a desktop shell runs on. */
export const DESKTOP_PLATFORMS = ['darwin', 'win32', 'linux'] as const

/** The operating system a desktop shell runs on. */
export type DesktopPlatform = (typeof DESKTOP_PLATFORMS)[number]

export interface SimDesktopApi {
  computerUse?: SimDesktopComputerUseApi
  /** Installed shell version (plain semver, e.g. `0.3.1`). */
  version: string
  /** The shell's operating system. Absent on shells that predate it, all of which are macOS. */
  platform?: DesktopPlatform
  openExternal(url: string): Promise<boolean>
  /** Opens the operating system's microphone privacy settings when supported. */
  openMicrophoneSettings?(): Promise<boolean>
  /**
   * Start the OAuth connect handoff for a provider: the whole flow runs in
   * the system browser and returns via loopback. Resolves false when the
   * browser could not be opened.
   */
  beginOAuthConnect(providerId: string, scope?: DesktopOAuthConnectScope): Promise<boolean>
  /** Starts an opaque source request in the browser without moving the desktop page. */
  prepareSourceConnect?(): Promise<string | null>
  beginSourceConnect?(requestId: string): Promise<boolean>
  /** Cancels only the matching pending source handoff. */
  cancelSourceConnect?(requestId: string): Promise<boolean>
  /**
   * Subscribe to connect-handoff completions (the app is refocused just
   * before this fires). Returns an unsubscribe function.
   */
  onOAuthConnectComplete(callback: (result: DesktopOAuthConnectResult) => void): () => void
  /**
   * Call before signing the person out, which deletes what this Mac has yet to send for them: a
   * session that only expires leaves it for their return. Absent on shells that predate it.
   */
  signingOut?(): void
  offlineRetry(): void
  /**
   * Optional because shells older than this surface do not expose it. Only
   * the shell's own bundled pages can call it — see {@link SimDesktopServerApi}.
   */
  server?: SimDesktopServerApi
  localFilesystem(request: LocalFilesystemRequest): Promise<LocalFilesystemResponse>
  /** Optional so older installed shells do not advertise the new native tools. */
  localFiles?(request: DesktopLocalFileRequest): Promise<DesktopLocalFileResponse>
  /**
   * Present on shells that claim each local read (`read_local_file`, user-local VFS reads) through
   * the server's tool authorization before reading, as they already do for imports. A turn started
   * from such a shell persists those calls pending, so a read nobody picks up fails fast.
   */
  localReadClaims?: true
  /** Subscribe to commands initiated by the native application menu. */
  onCommand(callback: (command: DesktopCommand) => void): () => void
  windowState: SimDesktopWindowStateApi
  settings: SimDesktopSettingsApi
  updates: SimDesktopUpdatesApi
  browserAgent: SimDesktopBrowserAgentApi
  /**
   * Local Chrome import for the built-in browser. Absent on platforms without
   * a supported importer (everything but macOS today).
   */
  browserImport?: SimDesktopBrowserImportApi
  /** Saved passwords and user-driven fill for the built-in browser. */
  browserCredentials: SimDesktopBrowserCredentialsApi
  terminal: SimDesktopTerminalApi
  /**
   * Runs desktop tools for chats the user is not viewing. Optional: shells without one leave
   * desktop tools to the chat view.
   */
  desktopExecutor?: SimDesktopExecutorApi
  /** Records meetings. Present only where the shell can: macOS 14.2 or later. */
  meetings?: SimDesktopMeetingsApi
  /** Why `meetings` is missing: this Mac's macOS. Without this, the shell predates meetings. */
  meetingsNeedNewerMacos?: true
  /** Reads and selects Terminal.app or iTerm2 color profiles. Present only on macOS. */
  terminalThemes?: SimDesktopTerminalThemesApi
}
export {
  DESKTOP_IMPORT_TOKEN_HEADER,
  isStorableImportName,
  MAX_DESKTOP_IMPORT_FILE_BYTES,
} from './local-files'
export {
  describeRecording,
  isLivePhase,
  MEETING_REFUSALS,
  type MeetingMessage,
  type MeetingRemedy,
} from './meetings'
export {
  applyDesktopTitleBarMode,
  DESKTOP_TITLE_BAR_ATTRIBUTE,
  type DesktopTitleBarMode,
  observeDesktopTitleBar,
} from './title-bar'
export { DESKTOP_UPDATE_ARTIFACTS, type DesktopUpdateArtifacts } from './update-artifacts'
