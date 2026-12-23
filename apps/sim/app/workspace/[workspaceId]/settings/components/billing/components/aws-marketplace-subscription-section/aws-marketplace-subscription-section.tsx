'use client'

import { Badge } from '@sim/emcn'
import { formatDate } from '@sim/utils/formatting'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { SettingsRow } from '@/app/workspace/[workspaceId]/settings/components/settings-field'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { useAwsMarketplaceLicenses } from '@/hooks/queries/aws-marketplace'

const STATUS_BADGES = {
  active: { label: 'Active', variant: 'green' },
  pending: { label: 'Confirming with AWS', variant: 'amber' },
  inactive: { label: 'Inactive', variant: 'gray' },
} as const

interface AwsMarketplaceSubscriptionSectionProps {
  /** Null reads the licenses registered to the viewer's own account. */
  organizationId: string | null
  label?: string
}

/** Read-only: AWS requires buyers to see their subscription status in the product. */
export function AwsMarketplaceSubscriptionSection({
  organizationId,
  label = 'AWS Marketplace subscription',
}: AwsMarketplaceSubscriptionSectionProps) {
  const licensesQuery = useAwsMarketplaceLicenses(organizationId)
  const { error, isFetching, refetch } = licensesQuery
  const licenses = isBlockingQueryError(licensesQuery) ? undefined : licensesQuery.data
  const errorState = error && (
    <SettingsQueryErrorState
      error={error}
      fallback="Couldn't load your AWS Marketplace subscription"
      isRetrying={isFetching}
      onRetry={() => void refetch()}
    />
  )
  if (!licenses?.length) return errorState

  return (
    <>
      {errorState}
      <SettingsSection label={label}>
        {licenses.map((license) => {
          const badge = STATUS_BADGES[license.status]
          const rows = [
            {
              label: 'Plan',
              value: license.dimension ?? 'Not specified',
            },
            {
              label: 'Quantity',
              value: license.quantity?.toLocaleString() ?? 'Not specified',
            },
            {
              label: 'Expires',
              value: license.expiresAt ? formatDate(new Date(license.expiresAt)) : 'No expiry',
            },
            {
              label: 'Last verified',
              description: 'When Sim last checked the license with AWS',
              value: formatDate(new Date(license.lastVerifiedAt)),
            },
          ]
          return (
            <div key={license.id} className='flex flex-col gap-6'>
              <SettingsRow label='Status'>
                <Badge variant={badge.variant}>{badge.label}</Badge>
              </SettingsRow>
              {rows.map((row) => (
                <SettingsRow key={row.label} label={row.label} description={row.description}>
                  <span className='text-sm text-[var(--text-primary)]'>{row.value}</span>
                </SettingsRow>
              ))}
            </div>
          )
        })}
      </SettingsSection>
    </>
  )
}
