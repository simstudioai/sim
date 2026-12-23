import { existsSync } from 'node:fs'
import { release } from 'node:os'
import { join } from 'node:path'
import type { ComputerUsePermission } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { OpenDialogOptions, Session, WebContents } from 'electron'
import {
  app,
  BrowserWindow,
  crashReporter,
  dialog,
  globalShortcut,
  net,
  Notification,
  powerSaveBlocker,
  session,
  shell,
} from 'electron'
import {
  accountDataTeardownKeepsBrowserProfile,
  beginAccountDataTeardown,
  captureAccountDataGeneration,
  completeDeploymentScopedTeardown,
  getAccountDataTeardownKind,
  getAccountDataTeardownOrigin,
  initializeAccountDataRecovery,
  isAccountDataGenerationCurrent,
  isAccountDataTeardownRequired,
  prepareAccountDataTeardownForQuit,
  retryAccountDataTeardown,
  waitForAccountDataMutations,
} from '@/main/account-data-generation'
import {
  newChatRoute,
  organizationIdFromRoute,
  quickChatRoute,
  settingsRoute,
  workspaceIdFromRoute,
} from '@/main/app-routes'
import {
  activateBrowserScope as activateAgentBrowserScope,
  cancelTool as cancelAgentBrowserTool,
  clearBrowserProfile as clearAgentBrowserProfile,
  type ClearBrowserProfileOptions,
  closeBrowserSession as closeAgentBrowserSession,
  executeTool as executeAgentBrowserTool,
  hasBrowserScopeSession,
  initDriver as initBrowserAgentDriver,
  isBrowserToolRunning,
  restoreBrowserScope as restoreAgentBrowserScope,
} from '@/main/browser-agent/driver'
import {
  canReportPanelBounds,
  capturePanelSnapshot as captureBrowserAgentPanelSnapshot,
  isPanelHeld as isBrowserPanelHeld,
  setPanelBounds as setBrowserAgentPanelBounds,
  setPanelOccluded as setBrowserAgentPanelOccluded,
} from '@/main/browser-agent/panel'
import {
  countProgressingBrowserDownloads,
  handleFocusedShortcut as handleFocusedBrowserShortcut,
  isBrowserScopeSuspended,
  quiesceBrowserSessions,
  setBrowserAppearanceTheme as setAgentBrowserTheme,
  setBrowserDefaultZoom as setAgentBrowserDefaultZoom,
  setPanelFocused as setBrowserAgentPanelFocused,
} from '@/main/browser-agent/session'
import { clearSignIns } from '@/main/browser-import'
import {
  browserProfileHasOwner,
  createBrowserProfileGate,
  disownBrowserProfile,
  holdBrowserProfileForOwner,
} from '@/main/browser-profile-owner'
import { attachClientInfo } from '@/main/client-info'
import { NativeComputerUseClient } from '@/main/computer-use/native-client'
import { ComputerUseService } from '@/main/computer-use/service'
import {
  channelForOrigin,
  createConfigStore,
  DEFAULT_ORIGIN,
  isSafeInternalPath,
  partitionForOrigin,
} from '@/main/config'
import { attachContextMenu, type ContextMenuDeps } from '@/main/context-menu'
import { attachCspFallback } from '@/main/csp'
import { DesktopChatSessionStore } from '@/main/desktop-chat-session-store'
import { createApprovalNotifier } from '@/main/desktop-executor/approval-notifier'
import { createDesktopToolRunner } from '@/main/desktop-executor/runner'
import { createDesktopExecutorService } from '@/main/desktop-executor/service'
import { createSleepBlocker } from '@/main/desktop-executor/sleep-blocker'
import { createDesktopSettingsService, wasOpenedAtLogin } from '@/main/desktop-settings'
import { attachDownloadHandling, countProgressingAppDownloads } from '@/main/downloads'
import { createAuthFlow, createConnectFlow, createHandoffManager } from '@/main/handoff'
import {
  installDocumentationHelpSearch,
  uninstallDocumentationHelpSearch,
} from '@/main/help-search'
import type { HostedPanelHost } from '@/main/hosted-panel'
import {
  countWindowsWithUnsavedChanges,
  createQuitGuard,
  describeInFlightWork,
} from '@/main/in-flight-work'
import { registerIpcHandlers } from '@/main/ipc'
import { attachLoadHealth, type LoadHealthHandle } from '@/main/load-health'
import { LocalFilePermissions } from '@/main/local-file-permissions'
import { executeLocalFileRequest } from '@/main/local-files'
import { LocalFilesystemService, mountVfsRoot } from '@/main/local-filesystem'
import { createEncryptedLocalFilesystemGrantStore } from '@/main/local-filesystem-grant-store'
import {
  attachLocalPageProtocol,
  isLocalPageUrl,
  localPageUrl,
  registerLocalPageScheme,
} from '@/main/local-pages'
import { createMeetings, type Meetings } from '@/main/meetings/feature'
import { readOrganizations, readWorkspaceOrganizationId } from '@/main/meetings/organizations'
import { installApplicationMenu } from '@/main/menu'
import { isAppOrigin, openExternalSafe } from '@/main/navigation'
import { createEventLog, installMainProcessFailureObservers } from '@/main/observability'
import { createQuickChat } from '@/main/quick-chat'
import { ScopedEventRouter } from '@/main/scoped-event-router'
import { installGlobalGuards } from '@/main/security-guards'
import { createServerWindow, relaunchApp } from '@/main/server-window'
import {
  canRevokeIn,
  createSessionLifecycleCoordinator,
  decideStartRoute,
  handleConnectIntercept,
  onSessionTokenChanged,
  probeSession,
  readSessionOrganizationId,
  readSessionUserId,
  resolveStartRoute,
} from '@/main/session-lifecycle'
import { offerSettingsRepair } from '@/main/settings-repair'
import { setShellTheme } from '@/main/shell-theme'
import { bringWindowToFront } from '@/main/shell-window'
import { attachTelemetryPolicy } from '@/main/telemetry-policy'
import { TerminalRegistry } from '@/main/terminal/registry'
import { createRunLedger } from '@/main/terminal/run-ledger'
import { installTray, type TrayHandle } from '@/main/tray'
import { checkForUpdatesInteractive, initUpdater, type UpdaterHandle } from '@/main/updater'
import { installBrowserUserAgent } from '@/main/user-agent'
import { showShellDialogOver } from '@/main/visible-dialog'
import {
  createMainWindow,
  guardVisibilityListenersAfterDestroy,
  setupPermissionHandlers,
} from '@/main/window'
import { attachWindowOpenPolicy, isPopupContents, type WindowPolicyDeps } from '@/main/windows'
import { CHANNEL_IDENTITIES } from '@/shared/channel-identity'
import { desktopFeatures } from '@/shared/platform-features'

const logger = createLogger('DesktopMain')

/**
 * Backstop for the sign-in flows, which are dispatched fire-and-forget from a
 * loopback callback and a navigation guard. The flows record their own expected
 * failures; this catches anything they do not, so a rejection cannot surface as
 * an unhandled one — the process-level observer is a last-resort restart path,
 * not routine control flow.
 */
function reportHandoffFailure(error: unknown): void {
  logger.error('Sign-in handoff failed', { error: getErrorMessage(error) })
}

/** Bounds what a hand-edited settings file can make an update relaunch open. */
const MAX_RELAUNCH_WINDOWS = 16

/** The System Settings privacy pane for each Computer Use permission. */
const PRIVACY_PANES: Record<ComputerUsePermission, string> = {
  accessibility: 'Privacy_Accessibility',
  screenCapture: 'Privacy_ScreenCapture',
  reminders: 'Privacy_Reminders',
  calendars: 'Privacy_Calendars',
  contacts: 'Privacy_Contacts',
}

