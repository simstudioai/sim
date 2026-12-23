/**
 * @vitest-environment jsdom
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast, ToastProvider } from './toast'

vi.mock('next/navigation', () => ({
  usePathname: () => '/workspace/workspace-1/home',
}))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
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

  it('announces the first toast: its live region is already mounted before any toast', () => {
    const region = document.body.querySelector('[aria-live]')
    expect(region).not.toBeNull()

    act(() => {
      toast.error("Couldn't load Members")
    })

    expect(region?.isConnected).toBe(true)
    expect(region?.querySelector('li')).not.toBeNull()
  })
})
