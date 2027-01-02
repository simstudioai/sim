'use client'

/**
 * The canonical "view only" chip field: a read-only {@link ChipInput} at full
 * opacity with a trailing {@link CopyButton}. View-only is a display
 * mode, not a disabled state — the value stays fully legible and selectable;
 * only the copy adornment marks it as non-editable. Reach for this (or
 * `ChipModalField type='copy'`, which renders it) instead of a `disabled`
 * input whenever a field shows a value the user cannot change — identifiers,
 * derived values, record details.
 *
 * @example
 * ```tsx
 * import { ChipCopyInput } from '../../index'
 *
 * <ChipCopyInput value={credential.id} copyLabel='Copy credential ID' />
 * ```
 */
import * as React from 'react'
import { cn } from '../../lib/cn'
import { assignRef } from '../../lib/ref'
import { ChipInput, type ChipInputProps } from '../chip-input/chip-input'
import { CopyButton } from '../copy-button/copy-button'
import { overflowTextFadeClass } from '../overflow-text/overflow-text'
import { useIsOverflowing } from '../tooltip/tooltip'

interface ChipCopyInputProps extends Omit<
  ChipInputProps,
  'value' | 'onChange' | 'readOnly' | 'endAdornment' | 'type'
> {
  /** The value displayed and copied. */
  value: string
  /**
   * Accessible label and tooltip for the copy button.
   * @default 'Copy'
   */
  copyLabel?: string
}

/**
 * Forwards its ref to the inner `<input>`, exactly like {@link ChipInput}. A value too long for
 * the field fades at its trailing edge instead of cutting off.
 */
export const ChipCopyInput = React.forwardRef<HTMLInputElement, ChipCopyInputProps>(
  ({ value, copyLabel = 'Copy', className, inputClassName, ...props }, ref) => {
    const { ref: measureRef, isOverflowing } = useIsOverflowing<HTMLInputElement>(value)
    const inputRef = React.useCallback(
      (node: HTMLInputElement | null) => {
        measureRef(node)
        assignRef(ref, node)
      },
      [measureRef, ref]
    )

    return (
      <ChipInput
        ref={inputRef}
        readOnly
        value={value}
        // A read-only input draws no caret, so keyboard focus rings the whole field instead.
        className={cn(
          'has-[input:focus-visible]:outline-2 has-[input:focus-visible]:-outline-offset-2 has-[input:focus-visible]:outline-[var(--focus-ring)]',
          className
        )}
        inputClassName={cn(
          'cursor-default',
          isOverflowing && overflowTextFadeClass,
          inputClassName
        )}
        endAdornment={<CopyButton value={value} label={copyLabel} />}
        {...props}
      />
    )
  }
)

ChipCopyInput.displayName = 'ChipCopyInput'
