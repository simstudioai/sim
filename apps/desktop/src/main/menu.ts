import type { MenuItemConstructorOptions } from 'electron'
import { app, BrowserWindow, Menu } from 'electron'
import { type ConfigStore, isSimCloudOrigin } from '@/main/config'
import { showShellDialog } from '@/main/dialogs'
import { DOCS_URL, STATUS_URL } from '@/main/external-links'
import { openExternalSafe } from '@/main/navigation'
import type {
  FocusedResourceShortcut,
  ReadlineMenuKey,
  ResourceTabSelectionShortcut,
} from '@/main/resource-shortcuts'

const ZOOM_STEP = 0.5

export interface MenuDeps {
  config: ConfigStore
  getMainWindow: () => BrowserWindow | null
  isMainWindow: (win: BrowserWindow) => boolean
  allowHttpLocalhost: () => boolean
  openSettings: () => void
  /** Opens the native server picker (see main/server-window.ts). */
  openServerSettings: () => void
  newWindow: () => void
  newChat: () => void
  openQuickChat: () => void
  /**
   * Menu accelerators are global, so the focused Browser or Terminal gets the
   * first chance to claim every resource shortcut before the Sim window uses
   * its application-level fallback.
   */
  handleFocusedResourceShortcut: (
    win: BrowserWindow | null,
    shortcut: FocusedResourceShortcut
  ) => boolean
  /**
   * Hands a readline key the Windows menu claimed (bare Ctrl+R, Ctrl+T, Ctrl+W) back to a
   * focused terminal's shell; false when no terminal holds the keyboard.
   */
  forwardReadlineKey: (win: BrowserWindow | null, key: ReadlineMenuKey) => boolean
  /** Whether a terminal's shell itself (not its panel chrome) has the keyboard in `win`. */
  shellHasKeyboard: (win: BrowserWindow | null) => boolean
  toggleSidebar: () => void
  openSearch: () => void
  signOut: () => void
  checkForUpdates: () => void
  openDiagnostics: () => void
  /** The Meetings submenu, which only a Mac records; null while they cannot be. */
  meetingsMenu: () => MenuItemConstructorOptions | null
  /** Injectable so each platform's template is testable on any host. */
  platform?: NodeJS.Platform
}

/** The items both platforms' menus are assembled from. */
interface SharedMenuItems {
  viewSubmenu: MenuItemConstructorOptions[]
  helpItems: MenuItemConstructorOptions[]
  resourceFileItems: MenuItemConstructorOptions[]
  aboutItem: MenuItemConstructorOptions
  settingsItem: MenuItemConstructorOptions
  serverItem: MenuItemConstructorOptions
  meetingsItems: MenuItemConstructorOptions[]
  checkForUpdatesItem: MenuItemConstructorOptions
  signOutItem: MenuItemConstructorOptions
  newWindowItem: MenuItemConstructorOptions
  newChatItem: MenuItemConstructorOptions
  quickChatItem: MenuItemConstructorOptions
  closeWindowItem: MenuItemConstructorOptions
}

/**
 * Builds the application menu: the macOS app-menu shape, or on Windows a
 * File/Edit/View/Help bar. Edit roles are load-bearing — without them
 * copy/paste/undo silently fail in web inputs on macOS. Zoom items are custom
 * so the zoom level persists across launches.
 */
export function buildMenuTemplate(deps: MenuDeps): MenuItemConstructorOptions[] {
  const items = sharedMenuItems(deps)
  return (deps.platform ?? process.platform) === 'win32'
    ? buildWindowsMenu(items)
    : buildMacMenu(items)
}

