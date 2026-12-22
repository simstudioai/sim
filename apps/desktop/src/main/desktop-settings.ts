import { isAbsolute } from 'node:path'
import {
  cloneTerminalSelectedProfile,
  type DesktopAppearanceTheme,
  type DesktopNotificationPayload,
  type DesktopPreferenceKey,
  type DesktopPreferences,
  type DesktopZoomPercent,
  isDesktopAppearanceTheme,
  isDesktopZoomPercent,
  isMeetingShortcut,
  isQuickChatShortcut,
  isTerminalAppearanceTheme,
  type MeetingShortcut,
  type MeetingShortcutAction,
  type QuickChatShortcut,
  type TerminalThemeProfile,
} from '@sim/desktop-bridge'
import type { BrowserWindow } from 'electron'
import { app, Notification } from 'electron'
import type { ConfigStore, DesktopSettings } from '@/main/config'
import { isSafeInternalPath } from '@/main/config'

type DesktopAppearanceSettingKey = 'browserTheme' | 'terminalTheme'

const PREFERENCE_KEYS: ReadonlySet<string> = new Set<DesktopPreferenceKey>([
  'notificationsEnabled',
  'notificationSounds',
  'notificationsOnlyWhenUnfocused',
  'launchAtLogin',
  'autoDownloadUpdates',
  'trayEnabled',
  'browserEnabled',
  'terminalEnabled',
])

export function isDesktopPreferenceKey(value: unknown): value is DesktopPreferenceKey {
  return typeof value === 'string' && PREFERENCE_KEYS.has(value)
}

export interface DesktopSettingsService {
  /**
   * The renderer's view (`desktop:settings:*`): stored preferences plus what macOS reports (the
   * login item, Accessibility trust, shortcut availability), each a synchronous call of up to
   * several ms.
   */
  getPreferences(): DesktopPreferences
  /**
   * Stored preferences alone, with no macOS calls, for main-process readers: some run on hot
   * paths, such as each browser IPC message. `launchAtLogin` is the stored choice, and the
   * system-reported fields are absent.
   */
  getStoredPreferences(): DesktopPreferences
  setPreference(key: DesktopPreferenceKey, value: boolean): DesktopPreferences
  setBrowserSearchSuggestionsEnabled(enabled: boolean): DesktopPreferences
  setFullFileAccess(enabled: boolean): DesktopPreferences
  setPreventSleepWhileRunning(enabled: boolean): DesktopPreferences
  setQuickChatShortcut(shortcut: QuickChatShortcut | null): DesktopPreferences
  setMeetingShortcut(
    action: MeetingShortcutAction,
    shortcut: MeetingShortcut | null
  ): DesktopPreferences
  setMeetingSpeakerNames(enabled: boolean): DesktopPreferences
  setAppearancePreference(
    key: DesktopAppearanceSettingKey,
    value: DesktopAppearanceTheme
  ): DesktopPreferences
  setBrowserDefaultZoom(zoom: DesktopZoomPercent): DesktopPreferences
  setTerminalDefaultZoom(zoom: DesktopZoomPercent): DesktopPreferences
  selectTerminalProfile(profile: TerminalThemeProfile): DesktopPreferences
  chooseBrowserDownloadDirectory(): Promise<DesktopPreferences | null>
  notify(payload: DesktopNotificationPayload): boolean
  applySystemPreferences(): void
}

