'use client'

import {
  type FocusEvent,
  type FormEvent,
  type KeyboardEvent,
  type ReactNode,
  type SyntheticEvent,
  useRef,
  useState,
} from 'react'
import { EnvVarDropdown } from '@/app/(product)/_components/env-var-dropdown/env-var-dropdown'
import styles from '@/app/(product)/_components/secret-picker/secret-picker.module.css'
import { checkEnvVarTrigger } from '@/app/(product)/_lib/data/credentials'

type TextElement = HTMLInputElement | HTMLTextAreaElement

interface OpenList {
  /** The partial name typed after `{{`, which filters the secrets. */
  searchTerm: string
  /** The caret the list hangs from and writes the chosen reference at. */
  cursor: number
  /** Opened by focusing the empty field rather than by a typed `{{`. */
  openedOnFocus: boolean
}

/**
 * The list once the field's text or caret moves: the secrets matching a `{{` before the caret. A
 * list the empty field opened on focus also waits through the first `{` of one; any other edit, or
 * a caret moved off the reference, closes it.
 */
function followCaret(text: string, cursor: number, current: OpenList | null): OpenList | null {
  const trigger = checkEnvVarTrigger(text, cursor)
  if (trigger.show) return { searchTerm: trigger.searchTerm, cursor, openedOnFocus: false }
  const typed = text.slice(0, cursor)
  if (current?.openedOnFocus && (typed === '' || typed === '{')) {
    return { searchTerm: '', cursor, openedOnFocus: true }
  }
  return null
}

/** The text field an event came from, or `null` for the field's buttons (reveal, copy). */
function textField(target: EventTarget): TextElement | null {
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement ? target : null
}

interface SecretPickerProps {
  /** The field's text, which a chosen secret is written into. */
  value: string
  /** Receives the field's whole new text with the chosen `{{SECRET}}` in place. */
  onPick: (value: string) => void
  /**
   * Rewrites the text a pick writes, as a header name does to take the bare secret name; the caret
   * then lands after the rewritten reference, not where the unrewritten one would have ended.
   */
  rewrite?: (text: string) => string
  /** The workspace whose secrets are offered beside the viewer's; without one, the viewer's own. */
  workspaceId?: string
  /**
   * The value is usually a whole secret (a header value, an API key), so focusing the empty field
   * offers the secrets at once; the first typed character that does not begin a `{{` closes them.
   */
  openOnFocus: boolean
  /** The one text field the secrets are offered in: an EMCN field, an input or a text area. */
  children: ReactNode
}

/**
 * Offers secrets in the text field it wraps: typing `{{` opens the list at the caret, and with
 * `openOnFocus` so does focusing the field while it is empty. The field keeps focus, so arrows,
 * Enter and Escape work the list; Escape closes it until the next focus or `{{`, and choosing a
 * secret writes its reference in place. The field is read through its bubbling events, so any
 * EMCN field composes as it stands.
 */
export function SecretPicker({
  value,
  onPick,
  workspaceId,
  openOnFocus,
  rewrite,
  children,
}: SecretPickerProps) {
  const field = useRef<TextElement | null>(null)
  const [list, setList] = useState<OpenList | null>(null)

  const handleFocus = (event: FocusEvent) => {
    const target = textField(event.target)
    if (!target) return
    field.current = target
    if (openOnFocus && target.value === '') {
      setList({ searchTerm: '', cursor: 0, openedOnFocus: true })
    }
  }

  const handleChange = (event: FormEvent) => {
    const target = textField(event.target)
    if (!target) return
    field.current = target
    const text = target.value
    const cursor = target.selectionStart ?? text.length
    setList((current) => followCaret(text, cursor, current))
  }

  // A caret moved without an edit follows an open list but never opens one.
  const handleSelect = (event: SyntheticEvent) => {
    const target = textField(event.target)
    if (!target) return
    const text = target.value
    const cursor = target.selectionStart ?? text.length
    setList((current) => current && followCaret(text, cursor, current))
  }

  // The list owns Escape and Enter while it is open, so neither reaches a dialog around the field.
  const handleKeyDown = (event: KeyboardEvent) => {
    if (!list || !textField(event.target)) return
    if (event.key !== 'Escape' && event.key !== 'Enter') return
    event.preventDefault()
    event.stopPropagation()
    if (event.key === 'Escape') setList(null)
  }

  const handleBlur = (event: FocusEvent) => {
    if (textField(event.target)) setList(null)
  }

  return (
    <div
      className={styles.host}
      onFocus={handleFocus}
      onChange={handleChange}
      onSelect={handleSelect}
      onKeyDown={handleKeyDown}
      onBlur={handleBlur}
    >
      {children}
      {list && (
        <EnvVarDropdown
          visible
          searchTerm={list.searchTerm}
          inputValue={value}
          cursorPosition={list.cursor}
          workspaceId={workspaceId}
          inputRef={field}
          openedOnFocus={list.openedOnFocus}
          onClose={() => setList(null)}
          onSelect={(next, cursor) => {
            setList(null)
            const caret = rewrite ? rewrite(next.slice(0, cursor)).length : cursor
            onPick(rewrite ? rewrite(next) : next)
            requestAnimationFrame(() => {
              field.current?.focus()
              field.current?.setSelectionRange(caret, caret)
            })
          }}
        />
      )}
    </div>
  )
}
