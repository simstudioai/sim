import { useCallback, useEffect, useRef } from 'react'
import {
  createSmoothBottomChase,
  type SmoothBottomChaseHandle,
} from '@/lib/core/utils/smooth-bottom-chase'

/**
 * Tolerance for keeping stickiness during programmatic auto-scroll, and how close to the
 * bottom still counts as showing the latest content.
 */
const STICK_THRESHOLD = 30
/** User must scroll back to within this distance to re-engage auto-scroll. */
const REATTACH_THRESHOLD = 5
/**
 * An upward keyboard scroll ({@link SCROLL_UP_KEYS}) only emits `scroll` events, so
 * its detach is honored when it lands within this window of the `keydown`. Wheel and
 * touch detach directly via their own handlers, and scrollbar drags are tracked
 * through {@link pointerDownRef}, so neither feeds this window.
 *
 * The guard exists because virtualizers (react-virtual) programmatically move
 * `scrollTop` to keep content stable when a measured row's size changes —
 * including the transient height *shrinks* a streaming markdown renderer emits as
 * it re-parses each token. Without it, that upward programmatic scroll is misread
 * as the user scrolling away and auto-scroll detaches mid-stream.
 */
const USER_GESTURE_WINDOW = 250
/**
 * Keys that scroll the viewport upward. Only these authorize a keyboard detach,
 * mirroring the wheel handler's upward-only ({@link WheelEvent.deltaY} < 0) rule,
 * so an unrelated keypress can't open the detach window. `Shift`+`Space` (handled
 * in the listener) is the other upward shortcut; plain `Space` pages down.
 */
const SCROLL_UP_KEYS = new Set(['ArrowUp', 'PageUp', 'Home'])
/**
 * How long the chase idle-follows after stream teardown. Covers content that
 * mounts with the observers already gone — a stop's stopped-row and actions
 * append only after the abort round-trips.
 */
const POST_STOP_SETTLE_WINDOW = 800
/** How often a settle window that is still gliding at its end checks again for the park. */
const SETTLE_PARK_RECHECK = 100
/**
 * Manages sticky auto-scroll for a streaming chat container.
 *
 * Stays pinned to the bottom while content streams in. Detaches immediately
 * on any upward user gesture (wheel, touch, scrollbar drag, keyboard). Once
 * detached, the user must scroll back down to within {@link REATTACH_THRESHOLD}
 * of the bottom to re-engage. Each streaming start re-seeds stickiness from the
 * current scroll position, so a user who scrolled up beforehand stays put.
 *
 * Yields scroll ownership while paused, including between streams.
 * Returns `ref`, the callback ref for the scroll container, with `release` and `follow`
 * to hand following off and back, and `isAtLatest` to read whether the latest content
 * is in view.
 */
