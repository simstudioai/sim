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
/** The transcript's visible area, and its content scrolled 400px down inside it. */
const SCROLLER_BOUNDS = new DOMRect(0, 0, 800, 600)
const SIZER_BOUNDS = new DOMRect(0, -400, 800, 2000)

class ResizeObserverStub {
  observe() {}
  disconnect() {}
}

let latest: ReturnType<typeof useQuoteSelection>
let sizer: HTMLDivElement
let chip: HTMLButtonElement
let root: Root
let coarsePointer: boolean
/** The selected text's line boxes, in viewport coordinates. */
let selectedLines: DOMRect[]
const sizerRef: { current: HTMLElement | null } = { current: null }
const scrollerRef: { current: HTMLElement | null } = { current: null }

function Surface() {
  latest = useQuoteSelection({ enabled: true, sizerRef, scrollElementRef: scrollerRef })
  return null
}

/** One line of selected text, 20px tall, starting `top` pixels down the viewport. */
function line(top: number): DOMRect {
  return new DOMRect(100, top, 200, 20)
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
  coarsePointer = false
  selectedLines = [line(300)]
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(pointer: coarse)' && coarsePointer,
  }))
  vi.useFakeTimers({
    toFake: ['setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame'],
  })
  Range.prototype.getBoundingClientRect = () => {
    const top = Math.min(...selectedLines.map((rect) => rect.top))
    const bottom = Math.max(...selectedLines.map((rect) => rect.bottom))
    return new DOMRect(100, top, 200, bottom - top)
  }
  Range.prototype.getClientRects = () => selectedLines as unknown as DOMRectList

  const scroller = document.createElement('div')
  vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(SCROLLER_BOUNDS)
  sizer = document.createElement('div')
  vi.spyOn(sizer, 'getBoundingClientRect').mockReturnValue(SIZER_BOUNDS)
  sizer.innerHTML =
    '<div data-quote-source="assistant-1" data-quote-role="assistant"><p id="answer">Use a partial index.</p></div>'
  chip = document.createElement('button')
  chip.textContent = 'Reply'
  vi.spyOn(chip, 'getBoundingClientRect').mockReturnValue(CHIP_BOUNDS)
  sizer.appendChild(chip)
  scroller.appendChild(sizer)
  document.body.appendChild(scroller)
  sizerRef.current = sizer
  scrollerRef.current = scroller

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

describe('Reply chip placement', () => {
  it.each([
    ['a mouse selection sits 6px above its first line', false, [line(300)], 'above', 294],
    [
      'a mouse selection too near the top of the visible transcript sits 6px below',
      false,
      [line(45)],
      'below',
      71,
    ],
    [
      'a touch selection sits 24px below, clear of the selection handles',
      true,
      [line(300)],
      'below',
      344,
    ],
    [
      'a touch selection too near the bottom of the visible transcript goes above, clear of the platform selection menu',
      true,
      [line(540)],
      'above',
      468,
    ],
    [
      'a selection with no room on either side is pinned inside the visible transcript',
      true,
      [line(30), line(560)],
      'above',
      584,
    ],
  ] as const)('%s', (_name, coarse, lines, side, viewportY) => {
    coarsePointer = coarse
    selectedLines = [...lines]
    selectAnswer(6, 13)
    settle()

    expect(latest.pendingQuote).toMatchObject({
      side,
      y: viewportY - SIZER_BOUNDS.top,
      left: 200,
    })
  })
})
