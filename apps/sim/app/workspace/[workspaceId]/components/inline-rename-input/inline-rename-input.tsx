'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'
import { cn, isImeKeyEvent } from '@sim/emcn'

/** The bare rename text field, shared by resource renames and the sidebar's own rows. */
export const INLINE_RENAME_INPUT_CLASS =
  'w-full min-w-0 border-0 bg-transparent p-0 text-sm outline-hidden placeholder:text-[var(--text-muted)] focus:ring-0 focus:outline-hidden focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline-hidden'

interface InlineRenameInputProps {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
  /**
   * Disables the field while the rename is in flight, mirroring the sidebar's
   * `disabled={isRenaming}`. Threaded from `useInlineRename`'s `isSaving`.
   */
  disabled?: boolean
  /** Layout and type size only, to match the row the field replaces. */
  className?: string
}

/**
 * Inline rename field used by every resource rename surface (tables, files,
 * knowledge), triggered from a context menu. Matches the sidebar's rename field
 * (`SidebarRenameRow`): same focus-reset className and attribute set
 * (`maxLength`, autocomplete/correct/capitalize off, spellCheck off), focus +
 * select on mount, commit on blur, Enter to submit, Escape to cancel, disabled
 * while saving. The only intentional delta is the table-cell `size={...}`
 * auto-width, which the sidebar (full-width row) does not need.
 *
 * The triggering `PositionedMenu` returns focus to its opener only when focus was
 * lost, so the Radix focus-scope teardown never steals it back from this
 * freshly-focused input. `onSubmit` (from `useInlineRename`) is idempotent via its `doneRef`
 * guard, so a blur racing an Enter/Escape commit is a harmless no-op.
 *
 * A parent that remounts the editing cell replaces this field mid-rename, and
 * Chromium fires `blur` on a focused element as it leaves the DOM. That blur is
 * not the person leaving the field, so it never commits: the replacement field
 * focuses itself and the rename goes on.
 *
 * Enter and Escape end the rename from the keyboard, so focus goes back to the list row the field
 * sat in once the field is gone, rather than dropping to the page.
 */
export function InlineRenameInput({
  value,
  onChange,
  onSubmit,
  onCancel,
  disabled = false,
  className,
}: InlineRenameInputProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const unmountingRef = useRef(false)
  /** The `data-row-id` of the list row to refocus after a rename ended from the keyboard. */
  const returnFocusRowIdRef = useRef<string | null>(null)

  useLayoutEffect(() => {
    unmountingRef.current = false
    return () => {
      unmountingRef.current = true
      const rowId = returnFocusRowIdRef.current
      if (rowId === null) return
      requestAnimationFrame(() => {
        const active = document.activeElement
        if (active && active !== document.body) return
        document
          .querySelector<HTMLElement>(`[data-resource-row][data-row-id="${CSS.escape(rowId)}"]`)
          ?.focus()
      })
    }
  }, [])

  useEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.focus()
    el.select()
  }, [])

  return (
    <input
      ref={inputRef}
      type='text'
      value={value}
      size={Math.max(value.length + 2, 5)}
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => {
        if (!unmountingRef.current) onSubmit()
      }}
      onKeyDown={(e) => {
        if (isImeKeyEvent(e)) return
        if (e.key === 'Enter' || e.key === 'Escape') {
          returnFocusRowIdRef.current =
            e.currentTarget.closest('[data-resource-row]')?.getAttribute('data-row-id') ?? null
        }
        if (e.key === 'Enter') {
          e.preventDefault()
          onSubmit()
        } else if (e.key === 'Escape') {
          e.preventDefault()
          onCancel()
        }
      }}
      onClick={(e) => e.stopPropagation()}
      className={cn(INLINE_RENAME_INPUT_CLASS, 'text-[var(--text-primary)]', className)}
      maxLength={100}
      disabled={disabled}
      autoComplete='off'
      autoCorrect='off'
      autoCapitalize='off'
      spellCheck='false'
    />
  )
}
