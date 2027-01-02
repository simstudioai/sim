'use client'

import type React from 'react'
import { type ReactNode, useEffect, useId } from 'react'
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

interface CaretListbox {
  /** The id of the element holding the options (`role='listbox'`). */
  listboxId: string
  /** The id of the option at `index`, for its `CursorRow`. */
  optionId: (index: number) => string
  /** The cursor row's id, held within the options, or `null` while there are none. */
  activeId: string | null
}

/**
 * Links a caret menu to the field that keeps focus while it is open: the composer's textarea points
 * `aria-controls` at the option list and `aria-activedescendant` at the cursor row, so a screen
 * reader follows the arrow keys. The textarea stays a multi-line textbox, so it takes no combobox
 * role, `aria-haspopup` or `aria-expanded`. Written on the DOM node because the textarea belongs to
 * `PromptEditor`; both caret menus share it, so only the menu that set them clears them.
 */
export function useCaretListbox(
  fieldRef: React.RefObject<HTMLElement | null>,
  open: boolean,
  activeIndex: number,
  optionCount: number
): CaretListbox {
  const listboxId = useId()
  const optionId = (index: number) => `${listboxId}-${index}`
  const activeId = optionCount > 0 ? optionId(Math.min(activeIndex, optionCount - 1)) : null
  useEffect(() => {
    const field = fieldRef.current
    if (!field || !open) return
    field.setAttribute('aria-controls', listboxId)
    if (activeId) field.setAttribute('aria-activedescendant', activeId)
    else field.removeAttribute('aria-activedescendant')
    return () => {
      if (field.getAttribute('aria-controls') !== listboxId) return
      field.removeAttribute('aria-controls')
      field.removeAttribute('aria-activedescendant')
    }
  }, [fieldRef, open, listboxId, activeId])
  return { listboxId, optionId, activeId }
}

interface CursorRowProps {
  /** From {@link useCaretListbox}'s `optionId`. */
  id: string
  index: number
  active: boolean
  onHighlight: (index: number) => void
  onSelect: () => void
  children: ReactNode
}

/**
 * One option of a caret menu's list. A plain button, not a `DropdownMenuItem`: mounting one must
 * not touch Radix's menu collection, or its focus scope takes focus from the composer. The cursor
 * is a hover surface, and `aria-selected` for assistive tech.
 */
export function CursorRow({ id, index, active, onHighlight, onSelect, children }: CursorRowProps) {
  return (
    <button
      type='button'
      role='option'
      id={id}
      aria-selected={active}
      tabIndex={-1}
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
