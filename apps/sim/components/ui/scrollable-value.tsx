'use client'

import { type ReactNode, useRef } from 'react'
import {
  cn,
  overflowFadeSizeClass,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'

interface ScrollableValueProps {
  label: string
  className?: string
  children: ReactNode
}

/** A value shown in full: a long one scrolls, and fades at an edge that hides more of it. */
export function ScrollableValue({ label, className, children }: ScrollableValueProps) {
  const scroll = useRef<HTMLDivElement>(null)
  const edges = useScrollEdges(scroll)
  return (
    <div
      ref={scroll}
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must take keyboard focus so it can be scrolled without a mouse
      tabIndex={edges.top || edges.bottom ? 0 : undefined}
      role='region'
      aria-label={label}
      className={cn(
        'max-h-32 overflow-auto whitespace-pre-wrap text-[var(--text-primary)]',
        scrollFadeClass,
        overflowFadeSizeClass,
        className
      )}
      {...scrollFadeAttributes(edges)}
    >
      <span className='block'>{children}</span>
    </div>
  )
}
