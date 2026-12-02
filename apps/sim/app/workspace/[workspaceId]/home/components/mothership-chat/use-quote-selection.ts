'use client'

import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'
import {
  type QuoteSelection,
  resolveQuoteSelection,
} from '@/app/workspace/[workspaceId]/home/components/mothership-chat/quote-selection'

/** The Reply chip's height: the 30px pill. */
const REPLY_BUTTON_HEIGHT = 30
const REPLY_BUTTON_GAP = 6
/** Keeps the centered chip from overhanging the transcript's edges. */
const REPLY_BUTTON_HALF_WIDTH = 40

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
 * offer the Reply chip for it: above the selection's first line, or below its
 * last when the first line sits too close to the top of the viewport.
 *
 * The chip appears only once a selection settles (pointer or Shift key
 * released), so it never chases a drag, and disappears as soon as the
 * selection changes away from the quoted text.
 */
export function useQuoteSelection({ enabled, sizerRef, scrollElementRef }: UseQuoteSelectionProps) {
  const pendingRef = useRef<PendingQuote | null>(null)
  const [pending, setPending] = useState<PendingQuote | null>(null)

  const commit = useCallback((next: PendingQuote | null) => {
    pendingRef.current = next
    setPending(next)
  }, [])

  const clear = useCallback(() => commit(null), [commit])

  useEffect(() => {
    if (!enabled) return
    let frame = 0

    const measure = (): PendingQuote | null => {
      const sizer = sizerRef.current
      const scroller = scrollElementRef.current
      const selection = window.getSelection()
      if (!sizer || !scroller || !selection) return null
      const quote = resolveQuoteSelection(selection, sizer)
      if (!quote) return null
      const range = selection.getRangeAt(0)
      const bounds = range.getBoundingClientRect()
      const firstLine = range.getClientRects()[0] ?? bounds
      const sizerRect = sizer.getBoundingClientRect()
      const roomAbove = firstLine.top - scroller.getBoundingClientRect().top
      const top =
        roomAbove >= REPLY_BUTTON_HEIGHT + REPLY_BUTTON_GAP
          ? firstLine.top - sizerRect.top - REPLY_BUTTON_HEIGHT - REPLY_BUTTON_GAP
          : bounds.bottom - sizerRect.top + REPLY_BUTTON_GAP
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

    const handleKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Shift' || event.shiftKey) scheduleMeasure()
    }

    const handleSelectionChange = () => {
      const current = pendingRef.current
      const sizer = sizerRef.current
      if (!current) return
      const quote = sizer ? resolveQuoteSelection(window.getSelection(), sizer) : null
      if (!quote || !isSameQuote(quote, current.quote)) commit(null)
    }

    const resizeObserver = new ResizeObserver(() => {
      if (pendingRef.current) scheduleMeasure()
    })
    if (sizerRef.current) resizeObserver.observe(sizerRef.current)

    document.addEventListener('pointerup', scheduleMeasure)
    document.addEventListener('keyup', handleKeyUp)
    document.addEventListener('selectionchange', handleSelectionChange)
    return () => {
      cancelAnimationFrame(frame)
      resizeObserver.disconnect()
      document.removeEventListener('pointerup', scheduleMeasure)
      document.removeEventListener('keyup', handleKeyUp)
      document.removeEventListener('selectionchange', handleSelectionChange)
      commit(null)
    }
  }, [commit, enabled, scrollElementRef, sizerRef])

  return { pendingQuote: pending, clearPendingQuote: clear }
}
