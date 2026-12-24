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
 * else. Both sit in one fixed-width slot, so a column of roles lines up whichever form a row takes.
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
          className='w-24'
        />
      ) : (
        // Starts where a dropdown's label would, one left-aligned role column: a pending invite's
        // Resend invite then sits beside its role instead of a dropdown's width away.
        <span className='flex w-24 justify-start'>
          <Badge>{label}</Badge>
        </span>
      )}
    </RoleLockTooltip>
  )
}
