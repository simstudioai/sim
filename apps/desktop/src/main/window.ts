import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { Event, Rectangle, Session } from 'electron'
import { app, BrowserWindow, dialog, nativeTheme, screen, systemPreferences } from 'electron'
import { agentPermissionHandlers } from '@/main/browser-agent/registry'
import { type ConfigStore, isSafeInternalPath, type WindowBounds } from '@/main/config'
import { showShellDialog } from '@/main/dialogs'
import { isAppOrigin, isAuthSurfacePath } from '@/main/navigation'
import type { EventRecorder } from '@/main/observability'
import { attachShellTheme, backgroundColorFor, setShellTheme } from '@/main/shell-theme'
import { createSecureWebPreferences } from '@/main/window-preferences'

const logger = createLogger('DesktopWindow')

const DEFAULT_WIDTH = 1360
const DEFAULT_HEIGHT = 860
const MIN_WIDTH = 800
const MIN_HEIGHT = 600
const WINDOW_TITLE = 'Sim'
const BOUNDS_SAVE_DELAY_MS = 400
const ROUTE_SAVE_DELAY_MS = 500
/** The events Electron's own per-window `visibilityChanged` listener subscribes to. */
const VISIBILITY_EVENTS = ['show', 'hide', 'minimize', 'maximize', 'restore'] as const

/** Saved bounds are the window's normal size; the flags say how it was last shown over them. */
interface SavedWindowBounds extends WindowBounds {
  maximized?: boolean
  fullScreen?: boolean
}

/**
 * Makes Electron's own per-window visibility listener skip a destroyed window.
 * macOS can deliver a window's `show` (an occlusion change) after the window
 * has been destroyed, as when the app quits just as its first window appears;
 * that listener then reads `isVisible()` from the dead window and throws
 * "Object has been destroyed" as an uncaught main-process exception during
 * shutdown. Call it from `browser-window-created`, which Electron emits right
 * after subscribing that listener, so it is the only one on these events.
 */
export function guardVisibilityListenersAfterDestroy(win: BrowserWindow): void {
  const emitter: NodeJS.EventEmitter = win
  for (const event of VISIBILITY_EVENTS) {
    for (const listener of emitter.listeners(event) as ((...args: unknown[]) => void)[]) {
      emitter.removeListener(event, listener)
      emitter.on(event, (...args: unknown[]) => {
        if (!win.isDestroyed()) listener.apply(win, args)
      })
    }
  }
}

/**
 * The permission matrix: sanitized clipboard writes and microphone access for
 * the trusted app origin, default-deny for everything else including unknown
 * future permissions (clipboard reads, camera, and screen capture stay denied).
 *
 * `media` is what the composer's voice input runs on, and is narrowed to
 * audio-only requests so a `getUserMedia({ video: true })` still gets nothing.
 * Both grants are scoped to the app's own origin, which already reaches far
 * more sensitive surfaces through the preload bridge, so they widen nothing
 * that a compromise of that origin would not already own.
 *
 * `mediaTypes` is the capture kind Chromium asked for. It is absent on
 * non-media permissions and, on the check path, may arrive as `unknown` — an
 * un-narrowable request is treated as a camera request and denied.
 */
export function resolvePermission(
  permission: string,
  requestingOrigin: string,
  appOrigin: string,
  mediaTypes?: readonly string[]
): boolean {
  if (!requestingOrigin || requestingOrigin !== appOrigin) {
    return false
  }
  if (permission === 'media') {
    return (
      mediaTypes !== undefined &&
      mediaTypes.length > 0 &&
      mediaTypes.every((type) => type === 'audio')
    )
  }
  return permission === 'clipboard-sanitized-write'
}