interface DesktopSettingsServiceDeps {
  config: ConfigStore
  /** Whether a settings file existed at launch, i.e. this is not a first run. */
  existingInstall: boolean
  onFullFileAccessChanged?: (preferences: DesktopPreferences) => void
  getMainWindow: () => BrowserWindow | null
  openMainWindowAt: (route?: string) => void
  setAutoDownloadUpdates: (enabled: boolean) => void
  /** Installs or tears down the menu-bar status item immediately. */
  setTrayEnabled: (enabled: boolean) => void
  /** Ends the running agent-browser session when the surface is turned off. */
  setBrowserEnabled: (enabled: boolean) => void
  /** Ends every open agent shell when the surface is turned off. */
  setTerminalEnabled: (enabled: boolean) => void
  /** Starts or stops keeping the machine awake for background work already running. */
  setPreventSleepWhileRunning: (enabled: boolean) => void
  setQuickChatShortcut: (shortcut: QuickChatShortcut | null) => void
  /** False while another app holds the quick chat shortcut. */
  isQuickChatShortcutAvailable: () => boolean
  /** Applies the stored meeting shortcuts. */
  bindMeetingShortcuts?: () => void
  /** The meeting shortcuts as they are bound, or null while this person cannot record. */
  getMeetingShortcuts?: () => DesktopPreferences['meetingShortcuts'] | null
  /** Naming meeting voices from the meeting app, or null where it cannot be had. */
  getMeetingSpeakerNames?: () => DesktopPreferences['meetingSpeakerNames'] | null
  /** Turns naming meeting voices from the meeting app on or off. */
  setMeetingSpeakerNames?: (enabled: boolean) => void
  /** Repaints current browser tabs when their persisted appearance changes. */
  setBrowserTheme: (theme: DesktopAppearanceTheme) => void
  /** Applies a new default zoom to current and future browser tabs. */
  setBrowserDefaultZoom: (zoom: DesktopZoomPercent) => void
  /** Applies a new default zoom to current and future terminal tabs. */
  setTerminalDefaultZoom: (zoom: DesktopZoomPercent) => void
  /** Notifies renderer chrome after a user-initiated browser appearance change. */
  onBrowserThemeChanged?: (theme: DesktopAppearanceTheme) => void
  /** Returns the OS Downloads folder used when no custom location is stored. */
  getDefaultBrowserDownloadDirectory: () => string
  /** Shows the OS folder picker, initially focused on the current location. */
  chooseBrowserDownloadDirectory: (defaultPath: string) => Promise<string | null>
  /** Injectable for platform-specific login item tests. */
  platform?: NodeJS.Platform
}

/**
 * Whether the OS owns the login item Sim reads back: only a packaged macOS app, whose item the
 * user can also turn off in System Settings without Sim. Elsewhere the stored preference stands.
 */
function osOwnsLoginItem(platform: NodeJS.Platform): boolean {
  return app.isPackaged && platform === 'darwin'
}

/** Whether the OS opened this launch at login, rather than the user opening Sim. */
export function wasOpenedAtLogin(platform: NodeJS.Platform = process.platform): boolean {
  return osOwnsLoginItem(platform) && app.getLoginItemSettings().wasOpenedAtLogin === true
}

/**
 * The stored quick chat shortcut, or null when off or never chosen. Every preset is already a
 * common chord somewhere (⌥Space for launchers and the non-breaking space), so Sim claims none
 * system-wide until the user picks one; the menu and tray still open quick chat.
 */
function readQuickChatShortcut(config: ConfigStore): QuickChatShortcut | null {
  const stored = config.get('quickChatShortcut')
  return isQuickChatShortcut(stored) ? stored : null
}

const MEETING_SHORTCUT_KEYS = {
  record: 'meetingRecordShortcut',
  hide: 'meetingHideShortcut',
} as const

/** The stored shortcut for a meeting action, or null when it has none. */
export function readMeetingShortcut(
  config: ConfigStore,
  action: MeetingShortcutAction
): MeetingShortcut | null {
  const stored = config.get(MEETING_SHORTCUT_KEYS[action])
  return isMeetingShortcut(action, stored) ? stored : null
}

/**
 * Stores a preference and writes it to disk now. A write that fails puts the
 * previous value back and throws, so the settings page reports the failure
 * instead of showing a change that is gone on the next launch.
 *
 * A settings file rejected at launch is the exception: the user was told then
 * that changes last only for this session, so the change applies in memory
 * rather than leaving every switch refusing to move.
 */
function persistSetting<K extends keyof DesktopSettings>(
  config: ConfigStore,
  key: K,
  value: DesktopSettings[K]
): void {
  const previous = config.get(key)
  config.set(key, value)
  if (config.flush() || config.getLoadProblem()) return
  config.set(key, previous)
  throw new Error('Could not save desktop settings')
}

