/** @vitest-environment jsdom */
import { act, useLayoutEffect } from 'react'
import { Command } from 'cmdk'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { SearchDialog } from '@/app/workspace/[workspaceId]/w/components/sidebar/components/search-modal/search-modal'

let root: Root
let container: HTMLDivElement

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  HTMLElement.prototype.scrollIntoView = vi.fn()
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
      unobserve() {}
    }
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

interface PaletteProps {
  open: boolean
  /** A dialog a row opens as the palette closes, which focuses its own field. */
  openedDialog?: boolean
}

function Palette({ open, openedDialog = false }: PaletteProps) {
  return (
    <>
      <textarea aria-label='Message' />
      {openedDialog && <OpenedDialog />}
      {open && (
        <SearchDialog onOpenChange={vi.fn()} search='' onSearchChange={vi.fn()} selectionKey=''>
          <Command.Item value='home'>Home</Command.Item>
        </SearchDialog>
      )}
    </>
  )
}

function OpenedDialog() {
  useLayoutEffect(() => {
    document.querySelector<HTMLInputElement>('[aria-label="Workflow name"]')?.focus()
  }, [])
  return (
    <div role='dialog' aria-label='New workflow' data-native-surface-occlusion='modal'>
      <input aria-label='Workflow name' />
    </div>
  )
}

async function nextFrame() {
  await act(async () => new Promise((done) => requestAnimationFrame(() => done(undefined))))
}

function paletteField(): HTMLElement {
  const field = document.querySelector<HTMLElement>(
    '[role="dialog"][aria-label="Search"] [role="combobox"]'
  )
  if (!field) throw new Error('The palette field did not render')
  return field
}

async function openOverFocusedComposer(): Promise<HTMLTextAreaElement> {
  await act(async () => root.render(<Palette open={false} />))
  const composer = container.querySelector('textarea')
  if (!composer) throw new Error('The composer did not render')
  composer.focus()
  await act(async () => root.render(<Palette open />))
  await nextFrame()
  return composer
}

it('takes focus from a focused composer when it opens', async () => {
  await openOverFocusedComposer()
  expect(document.activeElement).toBe(paletteField())
})

it('takes focus back when the page refocuses its composer while the palette is open', async () => {
  const composer = await openOverFocusedComposer()
  await act(async () => composer.focus())
  await nextFrame()
  expect(document.activeElement).toBe(paletteField())
})

it('takes focus back when it falls to the page body while the palette is open', async () => {
  await openOverFocusedComposer()
  await act(async () => paletteField().blur())
  await nextFrame()
  expect(document.activeElement).toBe(paletteField())
})

it('lets a menu opened over the palette keep the focus it takes', async () => {
  await openOverFocusedComposer()
  const menu = document.createElement('div')
  menu.setAttribute('data-native-surface-overlay', '')
  const item = document.createElement('button')
  menu.appendChild(item)
  document.body.appendChild(menu)
  await act(async () => item.focus())
  await nextFrame()
  expect(document.activeElement).toBe(item)
  menu.remove()
})

/**
 * The real palette's field is not focusable for its first frames (the surface is still coming
 * out of `invisible`), so `focus()` on it does nothing until the returned `reveal` runs.
 */
function refuseFieldFocusUntilRevealed(): () => void {
  let refusing = true
  const focus = HTMLElement.prototype.focus
  vi.spyOn(HTMLElement.prototype, 'focus').mockImplementation(function (
    this: HTMLElement,
    options?: FocusOptions
  ) {
    if (refusing && this.getAttribute('role') === 'combobox') return
    focus.call(this, options)
  })
  return () => {
    refusing = false
  }
}

it('focuses its field once the field becomes visible after opening', async () => {
  await act(async () => root.render(<Palette open={false} />))
  const reveal = refuseFieldFocusUntilRevealed()
  await act(async () => root.render(<Palette open />))
  await nextFrame()
  expect(document.activeElement).not.toBe(paletteField())
  reveal()
  await nextFrame()
  expect(document.activeElement).toBe(paletteField())
})

it('takes focus from a composer that focuses itself after a slow reveal', async () => {
  await act(async () => root.render(<Palette open={false} />))
  const reveal = refuseFieldFocusUntilRevealed()
  await act(async () => root.render(<Palette open />))
  for (let frame = 0; frame < 20; frame++) await nextFrame()
  reveal()
  const composer = container.querySelector('textarea')
  await act(async () => composer?.focus())
  expect(document.activeElement).toBe(paletteField())
})

it('returns focus to the composer when it closes', async () => {
  const composer = await openOverFocusedComposer()
  await act(async () => root.render(<Palette open={false} />))
  expect(document.activeElement).toBe(composer)
})

it('leaves focus in a dialog a row opened as it closed', async () => {
  await openOverFocusedComposer()
  await act(async () => root.render(<Palette open={false} openedDialog />))
  expect(document.activeElement?.getAttribute('aria-label')).toBe('Workflow name')
})