export function useAutoScroll(isStreaming: boolean, paused = false) {
  const containerRef = useRef<HTMLDivElement>(null)
  const stickyRef = useRef(true)
  const userDetachedRef = useRef(false)
  const prevScrollTopRef = useRef(0)
  const prevScrollHeightRef = useRef(0)
  const touchStartYRef = useRef(0)
  /**
   * Whether the user is actively dragging the scrollbar — a pointer press on the
   * container itself rather than its content. Reset on teardown so a pointer held
   * as one stream ends can't leak into the next session and authorize a detach.
   */
  const pointerDownRef = useRef(false)
  /**
   * Timestamp of the last keyboard scroll, the only detach gesture that emits no
   * wheel/touch/pointer signal. Gates {@link USER_GESTURE_WINDOW}; reset on teardown
   * so a keypress near a stream's end can't carry into the next session.
   */
  const lastUserGestureAtRef = useRef(Number.NEGATIVE_INFINITY)
  /** The streaming session's chase, kept until its settle window ends and it parks; null between. */
  const chaseRef = useRef<SmoothBottomChaseHandle | null>(null)

  const callbackRef = useCallback((el: HTMLDivElement | null) => {
    containerRef.current = el
  }, [])

  /**
   * Cancels the previous teardown's settle window (chase, temp listeners,
   * removal timer). Invoked when a new stream starts — a stop-then-resend must
   * not leave the old settle chase writing beside the new stream's chase — and
   * on unmount.
   */
  const settleCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    if (paused) {
      stickyRef.current = false
      userDetachedRef.current = true
      settleCleanupRef.current?.()
      settleCleanupRef.current = null
      return
    }
    if (!isStreaming) return
    const el = containerRef.current
    if (!el) return
    settleCleanupRef.current?.()
    settleCleanupRef.current = null

    /**
     * Eased bottom-chase shared by the mutation observer and the seed below —
     * the same glide the subagent viewport uses, instead of snapping to
     * `scrollHeight` on every content mutation. Chase writes only ever move
     * `scrollTop` down, so the detach logic in `onScroll` (which requires an
     * upward move) never mistakes the glide for a user scroll; the helper's
     * own upward-move interrupt and the per-frame sticky check are extra
     * layers of the same guarantee.
     */
    const chase = createSmoothBottomChase(
      {
        getTop: () => el.scrollTop,
        getBottomTop: () => el.scrollHeight - el.clientHeight,
        setTop: (top) => {
          el.scrollTop = top
        },
      },
      () => stickyRef.current
    )
    chaseRef.current = chase

    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
    const isNearBottom = distanceFromBottom <= STICK_THRESHOLD
    stickyRef.current = isNearBottom
    userDetachedRef.current = !isNearBottom
    prevScrollTopRef.current = el.scrollTop
    prevScrollHeightRef.current = el.scrollHeight
    if (isNearBottom) chase.kick()

    const detach = () => {
      stickyRef.current = false
      userDetachedRef.current = true
    }

    const onWheel = (e: WheelEvent) => {
      if (e.deltaY < 0) detach()
    }

    const onTouchStart = (e: TouchEvent) => {
      touchStartYRef.current = e.touches[0].clientY
    }

    const onTouchMove = (e: TouchEvent) => {
      if (e.touches[0].clientY > touchStartYRef.current) detach()
    }

    /**
     * A scrollbar press targets the scroll container itself; a press on message
     * content targets a descendant. Only the former is a scroll gesture, so a
     * text-selection drag on content can't authorize a detach.
     */
    const onPointerDown = (e: PointerEvent) => {
      if (e.target === el) pointerDownRef.current = true
    }
    const onPointerUp = () => {
      pointerDownRef.current = false
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (SCROLL_UP_KEYS.has(e.key) || (e.key === ' ' && e.shiftKey)) {
        lastUserGestureAtRef.current = performance.now()
      }
    }

    /**
     * Re-engages when the user returns near the bottom, and detaches on an upward
     * scroll — but only a genuine user scroll qualifies: an active scrollbar drag
     * (pointer held) or a recent keyboard scroll. A programmatic upward scroll, e.g.
     * a virtualizer re-pinning content on a row-size shrink, has neither and must not
     * be mistaken for the user scrolling away.
     *
     * Re-attach also requires a downward move once detached — a small upward
     * flick still lands within {@link REATTACH_THRESHOLD}, and would otherwise
     * re-stick on its own scroll event.
     */
    const onScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = el
      const distanceFromBottom = scrollHeight - scrollTop - clientHeight
      const threshold = userDetachedRef.current ? REATTACH_THRESHOLD : STICK_THRESHOLD
      const userDriven =
        pointerDownRef.current ||
        performance.now() - lastUserGestureAtRef.current < USER_GESTURE_WINDOW
      const movedDown = scrollTop > prevScrollTopRef.current

      if (distanceFromBottom <= threshold && (!userDetachedRef.current || movedDown)) {
        stickyRef.current = true
        userDetachedRef.current = false
      } else if (
        userDriven &&
        scrollTop < prevScrollTopRef.current &&
        scrollHeight <= prevScrollHeightRef.current
      ) {
        detach()
      }

      prevScrollTopRef.current = scrollTop
      prevScrollHeightRef.current = scrollHeight
    }

    /**
     * The single growth signal: the transcript sizer's height. Every source of
     * scrollHeight growth flows through it — virtualizer re-measures per
     * streamed token, CSS height animations (each frame re-measures the row),
     * the sizer min-height floor — so one ResizeObserver replaces a subtree
     * MutationObserver plus an `animationstart` deadline machine, and there is
     * exactly one reason the chase ever runs.
     */
    const sizer = el.firstElementChild
    const onSizerResize = () => {
      prevScrollHeightRef.current = el.scrollHeight
      if (!stickyRef.current) return
      chase.kick()
    }

    el.addEventListener('wheel', onWheel, { passive: true })
    el.addEventListener('touchstart', onTouchStart, { passive: true })
    el.addEventListener('touchmove', onTouchMove, { passive: true })
    el.addEventListener('scroll', onScroll, { passive: true })
    el.addEventListener('pointerdown', onPointerDown, { passive: true })
    el.addEventListener('keydown', onKeyDown, { passive: true })
    window.addEventListener('pointerup', onPointerUp, { passive: true })
    window.addEventListener('pointercancel', onPointerUp, { passive: true })

    const observer = new ResizeObserver(onSizerResize)
    if (sizer) observer.observe(sizer)

    return () => {
      el.removeEventListener('wheel', onWheel)
      el.removeEventListener('touchstart', onTouchStart)
      el.removeEventListener('touchmove', onTouchMove)
      el.removeEventListener('scroll', onScroll)
      el.removeEventListener('pointerdown', onPointerDown)
      el.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      observer.disconnect()
      chase.cancel()
      pointerDownRef.current = false
      lastUserGestureAtRef.current = Number.NEGATIVE_INFINITY
      // Growth can land after teardown with no observer alive: options mounted
      // late in the reveal, and a stop's stopped-row/actions appending once the
      // abort completes. Idle-follow briefly so that content isn't stranded
      // behind the input; a user who scrolled away stays put via the sticky
      // check.
      chase.kickUntil(POST_STOP_SETTLE_WINDOW)
      // The main gesture listeners are gone, so give the settle window its own
      // kill switch: the chase's clamp-aware interrupt catches wheel-scale
      // moves, but a slow trackpad glide during a concurrent shrink could slip
      // under it for up to the window's duration.
      const cancelOnGesture = (event: Event) => {
        if (event.type === 'wheel' && (event as WheelEvent).deltaY >= 0) return
        chase.cancel()
      }
      el.addEventListener('wheel', cancelOnGesture, { passive: true })
      el.addEventListener('touchmove', cancelOnGesture, { passive: true })
      const removeGestureGuard = () => {
        el.removeEventListener('wheel', cancelOnGesture)
        el.removeEventListener('touchmove', cancelOnGesture)
      }
      const endSettle = () => {
        removeGestureGuard()
        if (chaseRef.current === chase) chaseRef.current = null
      }
      // A glide can outlast the window when frames were starved, such as a tab coming
      // back to a reply that finished in the background; the guard stays until it parks.
      const endSettleOnceParked = () => {
        if (chase.isActive()) {
          guardTimeout = setTimeout(endSettleOnceParked, SETTLE_PARK_RECHECK)
          return
        }
        endSettle()
        settleCleanupRef.current = null
      }
      let guardTimeout = setTimeout(endSettleOnceParked, POST_STOP_SETTLE_WINDOW + 100)
      settleCleanupRef.current = () => {
        chase.cancel()
        clearTimeout(guardTimeout)
        endSettle()
      }
    }
  }, [isStreaming, paused])

  // Declared after the streaming effect: unmount runs cleanups in declaration order, so this
  // also cancels the settle that effect's teardown schedules on its way out.
  useEffect(() => () => settleCleanupRef.current?.(), [])

  /**
   * Stops following for a scroll the user asked for that no gesture announces, such as
   * jumping to a quoted message. Following resumes once they scroll back to the bottom.
   */
  const release = useCallback(() => {
    stickyRef.current = false
    userDetachedRef.current = true
  }, [])

  /**
   * Resumes following after the user asked for the latest content, such as from a jump
   * button whose own scroll may land before the last streamed growth does. Paused
   * ownership still wins: a stream starting after the pause re-seeds from the position.
   */
  const follow = useCallback(() => {
    stickyRef.current = true
    userDetachedRef.current = false
    chaseRef.current?.kick()
  }, [])

  /**
   * Whether the latest content is in view: the container sits within
   * {@link STICK_THRESHOLD} of its bottom, or following is gliding it there behind
   * streamed growth. Read it after the frame's scroll writes, not inside a scroll
   * listener, since the gestures that stop following reach their own listeners in an
   * order the caller does not control.
   */
  const isAtLatest = useCallback(() => {
    const el = containerRef.current
    if (!el) return true
    if (stickyRef.current && chaseRef.current?.isActive()) return true
    return el.scrollHeight - el.scrollTop - el.clientHeight <= STICK_THRESHOLD
  }, [])

  return { ref: callbackRef, release, follow, isAtLatest }
}
