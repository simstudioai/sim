'use client'

import type { ComponentProps } from 'react'
import { useState } from 'react'
import { ChipInput, cn } from '@sim/emcn'

const BULLET = '\u2022'

/**
 * A field the viewer can't change: no border and muted text, so a reader's row reads as locked
 * rather than editable. `field` goes on the chip, `text` on its input.
 */
export const LOCKED_SECRET_FIELD = {
  field: 'border-transparent',
  text: 'text-[var(--text-muted)]',
} as const

/** Fixed-length masks avoid disclosing the secret's length. */
const VIEWER_MASK_LENGTH = 10

type SecretValueFieldProps = Omit<
  ComponentProps<'input'>,
  'type' | 'value' | 'onChange' | 'readOnly' | 'style'
> & {
  /** The chip owns field styling; callers use className for layout. */
  style?: never
  value: string
  onChange?: (value: string) => void
  /**
   * Whether the caller may edit the value. Editors can always reveal it.
   */
  canEdit?: boolean
  /** Whether a read-only caller may reveal the value on focus. */
  canReveal?: boolean
  /** Render the real value without masking, e.g. an overridden/conflicted field. */
  unmasked?: boolean
  /** Force read-only even when {@link canEdit} is true (e.g. a conflicted field). */
  readOnly?: boolean
}

/**
 * The single source of truth for displaying an environment-variable value:
 * masks revealable values while unfocused, reveals them on focus, and grants
 * editing independently. Callers without reveal access receive a fixed-length
 * mask. Shared by the secrets list and secret detail page.
 *
 * Rendered as a {@link ChipInput}; the chip chrome carries the canonical 30px
 * chip-field height, and the caller's `className` only positions it (e.g.
 * `col-span-2`). Values arrive already decrypted for authorized callers; this
 * component only governs on-screen visibility.
 */
export function SecretValueField({
  value,
  onChange,
  canEdit = true,
  canReveal = false,
  unmasked = false,
  readOnly = false,
  onFocus,
  onBlur,
  style: _style,
  className,
  ...props
}: SecretValueFieldProps) {
  const [focused, setFocused] = useState(false)
  const editable = canEdit && !readOnly
  const revealable = canEdit || canReveal
  const maskActive = revealable && !unmasked && !focused
  const visuallyMaskEditableValue = editable && maskActive
  const displayValue =
    !revealable || (!editable && maskActive && value.length > 0)
      ? BULLET.repeat(VIEWER_MASK_LENGTH)
      : value

  return (
    <ChipInput
      {...props}
      className={cn(className, !canEdit && LOCKED_SECRET_FIELD.field)}
      type='text'
      value={displayValue}
      readOnly
      inputClassName={cn(
        visuallyMaskEditableValue && '[-webkit-text-security:disc]',
        !canEdit && LOCKED_SECRET_FIELD.text
      )}
      onChange={(event) => {
        if (editable) onChange?.(event.target.value)
      }}
      onFocus={(event) => {
        if (editable) event.currentTarget.removeAttribute('readOnly')
        event.currentTarget.scrollLeft = 0
        setFocused(true)
        onFocus?.(event)
      }}
      onBlur={(event) => {
        setFocused(false)
        onBlur?.(event)
      }}
      autoComplete='off'
      autoCorrect='off'
      autoCapitalize='off'
      spellCheck='false'
    />
  )
}
