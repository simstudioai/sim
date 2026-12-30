'use client'

import { DropdownMenuItem, DropdownMenuStatus, EmptyLine } from '@sim/emcn'
import { ResourceLoadError } from '@/components/resource-states'

interface SectionPlaceholderProps {
  /** What the section lists, in lowercase plural. */
  noun: string
  /** The first read failed, so the list is unknown rather than empty. */
  failed: boolean
  onRetry: () => void
  /** The retry is in flight. */
  isRetrying: boolean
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
  isRetrying,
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
    <ResourceLoadError inline message={reason} onRetry={onRetry} isRetrying={isRetrying} />
  ) : (
    <EmptyLine inset='row'>{empty}</EmptyLine>
  )
}