function sharedMenuItems(deps: MenuDeps): SharedMenuItems {
  const isWindows = (deps.platform ?? process.platform) === 'win32'
  /** Utility windows must not redirect resource commands into the hidden main window. */
  const focusedMainOrFallback = (focusedWindow: unknown): BrowserWindow | null => {
    if (focusedWindow instanceof BrowserWindow) {
      return !focusedWindow.isDestroyed() && deps.isMainWindow(focusedWindow) ? focusedWindow : null
    }
    const fallback = deps.getMainWindow()
    return fallback && !fallback.isDestroyed() ? fallback : null
  }

  const focusedWindowOrMain = (focusedWindow: unknown): BrowserWindow | null => {
    if (focusedWindow instanceof BrowserWindow) {
      return focusedWindow.isDestroyed() ? null : focusedWindow
    }
    const fallback = deps.getMainWindow()
    return fallback && !fallback.isDestroyed() ? fallback : null
  }

  const resourceShortcut = (
    shortcut: FocusedResourceShortcut
  ): NonNullable<MenuItemConstructorOptions['click']> => {
    return (_item, focusedWindow) => {
      const win = focusedMainOrFallback(focusedWindow)
      if (win) deps.handleFocusedResourceShortcut(win, shortcut)
    }
  }

  const numberedTabItems: MenuItemConstructorOptions[] = Array.from({ length: 9 }, (_, index) => {
    const number = index + 1
    const shortcut = `select-tab-${number}` as ResourceTabSelectionShortcut
    return {
      label: number === 9 ? 'Last Tab' : `Tab ${number}`,
      accelerator: `CmdOrCtrl+${number}`,
      visible: false,
      click: resourceShortcut(shortcut),
    }
  })

  const setZoom = (
    action: 'in' | 'out' | 'reset'
  ): NonNullable<MenuItemConstructorOptions['click']> => {
    const resolve = (current: number) =>
      action === 'reset' ? 0 : action === 'in' ? current + ZOOM_STEP : current - ZOOM_STEP
    return (_item, focusedWindow) => {
      const win = focusedMainOrFallback(focusedWindow)
      if (!win) return
      if (deps.handleFocusedResourceShortcut(win, `zoom-${action}`)) return
      const level = resolve(win.webContents.getZoomLevel())
      win.webContents.setZoomLevel(level)
      deps.config.set('zoomLevel', level)
    }
  }

  /** The focused Browser tab moves through its own history; otherwise the Sim window does. */
  const traverseHistory = (
    direction: 'back' | 'forward'
  ): NonNullable<MenuItemConstructorOptions['click']> => {
    return (_item, focusedWindow) => {
      const win = focusedMainOrFallback(focusedWindow)
      if (!win) return
      if (deps.handleFocusedResourceShortcut(win, direction)) return
      const history = win.webContents.navigationHistory
      if (direction === 'back' ? history.canGoBack() : history.canGoForward()) {
        if (direction === 'back') history.goBack()
        else history.goForward()
      }
    }
  }

  const reload: NonNullable<MenuItemConstructorOptions['click']> = (_item, focusedWindow) => {
    const win = focusedMainOrFallback(focusedWindow)
    if (!win) return
    if (deps.handleFocusedResourceShortcut(win, 'reload-or-clear')) return
    win.webContents.reload()
  }

  /** On Windows a focused terminal's shell gets its readline key before the menu acts on it. */
  const readlineFirst = (
    key: ReadlineMenuKey,
    click: NonNullable<MenuItemConstructorOptions['click']>
  ): NonNullable<MenuItemConstructorOptions['click']> => {
    if (!isWindows) return click
    return (item, focusedWindow, event) => {
      if (deps.forwardReadlineKey(focusedMainOrFallback(focusedWindow), key)) return
      click(item, focusedWindow, event)
    }
  }

  const viewSubmenu: MenuItemConstructorOptions[] = [
    /**
     * `Mod+K` and `Mod+B` are the web app's own commands, and the rich-text
     * editor binds them to link and bold. A menu accelerator would reach the
     * menu before the page, so these items carry none: the page's command
     * system decides, with its editable-field rules, and a click drives the
     * same action.
     */
    { label: 'Search', click: deps.openSearch },
    { label: 'Toggle Sidebar', click: deps.toggleSidebar },
    { type: 'separator' },
    /**
     * The shell has no browser chrome, so an in-window integration connect
     * that leaves the app origin (the IdP's consent page) is otherwise a
     * one-way door for anyone who decides not to finish it. Each platform
     * gets its own history keys, as in Chrome: Ctrl+[ and Ctrl+] are no
     * browser keys off macOS, and editors such as Google Docs bind them.
     */
    {
      label: 'Back',
      accelerator: isWindows ? 'Alt+Left' : 'CmdOrCtrl+[',
      click: traverseHistory('back'),
    },
    {
      label: 'Forward',
      accelerator: isWindows ? 'Alt+Right' : 'CmdOrCtrl+]',
      click: traverseHistory('forward'),
    },
    {
      label: 'Reload',
      accelerator: 'CmdOrCtrl+R',
      click: readlineFirst('r', reload),
    },
    /** F5 is the Windows and Linux reload key; hidden so the menu keeps one Reload row. */
    { label: 'Reload', accelerator: 'F5', visible: false, click: reload },
    /**
     * Hard refresh, cache ignored. A focused Browser tab claims it first
     * (same boundary as Reload/Close Tab); otherwise it reloads the Sim
     * shell — the recovery lever for picking up freshly deployed client
     * code.
     */
    {
      label: 'Force Reload',
      accelerator: 'CmdOrCtrl+Shift+R',
      click: (_item, focusedWindow) => {
        const win = focusedMainOrFallback(focusedWindow)
        if (!win) return
        if (deps.handleFocusedResourceShortcut(win, 'hard-reload')) return
        win.webContents.reloadIgnoringCache()
      },
    },
    { type: 'separator' },
    { label: 'Actual Size', accelerator: 'CmdOrCtrl+0', click: setZoom('reset') },
    { label: 'Zoom In', accelerator: 'CmdOrCtrl+Plus', click: setZoom('in') },
    { label: 'Zoom Out', accelerator: 'CmdOrCtrl+-', click: setZoom('out') },
    { type: 'separator' },
  ]
  viewSubmenu.push({ role: 'togglefullscreen' })

  const aboutItem: MenuItemConstructorOptions = {
    label: `About ${app.name}`,
    click: () => {
      void showShellDialog({
        title: `About ${app.name}`,
        type: 'info',
        message: app.name,
        detail: `Version ${app.getVersion()}`,
        buttons: ['OK'],
      })
    },
  }
  const settingsItem: MenuItemConstructorOptions = {
    label: 'Settings…',
    accelerator: 'CmdOrCtrl+,',
    click: deps.openSettings,
  }
  const serverItem: MenuItemConstructorOptions = {
    label: 'Server…',
    click: deps.openServerSettings,
  }
  const meetingsMenu = deps.meetingsMenu()
  const meetingsItems = meetingsMenu ? [meetingsMenu] : []
  const checkForUpdatesItem: MenuItemConstructorOptions = {
    label: 'Check for Updates…',
    click: deps.checkForUpdates,
  }
  const signOutItem: MenuItemConstructorOptions = { label: 'Sign Out', click: deps.signOut }
  const newWindowItem: MenuItemConstructorOptions = {
    label: 'New Window',
    accelerator: 'CmdOrCtrl+Shift+N',
    click: deps.newWindow,
  }
  const newChatItem: MenuItemConstructorOptions = {
    label: 'New Chat',
    accelerator: 'CmdOrCtrl+N',
    click: deps.newChat,
  }
  const quickChatItem: MenuItemConstructorOptions = {
    label: 'Quick Chat',
    click: deps.openQuickChat,
  }
  const closeWindowItem: MenuItemConstructorOptions = {
    label: 'Close Window',
    accelerator: 'CmdOrCtrl+Shift+W',
    click: (_item, focusedWindow) => {
      focusedWindowOrMain(focusedWindow)?.close()
    },
  }
  const helpItems: MenuItemConstructorOptions[] = [
    {
      label: 'Sim Documentation',
      click: () => void openExternalSafe(DOCS_URL, deps.allowHttpLocalhost()),
    },
    // Omitted for a self-hosted shell, like the offline page's status
    // button — see isSimCloudOrigin.
    ...(isSimCloudOrigin(deps.config.getOrigin())
      ? [
          {
            label: 'Sim Status',
            click: () => void openExternalSafe(STATUS_URL, deps.allowHttpLocalhost()),
          },
        ]
      : []),
    { type: 'separator' },
    { label: 'Show Diagnostic Logs', click: deps.openDiagnostics },
  ]

  const resourceFileItems: MenuItemConstructorOptions[] = [
    // Panel-scoped shortcuts stay out of the visible File menu; hidden items'
    // accelerators still fire on both platforms. Tab items sit flat because a
    // hidden submenu's children do not reliably register accelerators. `Mod+L` is
    // absent on purpose: a focused Browser tab claims it in its own input handler,
    // and from Sim chrome the web app's Go to Logs command gives the visible
    // Browser first refusal, so a menu accelerator would only swallow it.
    {
      label: 'New Tab',
      accelerator: 'CmdOrCtrl+T',
      visible: false,
      click: readlineFirst('t', resourceShortcut('new-tab')),
    },
    {
      label: 'Reopen Closed Tab',
      accelerator: 'CmdOrCtrl+Shift+T',
      visible: false,
      click: (_item, focusedWindow) => {
        const win = focusedMainOrFallback(focusedWindow)
        if (!win) return
        /* Bare Ctrl+T is the shell's on Windows, so there Ctrl+Shift+T opens a terminal, as in
           Windows Terminal. */
        const shortcut = isWindows && deps.shellHasKeyboard(win) ? 'new-tab' : 'reopen-closed-tab'
        deps.handleFocusedResourceShortcut(win, shortcut)
      },
    },
    {
      label: 'Next Tab',
      accelerator: 'Ctrl+Tab',
      visible: false,
      click: resourceShortcut('next-tab'),
    },
    {
      label: 'Previous Tab',
      accelerator: 'Ctrl+Shift+Tab',
      visible: false,
      click: resourceShortcut('previous-tab'),
    },
    ...numberedTabItems,
    {
      label: 'Close Tab',
      accelerator: 'CmdOrCtrl+W',
      visible: false,
      click: readlineFirst('w', (_item, focusedWindow) => {
        const win = focusedWindowOrMain(focusedWindow)
        if (!win) return
        if (deps.isMainWindow(win) && deps.handleFocusedResourceShortcut(win, 'close-tab')) {
          return
        }
        win.close()
      }),
    },
    /* Bare Ctrl+W is the shell's on Windows, so there Ctrl+Shift+W closes a terminal, as in
       Windows Terminal. */
    ...(isWindows
      ? [
          {
            label: 'Close Terminal',
            accelerator: 'Ctrl+Shift+W',
            visible: false,
            click: (_item, focusedWindow) => {
              const win = focusedMainOrFallback(focusedWindow)
              if (win && deps.shellHasKeyboard(win)) {
                deps.handleFocusedResourceShortcut(win, 'close-tab')
              }
            },
          } satisfies MenuItemConstructorOptions,
        ]
      : []),
  ]

  return {
    viewSubmenu,
    helpItems,
    resourceFileItems,
    aboutItem,
    settingsItem,
    serverItem,
    meetingsItems,
    checkForUpdatesItem,
    signOutItem,
    newWindowItem,
    newChatItem,
    quickChatItem,
    closeWindowItem,
  }
}

