/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFindShortcut } from '@/app/workspace/[workspaceId]/components/find-bar/use-find-shortcut'

let root: Root | null = null

afterEach(() => {
  if (root) act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
})

/** A full-page find surface of the given size, mounted under `parent`. */
function mountSurface(parent: HTMLElement, size: { width: number; height: number }) {
  const surface = document.createElement('div')
  surface.getBoundingClientRect = () => new DOMRect(0, 0, size.width, size.height)
  parent.appendChild(surface)
  const onOpen = vi.fn()
  const surfaceRef = { current: surface }
  function Harness() {
    useFindShortcut({ enabled: true, surfaceRef, onOpen })
    return null
  }
  root = createRoot(document.createElement('div'))
  act(() => root?.render(<Harness />))
  return onOpen
}

function pressFind() {
  const event = new KeyboardEvent('keydown', {
    key: 'f',
    metaKey: true,
    bubbles: true,
    cancelable: true,
  })
  document.body.dispatchEvent(event)
  return event
}

describe('useFindShortcut', () => {
  it('opens find for a surface on screen', () => {
    const onOpen = mountSurface(document.body, { width: 400, height: 300 })
    const event = pressFind()
    expect(onOpen).toHaveBeenCalledOnce()
    expect(event.defaultPrevented).toBe(true)
  })

  it("leaves the browser's find alone for a surface in a collapsed, inert panel", () => {
    const panel = document.createElement('div')
    panel.setAttribute('inert', '')
    document.body.appendChild(panel)
    const onOpen = mountSurface(panel, { width: 400, height: 300 })
    const event = pressFind()
    expect(onOpen).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it("leaves the browser's find alone for a surface squeezed to zero width", () => {
    const onOpen = mountSurface(document.body, { width: 0, height: 300 })
    const event = pressFind()
    expect(onOpen).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })
})
