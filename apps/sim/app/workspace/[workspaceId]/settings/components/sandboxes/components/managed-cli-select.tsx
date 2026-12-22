'use client'

import { ChipDropdown } from '@sim/emcn'
import type { SandboxCliToolId } from '@/lib/api/contracts/sandboxes'
import { CLI_TOOL_GROUPS } from '@/app/workspace/[workspaceId]/settings/components/sandboxes/utils'

interface ManagedCliSelectProps {
  value: SandboxCliToolId[]
  onChange: (value: SandboxCliToolId[]) => void
  disabled?: boolean
}

export function ManagedCliSelect({
  value,
  onChange,
  disabled = false,
}: ManagedCliSelectProps) {
  const handleChange = (proposed: string[]) => {
    onChange(proposed as SandboxCliToolId[])
  }

  return (
    <ChipDropdown
      align='start'
      fullWidth
      multiple
      searchable
      searchPlaceholder='Search managed CLI tools...'
      allLabel='Select managed CLI tools'
      groups={CLI_TOOL_GROUPS}
      value={value}
      onChange={handleChange}
      showAllOption={false}
      disabled={disabled}
      aria-label='Managed CLI tools'
    />
  )
}
