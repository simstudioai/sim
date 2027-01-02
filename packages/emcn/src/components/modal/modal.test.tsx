/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SearchField } from '../search-field/search-field'
import {
  Modal,
  ModalContent,
  NATIVE_SURFACE_OCCLUSION_PREPARE_EVENT,
  type NativeSurfaceOcclusionPrepareDetail,
} from './modal'

vi.mock('next/navigation', () => ({
  usePathname: () => '/workspace/workspace-1/home',
}))

let root: Root | null = null
let container: HTMLDivElement | null = null

function mount(ui: ReactNode) {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root?.render(ui))
}

function renderedModalLayers() {
  const overlay = document.querySelector<HTMLElement>('[data-native-surface-occlusion="modal"]')
  const contentLayer = document.querySelector<HTMLElement>(
    '[data-native-surface-modal-content-layer]'
  )
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')
  if (!overlay || !contentLayer) throw new Error('Modal shell did not render')
  return { contentLayer, dialog, overlay }
}

function FullModal({ open = true }: { open?: boolean }) {
  return (
    <Modal open={open}>
      <ModalContent srTitle='Test modal'>
        <input aria-label='Modal field' />
      </ModalContent>
    </Modal>
  )
}

describe('native-surface modal preparation', () => {
  beforeEach(() => {
    vi.useRealTimers()
  })

  afterEach(() => {
    if (root) act(() => root?.unmount())
    root = null
    container?.remove()
    container = null
    document.body.replaceChildren()
    document.body.removeAttribute('style')
  })

  it('keeps both the scrim and content hidden until every registered preparation settles', async () => {
    vi.useFakeTimers()
    const backgroundInput = document.createElement('input')
    const backgroundKeyDown = vi.fn()
    backgroundInput.addEventListener('keydown', backgroundKeyDown)
    document.body.appendChild(backgroundInput)
    backgroundInput.focus()
    let finishFirstPreparation: (() => void) | undefined
    const firstPreparation = new Promise<void>((resolve) => {
      finishFirstPreparation = resolve
    })
    let finishSecondPreparation: (() => void) | undefined
    const secondPreparation = new Promise<void>((resolve) => {
      finishSecondPreparation = resolve
    })
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent<NativeSurfaceOcclusionPrepareDetail>).detail
      detail.waitUntil(firstPreparation)
      detail.waitUntil(secondPreparation)
    })
    window.addEventListener(NATIVE_SURFACE_OCCLUSION_PREPARE_EVENT, listener, { once: true })

    mount(<FullModal />)

    const layers = renderedModalLayers()
    expect(listener).toHaveBeenCalledOnce()
    expect(layers.overlay.style.visibility).toBe('hidden')
    expect(layers.overlay.className).toContain('data-[state=open]:[animation-play-state:paused]')
    expect(layers.contentLayer.className).toContain('pointer-events-auto')
    expect(layers.dialog?.style.visibility).toBe('hidden')
    expect(layers.dialog?.className).toContain('data-[state=open]:[animation-play-state:paused]')
    expect(layers.dialog?.dataset.nativeSurfaceOcclusion).toBe('modal')
    expect(document.activeElement).toBe(backgroundInput)
    const blockedKey = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'x',
    })
    backgroundInput.dispatchEvent(blockedKey)
    expect(blockedKey.defaultPrevented).toBe(true)
    expect(backgroundKeyDown).not.toHaveBeenCalled()

    await act(async () => {
      finishFirstPreparation?.()
      await firstPreparation
      await vi.advanceTimersByTimeAsync(10_000)
    })

    expect(layers.overlay.style.visibility).toBe('hidden')
    expect(layers.dialog?.style.visibility).toBe('hidden')

    await act(async () => {
      finishSecondPreparation?.()
      await secondPreparation
    })

    const readyLayers = renderedModalLayers()
    expect(readyLayers.overlay.style.visibility).not.toBe('hidden')
    expect(readyLayers.overlay.className).not.toContain(
      'data-[state=open]:[animation-play-state:paused]'
    )
    expect(readyLayers.contentLayer.className).toContain('pointer-events-none')
    expect(readyLayers.dialog).not.toBeNull()
    expect(readyLayers.dialog?.style.visibility).not.toBe('hidden')
    const modalField = document.querySelector<HTMLInputElement>('[aria-label="Modal field"]')
    expect(document.activeElement).toBe(modalField)
    // The control that now holds focus takes the very next key; no frame has to pass first.
    const modalKeyDown = vi.fn()
    modalField?.addEventListener('keydown', modalKeyDown)
    const firstKey = new KeyboardEvent('keydown', { bubbles: true, cancelable: true, key: 'x' })
    modalField?.dispatchEvent(firstKey)
    expect(firstKey.defaultPrevented).toBe(false)
    expect(modalKeyDown).toHaveBeenCalledOnce()
  })

  it('fails closed when a registered preparation rejects', async () => {
    const backgroundInput = document.createElement('input')
    const backgroundKeyDown = vi.fn()
    backgroundInput.addEventListener('keydown', backgroundKeyDown)
    document.body.appendChild(backgroundInput)
    let failPreparation: ((reason: Error) => void) | undefined
    const preparation = new Promise<void>((_, reject) => {
      failPreparation = reject
    })
    const listener = vi.fn((event: Event) => {
      const detail = (event as CustomEvent<NativeSurfaceOcclusionPrepareDetail>).detail
      detail.waitUntil(preparation)
    })
    window.addEventListener(NATIVE_SURFACE_OCCLUSION_PREPARE_EVENT, listener, { once: true })

    mount(<FullModal />)
    const layers = renderedModalLayers()
    expect(document.querySelector('[data-native-surface-interaction-sentinel]')).not.toBeNull()

    await act(async () => {
      failPreparation?.(new Error('native hide failed'))
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(listener).toHaveBeenCalledOnce()
    expect(layers.overlay.style.visibility).toBe('hidden')
    expect(layers.overlay.className).toContain('data-[state=open]:[animation-play-state:paused]')
    expect(layers.contentLayer.className).toContain('pointer-events-auto')
    expect(layers.dialog?.style.visibility).toBe('hidden')
    expect(layers.dialog?.className).toContain('data-[state=open]:[animation-play-state:paused]')

    await act(async () => {
      root?.render(<FullModal open={false} />)
      await Promise.resolve()
    })
    expect(document.querySelector('[data-native-surface-interaction-sentinel]')).toBeNull()
    const unblockedKey = new KeyboardEvent('keydown', {
      bubbles: true,
      cancelable: true,
      key: 'x',
    })
    backgroundInput.dispatchEvent(unblockedKey)
    expect(unblockedKey.defaultPrevented).toBe(false)
    expect(backgroundKeyDown).toHaveBeenCalledOnce()
  })
})

