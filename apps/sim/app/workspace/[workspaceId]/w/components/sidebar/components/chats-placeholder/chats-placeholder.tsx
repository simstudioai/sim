'use client'

import { chipVariants, cn, DropdownMenuItem } from '@sim/emcn'

interface ChatsPlaceholderProps {
  /** The first read failed, so the list is unknown rather than empty. */
  failed: boolean
  onRetry: () => void
  /** Renders as an item of the collapsed sidebar's menu instead of a sidebar row. */
  inMenu?: boolean
}

const FAILED_LABEL = 'Could not load chats. Retry'

/** What the Chats section shows with no chats to list: none yet, or a failed read to retry. */
export function ChatsPlaceholder({ failed, onRetry, inMenu = false }: ChatsPlaceholderProps) {
  if (inMenu) {
    return failed ? (
      <DropdownMenuItem
        onSelect={(event) => {
          event.preventDefault()
          onRetry()
        }}
      >
        {FAILED_LABEL}
      </DropdownMenuItem>
    ) : (
      <DropdownMenuItem disabled>No chats yet</DropdownMenuItem>
    )
  }
  return failed ? (
    <button
      type='button'
      onClick={onRetry}
      className={cn(chipVariants({ fullWidth: true }), 'text-small text-[var(--text-muted)]')}
    >
      {FAILED_LABEL}
    </button>
  ) : (
    <div className='flex h-[30px] items-center px-2 text-small text-[var(--text-muted)]'>
      No chats yet
    </div>
  )
}
