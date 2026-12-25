import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import type { BrowserWindow as ElectronWindow } from 'electron'
import { attachShellTheme, setShellTheme } from '@/main/shell-theme'
import { BrowserWindow } from '@/test/electron-mock'

beforeEach(() => {
  setShellTheme(undefined)
  vi.clearAllMocks()
})

describe('shell theme', () => {
  it('gives no theme to foreign documents and subframes', () => {
    const win = new BrowserWindow({})
    attachShellTheme(win as unknown as ElectronWindow)
    const read = win.webContents.ipc.on.mock.calls.find(
      ([channel]) => channel === 'shell:get-theme'
    )?.[1]
    if (!read) throw new Error('Missing theme handler')
    const readFrom = (senderFrame: { url: string }) => {
      const event = { sender: win.webContents, senderFrame, returnValue: undefined as unknown }
      read(event)
      return event.returnValue
    }
    win.webContents.mainFrame.url = 'sim-shell://pages/offline.html?kind=dns'
    setShellTheme('light')
    expect(readFrom(win.webContents.mainFrame)).toBe('light')
    expect(readFrom({ url: win.webContents.mainFrame.url })).toBeNull()
    win.webContents.mainFrame.url = 'https://untrusted.example'
    expect(readFrom(win.webContents.mainFrame)).toBeNull()
    win.on.mock.calls.find(([event]) => event === 'closed')?.[1]()
  })
})
