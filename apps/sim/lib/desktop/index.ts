/**
 * THE single detection point for the Sim desktop app.
 *
 * The web app is served identically to browsers and to the desktop shell; the
 * only difference is the preload bridge the shell injects
 * (`window.simDesktop`, typed in `@sim/desktop-bridge`). Desktop features are
 * progressive enhancements: check for the bridge here, never assume it.
 *
 * Rules for scaling desktop features without scattering gates:
 * - Shared code must not touch `window.simDesktop` directly — add an accessor
 *   here (or a feature-scoped wrapper like `lib/browser-agent/transport.ts`
 *   that builds on {@link getDesktopBridge}) so "everything desktop" stays
 *   greppable from one module.
 * - Gate through a feature-named helper (e.g. {@link hasLocalFilesystem}) so
 *   callers remain explicit about what they need.
 * - The browser and terminal additionally have a device switch the user can
 *   turn off. `has*` answers whether the shell ships the surface (what the
 *   settings pages need, so the switch can be turned back on); `is*Enabled`
 *   answers whether it may actually run (what everything else needs).
 * - Anything advertised to the copilot backend must flow through
 *   {@link getDesktopChatCapabilities} so every chat surface reports
 *   capabilities consistently.
 */
import type { BrowserKnownSession } from '@sim/browser-protocol'
import type { DesktopPlatform, DesktopPreferences, SimDesktopApi } from '@sim/desktop-bridge'
import { truncate } from '@sim/utils/string'
import {
  DESKTOP_TERMINAL_HINT_ID_MAX_LENGTH,
  DESKTOP_TERMINAL_HINT_SHELL_MAX_LENGTH,
  DESKTOP_TERMINAL_HINT_TEXT_MAX_LENGTH,
} from '@/lib/mothership/chat/desktop-capabilities'

/** The preload bridge, or undefined outside the desktop app (and on the server). */
export function getDesktopBridge(): SimDesktopApi | undefined {
  if (typeof window === 'undefined') return undefined
  return window.simDesktop
}

/** True when running inside the Sim desktop app. */
export function isDesktopApp(): boolean {
  return getDesktopBridge() !== undefined
}

/** True when the shell can serve read-only local-directory grants. */
function hasLocalFilesystem(): boolean {
  return isDesktopApp()
}

/** True when the shell hosts the embedded agent browser. */
export function hasBrowserAgent(): boolean {
  return isDesktopApp()
}

/** True when the shell can run an interactive local shell for the agent. */
export function hasTerminal(): boolean {
  return isDesktopApp()
}

/** True when the shell exposes device-level desktop preferences. */
export function hasDesktopSettings(): boolean {
  return isDesktopApp()
}

/**
 * True when an internal link must navigate the current view rather than open a
 * second one. The shell has no tab strip, so its window-open policy routes a
 * same-origin `window.open` to a full new Sim window — where a browser would
 * have added a background tab, the desktop app throws up another window.
 */
export function prefersInPlaceNavigation(): boolean {
  return isDesktopApp()
}

/**
 * The device switches for the browser and terminal, cached because the chat UI
 * reads availability synchronously while the shell only answers over async
 * IPC. An unread value uses the shell default (enabled).
 *
 * Synchronous callers read the cache at call time. React consumers subscribe
 * to the same snapshot so asynchronous initialization and settings changes
 * update mounted UI without keeping a second copy of the preferences.
 */
let devicePreferences: DesktopPreferences | null = null
let devicePreferencesLoad: Promise<void> | null = null
const devicePreferencesListeners = new Set<() => void>()

function loadDevicePreferences(): Promise<void> {
  devicePreferencesLoad ??=
    getDesktopBridge()
      ?.settings.getPreferences()
      .then(setDesktopPreferencesSnapshot)
      .catch(() => {}) ?? Promise.resolve()
  return devicePreferencesLoad
}

/** Subscribes React consumers to the shared desktop-preference snapshot. */
export function subscribeDesktopPreferences(listener: () => void): () => void {
  devicePreferencesListeners.add(listener)
  void loadDevicePreferences()
  return () => {
    devicePreferencesListeners.delete(listener)
  }
}

function isSurfaceSwitchedOn(key: 'browserEnabled' | 'terminalEnabled'): boolean {
  void loadDevicePreferences()
  return devicePreferences?.[key] !== false
}

/**
 * Publishes a preference change from the settings pages so the synchronous
 * gates below stop lagging a round trip behind the shell.
 */
export function setDesktopPreferencesSnapshot(preferences: DesktopPreferences): void {
  devicePreferences = preferences
  devicePreferencesLoad = Promise.resolve()
  for (const listener of devicePreferencesListeners) listener()
}

/** True when the agent browser is installed and switched on for this device. */
export function isBrowserAgentEnabled(): boolean {
  return hasBrowserAgent() && isSurfaceSwitchedOn('browserEnabled')
}

/** True when the agent terminal is installed and switched on for this device. */
export function isTerminalEnabled(): boolean {
  return hasTerminal() && isSurfaceSwitchedOn('terminalEnabled')
}

/**
 * The installed shell's semver, or undefined in a browser. Input to the
 * minimum-shell-version gate (see `lib/desktop/min-version.ts`).
 */
export function getDesktopShellVersion(): string | undefined {
  return getDesktopBridge()?.version
}

