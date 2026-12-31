'use client'

import * as React from 'react'
import * as ProgressPrimitive from '@radix-ui/react-progress'
import { cn } from '@sim/emcn'

const SIZE_CLASSES = { sm: 'h-1', md: 'h-1.5' } as const

const TONE_CLASSES = {
  default: 'bg-[var(--brand-blue)]',
  error: 'bg-[var(--text-error)]',
} as const

interface ProgressProps extends Omit<
  React.ComponentPropsWithoutRef<typeof ProgressPrimitive.Root>,
  'asChild'
> {
  /** Bar height: `sm` (4px) beside a figure or in a row, `md` (6px) on its own line. */
  size?: keyof typeof SIZE_CLASSES
  /** `error` fills with the error ink, for a meter past its limit. */
  tone?: keyof typeof TONE_CLASSES
  indicatorClassName?: string
}

/**
 * The one progress bar or meter: a rounded track whose fill slides to `value` of `max`. Renders
 * spans, so it can sit inside a row or a button as well as in a block.
 */
const Progress = React.forwardRef<React.ElementRef<typeof ProgressPrimitive.Root>, ProgressProps>(
  (
    { className, value, max = 100, size = 'md', tone = 'default', indicatorClassName, ...props },
    ref
  ) => {
    /** Radix rejects a non-positive max or a value past it, so both are settled here. */
    const validMax = max > 0 ? max : 100
    const clamped = value == null ? value : Math.min(Math.max(value, 0), validMax)
    const percent = clamped == null ? 0 : (clamped / validMax) * 100
    return (
      <ProgressPrimitive.Root ref={ref} asChild value={clamped} max={validMax} {...props}>
        <span
          className={cn(
            'relative block w-full overflow-hidden rounded-full bg-[var(--surface-tint)]',
            SIZE_CLASSES[size],
            className
          )}
        >
          <ProgressPrimitive.Indicator asChild>
            <span
              className={cn(
                'block size-full rounded-full transition-transform duration-500 ease-out',
                TONE_CLASSES[tone],
                indicatorClassName
              )}
              style={{ transform: `translateX(-${100 - percent}%)` }}
            />
          </ProgressPrimitive.Indicator>
        </span>
      </ProgressPrimitive.Root>
    )
  }
)
Progress.displayName = ProgressPrimitive.Root.displayName

export { Progress }
