import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import { BrowserWindow, type MenuItemConstructorOptions } from 'electron'
import type { ConfigStore } from '@/main/config'
import { buildMenuTemplate, type MenuDeps } from '@/main/menu'

function makeDeps(platform: NodeJS.Platform = 'darwin', origin = 'https://sim.ai'): MenuDeps {
  return {
    config: {
      filePath: '/tmp/settings.json',
      getOrigin: vi.fn(() => origin),
      setOrigin: vi.fn(),
      get: vi.fn(() => undefined),
      set: vi.fn(),
    } as unknown as ConfigStore,
    getMainWindow: vi.fn(() => null),
    isMainWindow: vi.fn(() => true),
    allowHttpLocalhost: vi.fn(() => false),
    openSettings: vi.fn(),
    openServerSettings: vi.fn(),
    newWindow: vi.fn(),
    newChat: vi.fn(),
    openQuickChat: vi.fn(),
    handleFocusedResourceShortcut: vi.fn(() => false),
    forwardReadlineKey: vi.fn(() => false),
    shellHasKeyboard: vi.fn(() => false),
    toggleSidebar: vi.fn(),
    openSearch: vi.fn(),
    signOut: vi.fn(),
    checkForUpdates: vi.fn(),
    openDiagnostics: vi.fn(),
    meetingsMenu: vi.fn(() => null),
    platform,
  }
}

/** Every item at any depth, so hidden resource items count too. */
function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? flatten(item.submenu as MenuItemConstructorOptions[]) : []),
  ])
}

function accelerators(template: MenuItemConstructorOptions[]): Set<string> {
  return new Set(
    flatten(template).flatMap((item) =>
      typeof item.accelerator === 'string' ? [item.accelerator] : []
    )
  )
}

describe('buildMenuTemplate', () => {
  it('puts the Meetings submenu in the app menu, only where meetings give one', () => {
    const deps = makeDeps()
    const appMenuLabels = () =>
      (buildMenuTemplate(deps)[0].submenu as MenuItemConstructorOptions[]).map(({ label }) => label)
    expect(appMenuLabels()).not.toContain('Meetings')
    deps.meetingsMenu = () => ({ label: 'Meetings', submenu: [] })
    expect(appMenuLabels()).toContain('Meetings')
  })

  it.each(['darwin', 'win32'] as const)('never exposes developer tools on %s', (platform) => {
    const items = flatten(buildMenuTemplate(makeDeps(platform)))
    expect(items.some((item) => item.role === 'toggleDevTools')).toBe(false)
  })

  it('keeps every macOS shortcut but the history keys working on Windows', () => {
    const windows = accelerators(buildMenuTemplate(makeDeps('win32')))
    const historyKeys = new Set(['CmdOrCtrl+[', 'CmdOrCtrl+]'])
    for (const accelerator of accelerators(buildMenuTemplate(makeDeps('darwin')))) {
      if (!historyKeys.has(accelerator)) expect(windows).toContain(accelerator)
    }
    expect(windows).toContain('Alt+Left')
    expect(windows).toContain('Alt+Right')
  })

  // Ctrl+[ / Ctrl+] are no Chrome keys on Windows; a menu binding would take indent and outdent
  // from editors such as Google Docs.
  it('leaves Ctrl+[ and Ctrl+] to the page on Windows', () => {
    const windows = accelerators(buildMenuTemplate(makeDeps('win32')))
    expect(windows).not.toContain('CmdOrCtrl+[')
    expect(windows).not.toContain('CmdOrCtrl+]')
  })

  it('leaves out windowMenu on Windows, whose Close item would steal Ctrl+W from Close Tab', () => {
    const roles = flatten(buildMenuTemplate(makeDeps('win32'))).map((item) => item.role)
    expect(roles).not.toContain('windowMenu')
  })

  // `CmdOrCtrl+X` and `Ctrl+X` are the same key on Windows, where the first item bound wins.
  it('binds each Windows accelerator to exactly one item', () => {
    const counts = new Map<string, number>()
    for (const item of flatten(buildMenuTemplate(makeDeps('win32')))) {
      if (typeof item.accelerator === 'string') {
        const key = item.accelerator.replace(/^CmdOrCtrl\+/, 'Ctrl+')
        counts.set(key, (counts.get(key) ?? 0) + 1)
      }
    }
    expect([...counts].filter(([, count]) => count > 1)).toEqual([])
  })

  // On Windows bare Ctrl+R/T/W are the shell's reverse-search, transpose and delete-word. A
  // focused terminal must get them, not reload the app, open a tab or close the window.
  it.each([
    ['CmdOrCtrl+R', 'r'],
    ['CmdOrCtrl+T', 't'],
    ['CmdOrCtrl+W', 'w'],
  ] as const)('hands %s to a focused terminal on Windows', (accelerator, key) => {
    const deps = makeDeps('win32')
    deps.forwardReadlineKey = vi.fn(() => true)
    const win = new BrowserWindow()
    const item = flatten(buildMenuTemplate(deps)).find((entry) => entry.accelerator === accelerator)
    item?.click?.(item as never, win as never, {} as never)

    expect(deps.forwardReadlineKey).toHaveBeenCalledWith(win, key)
    expect(deps.handleFocusedResourceShortcut).not.toHaveBeenCalled()
    expect(win.close).not.toHaveBeenCalled()
    expect(win.webContents.reload).not.toHaveBeenCalled()
  })

  // With bare Ctrl+T/W going to the shell, Windows needs another way to open and close terminals.
  it.each([
    ['CmdOrCtrl+Shift+T', 'new-tab'],
    ['CmdOrCtrl+Shift+W', 'close-tab'],
  ] as const)(
    'opens or closes a terminal with %s while its shell has the keyboard on Windows',
    (accelerator, shortcut) => {
      const deps = makeDeps('win32')
      deps.shellHasKeyboard = vi.fn(() => true)
      const win = new BrowserWindow()
      const item = flatten(buildMenuTemplate(deps)).find(
        (entry) => entry.accelerator === accelerator
      )
      item?.click?.(item as never, win as never, {} as never)

      expect(deps.handleFocusedResourceShortcut).toHaveBeenCalledWith(win, shortcut)
      expect(win.close).not.toHaveBeenCalled()
    }
  )

  it('closes the window with Ctrl+Shift+W on Windows when no shell has the keyboard', () => {
    const deps = makeDeps('win32')
    const win = new BrowserWindow()
    const item = flatten(buildMenuTemplate(deps)).find(
      (entry) => entry.accelerator === 'CmdOrCtrl+Shift+W'
    )
    item?.click?.(item as never, win as never, {} as never)

    expect(deps.handleFocusedResourceShortcut).not.toHaveBeenCalled()
    expect(win.close).toHaveBeenCalled()
  })

  it('keeps Command shortcuts for the menu on macOS', () => {
    const deps = makeDeps('darwin')
    deps.forwardReadlineKey = vi.fn(() => true)
    const win = new BrowserWindow()
    const item = flatten(buildMenuTemplate(deps)).find(
      (entry) => entry.accelerator === 'CmdOrCtrl+W'
    )
    item?.click?.(item as never, win as never, {} as never)

    expect(deps.forwardReadlineKey).not.toHaveBeenCalled()
    expect(win.close).toHaveBeenCalled()
  })
})
