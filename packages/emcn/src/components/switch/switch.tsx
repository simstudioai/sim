'use client'

import * as React from 'react'
import * as SwitchPrimitives from '@radix-ui/react-switch'
import { cn } from '../../lib/cn'
import { focusRingOutsetClass } from '../chip/chrome'

/**
 * Switch component styled to match Sim's design system: a 36×20 track, the
 * accent when checked and the quiet divider tint when not, under a 16px thumb.
 */
const Switch = React.memo(
  React.forwardRef<
    React.ElementRef<typeof SwitchPrimitives.Root>,
    React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root>
  >(({ className, disabled, ...props }, ref) => (
    <SwitchPrimitives.Root
      disabled={disabled}
      className={cn(
        'peer relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-[var(--switch-unchecked)] transition-colors before:absolute before:inset-[-12px] before:content-[""] data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 data-[state=checked]:bg-[var(--switch-checked)]',
        focusRingOutsetClass,
        className
      )}
      {...props}
      ref={ref}
    >
      <SwitchPrimitives.Thumb className='pointer-events-none block size-4 rounded-full border-[0.5px] border-[var(--switch-thumb-edge)] bg-[var(--switch-thumb)] shadow-subtle ring-0 transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-[var(--switch-thumb-checked)] data-[state=unchecked]:translate-x-0.5' />
    </SwitchPrimitives.Root>
  ))
)

Switch.displayName = 'Switch'

export { Switch }
