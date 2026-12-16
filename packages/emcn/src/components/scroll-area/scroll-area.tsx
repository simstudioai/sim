'use client'

import type { ReactNode } from 'react'
import styles from '#emcn/components/scroll-area/scroll-area.module.css'
import { useScrollEdges } from '#emcn/components/scroll-area/use-scroll-edges'

interface ScrollAreaProps {
  label: string
  axis?: 'vertical' | 'horizontal'
  hideScrollbar?: boolean
  startAtEnd?: boolean
  children: ReactNode
}

/**
 * A scrolling region. An edge fades (`--fade-size`) only while content is hidden past it, so a list
 * at rest shows only its bottom fade and gains the top one once scrolled (docs/platform-brief.md
 * L139, L165). Horizontal regions scroll without arrows (L317).
 */
export function ScrollArea({
  label,
  axis = 'vertical',
  hideScrollbar = false,
  startAtEnd = false,
  children,
}: ScrollAreaProps) {
  const scrollRef = useScrollEdges(axis, { startAtEnd, tabStop: true })
  return (
    <div
      ref={scrollRef}
      className={styles.viewport}
      data-axis={axis}
      data-hide-scrollbar={hideScrollbar || undefined}
      role='region'
      aria-label={label}
    >
      <div className={styles.content}>{children}</div>
    </div>
  )
}
