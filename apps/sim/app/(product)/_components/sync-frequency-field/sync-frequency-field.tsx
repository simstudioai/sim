'use client'

import { SelectField } from '@sim/emcn/field'
import {
  type ConnectorAccessMode,
  connectorSyncFrequencyHint,
  SYNC_INTERVALS,
} from '@/app/(product)/_lib/data/knowledge/connectors'

interface SyncFrequencyFieldProps {
  value: number
  onChange: (minutes: number) => void
  accessMode: ConnectorAccessMode
  /** A members-mode source with its own content account still checks permissions hourly. */
  hasContentCredential: boolean
  /** Uploaded GitLab permissions do not refresh on a schedule, so the hint does not apply. */
  csvPermissions: boolean
  /** The Live interval needs the Max plan. */
  hasMaxAccess: boolean
  disabled?: boolean
}

/** How often a connector syncs, and when its permissions refresh on a different schedule. */
export function SyncFrequencyField({
  value,
  onChange,
  accessMode,
  hasContentCredential,
  csvPermissions,
  hasMaxAccess,
  disabled,
}: SyncFrequencyFieldProps) {
  return (
    <SelectField
      label='Sync frequency'
      value={String(value)}
      onValueChange={(next) => onChange(Number(next))}
      disabled={disabled}
      hint={
        csvPermissions
          ? undefined
          : connectorSyncFrequencyHint(accessMode, value, hasContentCredential)
      }
      options={SYNC_INTERVALS.map((interval) => {
        const locked = interval.requiresMax && !hasMaxAccess
        return {
          value: String(interval.value),
          label: locked ? `${interval.label} (Max)` : interval.label,
          disabled: locked,
          disabledReason: locked ? 'Live sync is available on the Max plan.' : undefined,
        }
      })}
    />
  )
}
