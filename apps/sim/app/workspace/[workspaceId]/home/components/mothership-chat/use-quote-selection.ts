'use client'

import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import {
  type QuoteSelection,
  resolveQuoteSelection,
} from '@/app/workspace/[workspaceId]/home/components/mothership-chat/quote-selection'

/** Matches the emcn `Chip` height on a fine pointer. */
const REPLY_BUTTON_HEIGHT = 30
/** The emcn `Chip` touch target, the tallest the chip gets on a coarse pointer. */
const REPLY_BUTTON_TOUCH_HEIGHT = 44
const REPLY_BUTTON_GAP = 6
/** Keeps a touch chip clear of the native selection handles hanging below the last line. */
const REPLY_BUTTON_TOUCH_GAP = 24
/**
 * Keeps a touch chip placed above the selection clear of the platform's own
 * selection menu, which takes the space above the first line when it can.
 */
const REPLY_BUTTON_TOUCH_MENU_GAP = 72
/** Keeps the chip out of the transcript's 16px scroll-edge fade (`overflowFadeSizeClass`). */
const REPLY_BUTTON_EDGE_INSET = 16
/** Keeps the centered chip from overhanging the transcript's edges. */
const REPLY_BUTTON_HALF_WIDTH = 40
/**
 * How long a selection must hold still, with no pointer pressed, before the chip
 * follows it: keyboard selection and dragged touch handles report no release.
 */
const SELECTION_SETTLE_MS = 150

interface ChipPlacement {
  /** `above` puts the chip's bottom edge at `y`; `below` puts its top edge there. */
  side: 'above' | 'below'
  y: number
}

export interface PendingQuote extends ChipPlacement {
  quote: QuoteSelection
  /** The chip's horizontal center, in sizer coordinates. */
  left: number
}

interface UseQuoteSelectionProps {
  enabled: boolean
  /** The positioned element holding every transcript row; the chip is placed inside it. */
  sizerRef: RefObject<HTMLElement | null>
  scrollElementRef: RefObject<HTMLElement | null>
}

function isSameQuote(a: QuoteSelection, b: QuoteSelection): boolean {
  return a.sourceMessageId === b.sourceMessageId && a.text === b.text
}

/**
 * Places the chip, in viewport coordinates, on the selection's preferred side
 * when it fits inside the visible transcript, else on the other side, else at
 * the bottom of the visible transcript. A fine pointer prefers above; a coarse
 * pointer prefers below, since the platform's selection menu takes the space
 * above, and clears that menu when it has to go above.
 */
function placeReplyChip(
  selection: DOMRect,
  firstLine: DOMRect,
  viewport: DOMRect,
  coarse: boolean
): ChipPlacement {
  const height = coarse ? REPLY_BUTTON_TOUCH_HEIGHT : REPLY_BUTTON_HEIGHT
  const visibleTop = viewport.top + REPLY_BUTTON_EDGE_INSET
  const visibleBottom = viewport.bottom - REPLY_BUTTON_EDGE_INSET
  const above = firstLine.top - (coarse ? REPLY_BUTTON_TOUCH_MENU_GAP : REPLY_BUTTON_GAP)
  const below = selection.bottom + (coarse ? REPLY_BUTTON_TOUCH_GAP : REPLY_BUTTON_GAP)
  const fitsAbove = above - height >= visibleTop
  const fitsBelow = below + height <= visibleBottom
  if (fitsAbove && !(coarse && fitsBelow)) return { side: 'above', y: above }
  if (fitsBelow) return { side: 'below', y: below }
  return { side: 'above', y: visibleBottom }
}

/**
 * Tracks a finished text selection inside one transcript message and where to
 * offer the Reply chip for it.
 *
 * The chip appears once a selection settles (the pointer is released, or the
 * selection holds still with no pointer pressed), so it never chases a drag,
 * and disappears as soon as the selection changes away from the quoted text.
 * It stays inside the visible transcript: with a fine pointer it sits above
 * the selection's first line, or below its last when there is no room above;
 * with a coarse pointer it sits below, or above, clear of the platform's
 * selection menu, when there is no room below.
 *
 * Pressing the chip (attached through `replyChipRef`) holds the quote until its
 * click uses it: a touch browser may dismiss the selection on that tap before
 * the click arrives, and the quote must outlive it. A press that cannot end in
 * that click lets go at once: it is cancelled, released off the chip, or
 * interrupted by a key, or another press begins.
 */