function buildWindowsMenu({
  viewSubmenu,
  helpItems,
  resourceFileItems,
  aboutItem,
  settingsItem,
  serverItem,
  checkForUpdatesItem,
  signOutItem,
  newWindowItem,
  newChatItem,
  quickChatItem,
  closeWindowItem,
}: SharedMenuItems): MenuItemConstructorOptions[] {
  return [
    {
      label: '&File',
      submenu: [
        newWindowItem,
        newChatItem,
        quickChatItem,
        { type: 'separator' },
        settingsItem,
        serverItem,
        { type: 'separator' },
        signOutItem,
        { type: 'separator' },
        closeWindowItem,
        ...resourceFileItems,
        { type: 'separator' },
        { role: 'quit', label: 'Exit' },
      ],
    },
    { role: 'editMenu' },
    {
      label: '&View',
      submenu: viewSubmenu,
    },
    // No windowMenu role: off macOS it carries a Close item bound to Ctrl+W,
    // which would steal the hidden Close Tab accelerator.
    {
      label: '&Help',
      submenu: [
        ...helpItems,
        { type: 'separator' },
        checkForUpdatesItem,
        { type: 'separator' },
        aboutItem,
      ],
    },
  ]
}

function buildMacMenu({
  viewSubmenu,
  helpItems,
  resourceFileItems,
  aboutItem,
  settingsItem,
  serverItem,
  meetingsItems,
  checkForUpdatesItem,
  signOutItem,
  newWindowItem,
  newChatItem,
  quickChatItem,
  closeWindowItem,
}: SharedMenuItems): MenuItemConstructorOptions[] {
  return [
    {
      label: app.name,
      submenu: [
        aboutItem,
        settingsItem,
        serverItem,
        ...meetingsItems,
        checkForUpdatesItem,
        signOutItem,
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        newWindowItem,
        newChatItem,
        quickChatItem,
        { type: 'separator' },
        closeWindowItem,
        ...resourceFileItems,
      ],
    },
    { role: 'editMenu' },
    { label: 'View', submenu: viewSubmenu },
    { role: 'windowMenu' },
    { role: 'help', submenu: helpItems },
  ]
}

/** Installs the application menu, and returns how to build it again once what it shows changes. */
export function installApplicationMenu(deps: MenuDeps): () => void {
  const install = () => Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(deps)))
  install()
  return install
}
