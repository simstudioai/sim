'use client'

import React from 'react'
import { ChipButtonGroup, ChipButtonGroupItem, cn } from '@sim/emcn'
import type { PermissionType } from '@/lib/workspaces/permissions/utils'

export type { PermissionType }

interface PermissionSelectorProps {
  value: PermissionType
  onChange: (value: PermissionType) => void
  disabled?: boolean
  className?: string
}

const PermissionSelector = React.memo<PermissionSelectorProps>(
  ({ value, onChange, disabled = false, className }) => {
    return (
      <ChipButtonGroup
        value={value}
        onValueChange={(val) => onChange(val as PermissionType)}
        disabled={disabled}
        className={cn(disabled && 'cursor-not-allowed', className)}
      >
        <ChipButtonGroupItem value='read' title='View only'>
          Read
        </ChipButtonGroupItem>
        <ChipButtonGroupItem value='write' title='Edit content'>
          Write
        </ChipButtonGroupItem>
        <ChipButtonGroupItem value='admin' title='Full access'>
          Admin
        </ChipButtonGroupItem>
      </ChipButtonGroup>
    )
  }
)
PermissionSelector.displayName = 'PermissionSelector'

export type OrgRole = 'admin' | 'member'

interface OrgRoleSelectorProps {
  value: OrgRole
  onChange: (value: OrgRole) => void
  disabled?: boolean
  className?: string
}

const OrgRoleSelector = React.memo<OrgRoleSelectorProps>(
  ({ value, onChange, disabled = false, className }) => {
    return (
      <ChipButtonGroup
        value={value}
        onValueChange={(val) => onChange(val as OrgRole)}
        disabled={disabled}
        className={cn(disabled && 'cursor-not-allowed', className)}
      >
        <ChipButtonGroupItem value='member' title='Organization member'>
          Member
        </ChipButtonGroupItem>
        <ChipButtonGroupItem value='admin' title='Organization admin'>
          Admin
        </ChipButtonGroupItem>
      </ChipButtonGroup>
    )
  }
)
OrgRoleSelector.displayName = 'OrgRoleSelector'