/**
 * macOS gates microphone capture behind TCC on top of Chromium's own
 * permission, and Chromium does not raise that system prompt for an Electron
 * app — an un-granted app just gets a hard `NotAllowedError`. So the shell
 * asks for OS access itself and only then answers the page's request.
 *
 * A `denied`/`restricted` status is not re-askable: macOS shows no second
 * prompt, so this resolves false and the renderer surfaces the "blocked"
 * message rather than the click doing nothing at all.
 */
export async function ensureMicrophoneAccess(): Promise<boolean> {
  if (process.platform !== 'darwin') {
    return true
  }
  const status = systemPreferences.getMediaAccessStatus('microphone')
  if (status === 'granted') {
    return true
  }
  if (status === 'denied' || status === 'restricted') {
    logger.warn('Microphone access is blocked by macOS privacy settings', { status })
    return false
  }
  try {
    const granted = await systemPreferences.askForMediaAccess('microphone')
    logger.info('Requested macOS microphone access', { granted })
    return granted
  } catch (error) {
    logger.error('Could not request macOS microphone access', { error: getErrorMessage(error) })
    return false
  }
}

function originOf(raw: string): string {
  try {
    return new URL(raw).origin
  } catch {
    return ''
  }
}

/**
 * Installs both permission handlers (request + check) on a session from the
 * shared permission matrix.
 */
export function setupPermissionHandlers(session: Session, getAppOrigin: () => string): void {
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const browserPermissions = agentPermissionHandlers(webContents)
    if (browserPermissions) {
      browserPermissions.request(webContents, permission, callback, details)
      return
    }
    const requestingUrl = details.requestingUrl || webContents?.getURL() || ''
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined
    if (!resolvePermission(permission, originOf(requestingUrl), getAppOrigin(), mediaTypes)) {
      callback(false)
      return
    }
    if (permission === 'media') {
      void ensureMicrophoneAccess().then(callback)
      return
    }
    callback(true)
  })

  session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const browserPermissions = agentPermissionHandlers(webContents)
    if (browserPermissions)
      return browserPermissions.check(webContents, permission, requestingOrigin, details)
    const mediaTypes = details.mediaType ? [details.mediaType] : undefined
    return resolvePermission(permission, originOf(requestingOrigin), getAppOrigin(), mediaTypes)
  })
}

/**
 * Drops persisted bounds that are malformed or implausibly small so a bad
 * settings file can never produce an unusable window.
 */
export function sanitizeBounds(bounds: WindowBounds | undefined): WindowBounds | undefined {
  if (!bounds) {
    return undefined
  }
  const { x, y, width, height } = bounds
  if (!Number.isFinite(width) || !Number.isFinite(height)) {
    return undefined
  }
  if (width < MIN_WIDTH || height < MIN_HEIGHT) {
    return undefined
  }
  if ((x !== undefined && !Number.isFinite(x)) || (y !== undefined && !Number.isFinite(y))) {
    return { width, height }
  }
  return bounds
}

/** Keeps restored bounds fully visible within the display Electron matched to them. */
export function fitBoundsToWorkArea(bounds: WindowBounds, workArea: Rectangle): WindowBounds {
  const width = Math.min(bounds.width, workArea.width)
  const height = Math.min(bounds.height, workArea.height)
  const x = Math.min(
    Math.max(bounds.x ?? workArea.x, workArea.x),
    workArea.x + workArea.width - width
  )
  const y = Math.min(
    Math.max(bounds.y ?? workArea.y, workArea.y),
    workArea.y + workArea.height - height
  )
  return { x, y, width, height }
}

/**
 * Applies the shared renderer unload decision to main and child windows.
 * Electron requires this decision before the event returns. Keep this one
 * synchronous OS confirmation: awaiting a renderer dialog here loses the
 * pending navigation or close and can discard unsaved changes.
 */
