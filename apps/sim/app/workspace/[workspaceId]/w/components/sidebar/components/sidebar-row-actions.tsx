import { type ComponentPropsWithoutRef, forwardRef } from 'react'
import { Button } from '@sim/emcn'

interface SidebarRowActionProps extends Omit<
  ComponentPropsWithoutRef<typeof Button>,
  'className' | 'type' | 'variant' | 'size' | 'iconPadding' | 'edge'
> {
  'aria-label': string
}

/**
 * The compact action that ends a sidebar row or section header: a 24px round quiet
 * button, a 44px target on a touch phone. Both end on the same content edge, so one
 * primitive keeps their glyphs in one column. Callers retain icons and menu event
 * handling.
 */
export const SidebarRowAction = forwardRef<HTMLButtonElement, SidebarRowActionProps>(
  (props, ref) => (
    <Button
      {...props}
      ref={ref}
      type='button'
      variant='quiet'
      size='icon-sm'
      className='max-md:pointer-coarse:size-11'
    />
  )
)

SidebarRowAction.displayName = 'SidebarRowAction'
