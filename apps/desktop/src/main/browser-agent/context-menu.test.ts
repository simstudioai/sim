import type { ContextMenuParams } from 'electron'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))

import { Menu, WebContentsView } from 'electron'
import { clickAt, PRIMARY_CLICK } from '@/main/browser-agent/cdp'
import {
  attachAgentContextMenu,
  BASE_ZOOM_FACTOR,
  type buildAgentContextMenuTemplate,
  steppedZoomFactor,
  zoomPercentOf,
} from '@/main/browser-agent/context-menu'

const EDIT_FLAGS: ContextMenuParams['editFlags'] = {
  canUndo: false,
  canRedo: false,
  canCut: false,
  canCopy: false,
  canPaste: false,
  canDelete: false,
  canSelectAll: false,
  canEditRichly: false,
}

type Params = Parameters<typeof buildAgentContextMenuTemplate>[0]
function params(overrides: Partial<Params> = {}): Params {
  return {
    selectionText: '',
    linkURL: '',
    linkText: '',
    isEditable: false,
    editFlags: EDIT_FLAGS,
    misspelledWord: '',
    dictionarySuggestions: [],
    mediaType: 'none',
    srcURL: '',
    hasImageContents: false,
    ...overrides,
  }
}

describe('attachAgentContextMenu', () => {
  const navigationHost = {
    history: () => ({ canGoBack: false, canGoForward: false }),
    navigate: vi.fn(),
  }
  type ContextMenuListener = (event: unknown, params: Params) => void

  it('suppresses one agent context menu and immediately allows the next menu', async () => {
    const contents = new WebContentsView().webContents
    attachAgentContextMenu(contents, {
      ...navigationHost,
      addToChat: vi.fn(),
      openTab: vi.fn(),
      searchWeb: vi.fn(),
      defaultZoomFactor: () => BASE_ZOOM_FACTOR,
    })
    const listeners = vi.mocked(contents.on).mock.calls as unknown as [
      string,
      ContextMenuListener,
    ][]
    const onContextMenu = listeners.find(([event]) => event === 'context-menu')![1]
    await clickAt(contents, 10, 20, false, { ...PRIMARY_CLICK, button: 'right' })
    vi.mocked(Menu.buildFromTemplate).mockClear()

    onContextMenu({}, params())
    expect(Menu.buildFromTemplate).not.toHaveBeenCalled()
    onContextMenu({}, params())
    expect(Menu.buildFromTemplate).toHaveBeenCalledTimes(1)
  })

  it.each(['mouseDown', 'keyDown', 'touchStart'])(
    'allows human %s when a page prevents the agent context menu event',
    async (inputEvent) => {
      const contents = new WebContentsView().webContents
      attachAgentContextMenu(contents, {
        ...navigationHost,
        addToChat: vi.fn(),
        openTab: vi.fn(),
        searchWeb: vi.fn(),
        defaultZoomFactor: () => BASE_ZOOM_FACTOR,
      })
      const listeners = vi.mocked(contents.on).mock.calls as unknown as [
        string,
        (event: unknown, params: unknown) => void,
      ][]
      const onInput = listeners.find(([event]) => event === 'input-event')?.[1]
      const onContextMenu = listeners.find(([event]) => event === 'context-menu')![1]
      await clickAt(contents, 10, 20, false, { ...PRIMARY_CLICK, button: 'right' })
      vi.mocked(Menu.buildFromTemplate).mockClear()

      onInput?.({}, { type: inputEvent })
      onContextMenu({}, params())
      expect(Menu.buildFromTemplate).toHaveBeenCalledTimes(1)
    }
  )
})

describe('zoomPercentOf', () => {
  it('reports every rung relative to the panel baseline, not to native', () => {
    expect(zoomPercentOf(steppedZoomFactor(BASE_ZOOM_FACTOR, -1))).toBe(91)
    expect(zoomPercentOf(BASE_ZOOM_FACTOR)).toBe(100)
    expect(zoomPercentOf(steppedZoomFactor(BASE_ZOOM_FACTOR, 1))).toBe(110)
  })
})