function readPreferences(
  config: ConfigStore,
  defaultBrowserDownloadDirectory: string
): DesktopPreferences {
  const browserTheme = config.get('browserTheme')
  const browserDefaultZoom = config.get('browserDefaultZoom')
  const terminalDefaultZoom = config.get('terminalDefaultZoom')
  const storedBrowserDownloadDirectory = config.get('browserDownloadDirectory')
  const storedTerminalTheme = config.get('terminalTheme')
  return {
    notificationsEnabled: config.get('notificationsEnabled') ?? true,
    notificationSounds: config.get('notificationSounds') ?? true,
    notificationsOnlyWhenUnfocused: config.get('notificationsOnlyWhenUnfocused') ?? true,
    launchAtLogin: config.get('launchAtLogin') ?? false,
    autoDownloadUpdates: config.get('autoDownloadUpdates') ?? true,
    trayEnabled: config.get('trayEnabled') ?? true,
    browserEnabled: config.get('browserEnabled') ?? true,
    browserSearchSuggestionsEnabled: config.get('browserSearchSuggestionsEnabled') ?? true,
    terminalEnabled: config.get('terminalEnabled') ?? true,
    fullFileAccess: config.get('fullFileAccess') === true,
    preventSleepWhileRunning: config.get('preventSleepWhileRunning') ?? true,
    quickChatShortcut: readQuickChatShortcut(config),
    browserTheme: isDesktopAppearanceTheme(browserTheme) ? browserTheme : 'app',
    browserDefaultZoom: isDesktopZoomPercent(browserDefaultZoom) ? browserDefaultZoom : 100,
    browserDownloadDirectory:
      typeof storedBrowserDownloadDirectory === 'string' &&
      isAbsolute(storedBrowserDownloadDirectory)
        ? storedBrowserDownloadDirectory
        : defaultBrowserDownloadDirectory,
    terminalTheme: isTerminalAppearanceTheme(storedTerminalTheme) ? storedTerminalTheme : 'app',
    terminalDefaultZoom: isDesktopZoomPercent(terminalDefaultZoom) ? terminalDefaultZoom : 100,
  }
}

/**
 * Whether a focused window already shows what a notification is about. One without a route is
 * about the app as a whole, which a focused window always shows; one about a chat is news only
 * while that chat is in the background.
 */
function showsRoute(window: BrowserWindow, route: string | undefined): boolean {
  if (!route) return true
  try {
    const shown = new URL(window.webContents.getURL()).pathname
    return shown === new URL(route, 'https://sim.invalid').pathname
  } catch {
    return false
  }
}

/**
 * Owns device preferences and their native side effects. Renderer code can
 * request a change, but only this main-process service touches login items,
 * updater policy, window focus, or OS notifications.
 */
