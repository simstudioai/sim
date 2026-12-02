'use client'

import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import {
  type QuoteSelection,
  resolveQuoteSelection,
} from '@/app/workspace/[workspaceId]/home/components/mothership-chat/quote-selection'

/** Matches the emcn `Chip` height on a fine pointer, where the chip can sit above the selection. */
const REPLY_BUTTON_HEIGHT = 30
const REPLY_BUTTON_GAP = 6
/** Keeps a touch chip clear of the native selection handles hanging below the last line. */
const REPLY_BUTTON_TOUCH_GAP = 24
/** Keeps the centered chip from overhanging the transcript's edges. */
const REPLY_BUTTON_HALF_WIDTH = 40
/**
 * How long a selection must hold still, with no pointer pressed, before the chip
 * follows it: keyboard selection and dragged touch handles report no release.
 */
const SELECTION_SETTLE_MS = 150

export interface PendingQuote {
  quote: QuoteSelection
  /** The chip's top edge, in sizer coordinates. */
  top: number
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
 * Tracks a finished text selection inside one transcript message and where to
 * offer the Reply chip for it.
 *
 * The chip appears once a selection settles (the pointer is released, or the
 * selection holds still with no pointer pressed), so it never chases a drag,
 * and disappears as soon as the selection changes away from the quoted text.
 * With a fine pointer it sits above the selection's first line, or below its
 * last when the first line is too close to the top of the viewport. With a
 * coarse pointer it always sits below, since the platform's own selection
 * menu takes the space above and the touch-sized chip is taller.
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
      const below = bounds.bottom - sizerRect.top
      let top: number
      if (window.matchMedia('(pointer: coarse)').matches) {
        top = below + REPLY_BUTTON_TOUCH_GAP
      } else {
        const roomAbove = firstLine.top - scroller.getBoundingClientRect().top
        top =
          roomAbove >= REPLY_BUTTON_HEIGHT + REPLY_BUTTON_GAP
            ? firstLine.top - sizerRect.top - REPLY_BUTTON_HEIGHT - REPLY_BUTTON_GAP
            : below + REPLY_BUTTON_GAP
      }
      const center = bounds.left + bounds.width / 2 - sizerRect.left
      const left = Math.min(
        Math.max(center, REPLY_BUTTON_HALF_WIDTH),
        sizerRect.width - REPLY_BUTTON_HALF_WIDTH
      )
      return { quote, top, left }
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
