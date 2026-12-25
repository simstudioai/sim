import { type ButtonHTMLAttributes, forwardRef } from 'react'
import { Button } from '@sim/emcn'

interface SidebarRowActionProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'className' | 'type'
> {
  'aria-label': string
}

/**
 * The compact action within a sidebar row: a 24px round quiet button. Callers retain
 * icons and menu event handling.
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