function main(): void {
  app.enableSandbox()

  const userDataPath = app.getPath('userData')
  const settingsPath = join(userDataPath, 'settings.json')
  const existingInstall = existsSync(settingsPath)
  const config = createConfigStore(settingsPath)
  setShellTheme(config.get('themeBackground'))
  initializeAccountDataRecovery(join(userDataPath, 'account-data-teardown-required.json'))
  const recoveryOrigin = getAccountDataTeardownOrigin()
  if (isAccountDataTeardownRequired() && recoveryOrigin && !config.isPersistenceAvailable()) {
    const repaired = config.setOrigin(recoveryOrigin)
    if (!repaired.ok) {
      logger.error('Could not repair desktop settings for account-data recovery')
    }
  }
  const accountDataAvailable = () =>
    config.isPersistenceAvailable() && !isAccountDataTeardownRequired()
  const events = createEventLog(join(userDataPath, 'logs'))
  const appOrigin = () => config.getOrigin()
  /** Resource snapshots stay with the deployment that created this process. */
  const processOrigin = appOrigin()
  const recoveryPartition = `sim-settings-recovery-${process.pid}`
  const appPartition = (origin = appOrigin()) =>
    accountDataAvailable() ? partitionForOrigin(origin) : recoveryPartition
  const desktopChatSessions = new DesktopChatSessionStore(
    join(userDataPath, 'desktop-chat-sessions.json')
  )
  const clearDesktopChatSessions = (): void => {
    desktopChatSessions.clear()
  }
  const flushDesktopChatSessions = (phase: 'before-quit' | 'will-quit'): void => {
    if (!desktopChatSessions.flush()) {
      logger.warn('Could not flush encrypted task resource state', { phase })
    }
  }
  const localFilesystem = new LocalFilesystemService({
    grantStore: createEncryptedLocalFilesystemGrantStore(
      join(userDataPath, 'local-filesystem-grants.json')
    ),
  })
  const computerHelperPath = join(
    app.isPackaged ? process.resourcesPath : join(__dirname, 'native'),
    'Sim Computer Use.app',
    'Contents',
    'MacOS',
    'SimComputerUse'
  )
  const computerNative = new NativeComputerUseClient(computerHelperPath, () =>
    computerUse.invalidateSnapshots()
  )
  let computerStopShortcutRegistered = false
  const computerStopShortcut = 'CommandOrControl+Shift+Escape'
  const computerUse = new ComputerUseService({
    config,
    supported:
      desktopFeatures(process.platform).computerUse && Number.parseInt(release(), 10) >= 23,
    native: computerNative,
    createStatusProbe: () => new NativeComputerUseClient(computerHelperPath, () => {}),
    openPermissionSettings: (permission) =>
      shell.openExternal(
        `x-apple.systempreferences:com.apple.preference.security?${PRIVACY_PANES[permission]}`
      ),
    setStopShortcutActive: (active) => {
      if (active && !computerStopShortcutRegistered) {
        computerStopShortcutRegistered = globalShortcut.register(computerStopShortcut, () =>
          computerUse.cancel()
        )
      } else if (!active && computerStopShortcutRegistered) {
        globalShortcut.unregister(computerStopShortcut)
        computerStopShortcutRegistered = false
      }
      return computerStopShortcutRegistered
    },
    approveApp: async (target, signal) => {
      const result = await dialog.showMessageBox({
        type: 'question',
        title: 'Computer Use',
        message: `Allow Mothership to use ${target.displayName}?`,
        detail: `Mothership can read and operate this app, including taking screenshots. App: ${target.bundleId}`,
        buttons: ['Allow for This Task', 'Always Allow', 'Cancel'],
        defaultId: 2,
        cancelId: 2,
        noLink: true,
        signal,
      })
      return result.response === 0 ? 'once' : result.response === 1 ? 'always' : 'deny'
    },
    confirmAppCommand: async ({ appName, summary, change }, signal) => {
      const result = await dialog.showMessageBox({
        type: 'question',
        title: 'Computer Use',
        message:
          change === 'update'
            ? `Let Mothership change this in ${appName}?`
            : `Let Mothership add this to ${appName}?`,
        detail: summary,
        buttons: [change === 'update' ? 'Change' : 'Add', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
        signal,
      })
      return result.response === 0
    },
    onActivity: (activity) => {
      for (const win of getWindows()) {
        if (isAppOrigin(win.webContents.getURL(), appOrigin())) {
          win.webContents.send('computer-use:activity', activity)
        }
      }
    },
  })
  const localFilePermissions = new LocalFilePermissions(
    localFilesystem,
    () => config.get('fullFileAccess') === true,
    () => {
      desktopSettings.setFullFileAccess(true)
    }
  )
  const clearLocalFileAccess = async (
    options: ClearBrowserProfileOptions = { settingsPersistence: 'required' }
  ) => {
    config.set('fullFileAccess', false)
    const saved = config.flush()
    await localFilesystem.forgetAll()
    if (!saved && options.settingsPersistence === 'required') {
      throw new Error('Full file access could not be disabled')
    }
  }
  const scopeEvents = new ScopedEventRouter()
  const terminal = new TerminalRegistry(
    {
      load: (scopeId) => desktopChatSessions.getTerminal(processOrigin, scopeId) ?? undefined,
      save: (scopeId, snapshot) =>
        desktopChatSessions.setTerminal(processOrigin, scopeId, snapshot),
      migrate: (fromScopeId, toScopeId) =>
        desktopChatSessions.migrateTerminal(processOrigin, fromScopeId, toScopeId),
      disposeScope: (scopeId) => {
        desktopChatSessions.deleteScope(processOrigin, scopeId)
      },
    },
    undefined,
    createRunLedger(join(userDataPath, 'terminal-runs'))
  )
  const preloadPath = join(__dirname, 'preload.cjs')
  // Packaged Windows builds inherit the executable's icon; a dev run would show Electron's.
  const unpackagedWindowIcon =
    process.platform === 'win32' && !app.isPackaged
      ? join(
          __dirname,
          '..',
          'static',
          CHANNEL_IDENTITIES[channelForOrigin(processOrigin)].dockIcon
        )
      : undefined

  const windows = new Set<BrowserWindow>()
  const loadHealthByWindow = new Map<BrowserWindow, LoadHealthHandle>()
  let lastActiveWindow: BrowserWindow | null = null
  let ensureWindowCreation: Promise<BrowserWindow> | null = null
  let appSession: Session | null = null
  let sessionLifecycle: ReturnType<typeof createSessionLifecycleCoordinator> | null = null
  let resumingQuitAfterTeardown = false
  let quitPromptOpen = false
  let reopeningWindowAfterQuitCancel = false
  let committedRelaunchPending = false
  /** The quit under way has already asked, and waited for a meeting to end. */
  let quittingAfterMeeting = false
  let tray: TrayHandle | null = null
  let updater: UpdaterHandle | null = null
  let startupReady: Promise<void> | null = null
  const configuredPartitions = new Set<string>()

  const allowHttpLocalhost = () => !app.isPackaged || appOrigin().startsWith('http://')
  const getWindows = () => [...windows].filter((win) => !win.isDestroyed())
  const getMainWindow = () => {
    const focused = BrowserWindow.getFocusedWindow()
    if (focused && windows.has(focused) && !focused.isDestroyed()) {
      return focused
    }
    if (lastActiveWindow && windows.has(lastActiveWindow) && !lastActiveWindow.isDestroyed()) {
      return lastActiveWindow
    }
    return getWindows().at(-1) ?? null
  }
  installMainProcessFailureObservers({ events, getWindow: getMainWindow })
  app.on('browser-window-created', (_event, win) => guardVisibilityListenersAfterDestroy(win))
  const windowForContents = (contents: WebContents) => {
    const win = BrowserWindow.fromWebContents(contents)
    return win && windows.has(win) && !win.isDestroyed() ? win : null
  }
  /** The focused window, but only when it is one of ours. */
  const focusedAppWindow = () => {
    const focused = BrowserWindow.getFocusedWindow()
    return focused && windows.has(focused) && !focused.isDestroyed() ? focused : null
  }
  const broadcast = (channel: string, ...args: unknown[]) => {
    for (const win of getWindows()) {
      win.webContents.send(channel, ...args)
    }
  }

  /** Restore/show/focus one full Sim window and activate the app. */
  function showMainWindow(target?: BrowserWindow | null): void {
    const win = target ?? getMainWindow()
    if (!win) {
      app.focus({ steal: true })
      return
    }
    bringWindowToFront(win)
  }

  const handoff = createHandoffManager(
    {
      origin: appOrigin,
      openExternal: (url) => openExternalSafe(url, allowHttpLocalhost()),
      events,
      currentUserId: () => readSessionUserId(ensureAppSession(), appOrigin()),
    },
    {
      onLogin: (callback) => void authFlow.handleCallback(callback).catch(reportHandoffFailure),
      onConnect: (callback) => connectFlow.handleCallback(callback),
    }
  )

  const authFlow = createAuthFlow({
    handoff,
    origin: appOrigin,
    events,
    ensureMainWindow: async () => {
      let win = getMainWindow()
      if (!win) {
        win = await ensureMainWindow()
      }
      if (!win) {
        throw new Error('Main window unavailable')
      }
      return win
    },
  })

  const connectFlow = createConnectFlow({
    handoff,
    events,
    focusMainWindow: showMainWindow,
    notifyRenderer: (result) => {
      broadcast('desktop:oauth-connect-complete', result)
    },
  })

  installGlobalGuards({
    appOrigin,
    isPackaged: app.isPackaged,
    allowHttpLocalhost,
    isPopupContents,
    onLoginHandoff: (intent) => void authFlow.beginLoginHandoff(intent).catch(reportHandoffFailure),
    onConnectIntercept: (contents) => void handleConnectIntercept(contents, allowHttpLocalhost()),
  })

  function configureSessionForOrigin(origin: string) {
    const partition = appPartition(origin)
    const ses = session.fromPartition(partition)
    if (configuredPartitions.has(partition)) {
      return ses
    }
    configuredPartitions.add(partition)
    setupPermissionHandlers(ses, appOrigin)
    attachLocalPageProtocol(ses)
    attachCspFallback(ses, appOrigin)
    attachClientInfo(ses, appOrigin)
    attachDownloadHandling(ses, events)
    attachTelemetryPolicy(ses, config.get('blockThirdPartyAnalytics') ?? true)
    ses.setSpellCheckerLanguages(['en-US'])
    return ses
  }

  /**
   * Holds the browser profile for its owner after their session ended. False when that could not
   * be persisted: unheld, the next account could open it, so the caller wipes it instead.
   */
  const holdBrowserProfile = (): boolean => {
    try {
      holdBrowserProfileForOwner(config)
      return true
    } catch (error) {
      logger.warn('Could not hold the built-in browser for its owner; clearing it', {
        error: getErrorMessage(error),
      })
      return false
    }
  }

  /** Keeps the built-in browser shut until the account signed in owns its profile. */
  const browserProfileGate = createBrowserProfileGate({
    config,
    readUser: async () => {
      const ses = ensureAppSession()
      const userId = await readSessionUserId(ses, appOrigin())
      if (userId) return userId
      return (await probeSession(ses, appOrigin())) === 'invalid' ? undefined : null
    },
    signingOut: () => sessionLifecycle?.isTeardownActive() === true,
    clearProfile: async () => {
      await clearAgentBrowserProfile()
      desktopChatSessions.clearComponent('browser')
    },
    closeBrowser: closeAgentBrowserSession,
  })

  function ensureAppSession(): Session {
    if (appSession && sessionLifecycle) return appSession
    const ses = configureSessionForOrigin(appOrigin())
    appSession = ses
    sessionLifecycle = createSessionLifecycleCoordinator({
      appSession: ses,
      origin: appOrigin,
      events,
      getWindows,
      stopLocalActions: () => computerUse.cancel(),
      clearHandoffState: async () => {
        const stores = [
          { label: 'sign-in handoff state', clear: () => handoff.clear() },
          { label: 'browser sign-in handoffs', clear: clearSignIns },
          { label: 'recent tasks', clear: () => tray?.clearRecentChats() },
          {
            label: 'renderer session state',
            clear: () =>
              Promise.all(
                getWindows()
                  .filter((win) => canRevokeIn(win, appOrigin()))
                  .map((win) =>
                    win.webContents.executeJavaScript(
                      `(() => { sessionStorage.clear(); window.name = '' })()`,
                      true
                    )
                  )
              ).then(() => undefined),
          },
          // Shells are account-scoped runtime state. Leaving them alive across
          // sign-out would stream the previous account's output into the next
          // renderer and keep its local processes running invisibly.
          {
            label: 'background executor',
            clear: async () => {
              approvalNotifier.clear()
              await desktopExecutor.signOut()
            },
          },
          { label: 'meeting recording', clear: () => meetings?.sessionEnded() },
          {
            label: 'terminal sessions',
            // Agent commands are stopped by their own process groups first: closing a shell only
            // hangs up its foreground, and a tmux run outlives the Sim terminal entirely.
            clear: async () => {
              try {
                await terminal.stopAgentCommands()
                terminal.dispose()
              } finally {
                // After dispose, which saves each shell it closes. The browser tabs go with the
                // browser profile, which an expiry keeps for its owner.
                desktopChatSessions.clearComponent('terminal')
              }
            },
          },
          // The quick chat page belongs to the signed-out account and holds its chat.
          { label: 'quick chat', clear: () => quickChat.close() },
          { label: 'local filesystem grants', clear: () => clearLocalFileAccess() },
          { label: 'computer use', clear: () => computerUse.reset() },
        ]
        const outcomes = await Promise.allSettled(
          stores.map(({ clear }) => Promise.resolve().then(clear))
        )
        const failures = outcomes.flatMap((outcome, index) => {
          if (outcome.status === 'fulfilled') return []
          logger.error('Could not clear local account state', {
            store: stores[index].label,
            error: getErrorMessage(outcome.reason),
          })
          return [outcome.reason]
        })
        if (failures.length > 0) {
          throw new AggregateError(failures, 'Local account state survived teardown.')
        }
      },
      deleteUnsent: () => meetings?.signOut(),
      keepBrowserProfile: () => {
        if (!browserProfileHasOwner(config) || !holdBrowserProfile()) return false
        closeAgentBrowserSession()
        return true
      },
      disownBrowserProfile: () => disownBrowserProfile(config),
      clearBrowserProfile: async () => {
        // Browser profile teardown emits empty tab snapshots while closing its
        // live views. Clear task descriptors afterward so those snapshots
        // cannot recreate account-scoped state after sign-out.
        const failures: unknown[] = []
        await clearAgentBrowserProfile().catch((error) => failures.push(error))
        try {
          clearDesktopChatSessions()
        } catch (error) {
          failures.push(error)
        }
        if (failures.length > 0) {
          throw new AggregateError(failures, 'Browser account state survived teardown.')
        }
      },
    })
    return ses
  }

  async function ensureMainWindow(background?: 'hidden' | 'minimized'): Promise<BrowserWindow> {
    const existing = getMainWindow()
    if (existing) return existing
    if (ensureWindowCreation) return ensureWindowCreation

    const pending = createAndLoadAppWindow({ restorePosition: true, background })
    ensureWindowCreation = pending
    try {
      return await pending
    } finally {
      if (ensureWindowCreation === pending) {
        ensureWindowCreation = null
      }
    }
  }

  function routeFromAppUrl(rawUrl: string): string | null {
    try {
      const url = new URL(rawUrl)
      if (url.origin !== appOrigin()) return null
      const route = `${url.pathname}${url.search}${url.hash}`
      return isSafeInternalPath(route) ? route : null
    } catch {
      return null
    }
  }

  /**
   * Window-open policy for app pages: internal URLs open as full Sim windows. `activate` brings
   * the app forward for a caller that never activates it itself, like the macOS quick chat panel.
   */
  function appWindowPolicy({ activate }: { activate: boolean }): WindowPolicyDeps {
    return {
      appOrigin,
      openAppWindow: (url) => {
        const route = routeFromAppUrl(url)
        if (!route) return
        const opened = createAndLoadAppWindow({ route })
        if (activate) void opened.then(showMainWindow)
      },
      allowHttpLocalhost: allowHttpLocalhost(),
      isExitCommitted,
    }
  }

  function appContextMenuDeps(): ContextMenuDeps {
    return { isDev: !app.isPackaged, allowHttpLocalhost: allowHttpLocalhost() }
  }

  async function createAndLoadAppWindow({
    route: requestedRouteOverride,
    restorePosition = false,
    background,
  }: {
    route?: string
    restorePosition?: boolean
    background?: 'hidden' | 'minimized'
  } = {}): Promise<BrowserWindow> {
    const origin = appOrigin()
    const ses = ensureAppSession()
    const requestedRoute = decideStartRoute(requestedRouteOverride ?? config.get('lastRoute'))
    const route = await resolveStartRoute(ses, origin, requestedRoute)
    if (route !== requestedRoute) {
      config.set('lastRoute', route)
    }
    const win = createMainWindow({
      config,
      events,
      icon: unpackagedWindowIcon,
      appOrigin,
      partition: appPartition(origin),
      preloadPath,
      isPackaged: app.isPackaged,
      restorePosition,
      background,
      isExitCommitted,
      onFullScreenChange: (isFullScreen) => {
        if (!win.isDestroyed()) {
          win.webContents.send('desktop:window-state:changed', { isFullScreen })
        }
      },
      onClosed: () => {
        setBrowserAgentPanelBounds(null, win)
        windows.delete(win)
        loadHealthByWindow.delete(win)
        if (lastActiveWindow === win) {
          lastActiveWindow = getWindows().at(-1) ?? null
        }
        // Closing the last full window quits Sim; the quick chat must not keep the app alive.
        if (!staysOpenWithoutWindows() && getWindows().length === 0) quickChat.close()
      },
    })
    windows.add(win)
    lastActiveWindow = win
    win.on('focus', () => {
      lastActiveWindow = win
    })
    // Windows and Linux report a mouse's back and forward buttons as app
    // commands. They move the Browser tab the user is in, never the Sim shell.
    win.on('app-command', (_event, command) => {
      if (command === 'browser-backward') handleFocusedBrowserShortcut('back', win)
      else if (command === 'browser-forward') handleFocusedBrowserShortcut('forward', win)
    })
    // macOS reports a trackpad page swipe here only when "Swipe between pages"
    // allows three fingers. Electron's `left` is the swipe Safari treats as Back.
    win.on('swipe', (_event, direction) => {
      if (direction === 'left') handleFocusedBrowserShortcut('back', win)
      else if (direction === 'right') handleFocusedBrowserShortcut('forward', win)
    })
    // A fresh document (reload, origin change, crash recovery) has no browser
    // panel mounted yet — hide the embedded agent-browser view immediately
    // rather than letting it linger over the loading page.
    win.webContents.on('did-start-loading', () => {
      setBrowserAgentPanelBounds(null, win)
    })
    attachWindowOpenPolicy(win.webContents, appWindowPolicy({ activate: false }))
    attachContextMenu(win.webContents, appContextMenuDeps())
    const loadHealth = attachLoadHealth(win, {
      offlinePageUrl: (query) => localPageUrl('offline.html', query),
      getStartUrl: () => `${appOrigin()}${route}`,
      isOnline: () => net.isOnline(),
      events,
    })
    loadHealthByWindow.set(win, loadHealth)
    sessionLifecycle?.attachWindow(win)
    loadHealth.startWatchdog()
    // Fire-and-forget: the window and all its handlers are wired synchronously
    // above, so callers get a usable window immediately and the app menu and
    // updater never wait on the remote page's load (load-health surfaces any
    // failure).
    void win.loadURL(`${origin}${route}`).catch(() => {})
    return win
  }

  /**
   * An update relaunch reopens every app window where it was: the active one
   * through `lastRoute` like any launch, the rest from this list. Written only
   * once the relaunch is committed, and withdrawn if it fails.
   */
  function rememberWindowsForRelaunch(committed: boolean): void {
    if (!committed) {
      if (config.get('updateRelaunchRoutes') === undefined) return
      config.set('updateRelaunchRoutes', undefined)
      config.flush()
      return
    }
    const active = getMainWindow()
    const activeRoute = active ? routeFromAppUrl(active.webContents.getURL()) : null
    if (activeRoute) config.set('lastRoute', activeRoute)
    const otherRoutes = getWindows()
      .filter((win) => win !== active)
      .flatMap((win) => routeFromAppUrl(win.webContents.getURL()) ?? [])
    config.set('updateRelaunchRoutes', otherRoutes.length > 0 ? otherRoutes : undefined)
    config.flush()
  }

  /** Reopens the windows an update relaunch remembered, once the active window is up. */
  function restoreWindowsAfterRelaunch(): void {
    const routes: unknown = config.get('updateRelaunchRoutes')
    if (routes === undefined) return
    config.set('updateRelaunchRoutes', undefined)
    config.flush()
    if (!Array.isArray(routes)) return
    for (const route of routes.slice(0, MAX_RELAUNCH_WINDOWS)) {
      if (typeof route === 'string' && decideStartRoute(route) === route) {
        void createAndLoadAppWindow({ route })
      }
    }
  }

  /** Opens the Sim app's settings page in the active window. */
  function openSettings(): void {
    void openMainWindowAt(settingsRoute(config.get('lastRoute')))
  }

  /**
   * Brings the active window to front (creating one if needed), optionally
   * navigating it to an in-app route first — the seam used by the tray menu.
   */
  async function openMainWindowAt(route?: string): Promise<void> {
    let win = getMainWindow()
    if (!win) {
      win = await createAndLoadAppWindow({ route, restorePosition: true })
      showMainWindow(win)
      return
    }
    if (route) {
      void win.loadURL(`${appOrigin()}${route}`).catch(() => {})
    }
    showMainWindow(win)
  }

  const panelHost: HostedPanelHost = {
    partition: () => {
      // Configures the partition's permission and header handlers on first use, as a full window does.
      ensureAppSession()
      return appPartition()
    },
    themeBackground: () => config.get('themeBackground'),
    isPackaged: app.isPackaged,
    windowPolicy: appWindowPolicy({ activate: true }),
    contextMenu: appContextMenuDeps(),
  }

  const quickChat = createQuickChat({
    ...panelHost,
    isAvailable: accountDataAvailable,
    startUrl: () => `${appOrigin()}${quickChatRoute(config.get('lastRoute'))}`,
  })

  /** Installs or removes the menu-bar status item; safe to call repeatedly. */
  function setTrayEnabled(enabled: boolean): void {
    if (!enabled) {
      tray?.destroy()
      tray = null
      meetings?.trayChanged()
      return
    }
    if (!tray) {
      tray = installTray({
        partition: appPartition,
        appOrigin,
        lastRoute: () => config.get('lastRoute'),
        openMainWindow: (route) => void openMainWindowAt(route),
        openQuickChat: quickChat.toggle,
        meeting: meetings,
      })
      meetings?.trayChanged()
    }
  }

  const desktopSettings = createDesktopSettingsService({
    config,
    existingInstall,
    onFullFileAccessChanged: (preferences) => {
      broadcast('desktop:settings:full-file-access-changed', preferences)
    },
    getMainWindow,
    openMainWindowAt: (route) => void openMainWindowAt(route),
    setAutoDownloadUpdates: (enabled) => updater?.setAutoDownload(enabled),
    setTrayEnabled,
    // Switching a surface off ends what it is already running; the pages and
    // shells would otherwise keep going in the background. The profile and the
    // pinned strip survive, so switching back on resumes rather than restarts.
    setBrowserEnabled: (enabled) => {
      if (!enabled) closeAgentBrowserSession()
      desktopExecutor.refreshRegistration()
    },
    setTerminalEnabled: (enabled) => {
      // Agent commands are stopped by their process groups first; a tmux run outlives its shell.
      if (!enabled) {
        void terminal.stopAgentCommands().then(() => {
          // Switched back on while the commands stopped: the shells opened since are the user's.
          if (!desktopSettings.getStoredPreferences().terminalEnabled) terminal.dispose()
        })
      }
      desktopExecutor.refreshRegistration()
    },
    setPreventSleepWhileRunning: () => sleepBlocker.refresh(),
    setQuickChatShortcut: quickChat.bindShortcut,
    isQuickChatShortcutAvailable: quickChat.isShortcutAvailable,
    bindMeetingShortcuts: () => meetings?.bindShortcuts(),
    getMeetingShortcuts: () => meetings?.shortcuts(),
    getMeetingSpeakerNames: () => meetings?.speakerNames() ?? null,
    setMeetingSpeakerNames: (enabled) => meetings?.setSpeakerNames(enabled),
    setBrowserTheme: setAgentBrowserTheme,
    setBrowserDefaultZoom: setAgentBrowserDefaultZoom,
    setTerminalDefaultZoom: (zoom) => {
      broadcast('terminal:default-zoom-changed', zoom)
    },
    onBrowserThemeChanged: (theme) => {
      const win = getMainWindow()
      if (!win || win.isDestroyed() || win.webContents.isDestroyed()) return
      win.webContents.send('browser-agent:appearance-theme-changed', theme)
    },
    getDefaultBrowserDownloadDirectory: () => app.getPath('downloads'),
    chooseBrowserDownloadDirectory: async (defaultPath) => {
      const options: OpenDialogOptions = {
        title: 'Choose Browser Downloads Folder',
        buttonLabel: 'Choose',
        defaultPath,
        properties: ['openDirectory', 'createDirectory'],
      }
      const win = getMainWindow()
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options)
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
  })

  const sleepBlocker = createSleepBlocker({
    enabled: () => desktopSettings.getStoredPreferences().preventSleepWhileRunning ?? true,
    powerSaveBlocker,
  })

  const approvalNotifier = createApprovalNotifier({
    preferences: () => desktopSettings.getStoredPreferences(),
    focusedChatId: () => {
      const win = focusedAppWindow()
      if (!win) return null
      const route = routeFromAppUrl(win.webContents.getURL())
      return route ? (/\/chat\/([^/?#]+)/.exec(route)?.[1] ?? null) : null
    },
    openRoute: (route) => void openMainWindowAt(route),
    createNotification: (options) =>
      Notification.isSupported() ? new Notification(options) : null,
  })

  let agentWorkRunning = false
  const desktopExecutor = createDesktopExecutorService({
    userDataPath,
    origin: appOrigin,
    appSession: ensureAppSession,
    preferences: () => desktopSettings.getStoredPreferences(),
    accountDataAvailable,
    onApprovals: (items) => approvalNotifier.update(items),
    onBusyChange: (busy) => {
      agentWorkRunning = busy
      sleepBlocker.setBusy(busy)
    },
    // A result the model has makes a tmux run it handed back as still going collectable across a
    // restart.
    onResultDelivered: (toolCallId) => terminal.markRunDelivered(toolCallId),
    // A result the model never got leaves such a run with no one to come back to it, so it is
    // stopped, as the launch sweep stops a previous process's.
    onResultNotDelivered: (toolCallId) => void terminal.stopUndeliveredRun(toolCallId),
    runner: createDesktopToolRunner({
      preferences: () => desktopSettings.getStoredPreferences(),
      accountDataAvailable,
      browser: {
        executeTool: executeAgentBrowserTool,
        cancelTool: cancelAgentBrowserTool,
        hasSession: hasBrowserScopeSession,
        restoreScope: restoreAgentBrowserScope,
        profileReady: () => browserProfileGate.ready(),
      },
      terminal,
      localFiles: {
        request: async (call, request, signal) => {
          const generation = captureAccountDataGeneration()
          const origin = appOrigin()
          const authorization = { toolName: call.toolName, args: call.args }
          try {
            const access = await localFilePermissions.authorize(authorization, {
              parent: async () => getMainWindow(),
              origin,
              generation,
              signal,
              isCurrent: () =>
                isAccountDataGenerationCurrent(generation) &&
                accountDataAvailable() &&
                appOrigin() === origin,
              revalidate: () => desktopExecutor.revalidateCall(call),
            })
            return await executeLocalFileRequest(request, authorization, access)
          } catch (error) {
            return { ok: false, error: getErrorMessage(error) }
          }
        },
      },
      imports: {
        importEntry: (request, signal) => desktopExecutor.importEntry(request, signal),
      },
      localFilesystem: {
        handle: (request) => localFilesystem.handle(request),
        vfsRoot: mountVfsRoot,
      },
    }),
  })

  /** The organization of what is on screen, or else the one the person is in. */
  async function meetingOrganizationId(
    sessionOrganizationId?: string | null
  ): Promise<string | null> {
    const ses = ensureAppSession()
    const url = getMainWindow()?.webContents.getURL()
    const route = (url && routeFromAppUrl(url)) || undefined
    const organizationId = organizationIdFromRoute(route)
    if (organizationId) return organizationId
    const workspaceId = workspaceIdFromRoute(route)
    const workspaceOrganizationId = workspaceId
      ? await readWorkspaceOrganizationId(ses, appOrigin(), workspaceId)
      : null
    if (workspaceOrganizationId) return workspaceOrganizationId
    return sessionOrganizationId !== undefined
      ? sessionOrganizationId
      : readSessionOrganizationId(ses, appOrigin())
  }

  /** Builds the app menu again; nothing until it is first installed. */
  let refreshApplicationMenu = () => {}
  /** Meetings, where this Mac can record them. */
  const meetings: Meetings | undefined = desktopFeatures(process.platform).meetings
    ? createMeetings({
        userDataPath,
        config,
        origin: appOrigin,
        appSession: ensureAppSession,
        accountDataAvailable,
        readOrganizationId: meetingOrganizationId,
        readOrganizations: () => readOrganizations(ensureAppSession(), appOrigin()),
        isTrayShown: () => tray !== null,
        appPages: () => getWindows().map((win) => win.webContents),
        openMainWindow: (route) => void openMainWindowAt(route),
        onTrayChanged: () => tray?.refreshMeeting(),
        onMenuChanged: () => refreshApplicationMenu(),
        preferences: () => desktopSettings.getStoredPreferences(),
        panelHost,
      })
    : undefined

  const serverWindow = createServerWindow({
    config,
    defaultOrigin: DEFAULT_ORIGIN,
    preloadPath,
    isPackaged: app.isPackaged,
    getParentWindow: getMainWindow,
    prepareDeploymentScopedStateChange: () => {
      computerUse.cancel()
      return beginAccountDataTeardown('deployment', appOrigin())
    },
    clearDeploymentScopedState: async () => {
      await waitForAccountDataMutations()
      // allSettled, not sequential awaits: these are independent stores, and a
      // rejection from the first must not skip the second — leaving the store
      // that would have cleared fine still holding the outgoing deployment's
      // access. Each failure is named so the picker can say what survived.
      const stores = [
        {
          label: 'local file access',
          clear: () => clearLocalFileAccess({ settingsPersistence: 'server-repair' }),
        },
        {
          label: 'computer use',
          clear: () => computerUse.reset({ settingsPersistence: 'server-repair' }),
        },
        {
          label: 'built-in browser sessions',
          clear: () => clearAgentBrowserProfile({ settingsPersistence: 'server-repair' }),
        },
      ]
      const outcomes = await Promise.allSettled(stores.map((store) => store.clear()))
      return outcomes.flatMap((outcome, index) => {
        if (outcome.status === 'fulfilled') return []
        logger.error('Could not clear deployment-scoped state', {
          store: stores[index].label,
          error: getErrorMessage(outcome.reason),
        })
        return [stores[index].label]
      })
    },
    completeDeploymentScopedStateChange: completeDeploymentScopedTeardown,
    relaunch: () => {
      committedRelaunchPending = true
      relaunchApp()
    },
  })

  /**
   * Routes through the coordinator rather than tearing down directly: the
   * coordinator holds the in-progress guard, clears the same handoff and grant
   * state, and reloads every window to /login. Doing it here instead meant the
   * teardown's own cookie removal tripped the coordinator's cookie watcher into
   * a second concurrent teardown.
   */
  function signOutFromMenu(): void {
    ensureAppSession()
    void sessionLifecycle?.signOut()
  }

  /** Names the work a quit or restart would interrupt; empty when there is none. */
  async function describeWorkInProgress(): Promise<string[]> {
    // Native activity is read after the window probes so work started meanwhile still counts.
    const panels = [quickChat.webContents(), meetings?.webContents()]
    const windows = await countWindowsWithUnsavedChanges([
      ...getWindows().map((win) => win.webContents),
      ...panels.filter((page) => page !== null && page !== undefined),
    ])
    const terminalWork = await terminal.runningWork()
    const computerUseActivity = computerUse.getActivity()
    return describeInFlightWork({
      terminalCommands: terminalWork.commands,
      uncheckedTerminalCount: terminalWork.uncheckedCount,
      computerUseApp: computerUseActivity ? (computerUseActivity.appName ?? '') : null,
      browserToolRunning: isBrowserToolRunning(),
      agentWorkRunning,
      meetingRecording: meetings?.isRecording() ?? false,
      downloadCount: countProgressingBrowserDownloads() + countProgressingAppDownloads(),
      ...windows,
    })
  }

  /**
   * The Dock keeps Sim running with no window on macOS, as the notification-area
   * icon does on Windows while it is installed. Otherwise the last window's close quits.
   */
  function staysOpenWithoutWindows(): boolean {
    return process.platform === 'darwin' || (process.platform === 'win32' && tray !== null)
  }

  const quitGuard = createQuitGuard({
    describeWork: describeWorkInProgress,
    confirm: async (work) => {
      const options = {
        type: 'warning' as const,
        title: 'Quit Sim?',
        message: work.join(' '),
        detail: 'Quitting now stops this work.',
        buttons: ['Quit Anyway', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      }
      quitPromptOpen = true
      try {
        const { response } = await showShellDialogOver(getMainWindow(), options)
        return response === 0
      } finally {
        quitPromptOpen = false
      }
    },
    quit: () => app.quit(),
    onCancel: () => {
      // Closing the last window quit Sim; staying means keeping a window.
      if (staysOpenWithoutWindows() || getWindows().length > 0) return
      reopeningWindowAfterQuitCancel = true
      void ensureMainWindow().finally(() => {
        reopeningWindowAfterQuitCancel = false
      })
    },
  })

  /** A committed restart, or a quit confirmed over work in progress, needs no unload prompt. */
  function isExitCommitted(): boolean {
    return committedRelaunchPending || quitGuard.isInterruptionConfirmed()
  }

  // Windows forwards every Start menu, taskbar or shortcut launch while Sim runs, so it surfaces
  // the window the user already has instead of stacking a new one per click. macOS forwards only
  // an explicit extra launch (`open -n`), which keeps meaning "another window".
  app.on('second-instance', () => {
    void (startupReady ?? app.whenReady()).then(async () => {
      if (process.platform === 'darwin') await createAndLoadAppWindow()
      else showMainWindow(await ensureMainWindow())
    })
  })

  app.on('window-all-closed', () => {
    // The quit prompt closing, or a cancelled quit's window still opening, is not a new quit.
    if (staysOpenWithoutWindows() || quitPromptOpen || reopeningWindowAfterQuitCancel) return
    app.quit()
  })

  app.on('before-quit', (event) => {
    if (!resumingQuitAfterTeardown && sessionLifecycle?.isTeardownActive()) {
      event.preventDefault()
      void sessionLifecycle.awaitTeardown().then((clean) => {
        if (!clean && !committedRelaunchPending) {
          quitGuard.reset()
          logger.error('Quit cancelled because account teardown did not finish safely')
          return
        }
        if (!committedRelaunchPending && !prepareAccountDataTeardownForQuit()) {
          quitGuard.reset()
          logger.error('Quit cancelled because account-data recovery could not be persisted')
          return
        }
        if (!clean) {
          logger.warn(
            'Committed server relaunch is continuing with account-data recovery armed for startup'
          )
        }
        resumingQuitAfterTeardown = true
        app.quit()
      })
      return
    }
    // Waiting on teardown is one quit only: if something cancels it, the next quit waits again.
    resumingQuitAfterTeardown = false
    // A committed relaunch has already asked about, or deliberately skipped, the work it
    // interrupts. Every other quit, including one resuming after teardown, is checked here.
    const afterMeeting = quittingAfterMeeting
    quittingAfterMeeting = false
    if (quitGuard.holdQuit({ bypass: committedRelaunchPending || afterMeeting })) {
      event.preventDefault()
      return
    }
    // What was just said is kept, as a restart has already seen to.
    if (meetings?.hasUnfinished() && !committedRelaunchPending && !afterMeeting) {
      event.preventDefault()
      void meetings.end().finally(() => {
        quittingAfterMeeting = true
        app.quit()
      })
      return
    }
    // A committed relaunch is requested only after its prerequisite teardown has
    // succeeded. The ordinary quit guard must not strand that committed process;
    // any retained marker is startup retry metadata.
    if (!committedRelaunchPending && !prepareAccountDataTeardownForQuit()) {
      event.preventDefault()
      quitGuard.reset()
      logger.error('Quit cancelled because account-data recovery could not be persisted')
      return
    }
  })

  app.on('will-quit', () => {
    // Renderer unload guards have accepted the quit, so native resources can
    // now be released without leaving a cancelled quit in a degraded state.
    tray?.destroy()
    tray = null
    computerUse.cancel()
    if (computerStopShortcutRegistered) globalShortcut.unregister(computerStopShortcut)
    quickChat.bindShortcut(null)
    meetings?.quit()
    localFilesystem.close()
    quiesceBrowserSessions()
    terminal.dispose()
    uninstallDocumentationHelpSearch()
    flushDesktopChatSessions('will-quit')
    config.flush()
  })

  app.on('activate', () => {
    if (!app.isReady()) return
    void (startupReady ?? app.whenReady()).then(() => {
      const win = getMainWindow()
      if (!win) return ensureMainWindow()
      // A window opened hidden at login has nothing on screen for the Dock click to raise.
      if (!win.isVisible() && !win.isMinimized()) showMainWindow(win)
    })
  })

  startupReady = app.whenReady().then(async () => {
    // Packaged apps keep their native bundle icon so the Dock appearance does
    // not change when the process starts. Unpackaged runs have no branded
    // bundle, so they still need the channel-specific development icon.
    if (process.platform === 'darwin' && !app.isPackaged) {
      const channel = channelForOrigin(config.getOrigin())
      app.dock?.setIcon(join(__dirname, '..', 'static', CHANNEL_IDENTITIES[channel].dockIcon))
    }
    events.record('app_launch', {
      version: app.getVersion(),
      electron: process.versions.electron ?? '',
    })

    if (isAccountDataTeardownRequired()) {
      const kind = getAccountDataTeardownKind()
      const origin = getAccountDataTeardownOrigin()
      if (!origin) {
        logger.error('Account-data recovery marker does not contain a trusted origin')
      }
      // Only a session that ended by itself, as its marker says, keeps the browser for its owner.
      const keepsBrowser =
        kind === 'account' &&
        accountDataTeardownKeepsBrowserProfile() &&
        browserProfileHasOwner(config) &&
        holdBrowserProfile()
      const stores = [
        {
          label: 'built-in browser sessions',
          clear: () => (keepsBrowser ? undefined : clearAgentBrowserProfile()),
        },
        { label: 'local filesystem grants', clear: () => clearLocalFileAccess() },
        { label: 'computer use', clear: () => computerUse.reset() },
        {
          label: 'browser site history',
          clear: () => {
            if (keepsBrowser) return
            config.set('browserKnownSites', undefined)
            if (!config.flush()) throw new Error('Browser site history could not be erased')
          },
        },
        ...(kind === 'account' && origin
          ? [
              { label: 'sign-in handoff state', clear: () => handoff.clear() },
              { label: 'browser sign-in handoffs', clear: clearSignIns },
              { label: 'background executor', clear: () => desktopExecutor.signOut() },
              { label: 'meeting recording', clear: () => meetings?.signOut() },
              {
                label: 'terminal sessions',
                clear: async () => {
                  await terminal.stopAgentCommands()
                  terminal.dispose()
                },
              },
              {
                label: 'task resource state',
                clear: () =>
                  keepsBrowser
                    ? desktopChatSessions.clearComponent('terminal')
                    : clearDesktopChatSessions(),
              },
              {
                label: 'app session storage',
                clear: async () => {
                  const persistedSession = session.fromPartition(partitionForOrigin(origin))
                  await persistedSession.clearStorageData()
                  await persistedSession.clearCache()
                },
              },
            ]
          : []),
      ]
      const failures = origin
        ? await retryAccountDataTeardown(stores).catch((error) => {
            logger.error('Could not finish interrupted account-data teardown', {
              error: getErrorMessage(error),
            })
            return ['account-data recovery marker']
          })
        : ['account-data recovery marker']
      if (failures.length > 0) {
        logger.error('Account-data recovery remains incomplete', { stores: failures })
      }
    }

    // The same user's tmux runs from a previous process: one whose pane the model has, or will get
    // from recovery, is left to the model, which may come back to it; any other has nothing left
    // to collect what it does, so it is stopped, while its pane still carries its tag.
    void desktopExecutor.pendingResults().then((pending) => terminal.stopUncollectableRuns(pending))

    if (!accountDataAvailable()) {
      logger.warn(
        'Account-bearing browser, terminal, and local filesystem APIs are unavailable until local recovery succeeds'
      )
    } else if (!desktopChatSessions.initialize()) {
      logger.warn(
        'Encrypted task resource storage is unavailable; browser and terminal state will remain memory-only'
      )
    }
    initBrowserAgentDriver(
      {
        onPageState: (state) => {
          scopeEvents.sendBrowser(state.scopeId, 'browser-agent:page-state', state)
        },
        onTabsState: (state) => {
          scopeEvents.sendBrowser(state.scopeId, 'browser-agent:tabs-state', state)
        },
        onSessionStatus: (alive, scopeId) => {
          scopeEvents.sendBrowser(scopeId, 'browser-agent:session-status', alive, scopeId)
        },
        onFillAvailability: (available, scopeId) => {
          scopeEvents.sendBrowser(scopeId, 'browser-credentials:fill-availability', {
            available,
            scopeId,
          })
        },
        onDownloadsChanged: (state) => {
          scopeEvents.sendBrowser(state.scopeId, 'browser-agent:downloads-state', state)
        },
      },
      getMainWindow,
      config,
      {
        load: (scopeId) => desktopChatSessions.getBrowser(processOrigin, scopeId),
        save: (scopeId, snapshot) =>
          desktopChatSessions.setBrowser(processOrigin, scopeId, snapshot),
        migrateScope: (fromScopeId, toScopeId) =>
          desktopChatSessions.migrateBrowser(processOrigin, fromScopeId, toScopeId),
        disposeScope: (scopeId) => {
          desktopChatSessions.deleteScope(processOrigin, scopeId)
        },
      },
      {
        getDirectory: () => desktopSettings.getStoredPreferences().browserDownloadDirectory,
      },
      { origin: processOrigin, session: ensureAppSession() },
      localFilesystem
    )
    if (accountDataAvailable()) {
      await localFilesystem.initialize()
    }
    terminal.setSink({
      data: (scopeId, terminalId, data) =>
        scopeEvents.sendTerminal(scopeId, 'terminal:data', terminalId, data, scopeId),
      tabs: (scopeId, state) =>
        scopeEvents.sendTerminal(scopeId, 'terminal:tabs', { ...state, scopeId }),
      command: (scopeId, event) =>
        scopeEvents.sendTerminal(scopeId, 'terminal:command', { ...event, scopeId }),
    })
    registerIpcHandlers({
      browserProfileReady: () => browserProfileGate.ready(),
      computerUse,
      appOrigin,
      allowHttpLocalhost,
      accountDataAvailable,
      isLocalPageUrl,
      scopeEvents,
      expectSignOut: () => sessionLifecycle?.expectSignOut(),
      retryLoad: (sender) => {
        const win = windowForContents(sender)
        if (win) loadHealthByWindow.get(win)?.retry()
      },
      localFilesystem,
      localFilePermissions,
      terminal,
      settings: desktopSettings,
      getWindowState: (sender) => ({
        isFullScreen: windowForContents(sender)?.isFullScreen() ?? false,
      }),
      getWindowForContents: (sender) => windowForContents(sender) ?? null,
      browserPanel: {
        activateScope: (sender, scopeId) => {
          const win = windowForContents(sender)
          if (win && focusedAppWindow() === win) {
            activateAgentBrowserScope(scopeId)
          }
        },
        setBounds: (sender, bounds, anchor, scopeId) => {
          const win = windowForContents(sender)
          if (!win) return false
          // A second window can keep reporting its old panel rect after this
          // task was soft-deleted elsewhere. Bounds are a heartbeat, not a
          // task-open signal, so they must never clear the suspension
          // tombstone and recreate the closed WebContents.
          if (bounds !== null && isBrowserScopeSuspended(scopeId)) return false
          // A window may have become focused without its chat changing, so no
          // renderer activation effect reran. Its live bounds lease is the
          // authoritative signal to move the singleton compositor now. A
          // background window may take it too while no window holds it, so a
          // second window that opened a chat without a browser does not leave
          // this one blank. Once one window holds it the others are refused,
          // so background windows cannot pass it back and forth.
          const focused = focusedAppWindow() === win
          if (bounds !== null && (focused || !isBrowserPanelHeld())) {
            activateAgentBrowserScope(scopeId)
          }
          if (bounds !== null && !canReportPanelBounds(win, focusedAppWindow(), scopeId)) {
            // Another window holds the browser. A focused window always takes
            // it, so only a background one is told it is displaced.
            return !focused
          }
          setBrowserAgentPanelBounds(bounds, win, anchor, scopeId)
          return false
        },
        setFocused: (sender, focused, scopeId) => {
          const win = windowForContents(sender)
          if (win) setBrowserAgentPanelFocused(focused, win, scopeId)
        },
        captureSnapshot: (sender, scopeId, encoding) => {
          const win = windowForContents(sender)
          return win
            ? captureBrowserAgentPanelSnapshot(win, scopeId, encoding)
            : Promise.resolve(null)
        },
        setOccluded: (sender, occluded, scopeId, force) => {
          const win = windowForContents(sender)
          if (!win) return false
          // A modal in a stale renderer must not resurrect a soft-deleted
          // Browser scope. There is no local native surface for that scope;
          // acknowledge only its forced hide/any reveal as scoped no-ops.
          if (isBrowserScopeSuspended(scopeId)) return !occluded || force === true
          // The focused window may open a modal before its next bounds frame
          // has transferred the singleton Browser from another app window.
          // Move the session scope first so the forced hide establishes the
          // new owner's hidden lease, rather than acknowledging a background
          // no-op and then attaching the view visibly on the bounds report.
          const resolvedScopeId =
            occluded && force && focusedAppWindow() === win
              ? activateAgentBrowserScope(scopeId)
              : scopeId
          return setBrowserAgentPanelOccluded(occluded, win, resolvedScopeId, force)
        },
      },
      beginOAuthConnect: (providerId, scope) => connectFlow.beginConnectHandoff(providerId, scope),
      prepareSourceConnect: () => handoff.prepareSourceConnect(),
      cancelSourceConnect: (requestId) => handoff.cancelSourceConnect(requestId),
      updates: {
        getState: () => updater?.getState() ?? { status: 'idle' },
        check: () => updater?.check(),
        install: (options) => updater?.install(options),
      },
      server: {
        open: () => serverWindow.open(),
        getConfiguration: () => serverWindow.getConfiguration(),
        setOrigin: (origin) => serverWindow.setOrigin(origin),
      },
      getExecutorDevice: () => desktopExecutor.getDevice(),
      meetings,
    })
    if (accountDataAvailable()) {
      // A sign-in, or a session rotation, binds the device to the new session.
      void browserProfileGate.follow({ shut: false })
      onSessionTokenChanged(ensureAppSession(), () => {
        void browserProfileGate.follow()
        desktopExecutor.refreshRegistration()
        void meetings?.refreshAccount()
        tray?.resumeRecentChats()
      })
      desktopExecutor.start()
      meetings?.start()
    }
    // Opened by the OS at login: start in the background rather than in front of whatever the
    // user opened first, hidden in the menu bar when the tray is on.
    await ensureMainWindow(
      wasOpenedAtLogin()
        ? (config.get('trayEnabled') ?? true)
          ? 'hidden'
          : 'minimized'
        : undefined
    )
    offerSettingsRepair({
      config,
      getWindow: getMainWindow,
      setOrigin: (origin) => serverWindow.setOrigin(origin),
      defaultOrigin: DEFAULT_ORIGIN,
    }).catch((error) => {
      logger.error('Could not offer to repair desktop settings', {
        error: getErrorMessage(error),
      })
    })
    refreshApplicationMenu = installApplicationMenu({
      config,
      getMainWindow,
      isMainWindow: (win) => windows.has(win) && !win.isDestroyed(),
      allowHttpLocalhost,
      openSettings,
      openServerSettings: () => serverWindow.open(),
      openFolderAccess: (parent) => {
        if (accountDataAvailable()) localFilesystem.showAccessMenu(parent)
      },
      newWindow: () => void createAndLoadAppWindow(),
      newChat: () => void openMainWindowAt(newChatRoute(config.get('lastRoute'))),
      openQuickChat: quickChat.toggle,
      handleFocusedResourceShortcut: (win, shortcut) =>
        handleFocusedBrowserShortcut(shortcut, win) ||
        terminal.handleFocusedShortcut(win, shortcut),
      toggleSidebar: () => getMainWindow()?.webContents.send('desktop:command', 'toggle-sidebar'),
      openSearch: () => getMainWindow()?.webContents.send('desktop:command', 'open-search'),
      signOut: signOutFromMenu,
      checkForUpdates: () =>
        checkForUpdatesInteractive({ getWindow: getMainWindow, events, handle: updater }),
      openDiagnostics: () => shell.showItemInFolder(events.filePath),
      meetingsMenu: () => meetings?.meetingsMenu() ?? null,
    })
    installDocumentationHelpSearch()
    setTrayEnabled(config.get('trayEnabled') ?? true)
    quickChat.bindShortcut(desktopSettings.getStoredPreferences().quickChatShortcut ?? null)
    updater = initUpdater({
      getWindow: getMainWindow,
      events,
      installStatePath: join(userDataPath, 'update-install.json'),
      appOrigin,
      autoDownload: () => config.get('autoDownloadUpdates') ?? true,
      moveToApplicationsOffer: {
        wasMade: () => config.get('moveToApplicationsOffered') === true,
        record: () => {
          config.set('moveToApplicationsOffered', true)
          config.flush()
        },
      },
      setRelaunchPending: (pending) => {
        committedRelaunchPending = pending
        rememberWindowsForRelaunch(pending)
      },
      describeInFlightWork: describeWorkInProgress,
      beforeInstall: async () => {
        await meetings?.end()
        if (!prepareAccountDataTeardownForQuit()) {
          throw new Error(
            'Account-data recovery could not be persisted before update installation.'
          )
        }
        if (sessionLifecycle && !(await sessionLifecycle.awaitTeardown())) {
          throw new Error('Account teardown did not finish safely before update installation.')
        }
      },
      onStateChange: (state) => {
        broadcast('desktop:updates:state', state)
      },
    })
    desktopSettings.applySystemPreferences()
    restoreWindowsAfterRelaunch()
  })
}

// Identity and userData must be set before the single-process lock, which
// writes its lock file into userData. Sim supports many full BrowserWindows
// inside that one process; a second OS launch is forwarded to the running
// process so it can create another window without two processes mutating the
// same Chromium profile. Setting identity here (not inside main) keeps the
// SIM_DESKTOP_ORIGIN/USER_DATA test overrides isolated per process.
// The name follows the build's channel ("Sim", "Sim Dev", …) so one developer
// can run one install per environment side by side — separate settings,
// sessions, locks, and update feeds.
app.setName(CHANNEL_IDENTITIES[channelForOrigin(DEFAULT_ORIGIN)].name)
if (process.platform === 'win32') {
  app.setAppUserModelId(CHANNEL_IDENTITIES[channelForOrigin(DEFAULT_ORIGIN)].appId)
}
if (process.env.SIM_DESKTOP_USER_DATA) {
  app.setPath('userData', process.env.SIM_DESKTOP_USER_DATA)
}
installBrowserUserAgent()

// The scheme the offline page and server picker load from must be declared
// before the app is ready; the per-session handlers attach later.
registerLocalPageScheme()

// Capture native minidumps for main/renderer/GPU crashes. Local-only: there is
// no crash-ingest backend, so nothing is uploaded — the dumps land under
// userData/Crashpad and the event log records where. Must start before the app
// is ready so Crashpad initializes first. Set after userData so dumps follow
// any test/instance override.
crashReporter.start({ uploadToServer: false, compress: true })

const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  app.quit()
} else {
  main()
}
