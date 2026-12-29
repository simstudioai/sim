'use client'

import { Badge, ChipDropdown } from '@sim/emcn'
import { RoleLockTooltip } from '@/components/permissions'

interface RoleSelectProps<T extends string> {
  value: T
  options: ReadonlyArray<{ value: T; label: string }>
  /** Whether the viewer can change this role inline; otherwise it reads as a `Badge`. */
  editable: boolean
  /** Why the role is locked, shown on hover; a locked role is never editable. */
  lockReason?: string | null
  /** A change is in flight. */
  pending?: boolean
  onChange: (value: T) => void
  'aria-label': string
}

/**
 * A role in a people list: a dropdown where the viewer can change it inline, a `Badge` everywhere
 * else. Both sit in one start-aligned, fixed-width slot, so a column of roles lines up whichever
 * form a row takes. The badge is inset 2px: its 7px padding plus 2px
 * matches the dropdown's 1px border plus 8px padding, so both labels start on one line.
 */
export function RoleSelect<T extends string>({
  value,
  options,
  editable,
  lockReason = null,
  pending = false,
  onChange,
  'aria-label': ariaLabel,
}: RoleSelectProps<T>) {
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
