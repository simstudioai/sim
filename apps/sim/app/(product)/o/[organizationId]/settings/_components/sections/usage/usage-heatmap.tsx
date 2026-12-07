'use client'

import { HeatmapChart } from '@sim/emcn/chart/charts'
import { FailureNotice } from '@sim/emcn/status'
import { useUsageCalendar } from '@/app/(product)/_lib/data/usage'
import { layoutUsageCalendar } from '@/app/(product)/_lib/shared/usage'

interface UsageCalendarProps {
  organizationId: string
  timezone: string
  workspaceId?: string
}

/**
 * A year of daily credits as a heatmap. It loads apart from the selected period, so a year of history
 * cannot delay the period's chart.
 */
export function UsageCalendar({ organizationId, timezone, workspaceId }: UsageCalendarProps) {
  const calendar = useUsageCalendar(organizationId, timezone, workspaceId)
  if (calendar.failed)
    return <FailureNotice message='Could not load daily usage' onRetry={calendar.retry} />
  if (!calendar.days) return null
  const layout = layoutUsageCalendar(calendar.days)
  return (
    <HeatmapChart
      title='Daily usage'
      cells={layout.cells.map((cell) => ({ key: cell.date, label: cell.label, level: cell.level }))}
      offset={layout.cells[0]?.row ?? 0}
      months={layout.months}
      summary={layout.total}
    />
  )
}
