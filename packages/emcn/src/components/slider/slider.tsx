'use client'

import * as React from 'react'
import * as SliderPrimitive from '@radix-ui/react-slider'
import { cn } from '../../lib/cn'
import { focusRingOutsetClass } from '../chip/chrome'

interface SliderProps extends React.ComponentPropsWithoutRef<typeof SliderPrimitive.Root> {}

/**
 * EMCN Slider component built on Radix UI Slider primitive.
 * Styled to match the Switch component with thin track design.
 *
 * @example
 * ```tsx
 * <Slider value={[50]} onValueChange={setValue} min={0} max={100} step={10} />
 * ```
 */
const Slider = React.forwardRef<React.ElementRef<typeof SliderPrimitive.Root>, SliderProps>(
  (
    {
      className,
      disabled,
      'aria-label': label,
      'aria-labelledby': labelledBy,
      'aria-valuetext': valueText,
      ...props
    },
    ref
  ) => (
    <SliderPrimitive.Root
      ref={ref}
      disabled={disabled}
      className={cn(
        'relative flex w-full touch-none items-center select-none',
        'data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40',
        className
      )}
      {...props}
    >
      <SliderPrimitive.Track className='relative h-[6px] w-full grow overflow-hidden rounded-full bg-[var(--border)] transition-colors forced-colors:border forced-colors:border-[ButtonText]'>
        <SliderPrimitive.Range className='absolute h-full bg-[var(--text-primary)] forced-colors:bg-[Highlight]' />
      </SliderPrimitive.Track>
      <SliderPrimitive.Thumb
        aria-label={label}
        aria-labelledby={labelledBy}
        aria-valuetext={valueText}
        className={cn(
          'relative block size-3.5 cursor-pointer rounded-full bg-[var(--text-primary)] shadow-subtle transition-colors before:absolute before:inset-[-15px] before:content-[""] forced-colors:bg-[ButtonText]',
          focusRingOutsetClass
        )}
      />
    </SliderPrimitive.Root>
  )
)

Slider.displayName = SliderPrimitive.Root.displayName

export { Slider }
