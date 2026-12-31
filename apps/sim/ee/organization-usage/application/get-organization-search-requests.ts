import {
  resolveUsageAnalyticsWindow,
  usageWindowBounds,
  type UsageWindowPreset,
} from '@/lib/billing/core/usage-analytics'
import { readUsageEntities } from '@/lib/billing/core/usage-analytics-queries'
import { readSearchRequestGroups } from '@/lib/billing/search-requests/report'
import type { SearchRequestGrouping } from '@/lib/billing/search-requests/types'
import { defineAuthorizedOrganizationUsageUseCase } from '@/ee/organization-usage/application/authorized-organization-usage-use-case'
import { requireBoundedUsageWindow } from '@/ee/organization-usage/application/limits'
import { organizationUsageOperations } from '@/ee/organization-usage/application/operations'

interface OrganizationSearchRequestsInput {
  organizationId: string
  groupBy: SearchRequestGrouping
  preset: UsageWindowPreset
  startDate?: Date
  endDate?: Date
  timezone?: string
  limit: number
  maxWindowDays?: number
}

/** An organization's Search requests in a window: how many, how they ended, and what they cost. */
export const getOrganizationSearchRequests = defineAuthorizedOrganizationUsageUseCase({
  operation: organizationUsageOperations.readSearchRequests,
  organizationId: (input: OrganizationSearchRequestsInput) => input.organizationId,
  async execute({ input, context }) {
    const window = resolveUsageAnalyticsWindow({
      preset: input.preset,
      period: context.period,
      customStart: input.startDate,
      customEnd: input.endDate,
      timezone: input.timezone,
    })
    requireBoundedUsageWindow(window, input.maxWindowDays)
    const { start, end } = usageWindowBounds(window)
    const read = await readSearchRequestGroups({
      organizationId: context.organizationId,
      start,
      end,
      groupBy: input.groupBy,
      limit: input.limit,
    })
    const rows = read.slice(0, input.limit)
    const members =
      input.groupBy === 'member'
        ? await readUsageEntities(
            'member',
            rows.flatMap(({ key }) => (key ? [key] : []))
          )
        : undefined
    return {
      groupBy: input.groupBy,
      window: { start: start.toISOString(), end: end.toISOString() },
      rows: rows.map(({ key, ...row }) => ({
        id: key,
        label: key ? (members?.get(key)?.name ?? key) : 'Unidentified',
        ...row,
      })),
      truncated: read.length > input.limit,
    }
  },
})
