import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import type { BrowserWindow } from 'electron'
import { createDesktopSettingsService, wasOpenedAtLogin } from '@/main/desktop-settings'
import { app, Notification } from '@/test/electron-mock'

function service(
  window: { url: string; focused: boolean } | null,
  overrides: Partial<Parameters<typeof createDesktopSettingsService>[0]> = {},
  config = new Map<string, unknown>(),
  store: { flush?: () => boolean; loadProblem?: { kind: 'unparseable'; storedOrigin: null } } = {}
) {
  return createDesktopSettingsService({
    existingInstall: false,
    config: {
      get: (key: string) => config.get(key),
      set: (key: string, value: unknown) => config.set(key, value),
      flush: store.flush ?? (() => true),
      getLoadProblem: () => store.loadProblem ?? null,
    } as never,
    getMainWindow: () =>
      window
        ? ({
            isFocused: () => window.focused,
            webContents: { getURL: () => window.url },
          } as unknown as BrowserWindow)
        : null,
    openMainWindowAt: vi.fn(),
    setAutoDownloadUpdates: vi.fn(),
    setTrayEnabled: vi.fn(),
    setBrowserEnabled: vi.fn(),
    setTerminalEnabled: vi.fn(),
    setBrowserTheme: vi.fn(),
    setBrowserDefaultZoom: vi.fn(),
    setTerminalDefaultZoom: vi.fn(),
    setPreventSleepWhileRunning: vi.fn(),
    setQuickChatShortcut: vi.fn(),
    isQuickChatShortcutAvailable: () => true,
    getDefaultBrowserDownloadDirectory: () => '/tmp',
    chooseBrowserDownloadDirectory: async () => null,
    ...overrides,
  })
}

const BACKGROUND_CHAT = '/workspace/ws-1/chat/chat-b'

describe('desktop notifications in the default "background only" mode', () => {
  beforeEach(() => {
    Notification.instances.length = 0
  })

  it('announces a chat in the background while the user works in another one', () => {
    const shown = service({
      url: 'https://sim.ai/workspace/ws-1/chat/chat-c',
      focused: true,
    }).notify({
      title: 'Fix CI',
      body: 'Sim finished responding.',
      route: BACKGROUND_CHAT,
      background: true,
    })

    expect(shown).toBe(true)
    expect(Notification.instances).toHaveLength(1)
  })

  it('stays quiet about the chat the focused window shows', () => {
    const shown = service({ url: `https://sim.ai${BACKGROUND_CHAT}`, focused: true }).notify({
      title: 'Fix CI',
      body: 'Sim finished responding.',
      route: BACKGROUND_CHAT,
      background: true,
    })

    expect(shown).toBe(false)
    expect(Notification.instances).toHaveLength(0)
  })

  it('stays quiet about the app as a whole while it is focused', () => {
    const shown = service({ url: 'https://sim.ai/workspace/ws-1/home', focused: true }).notify({
      title: 'Update ready',
      body: 'Restart to update.',
    })

    expect(shown).toBe(false)
  })

  it('holds back an ordinary notification whenever the window is focused, wherever it is', () => {
    // The workflow panel's chat completes while the user watches it on the workflow page.
    const shown = service({ url: 'https://sim.ai/workspace/ws-1/w/wf-1', focused: true }).notify({
      title: 'Task complete',
      body: 'Sim finished responding.',
      route: BACKGROUND_CHAT,
    })

    expect(shown).toBe(false)
    expect(Notification.instances).toHaveLength(0)
  })
})

