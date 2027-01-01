import type { ComponentPropsWithRef, ReactNode } from 'react'
import { chipVariants } from '@sim/emcn'

interface SidebarRenameRowProps extends Omit<
  ComponentPropsWithRef<'input'>,
  'children' | 'className' | 'type'
> {
  leadingAdornment?: ReactNode
  trailingAdornment?: ReactNode
}

/**
 * A text field drawn as the existing sidebar row instead of a form field: inline renaming, and the
 * chat search box.
 */
export function SidebarRenameRow({
  leadingAdornment,
  trailingAdornment,
  onKeyDown,
  onClick,
  ...props
}: SidebarRenameRowProps) {
  return (
    <div className={chipVariants({ active: true, fullWidth: true })}>
      {leadingAdornment}
      <input
        type='text'
        className='w-full min-w-0 border-0 bg-transparent p-0 text-sm text-[var(--text-body)] outline-hidden placeholder:text-[var(--text-muted)] focus:ring-0 focus:outline-hidden focus-visible:ring-0 focus-visible:ring-offset-0 focus-visible:outline-hidden'
        maxLength={100}
        autoComplete='off'
        autoCorrect='off'
        autoCapitalize='off'
        spellCheck={false}
        {...props}
        onKeyDown={(event) => {
          event.stopPropagation()
          onKeyDown?.(event)
        }}
        onClick={(event) => {
          event.stopPropagation()
          onClick?.(event)
        }}
      />
      {trailingAdornment}
    </div>
  )
}
