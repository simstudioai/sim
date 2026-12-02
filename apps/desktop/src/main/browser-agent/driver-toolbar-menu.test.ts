import type { BrowserWindow as ElectronBrowserWindow } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import { BrowserWindow, Menu } from 'electron'
import { showToolbarMenu } from '@/main/browser-agent/driver'

const realPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

afterEach(() => {
  if (realPlatform) Object.defineProperty(process, 'platform', realPlatform)
})

function toolbarMenuLabels(platform: NodeJS.Platform): unknown[] {
  Object.defineProperty(process, 'platform', { value: platform })
  vi.mocked(Menu.buildFromTemplate).mockClear()
  showToolbarMenu('chat-a', new BrowserWindow() as ElectronBrowserWindow, { x: 0, y: 0 })
  const [template] = vi.mocked(Menu.buildFromTemplate).mock.calls[0] ?? [[]]
  return template.map((item) => item.label)
}

describe('showToolbarMenu', () => {
  it('offers importing passwords only where the importer can run', () => {
    expect(toolbarMenuLabels('darwin')).toContain('Import Passwords')
    expect(toolbarMenuLabels('win32')).not.toContain('Import Passwords')
  })
})
