'use client'

import { ChartFrame } from '@sim/emcn'
import { QueryLoadError } from '@/components/resource-states'
import { readableData } from '@/lib/api/client/errors'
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
  const data = readableData(calendar)
  return (
    <SettingsSection label='Usage heatmap'>
      {calendar.error && data && (
        <QueryLoadError query={calendar} fallback="Couldn't load daily usage" />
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
