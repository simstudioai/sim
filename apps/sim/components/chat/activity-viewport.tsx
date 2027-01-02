'use client'

import { type ReactNode, useEffect, useLayoutEffect, useRef } from 'react'
import {
  cn,
  focusRingClass,
  overflowFadeSizeClass,
  prefersReducedMotion,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'

interface ActivityViewportProps {
  children: ReactNode
  isStreaming: boolean
  /** Keeps nested interactions or independently scrolling detail lists from being clipped. */
  unbounded?: boolean
}

const BOTTOM_STICK_THRESHOLD_PX = 8

export function ActivityViewport({
  children,
  isStreaming,
  unbounded = false,
}: ActivityViewportProps) {
  const ref = useRef<HTMLDivElement>(null)
  const rafRef = useRef<number | null>(null)
  const stickToBottomRef = useRef(true)
  const prevScrollTopRef = useRef(0)
  const edges = useScrollEdges(ref, { enabled: !unbounded })

  useEffect(() => {
    if (unbounded) {
      stickToBottomRef.current = true
      return
    }
    const el = ref.current
    if (!el) return
    /**
     * Any upward scroll the follow didn't make (wheel, touch, keyboard, scrollbar) detaches it;
     * reaching the bottom while scrolling down resumes it. The follow only ever moves down.
     */
    const handleScroll = () => {
      const distance = el.scrollHeight - el.scrollTop - el.clientHeight
      if (el.scrollTop < prevScrollTopRef.current) {
        stickToBottomRef.current = false
      } else if (distance < BOTTOM_STICK_THRESHOLD_PX) {
        stickToBottomRef.current = true
      }
      prevScrollTopRef.current = el.scrollTop
    }
    el.addEventListener('scroll', handleScroll, { passive: true })
    return () => el.removeEventListener('scroll', handleScroll)
  }, [unbounded])

  useLayoutEffect(() => {
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current)
      rafRef.current = null
    }
    if (unbounded || !isStreaming) return
    const tick = () => {
      const node = ref.current
      if (!node || !stickToBottomRef.current) {
        rafRef.current = null
        return
      }
      const target = node.scrollHeight - node.clientHeight
      const gap = target - node.scrollTop
      if (gap < 1) {
        rafRef.current = null
        return
      }
      node.scrollTop = prefersReducedMotion() ? target : node.scrollTop + Math.max(1, gap * 0.18)
      rafRef.current = window.requestAnimationFrame(tick)
    }
    rafRef.current = window.requestAnimationFrame(tick)
    return () => {
      if (rafRef.current !== null) {
        window.cancelAnimationFrame(rafRef.current)
        rafRef.current = null
      }
    }
  })

  /** While it hides rows, the list is a named, focusable region so a keyboard can scroll it. */
  const isOverflowing = !unbounded && (edges.top || edges.bottom)
  return (
    <div
      ref={ref}
      role={isOverflowing ? 'region' : undefined}
      aria-label={isOverflowing ? 'Activity' : undefined}
      tabIndex={isOverflowing ? 0 : undefined}
      className={cn(
        isOverflowing && focusRingClass,
        'pr-2',
        !unbounded && 'max-h-27.5 scrollbar-none overflow-y-auto',
        scrollFadeClass,
        overflowFadeSizeClass
      )}
      {...scrollFadeAttributes(edges)}
    >
      {children}
    </div>
  )
}
