import { ChipDropdown } from '@sim/emcn'
import type { PermissionGroupAccessState } from '@/lib/access-requests/targets'

const ACCESS_OPTIONS = [
  { value: 'allowed', label: 'Allowed' },
  { value: 'requestable', label: 'Can request' },
  { value: 'unavailable', label: 'Unavailable' },
] as const

interface AccessStateSelectProps {
  label: string
  value: PermissionGroupAccessState
  onChange: (state: PermissionGroupAccessState) => void
  disabled?: boolean
  canRequest?: boolean
}

/** Selects a group policy state, retaining unsupported inherited values while disabled. */
export function AccessStateSelect({
  label,
  value,
  onChange,
  disabled,
  canRequest = true,
}: AccessStateSelectProps) {
  return (
    <ChipDropdown
      aria-label={`${label}: ${ACCESS_OPTIONS.find((option) => option.value === value)?.label}`}
      value={value}
      onChange={onChange}
      options={
        canRequest
          ? ACCESS_OPTIONS
          : ACCESS_OPTIONS.filter(
              (option) => option.value !== 'requestable' || (disabled && value === 'requestable')
            )
      }
      disabled={disabled}
      matchTriggerWidth={false}
      className='w-33 shrink-0'
    />
  )
}

interface BulkAccessSelectProps {
  onChange: (state: PermissionGroupAccessState) => void
  disabled?: boolean
  canRequest?: boolean
}

/** Emits a bulk policy choice; the caller selects targets and whether they support requests. */
export function BulkAccessSelect({ onChange, disabled, canRequest = true }: BulkAccessSelectProps) {
  return (
    <ChipDropdown
      variant='ghost'
      aria-label='Set shown permissions to'
      placeholder='Set shown to…'
      onChange={onChange}
      options={
        canRequest
          ? ACCESS_OPTIONS
          : ACCESS_OPTIONS.filter((option) => option.value !== 'requestable')
      }
      disabled={disabled}
      matchTriggerWidth={false}
      className='w-35 shrink-0'
    />
  )
}
