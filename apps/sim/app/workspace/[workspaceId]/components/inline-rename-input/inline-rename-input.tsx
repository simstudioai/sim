'use client'

import { useEffect, useLayoutEffect, useRef } from 'react'
import { cn, isImeKeyEvent } from '@sim/emcn'
import { useRenameFocusReturn } from '@/app/workspace/[workspaceId]/components/inline-rename-input/use-rename-focus-return'

/** The bare rename text field, shared by resource renames and the sidebar's own rows. */
export const INLINE_RENAME_INPUT_CLASS =
  'w-full min-w-0 border-0 bg-transparent p-0 text-sm outline-hidden placeholder:text-[var(--text-muted)] focus:ring-0 focus:outline-hidden focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline-hidden'

interface InlineRenameInputProps {
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  onCancel: () => void
  /**
   * The rename is being saved (`useInlineRename`'s `isSaving`): the field turns read-only and busy
   * but keeps focus, as the sidebar's does, so a refused save leaves the person in the field.
   */
  saving?: boolean
  /** Layout and type size only, to match the row the field replaces. */
  className?: string
}

/**
 * Inline rename field used by every resource rename surface (tables, files,
 * knowledge), triggered from a context menu. Matches the sidebar's rename field
 * (`SidebarRenameRow`): same focus-reset className and attribute set
 * (`maxLength`, autocomplete/correct/capitalize off, spellCheck off), focus +
 * select on mount, commit on blur, Enter to submit, Escape to cancel, read-only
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
 * sat in once the field is gone, rather than dropping to the page (`useRenameFocusReturn`, shared
 * with the sidebar's field).
 */
export function InlineRenameInput({
  value,
  onChange,
  onSubmit,
  onCancel,
  saving = false,
  className,
}: InlineRenameInputProps) {
  const inputRef = useRef<HTMLInputElement>(null)
  const unmountingRef = useRef(false)
  const rememberReturnRow = useRenameFocusReturn('data-row-id')

  useLayoutEffect(() => {
    unmountingRef.current = false
    return () => {
      unmountingRef.current = true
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
        rememberReturnRow(e)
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
      readOnly={saving}
      aria-busy={saving}
      autoComplete='off'
      autoCorrect='off'
      autoCapitalize='off'
      spellCheck='false'
    />
  )
}
