'use client'

import type React from 'react'
import { type ReactNode, useEffect } from 'react'
import { cn, dropdownMenuRowClass, DropdownMenuTrigger } from '@sim/emcn'

interface CaretMenuAnchorProps {
  anchor: { left: number; top: number } | null
}

/** The zero-size trigger the composer's caret menus (`@` resources, `/` skills) open from. */
export function CaretMenuAnchor({ anchor }: CaretMenuAnchorProps) {
  return (
    <DropdownMenuTrigger asChild>
      <div
        className='pointer-events-none fixed size-0'
        style={{ left: anchor?.left ?? 0, top: anchor?.top ?? 0 }}
      />
    </DropdownMenuTrigger>
  )
}

/** A caret menu's `onCloseAutoFocus`: focus goes back to the composer at the pending caret. */
export function restoreComposerCaret(
  textareaRef: React.RefObject<HTMLTextAreaElement | null>,
  pendingCursorRef: React.MutableRefObject<number | null>
) {
  return (event: Event) => {
    event.preventDefault()
    const textarea = textareaRef.current
    if (!textarea) return
    textarea.focus()
    if (pendingCursorRef.current === null) return
    textarea.setSelectionRange(pendingCursorRef.current, pendingCursorRef.current)
    pendingCursorRef.current = null
  }
}

/** Scrolls the cursor row into view as the composer's keyboard moves it. */
export function useCursorRowInView(
  contentRef: React.RefObject<HTMLElement | null>,
  activeIndex: number,
  items: readonly unknown[] | undefined
) {
  useEffect(() => {
    if (!items?.length) return
    contentRef.current
      ?.querySelector<HTMLElement>(`[data-filtered-idx="${activeIndex}"]`)
      ?.scrollIntoView({ block: 'nearest' })
  }, [contentRef, activeIndex, items])
}

interface CursorRowProps {
  index: number
  active: boolean
  onHighlight: (index: number) => void
  onSelect: () => void
  children: ReactNode
}

/**
 * A plain button, not a `DropdownMenuItem`: mounting one must not touch Radix's menu
 * collection, or its focus scope takes focus from the composer. The cursor is a hover surface.
 */
export function CursorRow({ index, active, onHighlight, onSelect, children }: CursorRowProps) {
  return (
    <button
      type='button'
      role='menuitem'
      data-filtered-idx={index}
      onMouseEnter={() => onHighlight(index)}
      onClick={onSelect}
      className={cn(
        dropdownMenuRowClass,
        'w-full text-left',
        active && 'bg-[var(--surface-hover)]'
      )}
    >
      {children}
    </button>
  )
}
