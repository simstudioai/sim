'use client'

/**
 * The canonical single-line text input of the chip family — a 30px `rounded-lg`
 * filled surface that matches the {@link ChipModal} text fields and the
 * {@link Chip} pill exactly. Use it for secret/credential value fields and any
 * standalone labeled input that would otherwise hand-roll the chip chrome with
 * custom classNames. A search box is `SearchField`, built on this.
 *
 * The chrome lives on the wrapper so a leading `icon` or `startAdornment` and a
 * trailing `endAdornment` (reveal / copy buttons) sit flush next to a transparent inner
 * `<input>`. Matching negative margin and text indent give leading glyphs paint
 * clearance without moving their visual alignment. The leading icon uses the
 * same 1.5 gap as `Chip`. It shares the chip-field chrome with
 * {@link ChipTextarea}, shows no focus ring — keep the surface calm and rely on
 * the caret for focus. Pass `error` to swap the border to the error token.
 *
 * @example
 * ```tsx
 * // Field with a trailing action and an error state
 * <ChipInput value={value} onChange={onChange} error={hasError} endAdornment={<CopyButton />} />
 * ```
 */
import * as React from 'react'
import { cn } from '../../lib/cn'
import {
  chipFieldSurfaceClass,
  chipFieldTextClass,
  chipFilledFillTokens,
  chipGeometryClass,
} from '../chip/chrome'

type ChipInputIcon = React.ComponentType<{ className?: string }>

export interface ChipInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  /** Leading icon component (e.g. `Search` from `@sim/emcn/icons`). Rendered at 16px in `--text-icon`, with the chip's 1.5 gap. */
  icon?: ChipInputIcon
  /**
   * Leading text that is not an icon, such as a fixed URL prefix, which the value continues with no
   * gap. Takes precedence over `icon`.
   */
  startAdornment?: React.ReactNode
  /** Trailing content rendered after the input (e.g. reveal / copy buttons). */
  endAdornment?: React.ReactNode
  /**
   * Styled text painted in place of the value, such as an address with its host
   * emphasized. The input keeps the real value for selection and assistive tech.
   * Pass `null` while the field is being edited: switching between `undefined`
   * and a value would remount the input and drop its focus.
   */
  displayValue?: React.ReactNode
  /** Marks the field invalid (`aria-invalid`); swaps the border to the error token. */
  error?: boolean
  /**
   * `pill` is the browser's address field: a 32px round, borderless well in the
   * quiet tint with 13px control type. Every other field keeps the default.
   */
  shape?: 'field' | 'pill'
  /** Class applied to the outer container (the chrome), not the inner input. */
  className?: string
  /** Class applied to the inner `<input>` (e.g. `font-mono`). */
  inputClassName?: string
}

/**
 * Forwards its ref to the inner `<input>` so callers can focus or measure the
 * field directly, exactly like a native input.
 */
export const ChipInput = React.forwardRef<HTMLInputElement, ChipInputProps>(
  (
    {
      className,
      inputClassName,
      icon: Icon,
      startAdornment,
      endAdornment,
      displayValue,
      error,
      shape = 'field',
      disabled,
      type = 'text',
      ...props
    },
    ref
  ) => {
    const textClass = cn(chipFieldTextClass, shape === 'pill' && 'text-control')
    const input = (
      <input
        ref={ref}
        type={type}
        disabled={disabled}
        aria-invalid={error || undefined}
        className={cn(
          'size-full min-w-0 bg-transparent indent-1 disabled:cursor-not-allowed',
          // A text prefix reads as one string with the value, so the value closes the chip's gap.
          startAdornment ? '-ml-2.5' : '-ml-1',
          textClass,
          displayValue && 'text-transparent',
          inputClassName
        )}
        {...props}
      />
    )
    return (
      <div
        className={cn(
          'flex w-full max-md:pointer-coarse:min-h-11',
          shape === 'pill'
            ? cn(
                'h-8 items-center gap-2 rounded-full border border-transparent px-3 transition-colors',
                chipFilledFillTokens
              )
            : cn(chipGeometryClass, chipFieldSurfaceClass),
          error && 'border-[var(--text-error)]',
          disabled && 'opacity-40',
          className
        )}
      >
        {startAdornment ??
          (Icon ? <Icon className='size-4 shrink-0 text-[var(--text-icon)]' /> : null)}
        {displayValue === undefined ? (
          input
        ) : (
          <span className='relative flex size-full min-w-0 items-center'>
            {input}
            {displayValue && (
              <span
                aria-hidden='true'
                className={cn(
                  'pointer-events-none absolute inset-x-0 top-1/2 -translate-y-1/2 truncate',
                  textClass
                )}
              >
                {displayValue}
              </span>
            )}
          </span>
        )}
        {endAdornment}
      </div>
    )
  }
)

ChipInput.displayName = 'ChipInput'
