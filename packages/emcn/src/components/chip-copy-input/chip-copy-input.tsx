'use client'

/**
 * The canonical "view only" chip field: a read-only {@link ChipInput} at full
 * opacity with a trailing copy-to-clipboard button. View-only is a display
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
import { useCopyToClipboard } from '../../hooks/use-copy-to-clipboard'
import { Check, Duplicate } from '../../icons'
import { cn } from '../../lib/cn'
import { Button } from '../button/button'
import { ChipInput, type ChipInputProps } from '../chip-input/chip-input'
import { overflowTextFadeClass } from '../overflow-text/overflow-text'
import { Tooltip, useIsOverflowing } from '../tooltip/tooltip'

export interface ChipCopyInputProps extends Omit<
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
  ({ value, copyLabel = 'Copy', inputClassName, ...props }, ref) => {
    const { copied, copy } = useCopyToClipboard()
    const { ref: measureRef, isOverflowing } = useIsOverflowing<HTMLInputElement>(value)
    const inputRef = React.useCallback(
      (node: HTMLInputElement | null) => {
        measureRef(node)
        if (typeof ref === 'function') ref(node)
        else if (ref) ref.current = node
      },
      [measureRef, ref]
    )

    return (
      <ChipInput
        ref={inputRef}
        readOnly
        value={value}
        inputClassName={cn(
          'cursor-default',
          isOverflowing && overflowTextFadeClass,
          inputClassName
        )}
        endAdornment={
          <Tooltip.Root>
            <Tooltip.Trigger asChild>
              <Button
                type='button'
                variant='quiet'
                size='icon-sm'
                onClick={() => copy(value)}
                aria-label={copyLabel}
              >
                {copied ? <Check className='size-4' /> : <Duplicate className='size-4' />}
              </Button>
            </Tooltip.Trigger>
            <Tooltip.Content>{copied ? 'Copied!' : copyLabel}</Tooltip.Content>
          </Tooltip.Root>
        }
        {...props}
      />
    )
  }
)

ChipCopyInput.displayName = 'ChipCopyInput'
