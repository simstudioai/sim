import type React from 'react'
import { Tooltip } from '@sim/emcn'

interface LockedMenuRowProps {
  reason?: string
  children: React.ReactElement
}

/**
 * A menu row a table lock disables. A disabled `DropdownMenuItem` sets
 * `pointer-events: none`, so it can never receive the hover its own tooltip
 * would need — the trigger wraps it instead. Renders the row untouched when
 * nothing blocks it.
 */
export function LockedMenuRow({ reason, children }: LockedMenuRowProps) {
  if (!reason) return children
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <div>{children}</div>
      </Tooltip.Trigger>
      <Tooltip.Content>{reason}</Tooltip.Content>
    </Tooltip.Root>
  )
}
