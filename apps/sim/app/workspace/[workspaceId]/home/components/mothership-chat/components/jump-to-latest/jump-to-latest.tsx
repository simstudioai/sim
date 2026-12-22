'use client'

import { type MouseEvent, type RefObject, useEffect, useRef, useState } from 'react'
import { cn, Tooltip } from '@sim/emcn'
import { ArrowDown } from '@sim/emcn/icons'
import { QUIET_TEXT_CLASS } from '@/components/ui/activity-status'

const LABEL = 'Jump to latest'
/** Inputs that mean the user is scrolling the transcript themselves, which ends any landing. */
const USER_SCROLL_EVENTS = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

interface JumpToLatestProps {
  /** The chat shown. A different chat lands at its latest message before the button can show. */
  chatId: string | undefined
  scrollElementRef: RefObject<HTMLElement | null>
  /** The transcript's sizer, whose growth moves the bottom away without a scroll. */
  contentRef: RefObject<HTMLElement | null>
  /** False while the transcript has no rows or its first landing at the bottom is held back. */
  enabled: boolean
  /** Whether the latest content is in view, read once per frame. */
  isAtLatest: () => boolean
  /**
   * Scrolls to the latest message and resumes following. `fromKeyboard` asks the caller to
   * move focus on, since the focused button unmounts.
   */
  onJump: (fromKeyboard: boolean) => void
}

/**
 * Floating control that returns a scrolled-away transcript to its latest message. Renders on a
 * zero-height anchor between the transcript and the composer, outside the transcript's edge
 * mask, so the fade never dims it and it never covers the composer.
 *
 * Owns its own visibility state so a scroll re-renders only this control. Each chat switch
 * remounts it, so the switch's landing at the latest message never shows it on the way down.
 */
export function JumpToLatest({ chatId, ...controlProps }: JumpToLatestProps) {
  const [landingChatId, setLandingChatId] = useState(chatId)
  const [landing, setLanding] = useState(0)
  if (landingChatId !== chatId) {
    setLandingChatId(chatId)
    // A pending chat adopting its id is the same conversation, which does not land again.
    if (landingChatId !== undefined) setLanding(landing + 1)
  }
  return <JumpToLatestControl key={landing} {...controlProps} />
}

function JumpToLatestControl({
  scrollElementRef,
  contentRef,
  enabled,
  isAtLatest,
  onJump,
}: Omit<JumpToLatestProps, 'chatId'>) {
  /**
   * Whether this chat has finished landing: its latest message has been in view, or the user has
   * scrolled it themselves, so a landing that stops short still offers the jump.
   */
  const landedRef = useRef(false)
  const [away, setAway] = useState(false)

  useEffect(() => {
    const scrollElement = scrollElementRef.current
    if (!enabled || !scrollElement) return

    let frame = 0
    /**
     * One read per frame, after the frame's scroll writes and gesture listeners: a wheel or key
     * that stops following reaches its own listener in an order this one does not control.
     */
    const schedule = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        const atLatest = isAtLatest()
        if (atLatest) landedRef.current = true
        setAway(landedRef.current && !atLatest)
      })
    }

    const endLanding = () => {
      landedRef.current = true
      schedule()
    }

    schedule()
    scrollElement.addEventListener('scroll', schedule, { passive: true })
    for (const type of USER_SCROLL_EVENTS) {
      scrollElement.addEventListener(type, endLanding, { passive: true })
    }
    const observer = new ResizeObserver(schedule)
    observer.observe(scrollElement)
    if (contentRef.current) observer.observe(contentRef.current)

    return () => {
      cancelAnimationFrame(frame)
      scrollElement.removeEventListener('scroll', schedule)
      for (const type of USER_SCROLL_EVENTS) scrollElement.removeEventListener(type, endLanding)
      observer.disconnect()
      setAway(false)
    }
  }, [enabled, scrollElementRef, contentRef, isAtLatest])

  if (!enabled || !away) return null

  /**
   * Hides in the jump's own render: rows revealed by a long jump can hold the main thread for
   * frames, and the per-frame check would only catch up after them.
   */
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    const fromKeyboard = event.currentTarget.matches(':focus-visible')
    setAway(false)
    onJump(fromKeyboard)
  }

  return (
    <div className='relative h-0 shrink-0'>
      <div className='absolute bottom-6 left-1/2 -translate-x-1/2 animate-in duration-150 ease-out fade-in-0 motion-reduce:animate-none'>
        <Tooltip.Root>
          <Tooltip.Trigger asChild>
            <button
              type='button'
              aria-label={LABEL}
              onClick={handleClick}
              className={cn(
                'relative flex size-[30px] items-center justify-center rounded-[6px] bg-[var(--bg)] ring-1 ring-[var(--border)]/50 transition-colors focus-visible:ring-[var(--text-primary)] focus-visible:outline-hidden max-md:pointer-coarse:after:absolute max-md:pointer-coarse:after:-inset-[7px] max-md:pointer-coarse:after:content-[""] hover-hover:bg-[var(--surface-hover)] hover-hover:text-[var(--text-primary)]',
                QUIET_TEXT_CLASS
              )}
            >
              <ArrowDown className='size-[14px] shrink-0' />
            </button>
          </Tooltip.Trigger>
          <Tooltip.Content side='top'>{LABEL}</Tooltip.Content>
        </Tooltip.Root>
      </div>
    </div>
  )
}
