import { forwardRef } from 'react'
import { cn } from '../../lib/cn'
import { Button, type ButtonProps } from '../button/button'
import { chipFilledFillTokens, chipRadiusClass } from '../chip/chrome'

/**
 * A selection action bar's icon action: the 28px icon control on the filled chip surface, with the
 * platform's neutral hover tint layered over the fill.
 */
const bulkActionButtonClass = `${chipRadiusClass} ${chipFilledFillTokens} max-md:pointer-coarse:size-11 hover-hover:tint-hover`

export interface BulkActionButtonProps extends Omit<ButtonProps, 'variant' | 'size'> {
  /** Accessible name for the icon action; tooltip content is supplied separately. */
  'aria-label': string
}

/**
 * Icon action for a selection's bulk-action bar. Owns its geometry and visual states;
 * callers provide icon content, labels, disabled state and command behavior.
 * Forwards the native button ref and props for tooltip/menu `asChild` composition.
 * Native form behavior is inherited from Button; pass `type` when it must be explicit.
 *
 * @example <BulkActionButton aria-label='Delete' onClick={onDelete}><Trash className='size-4' /></BulkActionButton>
 */
export const BulkActionButton = forwardRef<HTMLButtonElement, BulkActionButtonProps>(
  ({ className, destructiveHover, ...props }, ref) => (
    <Button
      {...props}
      ref={ref}
      variant='ghost'
      size='icon'
      destructiveHover={destructiveHover}
      className={cn(
        bulkActionButtonClass,
        !destructiveHover && 'hover-hover:text-[var(--text-primary)]',
        className
      )}
    />
  )
)

BulkActionButton.displayName = 'BulkActionButton'