describe('Escape in a search field', () => {
  afterEach(() => {
    if (root) act(() => root?.unmount())
    root = null
    container?.remove()
    container = null
    document.body.replaceChildren()
    document.body.removeAttribute('style')
  })

  /** A dialog with a search field whose query the field clears on Escape. */
  function SearchModal({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
    const [query, setQuery] = useState('alex')
    return (
      <Modal open onOpenChange={onOpenChange}>
        <ModalContent srTitle='Search modal'>
          <SearchField placeholder='Search people…' value={query} onChange={setQuery} />
        </ModalContent>
      </Modal>
    )
  }

  it('clears a typed query instead of closing, ignores a held repeat, then closes on the next Escape', () => {
    const onOpenChange = vi.fn()
    mount(<SearchModal onOpenChange={onOpenChange} />)
    const field = document.querySelector<HTMLInputElement>('input[aria-label="Search people"]')
    if (!field) throw new Error('Search field did not render')
    act(() => field.focus())

    act(() => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    })
    expect(field.value).toBe('')
    expect(onOpenChange).not.toHaveBeenCalled()

    // Holding the key repeats it: the repeat after the clear must not close the dialog.
    act(() => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          bubbles: true,
          cancelable: true,
          repeat: true,
        })
      )
    })
    expect(onOpenChange).not.toHaveBeenCalled()

    act(() => {
      field.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})