/**
 * The shell's operating system, or undefined in a browser. Shells that predate
 * the field are all macOS.
 */
export function getDesktopPlatform(): DesktopPlatform | undefined {
  const bridge = getDesktopBridge()
  return bridge ? (bridge.platform ?? 'darwin') : undefined
}

/** The shell updater surface, when the installed shell provides one. */
export function getDesktopUpdates(): SimDesktopApi['updates'] | undefined {
  return getDesktopBridge()?.updates
}

/**
 * Summary of one open shell, sent with each request so the agent knows what is
 * already running without having to ask. No output and no environment: only
 * enough to pick a terminal and notice when one is occupied.
 */
interface DesktopTerminalHint {
  id: string
  cwd?: string
  running?: string
  interactive?: boolean
  active?: boolean
  /** The shell's program name (`zsh`, `pwsh`, `powershell`), so commands are written for it. */
  shell?: string
}

export interface DesktopChatCapabilities {
  desktopCapabilities?: {
    localFiles?: true
    localFilesystem?: true
    localReadClaims?: true
    browser?: true
    terminal?: true
    computerUse?: true
    platform?: DesktopPlatform
    computerUseAppCommands?: true
    /** The shell runs `browser_fill_saved_login`. */
    browserSavedLogins?: true
    /** This bundle shows a wait for the user with its Done button. */
    waitForUser?: true
    browserSessions?: BrowserKnownSession[]
    terminals?: DesktopTerminalHint[]
    /** The desktop's background executor, offered to run this turn's desktop tools. */
    deviceId?: string
    executor?: number
  }
}

/**
 * The capability fragment spread into chat request payloads. Mothership gates
 * user-local VFS guidance/routing and the browser subagent on these flags, so
 * in a plain web browser the model never sees the features.
 */
export async function getDesktopChatCapabilities(
  scopeId: string
): Promise<DesktopChatCapabilities> {
  const bridge = getDesktopBridge()
  // Never advertise a surface the user switched off, even on the first
  // request after launch, before the cached preferences have arrived.
  await loadDevicePreferences()
  const localFiles = typeof bridge?.localFiles === 'function'
  const localFilesystem = hasLocalFilesystem()
  const browser = isBrowserAgentEnabled()
  const terminal = isTerminalEnabled()
  // Device state only; the server decides whether the chat's permission group allows it.
  const computerUse = bridge?.computerUse
    ? await bridge.computerUse
        .getStatus()
        .then((status) => status.supported && status.enabled)
        .catch(() => false)
    : false
  // Sent every request so the agent knows what is already running without
  // spending a tool call to ask — and, more importantly, so it notices a
  // terminal that is occupied instead of launching a second copy into it.
  const terminals: DesktopTerminalHint[] =
    terminal && bridge
      ? await bridge.terminal
          .getTabs(scopeId)
          .then((state) =>
            state.tabs
              .filter((tab) => tab.terminalId.length <= DESKTOP_TERMINAL_HINT_ID_MAX_LENGTH)
              .map((tab) => ({
                id: tab.terminalId,
                ...(tab.cwd
                  ? { cwd: truncate(tab.cwd, DESKTOP_TERMINAL_HINT_TEXT_MAX_LENGTH, '') }
                  : {}),
                ...(tab.running
                  ? {
                      running: truncate(tab.running, DESKTOP_TERMINAL_HINT_TEXT_MAX_LENGTH, ''),
                    }
                  : {}),
                ...(tab.interactive ? { interactive: true as const } : {}),
                ...(tab.active ? { active: true as const } : {}),
                ...(tab.shell
                  ? { shell: truncate(tab.shell, DESKTOP_TERMINAL_HINT_SHELL_MAX_LENGTH, '') }
                  : {}),
              }))
          )
          .catch(() => [])
      : []
  const browserSessions =
    browser && bridge
      ? await bridge.browserAgent
          .getKnownSessions()
          .then((state) => state.sessions)
          .catch(() => [])
      : []
  const platform = getDesktopPlatform()
  // Shells without a background executor (every build before it ships) leave the turn unbound.
  const executorDevice = bridge?.desktopExecutor
    ? await bridge.desktopExecutor.getDevice().catch(() => null)
    : null
  return {
    ...(localFiles || localFilesystem || browser || terminal || computerUse
      ? {
          desktopCapabilities: {
            ...(localFiles ? { localFiles: true as const } : {}),
            ...(bridge?.localReadClaims === true ? { localReadClaims: true as const } : {}),
            ...(localFilesystem ? { localFilesystem: true as const } : {}),
            ...(browser ? { browser: true as const, waitForUser: true as const } : {}),
            ...(terminal ? { terminal: true as const } : {}),
            ...(computerUse ? { computerUse: true as const } : {}),
            ...(platform ? { platform } : {}),
            ...(computerUse && bridge?.computerUse?.appCommands === true
              ? { computerUseAppCommands: true as const }
              : {}),
            ...(browser && bridge?.browserAgent.savedLoginFill === true
              ? { browserSavedLogins: true as const }
              : {}),
            ...(terminals.length > 0 ? { terminals } : {}),
            ...(browserSessions.length > 0 ? { browserSessions } : {}),
            ...(executorDevice
              ? { deviceId: executorDevice.deviceId, executor: executorDevice.protocolVersion }
              : {}),
          },
        }
      : {}),
  }
}
