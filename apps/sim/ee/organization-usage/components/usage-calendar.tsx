'use client'

import { ChartFrame } from '@sim/emcn'
import { isBlockingQueryError } from '@/lib/api/client/errors'
import { SettingsQueryErrorState } from '@/app/workspace/[workspaceId]/settings/components/settings-query-error'
import { SettingsSection } from '@/app/workspace/[workspaceId]/settings/components/settings-section/settings-section'
import { UsageHeatmap } from '@/ee/organization-usage/components/usage-heatmap'
import { useOrganizationUsageCalendar } from '@/hooks/queries/organization-usage'

interface UsageCalendarProps {
  organizationId: string
  timezone: string
  workspaceId?: string
}

/** Loads the year separately so its history cannot delay the selected period's chart. */
export function UsageCalendar({ organizationId, timezone, workspaceId }: UsageCalendarProps) {
  const calendar = useOrganizationUsageCalendar(organizationId, timezone, workspaceId)
  if (calendar.isPending) return null
  const data = isBlockingQueryError(calendar) ? undefined : calendar.data
  return (
    <SettingsSection label='Usage heatmap'>
      {calendar.error && data && (
        <SettingsQueryErrorState
          error={calendar.error}
          fallback="Couldn't load daily usage"
          isRetrying={calendar.isFetching}
          onRetry={() => void calendar.refetch()}
        />
      )}
      {!data ? (
        <ChartFrame
          height={172}
          error="Couldn't load daily usage"
          onRetry={() => void calendar.refetch()}
        >
          {null}
        </ChartFrame>
      ) : (
        <UsageHeatmap days={data.days} />
      )}
    </SettingsSection>
  )
}