export function useQuoteSelection({ enabled, sizerRef, scrollElementRef }: UseQuoteSelectionProps) {
  const replyChipRef = useRef<HTMLButtonElement>(null)
  const replyPressedRef = useRef(false)
  const pendingRef = useRef<PendingQuote | null>(null)
  const [pending, setPending] = useState<PendingQuote | null>(null)

  const commit = useCallback((next: PendingQuote | null) => {
    pendingRef.current = next
    setPending(next)
  }, [])

  const clear = useCallback(() => {
    replyPressedRef.current = false
    commit(null)
  }, [commit])

  useEffect(() => {
    if (!enabled) return
    let frame = 0
    let settleTimer: ReturnType<typeof setTimeout> | undefined
    let pointerHeld = false

    const measure = (): PendingQuote | null => {
      const sizer = sizerRef.current
      const scroller = scrollElementRef.current
      const selection = window.getSelection()
      if (!sizer || !scroller || !selection) return null
      const resolved = resolveQuoteSelection(selection, sizer, replyChipRef.current)
      if (!resolved) return null
      const { quote, range } = resolved
      const bounds = range.getBoundingClientRect()
      const firstLine = range.getClientRects()[0] ?? bounds
      const sizerRect = sizer.getBoundingClientRect()
      const { side, y } = placeReplyChip(
        bounds,
        firstLine,
        scroller.getBoundingClientRect(),
        window.matchMedia('(pointer: coarse)').matches
      )
      const center = bounds.left + bounds.width / 2 - sizerRect.left
      const left = Math.min(
        Math.max(center, REPLY_BUTTON_HALF_WIDTH),
        sizerRect.width - REPLY_BUTTON_HALF_WIDTH
      )
      return { quote, side, y: y - sizerRect.top, left }
    }

    const scheduleMeasure = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => commit(measure()))
    }

    const handlePointerDown = (event: PointerEvent) => {
      pointerHeld = true
      clearTimeout(settleTimer)
      const chip = replyChipRef.current
      replyPressedRef.current = Boolean(
        chip && event.target instanceof Node && chip.contains(event.target)
      )
    }

    /** A release over the chip is followed by the chip's click. */
    const isOverReplyChip = (event: PointerEvent) => {
      const chip = replyChipRef.current
      if (!chip) return false
      const bounds = chip.getBoundingClientRect()
      return (
        event.clientX >= bounds.left &&
        event.clientX <= bounds.right &&
        event.clientY >= bounds.top &&
        event.clientY <= bounds.bottom
      )
    }

    const handlePointerRelease = (event: PointerEvent) => {
      pointerHeld = false
      if (replyPressedRef.current) {
        if (event.type === 'pointerup' && isOverReplyChip(event)) return
        replyPressedRef.current = false
      }
      scheduleMeasure()
    }

    const handleKeyDown = () => {
      replyPressedRef.current = false
    }

    const handleSelectionChange = () => {
      if (replyPressedRef.current) return
      const current = pendingRef.current
      const sizer = sizerRef.current
      if (current) {
        const quote = sizer
          ? resolveQuoteSelection(window.getSelection(), sizer, replyChipRef.current)?.quote
          : null
        if (!quote || !isSameQuote(quote, current.quote)) commit(null)
      }
      if (pointerHeld) return
      clearTimeout(settleTimer)
      settleTimer = setTimeout(scheduleMeasure, SELECTION_SETTLE_MS)
    }

    const resizeObserver = new ResizeObserver(() => {
      if (pendingRef.current && !replyPressedRef.current) scheduleMeasure()
    })
    if (sizerRef.current) resizeObserver.observe(sizerRef.current)

    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('pointerup', handlePointerRelease)
    document.addEventListener('pointercancel', handlePointerRelease)
    document.addEventListener('selectionchange', handleSelectionChange)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      cancelAnimationFrame(frame)
      clearTimeout(settleTimer)
      resizeObserver.disconnect()
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('pointerup', handlePointerRelease)
      document.removeEventListener('pointercancel', handlePointerRelease)
      document.removeEventListener('selectionchange', handleSelectionChange)
      document.removeEventListener('keydown', handleKeyDown)
      clear()
    }
  }, [clear, commit, enabled, scrollElementRef, sizerRef])

  return { pendingQuote: pending, clearPendingQuote: clear, replyChipRef }
}
