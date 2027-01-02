import type { ComponentProps } from 'react'
import { cn, focusRingOutsetClass } from '@sim/emcn'

const BADGE_BUTTON_CLASS = cn('flex shrink-0 rounded-md', focusRingOutsetClass)

/**
 * A status badge that is also its own action: the button carries the focus ring, the badge inside
 * it the look. Clicks and key presses stop here, so the canvas never selects or drags the block.
 */
export function BadgeButton({
  onClick,
  onKeyDown,
  ...props
}: Omit<ComponentProps<'button'>, 'type' | 'className'>) {
  return (
    <button
      {...props}
      type='button'
      className={BADGE_BUTTON_CLASS}
      onClick={(e) => {
        e.stopPropagation()
        onClick?.(e)
      }}
      onKeyDown={(e) => {
        e.stopPropagation()
        onKeyDown?.(e)
      }}
    />
  )
}
