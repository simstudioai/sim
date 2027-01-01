/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  SidebarSectionsContext,
  useSidebarSectionCollapse,
} from '@/hooks/use-sidebar-section-collapse'
import { parseSidebarSectionsCookie } from '@/stores/sidebar-sections/cookie'
import { useSidebarSectionsStore } from '@/stores/sidebar-sections/store'

type Collapse = ReturnType<ReturnType<typeof useSidebarSectionCollapse>>

let root: Root
let container: HTMLDivElement
let latest: Collapse | null = null

function Probe({ reveal }: { reveal: { id: string; title: string } | null }) {
  latest = useSidebarSectionCollapse(false, 'settings', reveal)('Workspace')
  return null
}

function render(reveal: { id: string; title: string } | null) {
  act(() => root.render(<Probe reveal={reveal} />))
}

describe('useSidebarSectionCollapse reveal', () => {
  beforeEach(async () => {
    localStorage.setItem(
      'sidebar-sections',
      JSON.stringify({ state: { collapsed: ['settings:Workspace'] }, version: 1 })
    )
    await useSidebarSectionsStore.persist.rehydrate()
    container = document.createElement('div')
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    localStorage.clear()
  })

  it('opens a saved-closed group when a deep link lands on one of its sections', () => {
    render({ id: 'secrets', title: 'Workspace' })
    expect(latest?.open).toBe(true)
  })

  it('keeps the group closed when the person closes it again on the same section', () => {
    render({ id: 'secrets', title: 'Workspace' })
    act(() => latest?.onOpenChange(false))
    render({ id: 'secrets', title: 'Workspace' })
    expect(latest?.open).toBe(false)
  })
})

describe('sidebar sections cookie', () => {
  const savedSections = () =>
    parseSidebarSectionsCookie(document.cookie.match(/(?:^|;\s*)sidebar_sections=([^;]*)/)?.[1])

  afterEach(() => localStorage.clear())

  it('draws a section the cookie holds closed on the server, before the store hydrates', () => {
    let serverOpen: boolean | undefined
    function ServerProbe() {
      serverOpen = useSidebarSectionCollapse(false)('Chats').open
      return null
    }
    renderToString(
      <SidebarSectionsContext.Provider value={['Chats']}>
        <ServerProbe />
      </SidebarSectionsContext.Provider>
    )
    expect(serverOpen).toBe(false)
  })

  it('moves a choice saved only on the device into the cookie, and keeps it in step', async () => {
    localStorage.setItem(
      'sidebar-sections',
      JSON.stringify({ state: { collapsed: ['Tables'] }, version: 1 })
    )
    await useSidebarSectionsStore.persist.rehydrate()
    expect(savedSections()).toEqual(['Tables'])
    act(() => useSidebarSectionsStore.getState().setCollapsed('settings:Workspace', true))
    expect(savedSections()).toEqual(['Tables', 'settings:Workspace'])
  })

  it('reads a malformed cookie as every section open', () => {
    for (const value of ['%E0%A4%A', '{"a":1}', '[1,null]', 'not json'])
      expect(parseSidebarSectionsCookie(value)).toEqual([])
  })
})
