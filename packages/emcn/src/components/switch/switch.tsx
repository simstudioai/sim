'use client'

import * as React from 'react'
import * as SwitchPrimitives from '@radix-ui/react-switch'
import { cn } from '../../lib/cn'
import { blockDisabledControl } from '../button/button'
import { focusRingOutsetClass } from '../chip/chrome'
import { useNotifyModalEdit } from '../modal/edits'
import { useControlTooltip } from '../tooltip/tooltip'

interface SwitchProps extends React.ComponentPropsWithoutRef<typeof SwitchPrimitives.Root> {
  /** Why a disabled switch is unavailable: it stays focusable and shows this as its tooltip. */
  disabledReason?: string
}

/**
 * Switch component styled to match Sim's design system: a 36×20 track, the
 * accent when checked and the quiet divider tint when not, under a 16px thumb.
 *
 * Forced colours (Windows high contrast) would repaint both fills alike and leave
 * an empty ring, so there the track is outlined in `ButtonText`, fills with
 * `Highlight` when on, and the thumb is solid; disabled drops to `GrayText`.
 * `disabledReason`, as on `Button`, keeps a disabled switch focusable and shows the reason.
 */
const Switch = React.memo(
  React.forwardRef<React.ElementRef<typeof SwitchPrimitives.Root>, SwitchProps>(
    ({ className, disabled, disabledReason, onCheckedChange, children, ...props }, ref) => {
      const notifyModalEdit = useNotifyModalEdit()
      const blocked = Boolean(disabled && disabledReason)
      const own = blocked ? blockDisabledControl({ ...props, disabled }) : { ...props, disabled }
      const { triggerProps, tooltip } = useControlTooltip(
        blocked ? disabledReason : undefined,
        blocked,
        own
      )
      return (
        <SwitchPrimitives.Root
          onCheckedChange={(checked) => {
            onCheckedChange?.(checked)
            notifyModalEdit()
          }}
          className={cn(
            'peer group relative inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full bg-[var(--switch-unchecked)] transition-colors before:absolute before:-inset-3 before:content-[""] aria-disabled:cursor-not-allowed aria-disabled:opacity-40 data-[disabled]:cursor-not-allowed data-[disabled]:opacity-40 data-[state=checked]:bg-[var(--switch-checked)]',
            focusRingOutsetClass,
            'forced-colors:border forced-colors:border-[ButtonText] forced-colors:bg-[Canvas] forced-colors:aria-disabled:border-[GrayText] forced-colors:data-[disabled]:border-[GrayText] forced-colors:data-[state=checked]:border-[Highlight] forced-colors:data-[state=checked]:bg-[Highlight] forced-colors:data-[disabled]:data-[state=checked]:border-[GrayText] forced-colors:data-[disabled]:data-[state=checked]:bg-[GrayText]',
            className
          )}
          {...own}
          {...triggerProps}
          ref={ref}
        >
          {children}
          <SwitchPrimitives.Thumb className='pointer-events-none block size-4 rounded-full border-[0.5px] border-[var(--switch-thumb-edge)] bg-[var(--switch-thumb)] shadow-subtle ring-0 transition-transform data-[state=checked]:translate-x-[18px] data-[state=checked]:bg-[var(--switch-thumb-checked)] data-[state=unchecked]:translate-x-0.5 forced-colors:border-0 forced-colors:bg-[ButtonText] forced-colors:group-aria-disabled:bg-[GrayText] forced-colors:data-[disabled]:bg-[GrayText] forced-colors:data-[state=checked]:translate-x-4 forced-colors:data-[state=checked]:bg-[HighlightText] forced-colors:data-[disabled]:data-[state=checked]:bg-[Canvas]' />
          {tooltip}
        </SwitchPrimitives.Root>
      )
    }
  )
)

Switch.displayName = 'Switch'

export { Switch }
