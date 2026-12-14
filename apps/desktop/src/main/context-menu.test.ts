import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import type { MenuItemConstructorOptions, WebContents } from 'electron'
import { Menu, shell } from 'electron'
import { attachContextMenu, buildContextMenuTemplate } from '@/main/context-menu'

const handlers = {
  replaceMisspelling: vi.fn(),
  addToDictionary: vi.fn(),
  openLink: vi.fn(),
  copyLink: vi.fn(),
  inspect: vi.fn(),
}

const baseParams = {
  misspelledWord: '',
  dictionarySuggestions: [] as string[],
  isEditable: false,
  selectionText: '',
  linkURL: '',
  x: 0,
  y: 0,
}

describe('buildContextMenuTemplate', () => {
  it('adds Inspect Element only in dev and only when a menu is shown anyway', () => {
    const dev = buildContextMenuTemplate(
      { ...baseParams, selectionText: 'x' },
      { isDev: true },
      handlers
    )
    expect(dev.map((item) => item.label)).toContain('Inspect Element')
    const packaged = buildContextMenuTemplate(
      { ...baseParams, selectionText: 'x' },
      { isDev: false },
      handlers
    )
    expect(packaged.map((item) => item.label)).not.toContain('Inspect Element')
  })
})

describe('attachContextMenu', () => {
  it('opens a plain http link in the browser from Open Link in Browser', () => {
    let onContextMenu: (event: unknown, params: typeof baseParams) => void = () => {}
    const contents = {
      on: vi.fn((_event: string, listener: typeof onContextMenu) => {
        onContextMenu = listener
      }),
    }
    attachContextMenu(contents as unknown as WebContents, {
      isDev: false,
      allowHttpLocalhost: false,
    })
    onContextMenu(undefined, { ...baseParams, linkURL: 'http://intranet.example/page' })
    const template = vi.mocked(Menu.buildFromTemplate).mock.lastCall?.[0] as
      | MenuItemConstructorOptions[]
      | undefined
    const openLink = template?.find((item) => item.label === 'Open Link in Browser')
    ;(openLink?.click as (() => void) | undefined)?.()
    expect(shell.openExternal).toHaveBeenCalledWith('http://intranet.example/page')
  })
})
