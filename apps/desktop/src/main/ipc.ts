import { isDeepStrictEqual } from 'node:util'
import {
  BROWSER_TOOL_AUTHORIZATION_TIMEOUT_MS,
  type BrowserPanelAction,
  type BrowserPanelAnchor,
  type BrowserPanelBounds,
  type BrowserPanelSnapshot,
  type BrowserPanelSnapshotEncoding,
  isBrowserDataKind,
  isBrowserTheme,
  isCurrentBrowserToolName,
} from '@sim/browser-protocol'
import {
  type BrowserBringBackResult,
  ComputerUseError,
  type ComputerUseToolFailure,
  type DesktopExecutorDevice,
  type DesktopMeetingActionResult,
  type DesktopMeetingMicrophones,
  type DesktopMeetingPolicy,
  type DesktopMeetingStart,
  type DesktopNotificationPayload,
  type DesktopServerChangeResult,
  type DesktopServerConfiguration,
  type DesktopUpdateState,
  type DesktopWindowState,
  type DesktopZoomPercent,
  isComputerUsePermission,
  isDesktopAppearanceTheme,
  isDesktopScopeId,
  isDesktopZoomPercent,
  isMeetingShortcut,
  isMeetingShortcutAction,
  isPendingDesktopScopeId,
  isQuickChatShortcut,
} from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import {
  isTerminalOperation,
  isTerminalToolName,
  type TerminalToolArgs,
} from '@sim/terminal-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { PASTE_LIMITS, utf8ByteLength } from '@sim/utils/paste'
import type { BrowserWindow, IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron'
import { clipboard, ipcMain } from 'electron'
import {
  captureAccountDataGeneration,
  isAccountDataGenerationCurrent,
} from '@/main/account-data-generation'
import {
  type BrowserToolQueueBoundary,
  cancelActiveTool,
  cancelTool,
  captureBrowserToolQueueBoundary,
  clearBrowsingData,
  disposeBrowserScope,
  executeTool,
  getKnownSessions,
  handlePanelAction,
  migrateBrowserScope,
  releaseBrowserToolQueueBoundary,
  restoreBrowserScope,
  showToolbarMenu,
  suspendBrowserScope,
} from '@/main/browser-agent/driver'
import { isAgentWebContents } from '@/main/browser-agent/registry'
import {
  activeTab,
  addTab,
  findInActiveTab,
  focusPageForUser,
  getBrowserDownloadsState,
  notePageKeyFromPage,
  notePageToChatSubscriber,
  peekTabsState,
  reorderTab,
  setBrowserAppTheme,
  showBrowserDownloadInFolder,
  showBrowserDownloadsMenu,
  stopFindInActiveTab,
  withBrowserScope,
} from '@/main/browser-agent/session'
import {
  allowSaving,
  copyCredential,
  credentialsAvailable,
  fillCoordinator,
  forgetAllCredentials,
  forgetCredential,
  listAgentSignIns,
  listCredentials,
  listNeverSaved,
  revealCredential,
  revokeAgentSignIn,
} from '@/main/browser-credentials'
import {
  bringSignInBack,
  cancelSignIn,
  continueSignIn,
  getPendingSignIn,
  importChromeCookies,
  importChromeData,
  importChromePasswords,
  listChromeImportProfiles,
  migrateSignIn,
} from '@/main/browser-import'
import { getSearchSuggestions } from '@/main/browser-search/suggestions'
import { listSites } from '@/main/browser-sites'
import { type ComputerUseService, withoutNodeState } from '@/main/computer-use/service'
import { isSafeInternalPath } from '@/main/config'
import type { DesktopSettingsService } from '@/main/desktop-settings'
import { isDesktopPreferenceKey } from '@/main/desktop-settings'
import { hasRecentDeliberateInput, hasRecentDiscreteInput } from '@/main/input-activity'
import type { LocalFilePermissions } from '@/main/local-file-permissions'
import { executeLocalFileRequest, localFileErrorMessage } from '@/main/local-files'
import type { LocalFileAccess, LocalFilesystemService } from '@/main/local-filesystem'
import type { Meetings } from '@/main/meetings/feature'
import { openCallAudioSettings, openMicrophoneSettings } from '@/main/meetings/privacy-settings'
import { isAppOrigin, openExternalSafe } from '@/main/navigation'
import type { ScopedEventRouter } from '@/main/scoped-event-router'
import { findCachedTerminalThemeProfile, listTerminalThemeProfiles } from '@/main/terminal-themes'
import type { TerminalRegistry } from '@/main/terminal/registry'
import {
  MAX_CREDENTIAL_ORIGIN_LENGTH,
  MAX_LOGIN_NAME_LENGTH,
  MAX_SECRET_VALUE_LENGTH,
} from '@/shared/browser-credentials'
import { isPageKey } from '@/shared/page-keys'
import { type DesktopFeatures, desktopFeatures } from '@/shared/platform-features'

const logger = createLogger('DesktopIpc')

/** Workspace/chat ids are opaque tokens; anything else never reaches a URL. */
const ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
const TERMINAL_WRITE_CHUNK_CHARACTERS = 64 * 1024
const BRING_BACK_DENIED: BrowserBringBackResult = {
  cookiesImported: 0,
  cookiesSkipped: 0,
  error: 'unknown',
  retired: false,
}

function writeTerminalText(
  terminal: TerminalRegistry,
  scope: string,
  terminalId: string,
  text: string,
  owner?: WebContents
): boolean {
  let start = 0
  while (start < text.length) {
    let end = Math.min(start + TERMINAL_WRITE_CHUNK_CHARACTERS, text.length)
    const finalCode = text.charCodeAt(end - 1)
    if (end < text.length && finalCode >= 0xd800 && finalCode <= 0xdbff) end -= 1
    const chunk = text.slice(start, end)
    if (owner) {
      if (!terminal.writeUserInput(scope, terminalId, chunk, owner)) return false
    } else {
      terminal.write(scope, terminalId, chunk)
    }
    start = end
  }
  return true
}

const UNKNOWN_MEETING_POLICY: DesktopMeetingPolicy = { canRecord: true }
const MEETING_REFUSED: DesktopMeetingActionResult = { ok: false, reason: 'failed' }
const NO_MICROPHONES: DesktopMeetingMicrophones = { microphones: [], chosen: null }

/**
 * Desktop state is partitioned by the existing chat id. A new-chat view uses
 * the composer’s existing provisional key until the server assigns that id.
 */
function parseDesktopScope(raw: unknown): string | null {
  return isDesktopScopeId(raw) ? raw : null
}

function isDesktopToolCallId(raw: unknown): raw is string {
  return typeof raw === 'string' && raw.length >= 1 && raw.length <= 256
}

interface OAuthConnectScope {
  sourceRequestId?: string
  workspaceId?: string
  credentialId?: string
  draftId?: string
  chatAttemptId?: string
}

/**
 * Validates the optional connect-handoff scope: absent is fine, but a present
 * scope must be an object whose ids are opaque tokens (they are embedded into
 * the /desktop/connect URL). Returns undefined for malformed payloads.
 */
function parseOAuthConnectScope(raw: unknown): OAuthConnectScope | undefined {
  if (raw === undefined || raw === null) {
    return {}
  }
  if (typeof raw !== 'object') {
    return undefined
  }
  const { workspaceId, credentialId, draftId, chatAttemptId } = raw as {
    workspaceId?: unknown
    credentialId?: unknown
    draftId?: unknown
    chatAttemptId?: unknown
  }
  if (
    workspaceId !== undefined &&
    (typeof workspaceId !== 'string' || !ID_PATTERN.test(workspaceId))
  ) {
    return undefined
  }
  if (
    credentialId !== undefined &&
    (typeof credentialId !== 'string' || !ID_PATTERN.test(credentialId))
  ) {
    return undefined
  }
  if (draftId !== undefined && (typeof draftId !== 'string' || !ID_PATTERN.test(draftId))) {
    return undefined
  }
  if (
    chatAttemptId !== undefined &&
    (typeof chatAttemptId !== 'string' || !ID_PATTERN.test(chatAttemptId))
  ) {
    return undefined
  }
  return {
    ...(workspaceId !== undefined ? { workspaceId } : {}),
    ...(credentialId !== undefined ? { credentialId } : {}),
    ...(draftId !== undefined ? { draftId } : {}),
    ...(chatAttemptId !== undefined ? { chatAttemptId } : {}),
  }
}

/**
 * A renderer-supplied dimension worth acting on. `typeof NaN === 'number'` and
 * `NaN <= 0` is false, so a bare typeof check lets an unfinite value through
 * every downstream positivity guard untouched.
 */
function isPositiveFinite(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
}

/**
 * A renderer-supplied dimension as a usable whole number of cells.
 *
 * Flooring after the positivity check is not enough on its own: 0.5 passes
 * `> 0` and floors to 0, and a zero-column pty is either a broken shell or a
 * spawn failure. The floor of one cell is applied here so every caller gets it.
 */
function toCellCount(value: unknown, fallback: number): number {
  return isPositiveFinite(value) ? Math.max(1, Math.floor(value)) : fallback
}

/** Validates a renderer-reported panel rect (finite numbers or explicit null). */
function parsePanelBounds(
  raw: unknown
): { x: number; y: number; width: number; height: number } | null | undefined {
  if (raw === null) {
    return null
  }
  if (typeof raw !== 'object') {
    return undefined
  }
  const rect = raw as { x?: unknown; y?: unknown; width?: unknown; height?: unknown }
  if (
    typeof rect.x === 'number' &&
    typeof rect.y === 'number' &&
    typeof rect.width === 'number' &&
    typeof rect.height === 'number' &&
    [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
  ) {
    return { x: rect.x, y: rect.y, width: rect.width, height: rect.height }
  }
  return undefined
}

/**
 * Validates the optional panel anchor. Absent or malformed yields undefined, so
 * the panel falls back to the measured rect alone — an anchor is an
 * optimization, never a requirement.
 */
function parsePanelAnchor(raw: unknown): BrowserPanelAnchor | undefined {
  if (!isRecordLike(raw)) {
    return undefined
  }
  const { viewportWidth, viewportHeight, widthRatio } = raw as {
    viewportWidth?: unknown
    viewportHeight?: unknown
    widthRatio?: unknown
  }
  if (
    typeof viewportWidth !== 'number' ||
    typeof viewportHeight !== 'number' ||
    typeof widthRatio !== 'number' ||
    ![viewportWidth, viewportHeight, widthRatio].every(Number.isFinite) ||
    viewportWidth <= 0 ||
    viewportHeight <= 0 ||
    widthRatio < 0 ||
    widthRatio > 1
  ) {
    return undefined
  }
  return { viewportWidth, viewportHeight, widthRatio }
}

/**
 * Validates a renderer-supplied menu anchor point. Menus position at the
 * anchor, so unlike {@link parsePanelAnchor} a malformed value fails the
 * request rather than degrading.
 */
function parseMenuAnchor(raw: unknown): { x: number; y: number } | null {
  if (!isRecordLike(raw)) return null
  const { x, y } = raw as { x?: unknown; y?: unknown }
  if (
    typeof x !== 'number' ||
    typeof y !== 'number' ||
    !Number.isFinite(x) ||
    !Number.isFinite(y)
  ) {
    return null
  }
  return { x, y }
}

function parseDesktopNotificationPayload(raw: unknown): DesktopNotificationPayload | null {
  if (typeof raw !== 'object' || raw === null) {
    return null
  }
  const { title, body, route, background } = raw as {
    title?: unknown
    body?: unknown
    route?: unknown
    background?: unknown
  }
  if (
    typeof title !== 'string' ||
    title.length < 1 ||
    title.length > 120 ||
    typeof body !== 'string' ||
    body.length < 1 ||
    body.length > 500
  ) {
    return null
  }
  if (route !== undefined && (typeof route !== 'string' || !isSafeInternalPath(route))) {
    return null
  }
  return {
    title,
    body,
    ...(route !== undefined ? { route } : {}),
    ...(background === true ? { background: true } : {}),
  }
}

function parseMeetingStart(raw: unknown): DesktopMeetingStart | null {
  if (!isRecordLike(raw)) return null
  const { organizationId, takeover } = raw
  if (typeof organizationId !== 'string' || !ID_PATTERN.test(organizationId)) return null
  return { organizationId, takeover: takeover === true }
}

export interface IpcDeps {
  computerUse?: ComputerUseService
  appOrigin: () => string
  allowHttpLocalhost: () => boolean
  /** False while local account-data persistence is unavailable or teardown must be retried. */
  accountDataAvailable: () => boolean
  /**
   * Whether the built-in browser's profile may be used; a promise while the
   * account signed in is checked against its owner. See `BrowserProfileGate`.
   */
  browserProfileReady: () => true | Promise<boolean>
  /** Whether a frame URL is one of the bundled pages allowed to control the shell. */
  isLocalPageUrl: (url: string) => boolean
  retryLoad: (sender: WebContents) => void
  localFilesystem: LocalFilesystemService
  localFilePermissions: LocalFilePermissions
  terminal: TerminalRegistry
  scopeEvents: Pick<
    ScopedEventRouter,
    'activateBrowser' | 'activateTerminal' | 'sendBrowser' | 'sendTerminal'
  >
  settings: DesktopSettingsService
  getWindowState: (sender: WebContents) => DesktopWindowState
  /** The window owning a renderer, for anchoring native menus. */
  getWindowForContents: (sender: WebContents) => BrowserWindow | null
  browserPanel: {
    /** Activates the singleton compositor only for the foreground app window. */
    activateScope: (sender: WebContents, scopeId: string) => void
    /** True when the report was refused because another window holds the browser. */
    setBounds: (
      sender: WebContents,
      bounds: BrowserPanelBounds | null,
      anchor: BrowserPanelAnchor | undefined,
      scopeId: string
    ) => boolean
    setFocused: (sender: WebContents, focused: boolean, scopeId: string) => void
    captureSnapshot: (
      sender: WebContents,
      scopeId: string,
      encoding: BrowserPanelSnapshotEncoding
    ) => Promise<BrowserPanelSnapshot | null>
    setOccluded: (
      sender: WebContents,
      occluded: boolean,
      scopeId: string,
      force?: boolean
    ) => boolean
  }
  beginOAuthConnect: (providerId: string, scope: OAuthConnectScope) => Promise<boolean>
  /** A page of Sim's is about to sign the person out. */
  expectSignOut: () => void
  prepareSourceConnect: () => string
  cancelSourceConnect: (requestId: string) => boolean
  updates: {
    getState: () => DesktopUpdateState
    check: () => void
    install: (options: { mandatory: boolean }) => void
  }
  server: {
    open: () => void
    getConfiguration: () => DesktopServerConfiguration
    setOrigin: (origin: string) => Promise<DesktopServerChangeResult>
  }
  /** The device a new chat turn may bind to, or null while Sim has not enabled one. */
  getExecutorDevice: () => DesktopExecutorDevice | null
  /** Absent where the platform cannot record meetings. */
  meetings?: Meetings
  /** Selects the {@link desktopFeatures} whose channels are registered. Defaults to the host. */
  platform?: NodeJS.Platform
  /** The OS version those features depend on. Defaults to the host's. */
  osVersion?: string
}

/**
 * Who may call a channel:
 * - `app-origin`: only the remote app origin (main window pages).
 * - `local-page`: only the bundled pages served from the shell's own scheme
 *   (offline, server) — shell control.
 * - `app-or-local-page`: read-only window state used by both hosted and bundled pages.
 * - `browser-page`: only the built-in browser's own tabs, identified by
 *   WebContents rather than by URL. These carry reports from the browser
 *   preload about untrusted pages, so they are the one inbound surface whose
 *   sender is not the app — the payload is treated as a claim to verify, never
 *   as an instruction.
 * - `any`: sender-independent channels that validate their input instead.
 */
type ChannelGate = 'app-origin' | 'local-page' | 'app-or-local-page' | 'browser-page' | 'any'

/**
 * A desktop surface the user can switch off. Channels that drive one are
 * refused while it is off, so the gate holds even if renderer-side checks are
 * stale or bypassed. Channels that only read or reset the surface's settings
 * stay open — otherwise turning it back on would be impossible.
 */
type ChannelFeature = 'browser' | 'terminal'

interface ChannelSpecBase {
  gate: ChannelGate
  /**
   * The platform feature the channel belongs to; absent when every platform has it. The preload
   * omits these surfaces where the platform lacks them, and main never registers the channel
   * there, so a renderer that calls one anyway finds no handler.
   */
  platformFeature?: keyof DesktopFeatures
  passSender?: boolean
  requires?: ChannelFeature
  /** Account-bearing storage must be readable and writable before this channel can run. */
  requiresAccountData?: boolean
  /** Requires a recent trusted input event for every call, or only selected argument shapes. */
  needsUserActivation?: boolean | ((args: readonly unknown[]) => boolean)
  /**
   * Whether a call opens, loads, reads or fills from the built-in browser's profile, so it waits
   * for the profile's owner to be settled; every `browser-` channel does unless it says otherwise.
   */
  usesBrowserProfile?: false | ((args: readonly unknown[]) => boolean)
  /**
   * Why this channel's `gate` or `requires` deviates from the rest of its
   * name family. Required by `check:desktop-ipc` for any channel that does,
   * so a new channel cannot quietly opt out of its family's surface toggle.
   *
   * A field rather than a comment because the deviation is a property of this
   * object: reordering the table moves it with its channel, where a positional
   * comment would silently transfer to whichever channel took its place.
   */
  deviationReason?: string
}

type ChannelSpec =
  | (ChannelSpecBase & {
      kind: 'invoke'
      /** Returned to the caller when a gate rejects the call. */
      denied: unknown
      handler: (...args: unknown[]) => unknown
    })
  | (ChannelSpecBase & {
      kind: 'send'
      handler: (...args: unknown[]) => void
    })

function isLocalPageSender(
  event: IpcMainEvent | IpcMainInvokeEvent,
  isLocalPageUrl: (url: string) => boolean
): boolean {
  return isLocalPageUrl(event.senderFrame?.url ?? '')
}

/**
 * A Sim window on the app origin. Compared by parsed origin, not `startsWith`:
 * this is the renderer-to-main boundary, and prefix matching admits lookalike
 * hosts — see the warning on {@link isAppOrigin}. A browser tab showing a Sim
 * page shares the origin but not the trust: it runs only the browser preload,
 * so its renderer has no business on these channels.
 */
function isAppOriginSender(event: IpcMainEvent | IpcMainInvokeEvent, appOrigin: string): boolean {
  return isAppOrigin(event.senderFrame?.url ?? '', appOrigin) && !isAgentWebContents(event.sender)
}

function localFilesystemRequestNeedsUserActivation(request: unknown): boolean {
  if (typeof request !== 'object' || request === null) return false
  const operation = (request as { operation?: unknown }).operation
  return (
    operation === 'mount_directory' || operation === 'forget_mount' || operation === 'reveal_mount'
  )
}

function localFilesystemRequestNeedsToolAuthorization(request: unknown): boolean {
  if (typeof request !== 'object' || request === null) return false
  const operation = (request as { operation?: unknown }).operation
  return (
    operation === 'list' ||
    operation === 'glob' ||
    operation === 'read' ||
    operation === 'grep' ||
    operation === 'stat'
  )
}

/**
 * Whether the caller has a real user gesture behind it, answered from the main
 * process's own record of OS input rather than by asking the renderer.
 */
function senderHasUserGesture(event: IpcMainEvent | IpcMainInvokeEvent): boolean {
  return hasRecentDiscreteInput(event.sender)
}

/**
 * Replies the PTY solicits and the terminal must answer unprompted. All
 * machine-generated and self-delimiting, which is what makes them safe to
 * enumerate.
 *
 * Only numeric/fixed device reports and fixed focus reports are included. DCS,
 * OSC, and mouse responses are deliberately excluded even when well-formed:
 * they do not need an unconditional path around the trusted-input gate.
 */
const PTY_REPLY_PATTERNS = [/\u001b\[[0-9;?]*[Rc]/, /\u001b\[[IO]/]
const PTY_REPLY = new RegExp(
  `^(?:${PTY_REPLY_PATTERNS.map((pattern) => pattern.source).join('|')})+$`
)
const MAX_TERMINAL_WRITE_CHARS = 256_000
const MAX_PTY_REPLY_CHARS = 8_192
const MAX_BROWSER_NAVIGATION_URL_CHARS = 8_192

function canonicalHttpNavigationUrl(rawUrl: unknown): string | null {
  if (typeof rawUrl !== 'string' || rawUrl.length > MAX_BROWSER_NAVIGATION_URL_CHARS) return null
  try {
    const url = new URL(rawUrl)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    return url.href.length <= MAX_BROWSER_NAVIGATION_URL_CHARS ? url.href : null
  } catch {
    return null
  }
}

interface DesktopToolAuthorization {
  chatId: string
  toolName: string
  args: Record<string, unknown>
}

async function fetchDesktopToolAuthorization(
  event: IpcMainInvokeEvent,
  deps: IpcDeps,
  toolCallId: unknown,
  claim = false,
  onFailureStatus?: (status: number) => void,
  authorizationPath = '/api/desktop/tool/authorize'
): Promise<DesktopToolAuthorization | null> {
  if (!isDesktopToolCallId(toolCallId)) return null
  const startedAt = Date.now()
  try {
    const response = await event.sender.session.fetch(`${deps.appOrigin()}${authorizationPath}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ toolCallId, ...(claim ? { claim: true } : {}) }),
      signal: AbortSignal.timeout(BROWSER_TOOL_AUTHORIZATION_TIMEOUT_MS),
    })
    if (!response.ok) {
      onFailureStatus?.(response.status)
      logger.warn('Desktop tool authorization was rejected', {
        toolCallId,
        status: response.status,
        durationMs: Date.now() - startedAt,
      })
      return null
    }
    const authorization = (await response.json()) as {
      chatId?: unknown
      toolName?: unknown
      args?: unknown
    }
    if (
      typeof authorization.chatId !== 'string' ||
      !ID_PATTERN.test(authorization.chatId) ||
      typeof authorization.toolName !== 'string' ||
      typeof authorization.args !== 'object' ||
      authorization.args === null ||
      Array.isArray(authorization.args)
    ) {
      logger.warn('Desktop tool authorization returned a malformed response', {
        toolCallId,
        durationMs: Date.now() - startedAt,
      })
      return null
    }
    return {
      chatId: authorization.chatId,
      toolName: authorization.toolName,
      args: authorization.args as Record<string, unknown>,
    }
  } catch (error) {
    logger.warn('Desktop tool authorization failed', {
      toolCallId,
      durationMs: Date.now() - startedAt,
      error: getErrorMessage(error),
    })
    return null
  }
}

async function authorizeLocalFilesystemTool(
  event: IpcMainInvokeEvent,
  deps: IpcDeps,
  request: unknown
): Promise<boolean> {
  if (typeof request !== 'object' || request === null) return false
  // Claimed like an import: the server sees the read picked up, and refuses one it already
  // failed as never started.
  const authorization = await fetchDesktopToolAuthorization(
    event,
    deps,
    (request as { requestId?: unknown }).requestId,
    true
  )
  return authorization
    ? deps.localFilesystem.isAuthorizedClientToolRequest(request, authorization)
    : false
}

/**
 * Registers the whitelisted IPC surface, table-driven so the whole
 * renderer→main security posture is auditable in one place: every channel
 * declares its sender gate up front, and handlers only ever see gated,
 * unvalidated args they must parse themselves.
 */
export function registerIpcHandlers(deps: IpcDeps): void {
  const activeLocalFiles = new Map<string, Set<AbortController>>()
  let activeLocalFileCount = 0
  const browserScopeBySender = new WeakMap<WebContents, string>()
  /** The scope each renderer was last told is showing in another window. */
  const displacedPanelScopeBySender = new WeakMap<WebContents, string>()
  /**
   * Tells a renderer whose panel bounds were refused that another window holds
   * the one native browser, so it can say so instead of leaving the panel blank.
   * Repeated while refused, so a reloaded renderer learns it again; cleared once.
   */
  const reportPanelDisplaced = (contents: WebContents, scope: string, displaced: boolean) => {
    const previous = displacedPanelScopeBySender.get(contents)
    if (!displaced && previous === undefined) return
    if (displaced) displacedPanelScopeBySender.set(contents, scope)
    else displacedPanelScopeBySender.delete(contents)
    if (!contents.isDestroyed()) {
      contents.send('browser-agent:panel-displaced', displaced, displaced ? scope : previous)
    }
  }
  const terminalScopeBySender = new WeakMap<WebContents, string>()
  const browserPendingScopesBySender = new WeakMap<WebContents, Set<string>>()
  const terminalPendingScopesBySender = new WeakMap<WebContents, Set<string>>()
  const observedPendingScopeSenders = new WeakSet<WebContents>()

  const observePendingScopeSender = (sender: WebContents): void => {
    if (observedPendingScopeSenders.has(sender)) return
    observedPendingScopeSenders.add(sender)

    const disposeOwnedPendingScopes = (): void => {
      const browserScopes = browserPendingScopesBySender.get(sender)
      browserPendingScopesBySender.delete(sender)
      for (const scope of browserScopes ?? []) {
        disposeBrowserScope(scope)
      }

      const terminalScopes = terminalPendingScopesBySender.get(sender)
      terminalPendingScopesBySender.delete(sender)
      for (const scope of terminalScopes ?? []) {
        deps.terminal.disposeScope(scope)
      }
    }

    sender.on('destroyed', disposeOwnedPendingScopes)
    sender.on('render-process-gone', disposeOwnedPendingScopes)
    sender.on('did-start-navigation', (_event, _url, isInPlace, isMainFrame) => {
      // SPA task navigation has an explicit detached-stream migration path.
      // A full renderer reload/navigation cannot recover its provisional key,
      // so leaving those native pages and PTYs alive would orphan them.
      if (!isInPlace && isMainFrame) disposeOwnedPendingScopes()
    })
  }

  const rememberPendingScope = (
    pendingScopes: WeakMap<WebContents, Set<string>>,
    sender: WebContents,
    scope: string
  ): void => {
    if (!isPendingDesktopScopeId(scope)) return
    const owned = pendingScopes.get(sender) ?? new Set<string>()
    owned.add(scope)
    pendingScopes.set(sender, owned)
    observePendingScopeSender(sender)
  }

  const consumePendingScope = (
    pendingScopes: WeakMap<WebContents, Set<string>>,
    sender: WebContents,
    scope: string
  ): boolean => {
    const owned = pendingScopes.get(sender)
    if (!owned?.delete(scope)) return false
    if (owned.size === 0) pendingScopes.delete(sender)
    return true
  }

  const activeRendererScope = (
    scopes: WeakMap<WebContents, string>,
    sender: WebContents,
    rawScope: unknown
  ): string | null => {
    const requested = parseDesktopScope(rawScope)
    if (!requested) return null

    const active = scopes.get(sender)
    if (active && active !== requested) return null
    if (!active) scopes.set(sender, requested)
    return requested
  }

  /**
   * Resolves an explicitly scoped operation without requiring that scope to be
   * renderer-active. Terminal groups are independent services, so a late
   * operation for chat A is safe while chat B is visible: it can only touch A.
   * (The browser compositor cannot make that guarantee and uses the stricter
   * helper above.)
   */
  const rendererScope = (
    scopes: WeakMap<WebContents, string>,
    sender: WebContents,
    rawScope: unknown
  ): string | null => {
    const requested = parseDesktopScope(rawScope)
    if (requested && !scopes.has(sender)) scopes.set(sender, requested)
    return requested
  }

  const channels: Record<string, ChannelSpec> = {
    'computer-use:get-activity': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'computerUse',
      requiresAccountData: true,
      denied: null,
      handler: () => deps.computerUse?.getActivity() ?? null,
    },
    'computer-use:status': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'computerUse',
      requiresAccountData: true,
      denied: null,
      handler: () => deps.computerUse?.getStatus(),
    },
    'computer-use:set-enabled': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'computerUse',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: null,
      handler: (enabled) => {
        if (typeof enabled !== 'boolean')
          throw new Error('A boolean Computer Use preference is required.')
        return deps.computerUse?.setEnabled(enabled)
      },
    },
    'computer-use:request-permission': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'computerUse',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: null,
      handler: (permission) => {
        if (!isComputerUsePermission(permission))
          throw new Error('Unknown Computer Use permission.')
        return deps.computerUse?.requestPermission(permission)
      },
    },
    'computer-use:set-ask-for-apps': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'computerUse',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: null,
      handler: (ask) => {
        if (typeof ask !== 'boolean')
          throw new Error('A boolean Computer Use preference is required.')
        return deps.computerUse?.setAskForApps(ask)
      },
    },
    'computer-use:list-permissions': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'computerUse',
      requiresAccountData: true,
      denied: [],
      handler: () => deps.computerUse?.listAppPermissions() ?? [],
    },
    'computer-use:revoke-app': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'computerUse',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: undefined,
      handler: (bundleId) => {
        if (typeof bundleId !== 'string' || bundleId.length > 255)
          throw new Error('Invalid app identifier.')
        deps.computerUse?.revokeApp(bundleId)
      },
    },
    'computer-use:cancel': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'computerUse',
      denied: undefined,
      handler: (toolCallId) => {
        if (toolCallId !== undefined && !isDesktopToolCallId(toolCallId))
          throw new Error('Invalid tool call identifier.')
        deps.computerUse?.cancel(toolCallId)
      },
    },
    'computer-use:execute-tool': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'computerUse',
      requiresAccountData: true,
      denied: undefined,
      handler: (scopeId, toolCallId, params) => {
        if (!deps.computerUse || typeof scopeId !== 'string' || typeof toolCallId !== 'string')
          throw new Error('Computer Use is unavailable.')
        return deps.computerUse.execute(toolCallId, scopeId, params)
      },
    },
    'desktop:open-external': {
      kind: 'invoke',
      gate: 'any',
      needsUserActivation: true,
      deviationReason:
        'the offline and error pages are local-page senders, not app-origin, and handing a support link to the system browser is the one action that must work when the app cannot reach its origin at all',
      denied: false,
      handler: (url) =>
        typeof url === 'string' ? openExternalSafe(url, deps.allowHttpLocalhost()) : false,
    },
    'desktop:open-microphone-settings': {
      kind: 'invoke',
      gate: 'app-origin',
      needsUserActivation: true,
      denied: false,
      handler: () => openMicrophoneSettings(),
    },
    // OAuth connect handoff: the whole flow runs in the system browser (state
    // is cookie-bound to the initiating user agent), returning via loopback.
    'desktop:oauth-connect': {
      kind: 'invoke',
      gate: 'app-origin',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: false,
      handler: (providerId, scope) => {
        if (typeof providerId !== 'string') {
          return false
        }
        const parsedScope = parseOAuthConnectScope(scope)
        if (parsedScope === undefined) {
          return false
        }
        return deps.beginOAuthConnect(providerId, parsedScope)
      },
    },
    'desktop:source-connect-prepare': {
      kind: 'invoke',
      gate: 'app-origin',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: null,
      handler: () => deps.prepareSourceConnect(),
    },
    'desktop:source-connect': {
      kind: 'invoke',
      gate: 'app-origin',
      requiresAccountData: true,
      denied: false,
      handler: (requestId) =>
        typeof requestId === 'string' && /^[A-Za-z0-9_-]{32}$/.test(requestId)
          ? deps.beginOAuthConnect('source', { sourceRequestId: requestId })
          : false,
    },
    'desktop:source-connect-cancel': {
      kind: 'invoke',
      gate: 'app-origin',
      requiresAccountData: true,
      denied: false,
      handler: (requestId) =>
        typeof requestId === 'string' && /^[A-Za-z0-9_-]{32}$/.test(requestId)
          ? deps.cancelSourceConnect(requestId)
          : false,
    },
    'desktop:local-files': {
      kind: 'invoke',
      gate: 'app-origin',
      requiresAccountData: true,
      passSender: true,
      denied: { ok: false, error: 'Local file tools are unavailable from this page.' },
      handler: (_sender, request, authorization, access) =>
        executeLocalFileRequest(
          request,
          authorization as DesktopToolAuthorization,
          access as LocalFileAccess
        ),
    },
    'desktop:local-filesystem': {
      kind: 'invoke',
      gate: 'app-origin',
      requiresAccountData: true,
      denied: {
        ok: false,
        code: 'ACCESS_DENIED',
        error: 'Local filesystem access is not allowed from this page.',
      },
      handler: (request) => deps.localFilesystem.handle(request),
    },
    'desktop-executor:get-device': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: null,
      handler: () => deps.getExecutorDevice(),
    },
    'meetings:get-recording': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: null,
      handler: () => deps.meetings?.getRecording() ?? null,
    },
    'meetings:get-policy': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: UNKNOWN_MEETING_POLICY,
      handler: (organizationId) =>
        deps.meetings && typeof organizationId === 'string' && ID_PATTERN.test(organizationId)
          ? deps.meetings.readPolicy(organizationId)
          : UNKNOWN_MEETING_POLICY,
    },
    'meetings:start': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: MEETING_REFUSED,
      handler: (raw) => {
        const input = parseMeetingStart(raw)
        return input && deps.meetings ? deps.meetings.record(input) : MEETING_REFUSED
      },
    },
    'meetings:resume': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: MEETING_REFUSED,
      handler: () => deps.meetings?.resume() ?? MEETING_REFUSED,
    },
    'meetings:pause': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: undefined,
      handler: () => deps.meetings?.pause(),
    },
    'meetings:stop': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: undefined,
      handler: () => deps.meetings?.stop(),
    },
    'meetings:keep-recording': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: undefined,
      handler: () => deps.meetings?.keepRecording(),
    },
    'meetings:flush': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: undefined,
      handler: () => deps.meetings?.flush(),
    },
    'meetings:open-window': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: undefined,
      handler: () => deps.meetings?.openWindow(),
    },
    'meetings:retry-track': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: undefined,
      handler: (track) => {
        if (track === 'me' || track === 'others') deps.meetings?.retryTrack(track)
      },
    },
    'meetings:open-call-audio-settings': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: false,
      handler: () => openCallAudioSettings(),
    },
    'meetings:open-microphone-settings': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: false,
      handler: () => openMicrophoneSettings(),
    },
    'meetings:get-microphones': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: NO_MICROPHONES,
      handler: () => deps.meetings?.microphones() ?? NO_MICROPHONES,
    },
    'meetings:choose-microphone': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'meetings',
      requiresAccountData: true,
      denied: undefined,
      handler: (deviceId) => {
        if (deviceId === null || typeof deviceId === 'string')
          deps.meetings?.chooseMicrophone(deviceId)
      },
    },
    'desktop:settings:get': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: null,
      handler: () => deps.settings.getPreferences(),
    },
    'desktop:settings:set': {
      kind: 'invoke',
      gate: 'app-origin',
      needsUserActivation: ([key]) => key === 'launchAtLogin',
      denied: null,
      handler: (key, value) =>
        isDesktopPreferenceKey(key) && typeof value === 'boolean'
          ? deps.settings.setPreference(key, value)
          : deps.settings.getPreferences(),
    },
    'desktop:settings:set-meeting-shortcut': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: null,
      handler: (action, shortcut) => {
        if (!isMeetingShortcutAction(action)) return null
        if (shortcut !== null && !isMeetingShortcut(action, shortcut)) return null
        return deps.settings.setMeetingShortcut(action, shortcut)
      },
    },
    'desktop:settings:set-meeting-speaker-names': {
      kind: 'invoke',
      gate: 'app-origin',
      needsUserActivation: true,
      denied: null,
      handler: (enabled) =>
        typeof enabled === 'boolean'
          ? deps.settings.setMeetingSpeakerNames(enabled)
          : deps.settings.getPreferences(),
    },
    'desktop:settings:set-browser-search-suggestions': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: null,
      handler: (enabled) =>
        typeof enabled === 'boolean'
          ? deps.settings.setBrowserSearchSuggestionsEnabled(enabled)
          : deps.settings.getPreferences(),
    },
    'desktop:settings:set-full-file-access': {
      kind: 'invoke',
      gate: 'app-origin',
      needsUserActivation: true,
      requiresAccountData: true,
      denied: null,
      handler: (enabled) =>
        typeof enabled === 'boolean'
          ? deps.settings.setFullFileAccess(enabled)
          : deps.settings.getPreferences(),
    },
    'desktop:settings:set-prevent-sleep': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: null,
      handler: (enabled) =>
        typeof enabled === 'boolean'
          ? deps.settings.setPreventSleepWhileRunning(enabled)
          : deps.settings.getPreferences(),
    },
    'desktop:settings:set-quick-chat-shortcut': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: null,
      handler: (shortcut) =>
        shortcut === null || isQuickChatShortcut(shortcut)
          ? deps.settings.setQuickChatShortcut(shortcut)
          : deps.settings.getPreferences(),
    },
    'desktop:settings:set-appearance': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: null,
      handler: (key: unknown, value: unknown) => {
        if (
          (key === 'browserTheme' || key === 'terminalTheme') &&
          isDesktopAppearanceTheme(value)
        ) {
          return deps.settings.setAppearancePreference(key, value)
        }
        return deps.settings.getPreferences()
      },
    },
    'desktop:settings:set-browser-default-zoom': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: null,
      handler: (zoom: unknown) =>
        isDesktopZoomPercent(zoom)
          ? deps.settings.setBrowserDefaultZoom(zoom as DesktopZoomPercent)
          : deps.settings.getPreferences(),
    },
    'desktop:settings:set-terminal-default-zoom': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: null,
      handler: (zoom: unknown) =>
        isDesktopZoomPercent(zoom)
          ? deps.settings.setTerminalDefaultZoom(zoom as DesktopZoomPercent)
          : deps.settings.getPreferences(),
    },
    'desktop:settings:choose-browser-download-directory': {
      kind: 'invoke',
      gate: 'app-origin',
      needsUserActivation: true,
      denied: null,
      handler: () => deps.settings.chooseBrowserDownloadDirectory(),
    },
    'terminal-themes:list-profiles': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'terminalThemes',
      requires: 'terminal',
      denied: [],
      handler: () => listTerminalThemeProfiles(),
    },
    'terminal-themes:select-profile': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'terminalThemes',
      requires: 'terminal',
      needsUserActivation: true,
      denied: null,
      handler: (profileId) => {
        if (typeof profileId !== 'string') return null
        const profile = findCachedTerminalThemeProfile(profileId)
        return profile ? deps.settings.selectTerminalProfile(profile) : null
      },
    },
    'desktop:settings:notify': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: false,
      handler: (raw) => {
        const payload = parseDesktopNotificationPayload(raw)
        return payload ? deps.settings.notify(payload) : false
      },
    },
    'desktop:window-state:get': {
      kind: 'invoke',
      gate: 'app-or-local-page',
      deviationReason:
        'Bundled offline pages share the app title-bar geometry and need their own native fullscreen state.',
      passSender: true,
      denied: { isFullScreen: false },
      handler: (sender) => deps.getWindowState(sender as WebContents),
    },
    'desktop:updates:get-state': {
      kind: 'invoke',
      gate: 'app-origin',
      denied: { status: 'idle' },
      handler: () => deps.updates.getState(),
    },
    'desktop:signing-out': {
      kind: 'send',
      gate: 'app-origin',
      handler: () => deps.expectSignOut(),
    },
    'desktop:updates:check': {
      kind: 'send',
      gate: 'app-origin',
      needsUserActivation: true,
      handler: () => deps.updates.check(),
    },
    'desktop:updates:install': {
      kind: 'send',
      gate: 'app-origin',
      needsUserActivation: true,
      handler: (options) =>
        deps.updates.install({ mandatory: isRecordLike(options) && options.mandatory === true }),
    },
    'browser-agent:execute-tool': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      denied: { ok: false, error: 'Browser automation is not allowed from this page.' },
      handler: (scope, toolCallId, tool, params, authorizationBoundary) => {
        if (
          typeof scope !== 'string' ||
          typeof toolCallId !== 'string' ||
          typeof tool !== 'string' ||
          !isCurrentBrowserToolName(tool)
        ) {
          return { ok: false, error: `Unknown browser tool: ${String(tool)}` }
        }
        const toolParams = toRecord(params)
        return executeTool(
          scope,
          tool,
          toolParams,
          toolCallId,
          authorizationBoundary as BrowserToolQueueBoundary | undefined
        )
      },
    },
    'browser-agent:cancel-tool': {
      kind: 'invoke',
      usesBrowserProfile: false,
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: false,
      handler: (sender, toolCallId, rawScope) => {
        const scope = rendererScope(browserScopeBySender, sender as WebContents, rawScope)
        if (
          !scope ||
          typeof toolCallId !== 'string' ||
          toolCallId.length < 1 ||
          toolCallId.length > 256
        ) {
          return false
        }
        return cancelTool(scope, toolCallId)
      },
    },
    'browser-agent:cancel-active-tool': {
      kind: 'invoke',
      usesBrowserProfile: false,
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: false,
      handler: (sender, rawScope) => {
        const scope = rendererScope(browserScopeBySender, sender as WebContents, rawScope)
        return scope ? cancelActiveTool(scope) : false
      },
    },
    'browser-agent:get-tabs-state': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: { tabs: [], activeTabId: null },
      handler: (sender, rawScope) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(browserScopeBySender, contents, rawScope)
        return scope
          ? withBrowserScope(scope, () => peekTabsState())
          : { tabs: [], activeTabId: null }
      },
    },
    'browser-agent:open-tab': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: { scopeId: '', tabs: [], activeTabId: null },
      handler: (sender, rawScope) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(browserScopeBySender, contents, rawScope)
        if (!scope) return { scopeId: '', tabs: [], activeTabId: null }
        return withBrowserScope(scope, () => {
          addTab()
          return peekTabsState()
        })
      },
    },
    'browser-agent:open-url': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      needsUserActivation: true,
      denied: { scopeId: '', tabs: [], activeTabId: null },
      handler: (sender, rawUrl, rawScope) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(browserScopeBySender, contents, rawScope)
        const destination = canonicalHttpNavigationUrl(rawUrl)
        if (!scope || !destination) {
          return { scopeId: '', tabs: [], activeTabId: null }
        }
        return withBrowserScope(scope, () => {
          const tab = addTab(destination)
          if (tab.view.webContents.isDestroyed()) {
            return peekTabsState()
          }
          void tab.view.webContents.loadURL(destination).catch(() => {})
          focusPageForUser(tab.view.webContents)
          return peekTabsState()
        })
      },
    },
    'browser-agent:activate-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: { tabs: [], activeTabId: null },
      handler: (sender, rawScope) => {
        const scope = parseDesktopScope(rawScope)
        if (!scope) return { tabs: [], activeTabId: null }
        const contents = sender as WebContents
        browserScopeBySender.set(contents, scope)
        rememberPendingScope(browserPendingScopesBySender, contents, scope)
        deps.scopeEvents.activateBrowser(contents, scope)
        deps.browserPanel.activateScope(contents, scope)
        return withBrowserScope(scope, () => peekTabsState())
      },
    },
    'browser-agent:restore-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: { tabs: [], activeTabId: null },
      handler: (sender, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        return scope ? restoreBrowserScope(scope) : { tabs: [], activeTabId: null }
      },
    },
    'browser-agent:migrate-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: { tabs: [], activeTabId: null },
      handler: (sender, rawFrom, rawTo) => {
        const from = parseDesktopScope(rawFrom)
        const to = parseDesktopScope(rawTo)
        const contents = sender as WebContents
        if (
          !from ||
          !isPendingDesktopScopeId(from) ||
          !to ||
          isPendingDesktopScopeId(to) ||
          !browserPendingScopesBySender.get(contents)?.has(from) ||
          !migrateBrowserScope(from, to)
        ) {
          return { tabs: [], activeTabId: null }
        }
        consumePendingScope(browserPendingScopesBySender, contents, from)
        migrateSignIn(from, to)
        if (browserScopeBySender.get(contents) === from) {
          browserScopeBySender.set(contents, to)
          deps.scopeEvents.activateBrowser(contents, to)
        }
        return withBrowserScope(to, () => peekTabsState())
      },
    },
    'browser-agent:dispose-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      denied: false,
      handler: (rawScope) => {
        const scope = parseDesktopScope(rawScope)
        if (!scope || !isPendingDesktopScopeId(scope)) return false
        disposeBrowserScope(scope)
        return true
      },
    },
    'browser-agent:suspend-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      denied: false,
      handler: (rawScope) => {
        const scope = parseDesktopScope(rawScope)
        if (!scope || isPendingDesktopScopeId(scope)) return false
        const suspended = suspendBrowserScope(scope)
        if (suspended) {
          deps.scopeEvents.sendBrowser(scope, 'browser-agent:scope-suspended', scope)
        }
        return suspended
      },
    },
    // Reads and wipes the stored browsing trail, so both stay available while
    // the browser is switched off — that is exactly when someone clears it.
    'browser-agent:get-known-sessions': {
      kind: 'invoke',
      gate: 'app-origin',
      requiresAccountData: true,
      deviationReason:
        "read/reset of the surface's own data; gating it on the surface would strand the browsing trail with no way to inspect or erase it",
      denied: { sessions: [] },
      handler: () => getKnownSessions(),
    },
    'browser-agent:search-suggestions': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      denied: [],
      handler: (query) =>
        deps.settings.getStoredPreferences().browserSearchSuggestionsEnabled === false
          ? []
          : getSearchSuggestions(query),
    },
    'browser-agent:clear-browsing-data': {
      kind: 'invoke',
      gate: 'app-origin',
      requiresAccountData: true,
      deviationReason:
        'erasing browsing data has to work with the browser off, which is the state a user clearing it is most likely to be in',
      needsUserActivation: true,
      denied: { sessions: [] },
      handler: async (rawKinds) => {
        // Saved passwords are intentionally untouched here; erasing the vault
        // is a separate, explicit action.
        const kinds = Array.isArray(rawKinds) ? rawKinds.filter(isBrowserDataKind) : undefined
        await clearBrowsingData(kinds && kinds.length > 0 ? kinds : undefined)
        return getKnownSessions()
      },
    },
    'browser-agent:get-downloads-state': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: { downloads: [] },
      handler: (sender, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        return scope ? getBrowserDownloadsState(scope) : { downloads: [] }
      },
    },
    'browser-agent:show-download-in-folder': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      needsUserActivation: true,
      denied: false,
      handler: (sender, downloadId, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        return scope && typeof downloadId === 'string'
          ? showBrowserDownloadInFolder(scope, downloadId)
          : false
      },
    },
    'browser-agent:show-downloads-menu': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      needsUserActivation: true,
      denied: false,
      handler: (sender, anchor, rawScope) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(browserScopeBySender, contents, rawScope)
        const ownerWindow = deps.getWindowForContents(contents)
        const point = parseMenuAnchor(anchor)
        if (!scope || !ownerWindow || !point) return false
        return showBrowserDownloadsMenu(scope, ownerWindow, point)
      },
    },
    'browser-agent:show-toolbar-menu': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      needsUserActivation: true,
      denied: false,
      handler: (sender, anchor, rawScope) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(browserScopeBySender, contents, rawScope)
        const ownerWindow = deps.getWindowForContents(contents)
        const point = parseMenuAnchor(anchor)
        if (!scope || !ownerWindow || !point) return false
        return showToolbarMenu(scope, ownerWindow, point)
      },
    },
    'browser-agent:panel-action': {
      kind: 'send',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      needsUserActivation: ([action]) => {
        if (!isRecordLike(action)) return false
        if (action.action === 'navigate') return true
        if (action.action === 'respond-prompt') {
          return isRecordLike(action.response) && action.response.allowed === true
        }
        return action.action === 'respond-media-permission' && action.allowed === true
      },
      handler: (sender, action, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        if (
          !scope ||
          typeof action !== 'object' ||
          action === null ||
          typeof (action as { action?: unknown }).action !== 'string'
        ) {
          return
        }
        const panelAction = action as BrowserPanelAction
        if (panelAction.action === 'navigate') {
          const destination = canonicalHttpNavigationUrl(panelAction.url)
          if (!destination) return
          void handlePanelAction(scope, { ...panelAction, url: destination }).catch(() => {})
          return
        }
        void handlePanelAction(scope, panelAction).catch(() => {})
      },
    },
    'browser-agent:reorder-tab': {
      kind: 'send',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      handler: (sender, tabId, targetIndex, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        if (
          !scope ||
          typeof tabId !== 'string' ||
          typeof targetIndex !== 'number' ||
          !Number.isFinite(targetIndex)
        ) {
          return
        }
        try {
          withBrowserScope(scope, () => reorderTab(tabId, targetIndex))
        } catch {}
      },
    },
    'browser-agent:set-panel-bounds': {
      kind: 'send',
      // Hiding shows nothing; showing restores the panel's saved tabs.
      usesBrowserProfile: ([bounds]) => bounds !== null,
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      handler: (sender, raw, rawAnchor, rawScope) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(browserScopeBySender, contents, rawScope)
        if (!scope) return
        const bounds = parsePanelBounds(raw)
        if (bounds === undefined) return
        const displaced = deps.browserPanel.setBounds(
          contents,
          bounds,
          parsePanelAnchor(rawAnchor),
          scope
        )
        reportPanelDisplaced(contents, scope, displaced)
      },
    },
    'browser-agent:capture-panel-snapshot': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: null,
      handler: (sender, rawScope, rawEncoding) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(browserScopeBySender, contents, rawScope)
        const encoding = rawEncoding === 'png' ? 'png' : 'data-url'
        return scope ? deps.browserPanel.captureSnapshot(contents, scope, encoding) : null
      },
    },
    'browser-agent:set-panel-occluded': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      denied: false,
      handler: (sender, occluded, rawScope, force = false) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(browserScopeBySender, contents, rawScope)
        return scope && typeof occluded === 'boolean' && typeof force === 'boolean'
          ? deps.browserPanel.setOccluded(contents, occluded, scope, force)
          : false
      },
    },
    'browser-agent:set-panel-focused': {
      kind: 'send',
      usesBrowserProfile: false,
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      handler: (sender, focused, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        if (scope && typeof focused === 'boolean') {
          deps.browserPanel.setFocused(sender as WebContents, focused, scope)
        }
      },
    },
    'browser-agent:add-page-to-chat-subscribed': {
      kind: 'send',
      usesBrowserProfile: false,
      gate: 'app-origin',
      deviationReason:
        'the renderer announces itself once, possibly before the browser is turned on; recording it does nothing until a browser page asks',
      passSender: true,
      handler: (sender) => notePageToChatSubscriber(sender as WebContents),
    },
    'browser-agent:set-theme': {
      kind: 'send',
      usesBrowserProfile: false,
      gate: 'app-origin',
      requires: 'browser',
      handler: (theme) => {
        if (isBrowserTheme(theme)) {
          setBrowserAppTheme(theme)
        }
      },
    },
    'browser-agent:find': {
      kind: 'send',
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      handler: (sender, raw, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        if (!scope) return
        if (typeof raw !== 'object' || raw === null) return
        const { query, newSession, forward } = raw as Record<string, unknown>
        if (
          typeof query !== 'string' ||
          typeof newSession !== 'boolean' ||
          typeof forward !== 'boolean'
        ) {
          return
        }
        withBrowserScope(scope, () => findInActiveTab({ query, newSession, forward }))
      },
    },
    'browser-agent:stop-find': {
      kind: 'send',
      usesBrowserProfile: false,
      gate: 'app-origin',
      requires: 'browser',
      passSender: true,
      handler: (sender, focusPage, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        if (scope) {
          withBrowserScope(scope, () => stopFindInActiveTab(focusPage === true))
        }
      },
    },
    // Local Chrome import. This is a user-only surface: no browser tool maps
    // to either channel, so the agent has no path to it, and the import itself
    // additionally demands a live user gesture — a compromised or scripted
    // renderer cannot start one on its own. Only counts come back.
    'browser-import:list-profiles': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'browserImport',
      requires: 'browser',
      denied: [],
      handler: () => listChromeImportProfiles(),
    },
    'browser-import:cookies': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'browserImport',
      requires: 'browser',
      needsUserActivation: true,
      denied: { cookiesImported: 0, cookiesSkipped: 0, error: 'unknown' },
      handler: (profileId) => {
        // An explicit profile must be honoured or refused, never quietly
        // swapped for the default — that would import the wrong account.
        if (profileId !== undefined && profileId !== null && typeof profileId !== 'string') {
          return { cookiesImported: 0, cookiesSkipped: 0, error: 'unknown' }
        }
        return importChromeCookies(typeof profileId === 'string' ? profileId : undefined)
      },
    },
    // Cookies and passwords together, so the user only has to authorize once.
    'browser-import:all': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'browserImport',
      requires: 'browser',
      needsUserActivation: true,
      denied: {
        cookies: { cookiesImported: 0, cookiesSkipped: 0, error: 'unknown' },
        passwords: {
          passwordsAdded: 0,
          passwordsUpdated: 0,
          passwordsSkipped: 0,
          error: 'unknown',
        },
      },
      handler: (profileId, policy) => {
        if (profileId !== undefined && profileId !== null && typeof profileId !== 'string') {
          return {
            cookies: { cookiesImported: 0, cookiesSkipped: 0, error: 'unknown' },
            passwords: {
              passwordsAdded: 0,
              passwordsUpdated: 0,
              passwordsSkipped: 0,
              error: 'unknown',
            },
          }
        }
        return importChromeData(
          typeof profileId === 'string' ? profileId : undefined,
          policy === 'replace' ? 'replace' : 'keep-existing'
        )
      },
    },
    // Continue a sign-in in the user's own browser (see the bridge's
    // `continueSignIn`). The shell reads the address from the tab, never from
    // the renderer; Sim's own pages ride the app session, so they are refused.
    'browser-import:continue-sign-in': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'browserImport',
      requires: 'browser',
      passSender: true,
      needsUserActivation: true,
      denied: { error: 'unknown' },
      handler: (sender, profileId, rawScope) => {
        const scopeId = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        if (!scopeId || typeof profileId !== 'string') return { error: 'unknown' }
        const tab = withBrowserScope(scopeId, () => activeTab())
        const url = tab?.view.webContents.getURL() ?? ''
        if (!tab || isAppOrigin(url, deps.appOrigin())) return { error: 'unsupported-page' }
        return continueSignIn(scopeId, { profileId, tabId: tab.id, url })
      },
    },
    // Imports the chat's pending sign-in, then reopens the handed-off page
    // through the omnibox's navigation path, or in a new tab if it was closed.
    // The handoff stays pending, so a later bring-back reopens it again.
    'browser-import:bring-sign-in-back': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'browserImport',
      requires: 'browser',
      passSender: true,
      needsUserActivation: true,
      denied: BRING_BACK_DENIED,
      handler: async (sender, rawScope) => {
        const requestScopeId = activeRendererScope(
          browserScopeBySender,
          sender as WebContents,
          rawScope
        )
        if (!requestScopeId) {
          return BRING_BACK_DENIED
        }
        // The chat's id may have migrated while the import ran; reopen in the one it has now.
        const { result, handoff, scopeId } = await bringSignInBack(requestScopeId)
        if (!handoff || !scopeId || result.cookiesImported === 0) return result
        const tabOpen = withBrowserScope(scopeId, () =>
          peekTabsState().tabs.some(({ tabId }) => tabId === handoff.tabId)
        )
        if (!tabOpen) {
          withBrowserScope(scopeId, () => {
            const tab = addTab(handoff.url)
            void tab.view.webContents.loadURL(handoff.url).catch(() => {})
            focusPageForUser(tab.view.webContents)
          })
          return result
        }
        await handlePanelAction(scopeId, { action: 'switch-tab', tabId: handoff.tabId })
          .then(() => handlePanelAction(scopeId, { action: 'navigate', url: handoff.url }))
          .catch(() => {})
        return result
      },
    },
    'browser-import:cancel-sign-in': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'browserImport',
      requires: 'browser',
      passSender: true,
      denied: undefined,
      handler: (sender, rawScope) => {
        const scopeId = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        if (scopeId) cancelSignIn(scopeId)
      },
    },
    'browser-import:pending-sign-in': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'browserImport',
      requires: 'browser',
      passSender: true,
      denied: null,
      handler: (sender, rawScope) => {
        const scopeId = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        return scopeId ? getPendingSignIn(scopeId) : null
      },
    },
    // Reported by the browser preload for the page it is running in. The
    // origin it names is a claim: the fill coordinator re-checks it against
    // the live URL before any password is read.
    'browser-credentials:form-state': {
      kind: 'send',
      gate: 'browser-page',
      deviationReason:
        'the isolated browser preload reports its own form; app renderers cannot claim browser targets',
      requires: 'browser',
      passSender: true,
      handler: (sender, report) => {
        if (!isRecordLike(report)) return
        const {
          origin,
          hasLoginForm,
          hasPasswordField,
          targetId,
          bounds,
          usernamePrefix,
          focusedInLogin,
        } = report as {
          origin?: unknown
          hasLoginForm?: unknown
          hasPasswordField?: unknown
          targetId?: unknown
          bounds?: unknown
          usernamePrefix?: unknown
          focusedInLogin?: unknown
        }
        if (
          typeof origin !== 'string' ||
          (usernamePrefix !== undefined &&
            (typeof usernamePrefix !== 'string' || usernamePrefix.length > 256)) ||
          typeof hasLoginForm !== 'boolean' ||
          typeof hasPasswordField !== 'boolean' ||
          (targetId !== null && (typeof targetId !== 'string' || !ID_PATTERN.test(targetId))) ||
          (bounds !== null &&
            (!isRecordLike(bounds) ||
              !['x', 'y', 'width', 'height'].every(
                (key) =>
                  typeof bounds[key] === 'number' &&
                  Number.isFinite(bounds[key]) &&
                  Math.abs(bounds[key]) <= 100_000
              ) ||
              Number(bounds.width) <= 0 ||
              Number(bounds.height) <= 0))
        ) {
          return
        }
        fillCoordinator()?.noteFormState(sender as WebContents, {
          origin,
          hasLoginForm,
          hasPasswordField,
          targetId: typeof targetId === 'string' ? targetId : null,
          bounds: isRecordLike(bounds)
            ? {
                x: Number(bounds.x),
                y: Number(bounds.y),
                width: Number(bounds.width),
                height: Number(bounds.height),
              }
            : null,
          ...(usernamePrefix ? { usernamePrefix } : {}),
          ...(focusedInLogin === true ? { focusedInLogin: true } : {}),
        })
      },
    },
    // A login the user typed and submitted, from the isolated browser preload.
    // The password stays in main until the user answers the save prompt; the
    // origin is a claim the coordinator checks against the live page.
    'browser-credentials:login-submitted': {
      kind: 'send',
      gate: 'browser-page',
      deviationReason:
        'only the isolated browser preload sees what the user typed into a login; app renderers have no page to report on',
      requires: 'browser',
      passSender: true,
      handler: (sender, capture) => {
        if (!isRecordLike(capture)) return
        const { origin, username, password } = capture
        if (
          typeof origin !== 'string' ||
          origin.length > MAX_CREDENTIAL_ORIGIN_LENGTH ||
          typeof username !== 'string' ||
          username.length > MAX_LOGIN_NAME_LENGTH ||
          typeof password !== 'string' ||
          password.length > MAX_SECRET_VALUE_LENGTH
        )
          return
        fillCoordinator()?.noteLoginSubmitted(sender as WebContents, { origin, username, password })
      },
    },
    // A password the user typed, from the isolated browser preload, struck from the agent's reads.
    'browser-credentials:password-typed': {
      kind: 'send',
      gate: 'browser-page',
      deviationReason:
        'only the isolated browser preload sees what the user typed into a password field; app renderers have no page to report on',
      requires: 'browser',
      passSender: true,
      handler: (sender, typed) => {
        if (!isRecordLike(typed)) return
        const { origin, fieldId, password } = typed
        if (
          typeof origin !== 'string' ||
          origin.length > MAX_CREDENTIAL_ORIGIN_LENGTH ||
          typeof fieldId !== 'string' ||
          !ID_PATTERN.test(fieldId) ||
          typeof password !== 'string' ||
          password.length > MAX_SECRET_VALUE_LENGTH
        )
          return
        fillCoordinator()?.notePasswordTyped(sender as WebContents, { origin, fieldId, password })
      },
    },
    // The browser preload's word on whether the page kept the user's page key (see isPageKey).
    // Main acts on it only while that keypress is pending, so a page can at most decline it.
    'browser-agent:page-key': {
      kind: 'send',
      gate: 'browser-page',
      deviationReason:
        'the isolated browser preload reports whether its page handled a browser key; app renderers have no page to report on',
      requires: 'browser',
      passSender: true,
      handler: (sender, key, handled) => {
        if (isPageKey(key) && typeof handled === 'boolean') {
          notePageKeyFromPage(sender as WebContents, key, handled)
        }
      },
    },
    'browser-credentials:fill-result': {
      kind: 'send',
      gate: 'browser-page',
      deviationReason:
        'only the isolated browser preload acknowledges a fill; no secret values are returned',
      requires: 'browser',
      passSender: true,
      handler: (sender, result) => {
        if (
          !isRecordLike(result) ||
          typeof result.requestId !== 'string' ||
          !ID_PATTERN.test(result.requestId)
        )
          return
        if (
          result.status !== 'filled' &&
          result.status !== 'stale-target' &&
          result.status !== 'failed' &&
          result.status !== 'refused'
        )
          return
        fillCoordinator()?.noteFillResult(sender as WebContents, {
          requestId: result.requestId,
          status: result.status,
        })
      },
    },
    'browser-credentials:picker': {
      kind: 'send',
      gate: 'browser-page',
      deviationReason:
        'real input in the browser page opens the trusted picker; selection is authorized separately in its bundled window',
      requires: 'browser',
      needsUserActivation: true,
      passSender: true,
      handler: (sender, action) => {
        if (
          action !== 'open' &&
          action !== 'dismiss' &&
          action !== 'next' &&
          action !== 'previous' &&
          action !== 'accept'
        )
          return
        void fillCoordinator()
          ?.requestPicker(sender as WebContents, action)
          .catch((error) => {
            logger.warn('Could not open saved password picker', { error: getErrorMessage(error) })
          })
      },
    },
    'browser-credentials:available': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'vault availability is account data and remains readable while the browser surface is disabled',
      requiresAccountData: true,
      denied: false,
      handler: () => credentialsAvailable(),
    },
    'browser-credentials:list': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'password management remains available while the browser surface is disabled',
      requiresAccountData: true,
      denied: [],
      handler: () => listCredentials(),
    },
    'browser-credentials:never-saved': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'password management remains available while the browser surface is disabled',
      requiresAccountData: true,
      denied: [],
      handler: () => listNeverSaved(),
    },
    'browser-credentials:allow-saving': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'password management remains available while the browser surface is disabled',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: [],
      handler: (origin) => (typeof origin === 'string' ? allowSaving(origin) : listNeverSaved()),
    },
    'browser-credentials:agent-sign-ins': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'password management remains available while the browser surface is disabled',
      requiresAccountData: true,
      denied: [],
      handler: () => listAgentSignIns(),
    },
    // Only ever narrows what the agent may do; granting happens in the shell's own prompt.
    'browser-credentials:revoke-agent-sign-in': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'users must be able to revoke agent sign-in while the browser surface is disabled',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: [],
      handler: (origin, credentialId) =>
        typeof origin === 'string' && typeof credentialId === 'string'
          ? revokeAgentSignIn({ origin, credentialId })
          : listAgentSignIns(),
    },
    'browser-credentials:list-fill-options': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'this list is derived from the active browser page, so unlike the read-only password manager list beside it there is nothing to inspect when the browser is off',
      requires: 'browser',
      passSender: true,
      denied: [],
      handler: (sender, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        return scope ? (fillCoordinator()?.listFillOptions(scope) ?? []) : []
      },
    },
    // Hosts a previous import brought over, with the name and icon the source
    // browser gave each one and an aggregate count of how much it was used
    // there. No password material, and no browsing history in the sense that
    // matters: no visit times, no URLs beyond the host, no ordering of one
    // visit against another.
    'browser-import:sites': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'browserImport',
      requiresAccountData: true,
      deviationReason:
        'a read of already-imported data; settings lists these hosts to show what an import brought over, which is what you look at while deciding whether to enable the browser',
      denied: [],
      handler: () => listSites(),
    },
    // The one channel in the whole surface that can return password
    // plaintext. It is gated three ways: the Sim app origin, a live user
    // gesture, and an OS prompt inside the handler on every single call.
    'browser-credentials:reveal': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'OS-authenticated password management does not require an active browser surface',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: null,
      handler: (id) => (typeof id === 'string' ? revealCredential(id) : null),
    },
    'browser-credentials:copy': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'passwordCopy',
      deviationReason:
        'OS-authenticated password copying does not require an active browser surface',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: false,
      handler: (id) => (typeof id === 'string' ? copyCredential(id) : false),
    },
    'browser-credentials:forget': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'users must be able to remove saved credentials while the browser surface is disabled',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: [],
      handler: (id) => (typeof id === 'string' ? forgetCredential(id) : listCredentials()),
    },
    'browser-credentials:forget-all': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'users must be able to clear saved credentials while the browser surface is disabled',
      requiresAccountData: true,
      needsUserActivation: true,
      denied: [],
      handler: () => forgetAllCredentials(),
    },
    'browser-credentials:import': {
      kind: 'invoke',
      gate: 'app-origin',
      platformFeature: 'browserImport',
      deviationReason:
        "unlike its siblings this WRITES new credentials by driving the embedded browser's import path, so it needs the surface the rest of the family deliberately does without",
      requires: 'browser',
      needsUserActivation: true,
      denied: {
        passwordsAdded: 0,
        passwordsUpdated: 0,
        passwordsSkipped: 0,
        error: 'unknown',
      },
      handler: (profileId, policy) => {
        if (profileId !== undefined && profileId !== null && typeof profileId !== 'string') {
          return { passwordsAdded: 0, passwordsUpdated: 0, passwordsSkipped: 0, error: 'unknown' }
        }
        return importChromePasswords(
          typeof profileId === 'string' ? profileId : undefined,
          policy === 'replace' ? 'replace' : 'keep-existing'
        )
      },
    },
    /** The app requests a trusted chooser; only its selected account reaches the live page. */
    'browser-credentials:show-chooser': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'it fills into a live browser page, so unlike the read-only management channels beside it there is nothing to act on when the browser is off',
      requires: 'browser',
      needsUserActivation: true,
      passSender: true,
      denied: false,
      handler: (sender, anchor, rawScope) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(browserScopeBySender, contents, rawScope)
        const window = deps.getWindowForContents(contents)
        const point = parseMenuAnchor(anchor)
        if (!scope || !window || !point) return false
        return fillCoordinator()?.showChooser(window, point, scope) ?? false
      },
    },
    'browser-credentials:fill-selected': {
      kind: 'invoke',
      gate: 'app-origin',
      deviationReason:
        'it writes a saved credential into the active browser page, so it requires the browser surface plus a live user selection',
      requires: 'browser',
      needsUserActivation: true,
      passSender: true,
      denied: false,
      handler: (sender, id, rawScope) => {
        const scope = activeRendererScope(browserScopeBySender, sender as WebContents, rawScope)
        if (!scope || typeof id !== 'string' || !ID_PATTERN.test(id)) return false
        return fillCoordinator()?.fillCredential(id, scope) ?? false
      },
    },
    'terminal:restore-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: { tabs: [], activeTerminalId: null },
      handler: (sender, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        if (!scope) return { tabs: [], activeTerminalId: null }
        try {
          return { ...deps.terminal.restoreScope(scope), scopeId: scope }
        } catch (error) {
          logger.warn('Could not restore saved terminals', { error: getErrorMessage(error) })
          return { ...deps.terminal.getTabs(scope), scopeId: scope }
        }
      },
    },
    'terminal:execute-tool': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      denied: { ok: false, error: 'Terminal access is not allowed from this page.' },
      handler: (scope, toolCallId, tool, params) => {
        if (
          typeof scope !== 'string' ||
          typeof toolCallId !== 'string' ||
          typeof tool !== 'string' ||
          !isTerminalToolName(tool)
        ) {
          return { ok: false, error: `Unknown terminal tool: ${String(tool)}` }
        }
        const call = toRecord(params)
        if (!isTerminalOperation(call.operation)) {
          return { ok: false, error: `Unknown terminal operation: ${String(call.operation)}` }
        }
        const args = isRecordLike(call.args) ? (call.args as TerminalToolArgs) : {}
        return deps.terminal.executeTool(scope, toolCallId, call.operation, args)
      },
    },
    'terminal:handoff-done': {
      kind: 'send',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      handler: (sender, terminalId, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        if (scope && typeof terminalId === 'string') {
          deps.terminal.finishHandoff(scope, terminalId)
        }
      },
    },
    'terminal:focused': {
      kind: 'send',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      handler: (sender, focused, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        if (scope) deps.terminal.setPanelFocused(scope, focused === true, sender as WebContents)
      },
    },
    'terminal:visible': {
      kind: 'send',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      handler: (sender, visible, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        if (scope) deps.terminal.setPanelVisible(scope, visible === true, sender as WebContents)
      },
    },
    'terminal:paste': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: false,
      // Paste is the sole interactive operation whose bytes do not originate
      // in the renderer. The shell reads the clipboard itself after a fresh
      // click/shortcut and still requires visible, focused active-tab
      // ownership below.
      needsUserActivation: true,
      handler: (sender, terminalId, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        if (!scope || typeof terminalId !== 'string') return false
        const text = clipboard.readText()
        if (!text) return false
        if (utf8ByteLength(text, PASTE_LIMITS.TERMINAL_BYTES) > PASTE_LIMITS.TERMINAL_BYTES) {
          return 'too-large'
        }
        return writeTerminalText(deps.terminal, scope, terminalId, text, sender as WebContents)
      },
    },
    'terminal:scrollback': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: '',
      handler: (sender, terminalId, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        return scope && typeof terminalId === 'string'
          ? deps.terminal.getScrollback(scope, terminalId)
          : ''
      },
    },
    'terminal:clear-scrollback': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: false,
      handler: (sender, terminalId, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        return scope && typeof terminalId === 'string'
          ? deps.terminal.clearScrollback(scope, terminalId)
          : false
      },
    },
    'terminal:get-tabs': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: { tabs: [], activeTerminalId: null },
      handler: (sender, rawScope) => {
        const contents = sender as WebContents
        const scope = rendererScope(terminalScopeBySender, contents, rawScope)
        return scope
          ? { ...deps.terminal.peekTabs(scope), scopeId: scope }
          : { tabs: [], activeTerminalId: null }
      },
    },
    'terminal:activate-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: { tabs: [], activeTerminalId: null },
      handler: (sender, rawScope) => {
        const scope = parseDesktopScope(rawScope)
        if (!scope) return { tabs: [], activeTerminalId: null }
        const contents = sender as WebContents
        terminalScopeBySender.set(contents, scope)
        rememberPendingScope(terminalPendingScopesBySender, contents, scope)
        deps.scopeEvents.activateTerminal(contents, scope)
        return { ...deps.terminal.activateScope(scope), scopeId: scope }
      },
    },
    'terminal:migrate-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: { tabs: [], activeTerminalId: null },
      handler: (sender, rawFrom, rawTo) => {
        const from = parseDesktopScope(rawFrom)
        const to = parseDesktopScope(rawTo)
        const contents = sender as WebContents
        if (
          !from ||
          !isPendingDesktopScopeId(from) ||
          !to ||
          isPendingDesktopScopeId(to) ||
          !terminalPendingScopesBySender.get(contents)?.has(from) ||
          !deps.terminal.migrateScope(from, to)
        ) {
          return { tabs: [], activeTerminalId: null }
        }
        consumePendingScope(terminalPendingScopesBySender, contents, from)
        if (terminalScopeBySender.get(contents) === from) {
          terminalScopeBySender.set(contents, to)
          deps.scopeEvents.activateTerminal(contents, to)
        }
        return { ...deps.terminal.peekTabs(to), scopeId: to }
      },
    },
    'terminal:dispose-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: false,
      handler: (sender, rawScope) => {
        const scope = parseDesktopScope(rawScope)
        const contents = sender as WebContents
        if (
          !scope ||
          !isPendingDesktopScopeId(scope) ||
          !terminalPendingScopesBySender.get(contents)?.has(scope)
        ) {
          return false
        }
        consumePendingScope(terminalPendingScopesBySender, contents, scope)
        deps.terminal.disposeScope(scope)
        return true
      },
    },
    'terminal:suspend-scope': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: false,
      handler: (sender, rawScope) => {
        const scope = parseDesktopScope(rawScope)
        const contents = sender as WebContents
        if (
          !scope ||
          isPendingDesktopScopeId(scope) ||
          terminalScopeBySender.get(contents) !== scope
        ) {
          return false
        }
        const suspended = deps.terminal.suspendScope(scope)
        if (suspended) {
          deps.scopeEvents.sendTerminal(scope, 'terminal:scope-suspended', scope)
        }
        return suspended
      },
    },
    'terminal:open': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: { tabs: [], activeTerminalId: null },
      handler: (sender, cwd, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        return scope
          ? {
              ...deps.terminal.openTerminal(scope, typeof cwd === 'string' ? cwd : undefined),
              scopeId: scope,
            }
          : { tabs: [], activeTerminalId: null }
      },
    },
    'terminal:switch': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: { tabs: [], activeTerminalId: null },
      handler: (sender, terminalId, rawScope, rawOptions) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        if (!scope) return { tabs: [], activeTerminalId: null }
        const claim = !(isRecordLike(rawOptions) && rawOptions.claim === false)
        const tabs =
          typeof terminalId === 'string'
            ? deps.terminal.switchTerminal(scope, terminalId, { claim })
            : deps.terminal.getTabs(scope)
        return { ...tabs, scopeId: scope }
      },
    },
    'terminal:reorder': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      denied: { tabs: [], activeTerminalId: null },
      handler: (sender, terminalId, targetIndex, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        if (!scope) return { tabs: [], activeTerminalId: null }
        const tabs =
          typeof terminalId === 'string' &&
          typeof targetIndex === 'number' &&
          Number.isFinite(targetIndex)
            ? deps.terminal.reorderTerminal(scope, terminalId, targetIndex)
            : deps.terminal.getTabs(scope)
        return { ...tabs, scopeId: scope }
      },
    },
    'terminal:close': {
      kind: 'invoke',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      needsUserActivation: true,
      denied: { tabs: [], activeTerminalId: null },
      handler: (sender, terminalId, rawScope) => {
        const contents = sender as WebContents
        const scope = activeRendererScope(terminalScopeBySender, contents, rawScope)
        if (!scope) return { tabs: [], activeTerminalId: null }
        const tabs =
          typeof terminalId === 'string'
            ? deps.terminal.closeUserTerminal(scope, terminalId, contents)
            : deps.terminal.getTabs(scope)
        return { ...tabs, scopeId: scope }
      },
    },
    'terminal:write': {
      kind: 'send',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      handler: (sender, terminalId, data, rawScope) => {
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        if (!scope || typeof terminalId !== 'string' || typeof data !== 'string') return
        if (data.length === 0 || data.length > MAX_TERMINAL_WRITE_CHARS) return
        if (data.length <= MAX_PTY_REPLY_CHARS && PTY_REPLY.test(data)) {
          writeTerminalText(deps.terminal, scope, terminalId, data)
          return
        }
        const contents = sender as WebContents
        if (!hasRecentDeliberateInput(contents)) return
        writeTerminalText(deps.terminal, scope, terminalId, data, contents)
      },
    },
    'terminal:resize': {
      kind: 'send',
      gate: 'app-origin',
      requires: 'terminal',
      passSender: true,
      handler: (sender, terminalId, cols, rows, rawScope) => {
        // `typeof NaN === 'number'`, and the downstream `cols <= 0` guard is
        // false for NaN, so an unfinite value reached pty.resize() intact.
        if (typeof terminalId !== 'string') return
        if (!isPositiveFinite(cols) || !isPositiveFinite(rows)) return
        const scope = rendererScope(terminalScopeBySender, sender as WebContents, rawScope)
        if (!scope) return
        deps.terminal.resize(scope, terminalId, toCellCount(cols, 1), toCellCount(rows, 1))
      },
    },
    'offline:retry': {
      kind: 'send',
      gate: 'local-page',
      passSender: true,
      handler: (sender) => deps.retryLoad(sender as WebContents),
    },
    // The `server:` family is local-page only, and deliberately so: the one
    // surface that repoints the shell at another deployment must keep working
    // when the current one is unreachable (the offline page is where a
    // self-hoster with a typo'd origin actually lands), and must never be
    // drivable by a page the current server serves.
    'server:open': {
      kind: 'send',
      gate: 'local-page',
      handler: () => deps.server.open(),
    },
    'server:get-configuration': {
      kind: 'invoke',
      gate: 'local-page',
      denied: null,
      handler: () => deps.server.getConfiguration(),
    },
    'server:set-origin': {
      kind: 'invoke',
      gate: 'local-page',
      denied: { ok: false, error: 'The server can only be changed from the Sim app itself.' },
      handler: (origin) =>
        typeof origin === 'string'
          ? deps.server.setOrigin(origin)
          : { ok: false, error: 'Server URL is required' },
    },
  }

  const senderAllowed = (event: IpcMainEvent | IpcMainInvokeEvent, gate: ChannelGate): boolean => {
    if (gate === 'any') return true
    if (gate === 'app-origin') return isAppOriginSender(event, deps.appOrigin())
    if (gate === 'app-or-local-page') {
      return (
        isAppOriginSender(event, deps.appOrigin()) || isLocalPageSender(event, deps.isLocalPageUrl)
      )
    }
    if (gate === 'browser-page') return isAgentWebContents(event.sender)
    return isLocalPageSender(event, deps.isLocalPageUrl)
  }

  const featureAllowed = (feature: ChannelFeature | undefined): boolean => {
    if (!feature) return true
    if (!deps.accountDataAvailable()) return false
    const preferences = deps.settings.getStoredPreferences()
    return feature === 'browser' ? preferences.browserEnabled : preferences.terminalEnabled
  }

  const accountDataAllowed = (spec: ChannelSpec): boolean =>
    spec.requiresAccountData !== true || deps.accountDataAvailable()

  const requiresUserActivation = (
    requirement: ChannelSpecBase['needsUserActivation'],
    args: readonly unknown[]
  ): boolean => (typeof requirement === 'function' ? requirement(args) : requirement === true)

  const features = desktopFeatures(deps.platform ?? process.platform, deps.osVersion)

  const usesBrowserProfile = (channel: string, spec: ChannelSpec, args: readonly unknown[]) =>
    spec.usesBrowserProfile === undefined
      ? channel.startsWith('browser-')
      : spec.usesBrowserProfile !== false && spec.usesBrowserProfile(args)
  const browserProfileReady = (channel: string, spec: ChannelSpec, args: readonly unknown[]) =>
    usesBrowserProfile(channel, spec, args) ? deps.browserProfileReady() : true
  /**
   * How many calls each sender got past the gate on a channel that only sometimes waits, so one
   * held there (a show) cannot land after its own later one that went straight through (a hide).
   * Per sender: the panel itself decides between windows, and refuses a hide from one that does not
   * hold it. One count per sender, not per channel, while panel bounds are the only such channel.
   */
  const passedGate = new WeakMap<WebContents, number>()

  for (const [channel, spec] of Object.entries(channels)) {
    if (spec.platformFeature && !features[spec.platformFeature]) continue
    if (spec.kind === 'invoke') {
      ipcMain.handle(channel, async (event, ...args) => {
        // The click belongs to the moment the call arrived, not to after the profile check.
        if (
          requiresUserActivation(spec.needsUserActivation, args) &&
          !senderHasUserGesture(event)
        ) {
          return spec.denied
        }
        const ready = browserProfileReady(channel, spec, args)
        if (ready !== true && !(await ready)) return spec.denied
        if (
          !senderAllowed(event, spec.gate) ||
          !featureAllowed(spec.requires) ||
          !accountDataAllowed(spec)
        ) {
          return spec.denied
        }
        let handlerArgs = args
        if (channel === 'computer-use:execute-tool') {
          if (!deps.computerUse?.isEnabled())
            throw new Error('Computer Use is switched off on this Mac.')
          const toolCallId = args[0]
          if (!isDesktopToolCallId(toolCallId)) throw new Error('Invalid tool call identifier.')
          const computerUse = deps.computerUse
          let ownerEnded = false
          const cancelOwnedTool = (): void => {
            if (ownerEnded) return
            ownerEnded = true
            computerUse.cancel(toolCallId)
          }
          const onNavigation = (
            _event: unknown,
            _url: string,
            isInPlace: boolean,
            isMainFrame: boolean
          ): void => {
            if (!isInPlace && isMainFrame) cancelOwnedTool()
          }
          /** A crashed renderer cannot send pagehide or Stop; main owns the action lifetime. */
          event.sender.on('destroyed', cancelOwnedTool)
          event.sender.on('render-process-gone', cancelOwnedTool)
          event.sender.on('did-start-navigation', onNavigation)
          try {
            if (event.sender.isDestroyed()) throw new Error('Computer Use session ended.')
            const options = args[2]
            const nodeState = isRecordLike(options) && options.nodeState === true
            const result = await computerUse.executeAuthorized(toolCallId, async () => {
              const authorization = await fetchDesktopToolAuthorization(
                event,
                deps,
                toolCallId,
                false,
                undefined,
                '/api/desktop/computer/authorize'
              )
              if (!authorization || authorization.toolName !== 'computer') {
                throw new Error('This is not an authorized pending Computer Use action.')
              }
              if (!senderAllowed(event, spec.gate) || !deps.accountDataAvailable())
                throw new Error('Computer Use session ended.')
              return { scopeId: authorization.chatId, input: authorization.args }
            })
            return nodeState ? result : withoutNodeState(result)
          } catch (error) {
            /** Electron drops custom Error properties; keep native dispatch certainty in data. */
            if (error instanceof ComputerUseError)
              return { kind: 'error', error: error.details } satisfies ComputerUseToolFailure
            throw error
          } finally {
            event.sender.removeListener('destroyed', cancelOwnedTool)
            event.sender.removeListener('render-process-gone', cancelOwnedTool)
            event.sender.removeListener('did-start-navigation', onNavigation)
          }
        }
        if (channel === 'browser-agent:execute-tool') {
          const toolCallId = args[0]
          const requestedTool = args[1]
          const requestedScope = parseDesktopScope(args[3])
          if (
            !isDesktopToolCallId(toolCallId) ||
            typeof requestedTool !== 'string' ||
            !isCurrentBrowserToolName(requestedTool) ||
            !requestedScope
          ) {
            return {
              ok: false,
              error: 'This browser action is not an authorized pending Copilot tool call.',
            }
          }
          const authorizationBoundary = captureBrowserToolQueueBoundary(requestedScope)
          if (!authorizationBoundary) {
            return {
              ok: false,
              error:
                'Sim already has too many browser actions queued. Wait for earlier actions to finish.',
            }
          }
          const authorization = await fetchDesktopToolAuthorization(event, deps, toolCallId)
          if (
            !authorization ||
            authorization.chatId !== requestedScope ||
            authorization.toolName !== requestedTool
          ) {
            releaseBrowserToolQueueBoundary(authorizationBoundary)
            return {
              ok: false,
              error: 'This browser action is not an authorized pending Copilot tool call.',
            }
          }
          handlerArgs = [
            authorization.chatId,
            toolCallId,
            authorization.toolName,
            authorization.args,
            authorizationBoundary,
          ]
        }
        if (channel === 'terminal:execute-tool') {
          const requestedTool = args[1]
          const authorization = await fetchDesktopToolAuthorization(event, deps, args[0])
          if (
            !authorization ||
            typeof requestedTool !== 'string' ||
            authorization.toolName !== requestedTool ||
            !isTerminalToolName(authorization.toolName)
          ) {
            return {
              ok: false,
              error: 'This terminal action is not an authorized pending Copilot tool call.',
            }
          }
          // The command executed is the one the server has on file for this
          // tool call, never the one the renderer passed in.
          handlerArgs = [authorization.chatId, args[0], authorization.toolName, authorization.args]
        }
        if (
          channel === 'desktop:local-filesystem' &&
          localFilesystemRequestNeedsUserActivation(args[0]) &&
          !senderHasUserGesture(event)
        ) {
          return {
            ok: false,
            code: 'ACCESS_DENIED',
            error: 'This local filesystem action requires an explicit user click.',
          }
        }
        if (
          channel === 'desktop:local-filesystem' &&
          localFilesystemRequestNeedsToolAuthorization(args[0]) &&
          !(await authorizeLocalFilesystemTool(event, deps, args[0]))
        ) {
          return {
            ok: false,
            code: 'ACCESS_DENIED',
            error: 'This local filesystem request is not an authorized pending Copilot tool call.',
          }
        }
        if (channel === 'desktop:local-files') {
          const generation = captureAccountDataGeneration()
          const origin = deps.appOrigin()
          const request = args[0]
          if (!isRecordLike(request) || !isDesktopToolCallId(request.toolCallId))
            return { ok: false, error: 'Invalid local file request.' }
          const key = JSON.stringify([event.sender.id, request.toolCallId])
          if (request.operation === 'cancel') {
            for (const pending of activeLocalFiles.get(key) ?? []) pending.abort()
            return { ok: false, error: 'Local file operation cancelled.' }
          }
          if (activeLocalFileCount >= 128)
            return {
              ok: false,
              error: 'Too many local file operations are running. Try again later.',
            }
          const controller = new AbortController()
          const controllers = activeLocalFiles.get(key) ?? new Set<AbortController>()
          controllers.add(controller)
          activeLocalFiles.set(key, controllers)
          activeLocalFileCount++
          try {
            let failureStatus: number | undefined
            const authorization = await fetchDesktopToolAuthorization(
              event,
              deps,
              request.toolCallId,
              request.operation === 'manifest' || request.operation === 'read',
              (status) => {
                failureStatus = status
              }
            )
            if (failureStatus === 409)
              return {
                ok: false,
                code: 'ALREADY_STARTED',
                error: 'This import is already running or was already started.',
              }
            if (
              !authorization ||
              !['read_local_file', 'import_local_files'].includes(authorization.toolName)
            )
              return { ok: false, error: 'This is not an authorized pending local file tool call.' }
            if (
              authorization.toolName === 'read_local_file'
                ? request.operation !== 'read'
                : request.operation !== 'manifest' && request.operation !== 'chunk'
            )
              return { ok: false, error: 'The operation does not match the pending tool call.' }
            const parent = deps.getWindowForContents(event.sender)
            if (!parent)
              return { ok: false, error: 'A desktop window is required to approve file access.' }
            const access = await deps.localFilePermissions.authorize(authorization, {
              parent: async () => parent,
              origin,
              generation,
              signal: controller.signal,
              isCurrent: () =>
                isAccountDataGenerationCurrent(generation) &&
                deps.accountDataAvailable() &&
                deps.appOrigin() === origin &&
                isAppOriginSender(event, origin),
              revalidate: async () =>
                isDeepStrictEqual(
                  authorization,
                  await fetchDesktopToolAuthorization(event, deps, request.toolCallId)
                ),
            })
            return await spec.handler(event.sender, request, authorization, access)
          } catch (error) {
            return { ok: false, error: localFileErrorMessage(error) }
          } finally {
            controllers.delete(controller)
            if (controllers.size === 0) activeLocalFiles.delete(key)
            activeLocalFileCount--
          }
        }
        if (spec.passSender) {
          handlerArgs = [event.sender, ...handlerArgs]
        }
        return spec.handler(...handlerArgs)
      })
    } else {
      ipcMain.on(channel, (event, ...args) => {
        // The click belongs to the moment the message arrived; the rest can change while it waits.
        if (
          requiresUserActivation(spec.needsUserActivation, args) &&
          !senderHasUserGesture(event)
        ) {
          return
        }
        const handle = () => {
          if (
            !senderAllowed(event, spec.gate) ||
            !featureAllowed(spec.requires) ||
            !accountDataAllowed(spec)
          ) {
            return
          }
          spec.handler(...(spec.passSender ? [event.sender, ...args] : args))
        }
        const passedAtArrival = passedGate.get(event.sender) ?? 0
        const sometimesWaits = typeof spec.usesBrowserProfile === 'function'
        const ready = browserProfileReady(channel, spec, args)
        if (ready === true) {
          if (sometimesWaits) passedGate.set(event.sender, passedAtArrival + 1)
          handle()
          return
        }
        // Held in arrival order until the profile's owner is settled, then checked as if it had
        // just arrived, and dropped if the profile stays shut or a later call went past it.
        void ready.then((open) => {
          if (!open || event.sender.isDestroyed()) return
          if (sometimesWaits && (passedGate.get(event.sender) ?? 0) !== passedAtArrival) return
          handle()
        })
      })
    }
  }
}
