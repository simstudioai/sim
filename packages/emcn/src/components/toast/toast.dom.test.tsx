/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast, toastAvoidProps, ToastProvider } from './toast'

vi.mock('next/navigation', () => ({
  usePathname: () => '/workspace/workspace-1/home',
}))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<ToastProvider />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('toast stack', () => {
  it('never evicts a notice without a close button, the only way back to its retry', () => {
    act(() => {
      for (const view of ['Members', 'Grants', 'Secrets', 'Logs']) {
        toast.error(`Couldn't load ${view}`, {
          id: `load-failure:${view}`,
          duration: 0,
          dismissible: false,
          action: { label: 'Try again', onClick: () => {} },
        })
      }
    })

    expect(document.body.querySelectorAll('li')).toHaveLength(4)
  })

  it('shows a new toast raised over a full stack of notices instead of evicting it', () => {
    act(() => {
      for (const view of ['Members', 'Grants', 'Secrets']) {
        toast.error(`Couldn't load ${view}`, {
          id: `load-failure:${view}`,
          duration: 0,
          dismissible: false,
          action: { label: 'Try again', onClick: () => {} },
        })
      }
      toast.error("Couldn't save")
    })

    expect(document.body.querySelectorAll('li')).toHaveLength(4)
  })

  it('announces the first toast: its live region is already mounted before any toast', () => {
    const region = document.body.querySelector('[aria-live]')
    expect(region).not.toBeNull()

    act(() => {
      toast.error("Couldn't load Members")
    })

    expect(region?.isConnected).toBe(true)
    expect(region?.querySelector('li')).not.toBeNull()
  })

  it('rises above a surface that moves under it by scrolling, with no resize to report it', async () => {
    let rect = { top: -2000, bottom: -1940, left: 600, right: 1000, height: 60 }
    const scroller = document.createElement('div')
    document.body.appendChild(scroller)
    const surface = document.createElement('div')
    surface.getBoundingClientRect = () => ({
      ...rect,
      width: 400,
      x: 600,
      y: rect.top,
      toJSON() {},
    })
    scroller.appendChild(surface)
    const release = toastAvoidProps.ref(surface)

    act(() => {
      toast.error("Couldn't save")
    })
    const stack = () => document.body.querySelector<HTMLElement>('[aria-label="Notifications"]')
    expect(stack()?.getAttribute('style')).not.toContain(`bottom: max(${innerHeight - 700 + 12}px`)

    rect = { top: 700, bottom: 760, left: 600, right: 1000, height: 60 }
    await act(async () => {
      scroller.dispatchEvent(new Event('scroll'))
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })

    expect(stack()?.getAttribute('style')).toContain(`bottom: max(${innerHeight - 700 + 12}px`)
    release?.()
    scroller.remove()
  })
})
