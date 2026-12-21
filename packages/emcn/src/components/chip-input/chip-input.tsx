'use client'

/**
 * The canonical single-line text input of the chip family — a 30px `rounded-lg`
 * filled surface that matches the {@link ChipModal} text fields and the
 * {@link Chip} pill exactly. Use it for search boxes (settings, integrations),
 * secret/credential value fields, and any standalone labeled input that would
 * otherwise hand-roll the chip chrome with custom classNames.
 *
 * The chrome lives on the wrapper so a leading `icon` and a trailing
 * `endAdornment` (reveal / copy buttons) sit flush next to a transparent inner
 * `<input>`. Matching negative margin and text indent give leading glyphs paint
 * clearance without moving their visual alignment. The leading icon uses the
 * same 1.5 gap as `Chip`. It shares the chip-field chrome with
 * {@link ChipTextarea}, shows no focus ring — keep the surface calm and rely on
 * the caret for focus. Pass `error` to swap the border to the error token.
 *
 * @example
 * ```tsx
 * import { ChipInput, Search } from '../../index'
 *
 * // Search box
 * <ChipInput icon={Search} placeholder='Search...' value={q} onChange={(e) => setQ(e.target.value)} />
 *
 * // Field with a trailing action and an error state
 * <ChipInput value={value} onChange={onChange} error={hasError} endAdornment={<CopyButton />} />
 * ```
 */
import * as React from 'react'
import { cn } from '../../lib/cn'
import { chipFieldSurfaceClass, chipFieldTextClass, chipGeometryClass } from '../chip/chrome'

type ChipInputIcon = React.ComponentType<{ className?: string }>

export interface ChipInputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  /** Leading icon component (e.g. `Search` from `@sim/emcn/icons`). Rendered at 14px in `--text-icon`, with the chip's 1.5 gap. */
  icon?: ChipInputIcon
  /** Custom leading content, such as a color swatch. Takes precedence over `icon`. */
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
  /** Marks the field invalid; swaps the border to the error token. */
  error?: boolean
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
      disabled,
      type = 'text',
      ...props
    },
    ref
  ) => {
    const input = (
      <input
        ref={ref}
        type={type}
        disabled={disabled}
        className={cn(
          '-ml-1 size-full min-w-0 bg-transparent indent-1 disabled:cursor-not-allowed',
          chipFieldTextClass,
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
          chipGeometryClass,
          chipFieldSurfaceClass,
          error && 'border-[var(--text-error)]',
          disabled && 'opacity-50',
          className
        )}
      >
        {startAdornment ??
          (Icon ? <Icon className='size-[14px] shrink-0 text-[var(--text-icon)]' /> : null)}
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
                  chipFieldTextClass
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