export function handleWillPreventUnload(
  win: BrowserWindow,
  event: Event,
  exitCommitted: boolean
): void {
  if (exitCommitted) {
    event.preventDefault()
    return
  }
  const choice = dialog.showMessageBoxSync(win, {
    type: 'question',
    buttons: ['Stay', 'Leave'],
    defaultId: 0,
    cancelId: 0,
    message: 'Leave Sim?',
    detail: 'Changes you made may not be saved.',
  })
  if (choice === 1) {
    event.preventDefault()
  }
}

/**
 * Points the native caption (and Electron-drawn menus) at Sim's own theme
 * choice on Windows. Only the user's app-wide *preference* (`sim-theme`) may
 * drive this, never the resolved theme or a page's own theme: `themeSource` is
 * process-wide and also pins `prefers-color-scheme`, so a forced-light page in
 * one window would repaint every window, and pinning a resolved "light" would
 * freeze a Sim set to follow the system. A sender that reports no preference
 * leaves the OS default in place.
 */
function syncNativeThemeSource(preference: unknown): void {
  if (preference !== 'system' && preference !== 'dark' && preference !== 'light') return
  if (nativeTheme.themeSource !== preference) nativeTheme.themeSource = preference
}

export interface CreateMainWindowDeps {
  config: ConfigStore
  events: EventRecorder
  appOrigin: () => string
  partition: string
  preloadPath: string
  isPackaged: boolean
  onClosed: () => void
  /**
   * A committed restart, or a quit the user already confirmed over unsaved work, must not be
   * cancelled or asked about again by a renderer's beforeunload handler.
   */
  isExitCommitted: () => boolean
  onFullScreenChange?: (isFullScreen: boolean) => void
  /**
   * Restores the persisted screen position for the first window. Secondary
   * windows omit it so the OS can cascade them instead of stacking every
   * window at the exact same coordinates.
   */
  restorePosition?: boolean
  /**
   * Opens the window without showing it or taking focus, as when the OS opens Sim at login:
   * kept hidden (the tray reopens it) or minimized.
   */
  background?: 'hidden' | 'minimized'
  /** Injectable for platform-specific window behavior tests. */
  platform?: NodeJS.Platform
  /**
   * Window icon for Windows runs that have no packaged executable icon to
   * inherit; packaged builds omit it.
   */
  icon?: string
}

/**
 * Creates the hardened main window: persisted bounds and zoom, theme-matched
 * background, beforeunload passthrough, renderer crash/hang recovery, and
 * last-route tracking for relaunch restore.
 */
