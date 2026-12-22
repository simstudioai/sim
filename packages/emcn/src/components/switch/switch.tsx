'use client'

import * as React from 'react'
import * as SwitchPrimitives from '@radix-ui/react-switch'
import { cn } from '../../lib/cn'
import { focusRingOutsetClass } from '../chip/chrome'

/**
 * Switch component styled to match Sim's design system.
 * The accent fill for the checked state, a 3:1 neutral track for unchecked.
 */
const Switch = React.memo(
  React.forwardRef<
    React.ElementRef<typeof SwitchPrimitives.Root>,
    React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
  >(({ className, disabled, ...props }, ref) => (
    <SwitchPrimitives.Root
      disabled={disabled}
      className={cn(
        'peer relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-[var(--switch-unchecked)] transition-colors before:absolute before:inset-[-12px] before:content-[""] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50 data-[state=checked]:bg-[var(--switch-checked)]',
        focusRingOutsetClass,
        className
      )}
      {...props}
      ref={ref}
    >
      <SwitchPrimitives.Thumb className='pointer-events-none block size-4 rounded-full bg-[var(--surface-2)] shadow-subtle ring-0 transition-transform data-[state=checked]:translate-x-[18px] data-[state=unchecked]:translate-x-0.5' />
    </SwitchPrimitives.Root>
  ))
)

Switch.displayName = 'Switch'

export { Switch }
