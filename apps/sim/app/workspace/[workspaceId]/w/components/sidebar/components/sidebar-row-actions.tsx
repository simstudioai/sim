import { type ButtonHTMLAttributes, forwardRef } from 'react'

interface SidebarRowActionProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  'className' | 'type'
> {
  'aria-label': string
}

/** The compact action within a sidebar row; callers retain icons and menu event handling. */
export const SidebarRowAction = forwardRef<HTMLButtonElement, SidebarRowActionProps>(
  (props, ref) => (
    <button
      {...props}
      ref={ref}
      type='button'
      className='flex size-6 items-center justify-center rounded-sm transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--brand-blue)] max-md:pointer-coarse:size-11 hover-hover:bg-[var(--surface-active)]'
    />
  )
)

SidebarRowAction.displayName = 'SidebarRowAction'
