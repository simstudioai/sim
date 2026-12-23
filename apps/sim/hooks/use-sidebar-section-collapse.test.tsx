/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { useSidebarSectionCollapse } from '@/hooks/use-sidebar-section-collapse'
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
      JSON.stringify({ state: { collapsed: ['settings:Workspace'] }, version: 0 })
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
