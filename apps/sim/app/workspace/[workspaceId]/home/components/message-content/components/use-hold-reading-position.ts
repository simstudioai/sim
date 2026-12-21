import { type RefObject, useEffect } from 'react'

/** Within this distance of the bottom the transcript follows its end, not a reading position. */
const FOLLOWING_THRESHOLD_PX = 30

interface UseHoldReadingPositionProps {
  ref: RefObject<HTMLElement | null>
  /** Only the transcript's last row needs it: the virtualizer compensates the others. */
  enabled: boolean
}

/**
 * Keeps what the user is reading still while `ref` changes height above it. The transcript's
 * virtualizer never compensates its last row, which otherwise only grows at its bottom edge, but
 * a run header at the top of that row grows with each step and folds when the turn settles.
 */
export function useHoldReadingPosition({ ref, enabled }: UseHoldReadingPositionProps) {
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
      const view = scroller.getBoundingClientRect()
      const hiddenAbove = view.top - next.top
      const endedInView = next.top + height <= view.bottom
      height = next.height
      if (delta === 0 || hiddenAbove <= 0) return
      /* With what follows the header in view, that stays still. With only the header in view,
         growth at its bottom is left alone, and a fold stops at the header's top. */
      const shift = endedInView ? delta : delta > 0 ? 0 : Math.max(delta, -hiddenAbove)
      if (shift === 0) return
      const fromBottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
      if (shift < 0 && fromBottom <= FOLLOWING_THRESHOLD_PX) return
      const target = scroller.scrollTop + shift + remainder
      scroller.scrollTop = target
      const dropped = target - scroller.scrollTop
      remainder = Math.abs(dropped) < 1 ? dropped : 0
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [ref, enabled])
}
