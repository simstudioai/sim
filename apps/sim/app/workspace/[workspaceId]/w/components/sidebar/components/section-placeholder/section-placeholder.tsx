'use client'

import { chipVariants, cn, DropdownMenuItem } from '@sim/emcn'

interface SectionPlaceholderProps {
  /** What the section lists, in lowercase plural. */
  noun: string
  /** The first read failed, so the list is unknown rather than empty. */
  failed: boolean
  onRetry: () => void
  /** Renders as a menu item instead of a sidebar row. */
  inMenu?: boolean
}

/** What a sidebar section shows with nothing to list: none yet, or a failed read to retry. */
export function SectionPlaceholder({
  noun,
  failed,
  onRetry,
  inMenu = false,
}: SectionPlaceholderProps) {
  const label = failed ? `Could not load ${noun}. Retry` : `No ${noun} yet`
  if (inMenu) {
    return (
      <DropdownMenuItem
        disabled={!failed}
        onSelect={(event) => {
          event.preventDefault()
          onRetry()
        }}
      >
        {label}
      </DropdownMenuItem>
    )
  }
  return failed ? (
    <button
      type='button'
      onClick={onRetry}
      className={cn(chipVariants({ fullWidth: true }), 'text-small text-[var(--text-muted)]')}
    >
      {label}
    </button>
  ) : (
    <div className='flex h-[30px] items-center px-2 text-small text-[var(--text-muted)]'>
      {label}
    </div>
  )
}
