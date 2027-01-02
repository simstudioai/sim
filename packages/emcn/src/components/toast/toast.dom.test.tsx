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

const { focusVisible } = vi.hoisted(() => ({ focusVisible: { current: true } }))
vi.mock('../../lib/keyboard', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/keyboard')>()),
  matchesFocusVisible: () => focusVisible.current,
}))

let root: Root
let container: HTMLDivElement
beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  focusVisible.current = true
  act(() => root.render(<ToastProvider />))
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.restoreAllMocks()
})

function setTabHidden(hidden: boolean) {
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    get: () => (hidden ? 'hidden' : 'visible'),
  })
  document.dispatchEvent(new Event('visibilitychange'))
}

describe('toast stack', () => {
  it('holds a toast while the tab is hidden, then gives it its full time again on return', async () => {
    vi.useFakeTimers({
      toFake: [
        'setTimeout',
        'clearTimeout',
        'requestAnimationFrame',
        'cancelAnimationFrame',
        'performance',
        'Date',
      ],
    })
    const elapse = (ms: number) =>
      act(async () => {
        vi.advanceTimersByTime(ms)
      })
    try {
      act(() => {
        toast.success('Exported 1,204 rows')
      })
      await elapse(3_000)
      act(() => setTabHidden(true))
      await elapse(60_000)
      expect(document.body.querySelectorAll('li')).toHaveLength(1)

      act(() => setTabHidden(false))
      await elapse(4_000)
      expect(document.body.querySelectorAll('li')).toHaveLength(1)
    } finally {
      act(() => setTabHidden(false))
      vi.useRealTimers()
    }
  })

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

  it('collapses its text again when focus moves inside the card by pointer', () => {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(80)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40)
    act(() => {
      toast.error("Couldn't save the workflow", {
        duration: 0,
        action: { label: 'Try again', onClick: () => {} },
      })
    })
    const card = document.body.querySelector('li')
    const dismiss = card?.querySelector<HTMLButtonElement>('[aria-label="Dismiss notification"]')
    const retry = [...(card?.querySelectorAll('button') ?? [])].find(
      (button) => button.textContent === 'Try again'
    )
    const head = () =>
      [...(card?.querySelectorAll<HTMLElement>('div') ?? [])].find(
        (div) => div.style.maxHeight === '40px'
      )

    focusVisible.current = true
    act(() => dismiss?.focus())
    expect(head()?.style.maskImage).toBe('')

    focusVisible.current = false
    act(() => retry?.focus())
    expect(head()?.style.maskImage).not.toBe('')
  })
})
