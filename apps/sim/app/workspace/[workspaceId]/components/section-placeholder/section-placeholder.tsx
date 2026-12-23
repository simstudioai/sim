'use client'

import { Chip, DropdownMenuItem, DropdownMenuStatus, EmptyLine } from '@sim/emcn'
import { RefreshCw } from '@sim/emcn/icons'

interface SectionFailureProps {
  /** Why the section is empty, as `Couldn't …` with no period. */
  reason: string
  onRetry: () => void
  /** A retry is in flight. */
  retrying?: boolean
}

/** A sidebar section's failed read: the reason, then a Try again chip. */
export function SectionFailure({ reason, onRetry, retrying = false }: SectionFailureProps) {
  return (
    <div className='flex h-7.5 items-center justify-between gap-2 pl-2 text-sm text-[var(--text-muted)]'>
      <span role='alert' className='min-w-0 truncate'>
        {reason}
      </span>
      <Chip leftIcon={RefreshCw} disabled={retrying} onClick={onRetry}>
        Try again
      </Chip>
    </div>
  )
}

interface SectionPlaceholderProps {
  /** What the section lists, in lowercase plural. */
  noun: string
  /** The first read failed, so the list is unknown rather than empty. */
  failed: boolean
  onRetry: () => void
  /** Renders inside the collapsed rail's flyout menu instead of the expanded section. */
  inMenu?: boolean
}

/**
 * What a sidebar section shows with nothing to list: `No … yet`, or a failed read with Try again.
 * The expanded section and the collapsed flyout say the same thing in their own row style.
 */
export function SectionPlaceholder({
  noun,
  failed,
  onRetry,
  inMenu = false,
}: SectionPlaceholderProps) {
  const reason = `Couldn't load ${noun}`
  const empty = `No ${noun} yet`
  if (inMenu) {
    return failed ? (
      <DropdownMenuStatus error={reason} onRetry={onRetry} />
    ) : (
      <DropdownMenuItem disabled>{empty}</DropdownMenuItem>
    )
  }
  return failed ? (
    <SectionFailure reason={reason} onRetry={onRetry} />
  ) : (
    <EmptyLine inset='row'>{empty}</EmptyLine>
  )
}