describe('launch at login on a packaged Mac', () => {
  beforeEach(() => {
    app.isPackaged = true
    vi.mocked(app.setLoginItemSettings).mockClear()
  })
  afterEach(() => {
    app.isPackaged = false
    vi.mocked(app.getLoginItemSettings).mockReset()
    vi.mocked(app.getLoginItemSettings).mockReturnValue({ openAtLogin: false } as never)
  })

  it('reads the switch from the OS, so turning Sim off in System Settings shows Off', () => {
    vi.mocked(app.getLoginItemSettings).mockReturnValue({ openAtLogin: false } as never)
    const config = new Map<string, unknown>([['launchAtLogin', true]])

    const settings = service(null, { platform: 'darwin' }, config)

    expect(settings.getPreferences().launchAtLogin).toBe(false)
  })

  it('never re-registers itself at startup after the user turned it off in the OS', () => {
    vi.mocked(app.getLoginItemSettings).mockReturnValue({ openAtLogin: false } as never)
    const config = new Map<string, unknown>([['launchAtLogin', true]])

    service(null, { platform: 'darwin' }, config).applySystemPreferences()

    expect(app.setLoginItemSettings).not.toHaveBeenCalled()
  })

  it('keeps applying the stored preference where the OS item is not read back', () => {
    const config = new Map<string, unknown>([['launchAtLogin', true]])

    service(null, { platform: 'win32' }, config).applySystemPreferences()

    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true })
  })

  it('registers with the OS when switched on in Sim', () => {
    service(null, { platform: 'darwin' }).setPreference('launchAtLogin', true)

    expect(app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: true })
  })

  it('tells a launch the OS made at login from one the user made', () => {
    vi.mocked(app.getLoginItemSettings).mockReturnValue({
      openAtLogin: true,
      wasOpenedAtLogin: true,
    } as never)
    expect(wasOpenedAtLogin('darwin')).toBe(true)

    vi.mocked(app.getLoginItemSettings).mockReturnValue({
      openAtLogin: true,
      wasOpenedAtLogin: false,
    } as never)
    expect(wasOpenedAtLogin('darwin')).toBe(false)
    expect(wasOpenedAtLogin('linux')).toBe(false)
  })
})

describe('quick chat shortcut', () => {
  it('claims no system-wide chord on a first run', () => {
    expect(service(null, { platform: 'darwin' }).getPreferences().quickChatShortcut).toBeNull()
  })

  it('keeps ⌥Space for an existing Mac install that never picked a shortcut', () => {
    const settings = service(null, { existingInstall: true, platform: 'darwin' })
    expect(settings.getPreferences().quickChatShortcut).toBe('Alt+Space')
  })

  it('records a first run as off, so a later launch is not mistaken for a legacy install', () => {
    const stored = new Map<string, unknown>()
    service(null, { platform: 'darwin' }, stored)
    expect(stored.get('quickChatShortcut')).toBeNull()
    const relaunched = service(null, { existingInstall: true, platform: 'darwin' }, stored)
    expect(relaunched.getPreferences().quickChatShortcut).toBeNull()
  })

  it('leaves the shortcut off on an existing install that turned it off', () => {
    const stored = new Map<string, unknown>([['quickChatShortcut', null]])
    const settings = service(null, { existingInstall: true, platform: 'darwin' }, stored)
    expect(settings.getPreferences().quickChatShortcut).toBeNull()
  })

  it('keeps the chord the user picked', () => {
    const settings = service(null, { platform: 'darwin' })
    settings.setQuickChatShortcut('Alt+Space')
    expect(settings.getPreferences().quickChatShortcut).toBe('Alt+Space')
  })
})

describe('preference writes', () => {
  it('reports a preference that could not be saved and keeps the previous value', () => {
    const setTrayEnabled = vi.fn()
    const settings = service(null, { setTrayEnabled }, undefined, { flush: () => false })

    expect(() => settings.setPreference('trayEnabled', false)).toThrow(
      'Could not save desktop settings'
    )
    expect(settings.getPreferences().trayEnabled).toBe(true)
    expect(setTrayEnabled).not.toHaveBeenCalled()
    expect(() => settings.setBrowserDefaultZoom(150)).toThrow('Could not save desktop settings')
    expect(settings.getPreferences().browserDefaultZoom).toBe(100)
  })
})

describe('preference writes while the settings file is rejected', () => {
  it('applies a change for the session instead of refusing every switch', () => {
    const setTrayEnabled = vi.fn()
    const settings = service(null, { setTrayEnabled }, undefined, {
      flush: () => false,
      loadProblem: { kind: 'unparseable', storedOrigin: null },
    })

    expect(settings.setPreference('trayEnabled', false).trayEnabled).toBe(false)
    expect(setTrayEnabled).toHaveBeenCalledWith(false)
  })
})