export function createMainWindow(deps: CreateMainWindowDeps): BrowserWindow {
  const saved: SavedWindowBounds | undefined = deps.config.get('windowBounds')
  const bounds = sanitizeBounds(saved)
  const restorePosition = deps.restorePosition ?? true
  let restoredBounds = bounds
  if (restorePosition && bounds?.x !== undefined && bounds.y !== undefined) {
    const savedRectangle = { x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height }
    restoredBounds = fitBoundsToWorkArea(bounds, screen.getDisplayMatching(savedRectangle).workArea)
  }
  const platform = deps.platform ?? process.platform
  const win = new BrowserWindow({
    title: WINDOW_TITLE,
    width: restoredBounds?.width ?? DEFAULT_WIDTH,
    height: restoredBounds?.height ?? DEFAULT_HEIGHT,
    x: restorePosition ? restoredBounds?.x : undefined,
    y: restorePosition ? restoredBounds?.y : undefined,
    minWidth: MIN_WIDTH,
    minHeight: MIN_HEIGHT,
    // No separate title bar: the page renders full-bleed to the window's top
    // edge with the traffic lights inset over it (Codex-style).
    ...(platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset' as const,
          // Explicit so the published `titlebar-area-*` geometry is stable.
          trafficLightPosition: { x: 12, y: 12 },
          // Publishes the traffic lights' geometry (81x38 DIP) as the
          // `titlebar-area-*` CSS env vars, which Chromium rescales under page
          // zoom so the reserved lane holds its physical size.
          titleBarOverlay: true,
        }
      : {}),
    // Windows keeps its native frame; the menu bar stays out of the page's
    // space until Alt reveals it.
    ...(platform === 'win32'
      ? { autoHideMenuBar: true, ...(deps.icon ? { icon: deps.icon } : {}) }
      : {}),
    show: false,
    backgroundColor: backgroundColorFor(
      deps.config.get('themeBackground'),
      nativeTheme.shouldUseDarkColors
    ),
    webPreferences: createSecureWebPreferences(deps.partition, deps.preloadPath, deps.isPackaged),
  })

  const restoreMaximized = restorePosition && saved?.maximized === true
  const restoreFullScreen = restorePosition && saved?.fullScreen === true
  // Maximizing shows the window, so a background window takes its saved state when first shown.
  const restoreSavedState = () => {
    if (restoreMaximized) win.maximize()
    if (restoreFullScreen) win.setFullScreen(true)
  }
  win.once('ready-to-show', () => {
    if (deps.background === 'hidden') {
      win.once('show', restoreSavedState)
      return
    }
    if (deps.background === 'minimized') {
      win.once('restore', restoreSavedState)
      win.minimize()
      return
    }
    if (restoreMaximized) win.maximize()
    win.show()
    if (restoreFullScreen) win.setFullScreen(true)
  })

  attachShellTheme(win)
  win.webContents.ipc.on('shell:app-theme', (event, theme: unknown, preference: unknown) => {
    if (
      event.sender !== win.webContents ||
      event.senderFrame !== win.webContents.mainFrame ||
      !isAppOrigin(event.senderFrame.url, deps.appOrigin()) ||
      (theme !== 'dark' && theme !== 'light')
    )
      return
    deps.config.set('themeBackground', theme)
    setShellTheme(theme)
    if (platform === 'win32') syncNativeThemeSource(preference)
  })

  let boundsTimer: NodeJS.Timeout | undefined
  const persistBounds = () => {
    clearTimeout(boundsTimer)
    boundsTimer = setTimeout(() => {
      if (win.isDestroyed()) return
      const maximized = win.isMaximized()
      const fullScreen = win.isFullScreen()
      // Normal bounds hold the size a maximized or full-screen window restores to.
      const next: SavedWindowBounds = {
        ...win.getNormalBounds(),
        ...(maximized ? { maximized } : {}),
        ...(fullScreen ? { fullScreen } : {}),
      }
      deps.config.set('windowBounds', next)
    }, BOUNDS_SAVE_DELAY_MS)
  }
  win.on('resize', persistBounds)
  win.on('move', persistBounds)
  win.on('maximize', persistBounds)
  win.on('unmaximize', persistBounds)
  win.on('enter-full-screen', () => {
    persistBounds()
    if (platform === 'darwin') {
      win.setTitle('')
    }
    deps.onFullScreenChange?.(true)
  })
  win.on('leave-full-screen', () => {
    persistBounds()
    if (platform === 'darwin') {
      win.setTitle(WINDOW_TITLE)
    }
    deps.onFullScreenChange?.(false)
  })
  win.on('page-title-updated', (event) => {
    if (platform === 'darwin' && win.isFullScreen()) {
      event.preventDefault()
      win.setTitle('')
    }
  })

  win.webContents.on('will-prevent-unload', (event) => {
    handleWillPreventUnload(win, event, deps.isExitCommitted())
  })

  let recoveryDialog: 'crash' | 'hang' | null = null
  let crashPendingAfterHang = false

  const showCrashRecovery = (): void => {
    if (win.isDestroyed()) return
    if (recoveryDialog !== null) {
      if (recoveryDialog === 'hang') crashPendingAfterHang = true
      return
    }
    recoveryDialog = 'crash'
    void showShellDialog(win, {
      type: 'error',
      buttons: ['Reload', 'Quit Sim'],
      defaultId: 0,
      cancelId: 0,
      message: 'Sim encountered a problem',
      detail: 'The page stopped unexpectedly. Reload to pick up where you left off.',
    })
      .then(({ response }) => {
        if (win.isDestroyed()) return
        if (response === 0) win.webContents.reload()
        else app.quit()
      })
      .catch((error) => {
        logger.error('Could not present renderer recovery', { error: getErrorMessage(error) })
      })
      .finally(() => {
        recoveryDialog = null
      })
  }

  win.webContents.on('render-process-gone', (_event, details) => {
    if (details.reason === 'clean-exit' || recoveryDialog === 'crash' || crashPendingAfterHang) {
      return
    }
    deps.events.record('renderer_gone', {
      reason: details.reason,
      exitCode: details.exitCode,
      crashDumpDir: app.getPath('crashDumps'),
    })
    showCrashRecovery()
  })

  win.webContents.on('unresponsive', () => {
    if (recoveryDialog !== null || win.isDestroyed()) return
    recoveryDialog = 'hang'
    deps.events.record('renderer_unresponsive')
    void showShellDialog(win, {
      type: 'warning',
      buttons: ['Wait', 'Reload'],
      defaultId: 0,
      cancelId: 0,
      message: 'Sim isn’t responding',
      detail: 'You can wait for it to recover or reload the page.',
    })
      .then(({ response }) => {
        if (!win.isDestroyed() && response === 1) {
          win.webContents.reload()
        }
      })
      .catch((error) => {
        logger.error('Could not present unresponsive renderer recovery', {
          error: getErrorMessage(error),
        })
      })
      .finally(() => {
        recoveryDialog = null
        if (crashPendingAfterHang) {
          crashPendingAfterHang = false
          showCrashRecovery()
        }
      })
  })

  let zoomRestored = false
  win.webContents.on('did-finish-load', () => {
    if (!zoomRestored) {
      zoomRestored = true
      const zoomLevel = deps.config.get('zoomLevel')
      if (typeof zoomLevel === 'number' && Number.isFinite(zoomLevel)) {
        win.webContents.setZoomLevel(zoomLevel)
      }
    }
  })

  let routeTimer: NodeJS.Timeout | undefined
  const recordRoute = (url: string) => {
    const origin = deps.appOrigin()
    if (!isAppOrigin(url, origin)) {
      return
    }
    const path = url.slice(origin.length) || '/'
    if (!isSafeInternalPath(path) || isAuthSurfacePath(path)) {
      return
    }
    clearTimeout(routeTimer)
    routeTimer = setTimeout(() => {
      if (!win.isDestroyed()) {
        deps.config.set('lastRoute', path)
      }
    }, ROUTE_SAVE_DELAY_MS)
  }
  win.webContents.on('did-navigate', (_event, url) => recordRoute(url))
  win.webContents.on('did-navigate-in-page', (_event, url) => recordRoute(url))

  win.on('closed', () => {
    clearTimeout(routeTimer)
    deps.onClosed()
  })

  return win
}

export interface SecondInstanceDeps {
  /** The existing full Sim window, creating one only when none is open. */
  ensureMainWindow: () => Promise<BrowserWindow>
  createWindow: () => Promise<BrowserWindow>
  showWindow: (win: BrowserWindow) => void
  /** Injectable for platform-specific lifecycle tests. */
  platform?: NodeJS.Platform
}

/**
 * Answers a second OS launch forwarded by the single-instance lock. On
 * Windows every Start-menu, taskbar, or shortcut launch while Sim runs
 * arrives here, so it must surface the window the user already has rather
 * than stack a new one per click. macOS only sees this for an explicit extra
 * launch (`open -n`), which keeps meaning "another window".
 */
export async function handleSecondInstance(deps: SecondInstanceDeps): Promise<void> {
  if ((deps.platform ?? process.platform) === 'darwin') {
    await deps.createWindow()
    return
  }
  deps.showWindow(await deps.ensureMainWindow())
}
