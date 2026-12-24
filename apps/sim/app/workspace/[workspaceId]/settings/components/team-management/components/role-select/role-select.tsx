'use client'

import { Badge, ChipDropdown } from '@sim/emcn'
import { RoleLockTooltip } from '@/components/permissions'

interface RoleSelectProps {
  value: string
  options: ReadonlyArray<{ value: string; label: string }>
  /** Whether the viewer can change this role inline; otherwise it reads as a `Badge`. */
  editable: boolean
  /** Why the role is locked, shown on hover; a locked role is never editable. */
  lockReason?: string | null
  /** A change is in flight. */
  pending?: boolean
  onChange: (value: string) => void
  'aria-label': string
}

/**
 * A role in a people list: a dropdown where the viewer can change it inline, a `Badge` everywhere
 * else. Both sit in one start-aligned, fixed-width slot, so a column of roles lines up whichever
 * form a row takes, and an action before the slot (a pending invite's Resend invite) sits beside
 * the role rather than a dropdown's width away. The badge is inset 2px: its 7px padding plus 2px
 * matches the dropdown's 1px border plus 8px padding, so both labels start on one line.
 */
export function RoleSelect({
  value,
  options,
  editable,
  lockReason = null,
  pending = false,
  onChange,
  'aria-label': ariaLabel,
}: RoleSelectProps) {
  const label = options.find((option) => option.value === value)?.label ?? value
  return (
    <RoleLockTooltip reason={lockReason}>
      {editable && lockReason === null ? (
        <ChipDropdown
          value={value}
          onChange={onChange}
          options={options}
          matchTriggerWidth={false}
          aria-label={ariaLabel}
          disabled={pending}
          mobileCompact
          className='w-24'
        />
      ) : (
        <span className='flex w-24 justify-start pl-0.5'>
          <Badge>{label}</Badge>
        </span>
      )}
    </RoleLockTooltip>
  )
}
