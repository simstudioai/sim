import { SEARCH_ACTIVITY_MAX_DAYS } from '@/lib/api/contracts/knowledge/search-activity'
import {
  defineAuthorizedOrganizationUseCase,
  type OrganizationUseCaseContext,
} from '@/lib/core/application/authorized-organization-use-case'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { addCalendarDays, isCalendarDate, zonedWallClockToUtc } from '@/lib/core/utils/timezone'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { readSearchesByDay } from '@/lib/knowledge/search/activity/repository'

export const searchActivityOperations = {
  read: defineOrganizationOperation({
    id: 'knowledge.search.activity.read',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'knowledge.use',
  }),
} as const

interface ReadSearchActivityInput {
  organizationId: string
  /** First calendar day of the range in `timezone`, `YYYY-MM-DD`. */
  startDate: string
  /** Last calendar day of the range in `timezone`, inclusive. */
  endDate: string
  timezone: string
}

/** Every calendar day from `startDate` through `endDate`, refusing a range that is not one. */
function rangeDays(startDate: string, endDate: string): string[] {
  if (!isCalendarDate(startDate) || !isCalendarDate(endDate))
    throw new OrchestrationError('validation', 'Dates must be calendar days in YYYY-MM-DD form')
  if (endDate < startDate)
    throw new OrchestrationError('validation', 'endDate must not be before startDate')
  const days: string[] = []
  for (let day = startDate; day <= endDate; day = addCalendarDays(day, 1)) {
    if (days.length === SEARCH_ACTIVITY_MAX_DAYS)
      throw new OrchestrationError(
        'validation',
        `The range covers at most ${SEARCH_ACTIVITY_MAX_DAYS} days`
      )
    days.push(day)
  }
  return days
}

/**
 * The viewer's own Sim Search searches in this organization, per calendar day of their time zone.
 * Which channels count, and which nothing records, is stated on {@link readSearchesByDay}. Another
 * member's searches are never read: the person is the authorized viewer, not an input.
 */
export const readSearchActivity = defineAuthorizedOrganizationUseCase({
  operation: searchActivityOperations.read,
  authorizeResource: ({ context }) => requireOrganizationSearchAvailable(context.organizationId),
  async execute({ input, context }: OrganizationUseCaseContext<ReadSearchActivityInput>) {
    const days = rangeDays(input.startDate, input.endDate)
    const searches = await readSearchesByDay(
      { organizationId: context.organizationId, userId: context.userId },
      {
        start: zonedWallClockToUtc(`${input.startDate}T00:00`, input.timezone),
        end: zonedWallClockToUtc(`${addCalendarDays(input.endDate, 1)}T00:00`, input.timezone),
      },
      input.timezone
    )
    return { series: days.map((date) => ({ date, searches: searches.get(date) ?? 0 })) }
  },
})
