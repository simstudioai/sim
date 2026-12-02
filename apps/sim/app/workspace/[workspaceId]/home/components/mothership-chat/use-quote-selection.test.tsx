/** @vitest-environment jsdom */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  type PendingQuote,
  useQuoteSelection,
} from '@/app/workspace/[workspaceId]/home/components/mothership-chat/use-quote-selection'

/** Where the Reply chip sits on screen, so a release can land on or off it. */
const CHIP_BOUNDS = new DOMRect(0, 0, 80, 30)
const ON_CHIP = { clientX: 40, clientY: 15 }
const OFF_CHIP = { clientX: 400, clientY: 300 }

class ResizeObserverStub {
  observe() {}
  disconnect() {}
}

let latest: ReturnType<typeof useQuoteSelection>
let sizer: HTMLDivElement
let chip: HTMLButtonElement
let root: Root
const sizerRef: { current: HTMLElement | null } = { current: null }

function Surface() {
  latest = useQuoteSelection({ enabled: true, sizerRef, scrollElementRef: sizerRef })
  return null
}

function textOf(id: string): Text {
  const node = sizer.querySelector(`#${id}`)?.firstChild
  if (!(node instanceof Text)) throw new Error(`Missing text in #${id}`)
  return node
}

/** Selects part of `#answer` the way a settled drag or keyboard selection would. */
function selectAnswer(start: number, end: number) {
  const range = document.createRange()
  range.setStart(textOf('answer'), start)
  range.setEnd(textOf('answer'), end)
  const selection = window.getSelection()
  if (!selection) throw new Error('jsdom has no selection')
  selection.removeAllRanges()
  selection.addRange(range)
  act(() => {
    document.dispatchEvent(new Event('selectionchange'))
  })
}

function dismissSelection() {
  window.getSelection()?.removeAllRanges()
  act(() => {
    document.dispatchEvent(new Event('selectionchange'))
  })
}

function dispatchPointer(type: string, target: EventTarget, point: typeof ON_CHIP) {
  act(() => {
    target.dispatchEvent(new MouseEvent(type, { bubbles: true, ...point }))
  })
}

function settle() {
  act(() => {
    vi.advanceTimersByTime(200)
  })
}

function pendingText(pending: PendingQuote | null): string | undefined {
  return pending?.quote.text
}

/** Quotes "partial" and attaches the Reply chip offered for it. */
function quotePartial() {
  selectAnswer(6, 13)
  settle()
  expect(pendingText(latest.pendingQuote)).toBe('partial')
  latest.replyChipRef.current = chip
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', ResizeObserverStub)
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  })
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  Range.prototype.getClientRects = () => document.createElement('div').getClientRects()

  sizer = document.createElement('div')
  sizer.innerHTML =
    '<div data-quote-source="assistant-1" data-quote-role="assistant"><p id="answer">Use a partial index.</p></div>'
  chip = document.createElement('button')
  chip.textContent = 'Reply'
  vi.spyOn(chip, 'getBoundingClientRect').mockReturnValue(CHIP_BOUNDS)
  sizer.appendChild(chip)
  document.body.appendChild(sizer)
  sizerRef.current = sizer

  root = createRoot(document.createElement('div'))
  act(() => root.render(<Surface />))
})

afterEach(() => {
  act(() => root.unmount())
  window.getSelection()?.removeAllRanges()
  document.body.innerHTML = ''
  Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect')
  Reflect.deleteProperty(Range.prototype, 'getClientRects')
  vi.useRealTimers()
})

describe('useQuoteSelection', () => {
  it.each([
    ['released off the chip', () => dispatchPointer('pointerup', document.body, OFF_CHIP)],
    ['cancelled', () => dispatchPointer('pointercancel', chip, ON_CHIP)],
    [
      'released over the chip but followed by a key instead of a click',
      () => {
        dispatchPointer('pointerup', chip, ON_CHIP)
        act(() => {
          document.dispatchEvent(
            new KeyboardEvent('keydown', { key: 'ArrowRight', shiftKey: true })
          )
        })
      },
    ],
  ])('follows a keyboard selection after a Reply press is %s', (_name, letGo) => {
    quotePartial()
    dispatchPointer('pointerdown', chip, ON_CHIP)
    letGo()

    selectAnswer(6, 19)
    settle()

    expect(pendingText(latest.pendingQuote)).toBe('partial index')
  })

  it('keeps the quote through a tap on Reply that dismisses the selection before its click', () => {
    quotePartial()
    dispatchPointer('pointerdown', chip, ON_CHIP)
    dismissSelection()
    dispatchPointer('pointerup', chip, ON_CHIP)
    settle()

    expect(pendingText(latest.pendingQuote)).toBe('partial')
  })
})
