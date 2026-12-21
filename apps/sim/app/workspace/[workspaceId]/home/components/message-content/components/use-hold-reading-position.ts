import { type RefObject, useEffect } from 'react'

/** Within this distance of the bottom the transcript follows its end, not a reading position. */
const FOLLOWING_THRESHOLD_PX = 30

/** Marks the scroll container whose reading position is held. */
export const TRANSCRIPT_SCROLLER_ATTRIBUTES = { 'data-transcript-scroller': '' } as const

/**
 * Keeps what the user is reading still while `ref` changes height above it. The transcript's
 * virtualizer never compensates its last row, which otherwise only grows at its bottom edge, but
 * a run header at the top of that row grows with each step and folds when the turn settles.
 */
export function useHoldReadingPosition(ref: RefObject<HTMLElement | null>, enabled: boolean) {
  useEffect(() => {
    const element = ref.current
    const scroller = element?.closest('[data-transcript-scroller]')
    if (!enabled || !element || !scroller) return
    let height = element.getBoundingClientRect().height
    /** What rounding dropped from the last move, so many small ones do not drift. */
    let remainder = 0
    const observer = new ResizeObserver(() => {
      const next = element.getBoundingClientRect()
      const delta = next.height - height
      const wasAbove = next.top + height <= scroller.getBoundingClientRect().top
      height = next.height
      if (delta === 0 || !wasAbove) return
      const fromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
      if (delta < 0 && fromBottom <= FOLLOWING_THRESHOLD_PX) return
      const target = scroller.scrollTop + delta + remainder
      scroller.scrollTop = target
      const dropped = target - scroller.scrollTop
      remainder = Math.abs(dropped) < 1 ? dropped : 0
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, enabled])
}