export function createDesktopSettingsService(
  deps: DesktopSettingsServiceDeps
): DesktopSettingsService {
  const platform = deps.platform ?? process.platform
  // macOS once defaulted to ⌥Space without storing it. An install from then keeps the chord it
  // already had rather than losing it on update. A first run records "off" explicitly, so its
  // next launch, which finds a settings file, is not mistaken for one of those installs.
  if (deps.config.get('quickChatShortcut') === undefined) {
    deps.config.set(
      'quickChatShortcut',
      deps.existingInstall && platform === 'darwin' ? 'Alt+Space' : null
    )
  }

  const readStored = (): DesktopPreferences =>
    readPreferences(deps.config, deps.getDefaultBrowserDownloadDirectory())

  const read = (): DesktopPreferences => {
    const preferences = readStored()
    const meetingShortcuts = deps.getMeetingShortcuts?.()
    const meetingSpeakerNames = deps.getMeetingSpeakerNames?.()
    return {
      ...preferences,
      launchAtLogin: osOwnsLoginItem(platform)
        ? app.getLoginItemSettings().openAtLogin
        : preferences.launchAtLogin,
      quickChatShortcutAvailable: deps.isQuickChatShortcutAvailable(),
      ...(meetingShortcuts ? { meetingShortcuts } : {}),
      ...(meetingSpeakerNames ? { meetingSpeakerNames } : {}),
    }
  }

  const applyLaunchAtLogin = (enabled: boolean) => {
    // Registering an unpackaged Electron binary at login is surprising and
    // points at the wrong executable. Persist the dev preference, then apply
    // it when the packaged app starts.
    if (app.isPackaged) {
      app.setLoginItemSettings({ openAtLogin: enabled })
    }
  }

  return {
    getPreferences: read,
    getStoredPreferences: readStored,
    setPreference(key, value) {
      persistSetting(deps.config, key, value)
      // Not debounced. Every branch below takes effect immediately, and
      // `launchAtLogin` writes state the OS keeps after we exit — so a kill
      // inside the debounce window would leave the login item registered
      // while the switch that registered it reads off, and toggling it back
      // on would be a no-op the store considers unchanged.
      switch (key) {
        case 'launchAtLogin':
          applyLaunchAtLogin(value)
          break
        case 'autoDownloadUpdates':
          deps.setAutoDownloadUpdates(value)
          break
        case 'trayEnabled':
          deps.setTrayEnabled(value)
          break
        case 'browserEnabled':
          deps.setBrowserEnabled(value)
          break
        case 'terminalEnabled':
          deps.setTerminalEnabled(value)
          break
        default:
          break
      }
      return read()
    },
    setBrowserSearchSuggestionsEnabled(enabled) {
      persistSetting(deps.config, 'browserSearchSuggestionsEnabled', enabled)
      return read()
    },
    setFullFileAccess(enabled) {
      deps.config.set('fullFileAccess', enabled)
      if (!deps.config.flush()) {
        deps.config.set('fullFileAccess', false)
        deps.onFullFileAccessChanged?.(read())
        throw new Error(
          'Could not save file access settings. Your previous setting may return after restarting Sim.'
        )
      }
      const preferences = read()
      deps.onFullFileAccessChanged?.(preferences)
      return preferences
    },
    setPreventSleepWhileRunning(enabled) {
      persistSetting(deps.config, 'preventSleepWhileRunning', enabled)
      deps.setPreventSleepWhileRunning(enabled)
      return read()
    },
    setQuickChatShortcut(shortcut) {
      persistSetting(deps.config, 'quickChatShortcut', shortcut)
      deps.setQuickChatShortcut(shortcut)
      return read()
    },
    setMeetingShortcut(action, shortcut) {
      persistSetting(deps.config, MEETING_SHORTCUT_KEYS[action], shortcut)
      deps.bindMeetingShortcuts?.()
      return read()
    },
    setMeetingSpeakerNames(enabled) {
      persistSetting(deps.config, 'meetingSpeakerNames', enabled)
      deps.setMeetingSpeakerNames?.(enabled)
      return read()
    },
    setAppearancePreference(key, value) {
      const previousBrowserTheme = key === 'browserTheme' ? readStored().browserTheme : undefined
      persistSetting(deps.config, key, value)
      if (key === 'browserTheme') {
        deps.setBrowserTheme(value)
        if (value !== previousBrowserTheme) {
          deps.onBrowserThemeChanged?.(value)
        }
      }
      return read()
    },
    setBrowserDefaultZoom(zoom) {
      persistSetting(deps.config, 'browserDefaultZoom', zoom)
      deps.setBrowserDefaultZoom(zoom)
      return read()
    },
    setTerminalDefaultZoom(zoom) {
      persistSetting(deps.config, 'terminalDefaultZoom', zoom)
      deps.setTerminalDefaultZoom(zoom)
      return read()
    },
    selectTerminalProfile(profile) {
      persistSetting(deps.config, 'terminalTheme', cloneTerminalSelectedProfile(profile))
      return read()
    },
    async chooseBrowserDownloadDirectory() {
      const current = readStored().browserDownloadDirectory
      const selected = await deps.chooseBrowserDownloadDirectory(current)
      if (!selected || !isAbsolute(selected)) return null
      persistSetting(deps.config, 'browserDownloadDirectory', selected)
      return read()
    },
    notify(payload) {
      const preferences = readStored()
      if (!preferences.notificationsEnabled || !Notification.isSupported()) {
        return false
      }
      const window = deps.getMainWindow()
      // A focused window holds back every notification, as it always has. Only a background
      // chat's completion is shown anyway when the focused window is somewhere else.
      if (
        preferences.notificationsOnlyWhenUnfocused &&
        window?.isFocused() &&
        (!payload.background || showsRoute(window, payload.route))
      ) {
        return false
      }

      const notification = new Notification({
        title: payload.title,
        body: payload.body,
        silent: !preferences.notificationSounds,
      })
      notification.on('click', () => {
        deps.openMainWindowAt(
          payload.route && isSafeInternalPath(payload.route) ? payload.route : undefined
        )
      })
      notification.show()
      return true
    },
    applySystemPreferences() {
      const preferences = readStored()
      if (!osOwnsLoginItem(platform)) applyLaunchAtLogin(preferences.launchAtLogin)
      deps.setAutoDownloadUpdates(preferences.autoDownloadUpdates)
      deps.setBrowserTheme(preferences.browserTheme)
      deps.setBrowserDefaultZoom(preferences.browserDefaultZoom)
      deps.setTerminalDefaultZoom(preferences.terminalDefaultZoom)
    },
  }
}
