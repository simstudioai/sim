import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { listPeopleContract, type PersonSummary } from '@/lib/api/contracts/people'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { countPeople, getPerson, listPeople } from '@/lib/people/application/use-cases'
import { isPeopleEnabled } from '@/lib/people/feature-flag'
import type {
  DirectoryIdentity,
  PeopleFieldFilters,
  PeopleGroupField,
  PersonRecord,
} from '@/lib/people/repository'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** Said when a query matches no one, so a caller looks for people outside the organization in search. */
export const NO_PEOPLE_MATCH_NOTE =
  'No one in this organization’s directory matches. The directory lists only people in this organization; search connected sources for anyone else, such as customer or vendor contacts.'

/** Said when no one under the named person matches, so a caller doesn't take it for no one in the organization. */
const NO_REPORT_MATCH_NOTE =
  'No one under that person matches. Search without managerPersonId and underPersonId to look across the whole directory.'

const logger = createLogger('PeopleDirectoryLookup')

/**
 * Whether `principal` may look people up in `organizationId`: People is on there and the
 * directory is open to them. Asked before offering a lookup tool, so a caller whose organization
 * has no People directory, or who may not browse it, is never offered one. A check that fails
 * hides the tool rather than failing the listing or turn around it.
 */
export async function canLookUpPeople(
  principal: Principal,
  organizationId: string
): Promise<boolean> {
  try {
    if (!(await isPeopleEnabled(organizationId))) return false
    await listPeople.authorize({ principal, input: { organizationId } })
    return true
  } catch (error) {
    if (!(error instanceof OrchestrationError))
      logger.warn('Could not resolve People directory access', {
        organizationId,
        error: getErrorMessage(error),
      })
    return false
  }
}

interface DirectoryLookupInput {
  principal: Principal
  organizationId: string
  request?: OrchestrationRequestContext
}

function summaryFacts(person: Pick<PersonSummary, 'memberId' | 'name' | 'title'>) {
  return {
    personId: person.memberId,
    name: person.name,
    ...(person.title ? { title: person.title } : {}),
  }
}

function reportFacts(report: PersonSummary & { department: string | null; reportCount: number }) {
  return {
    ...summaryFacts(report),
    ...(report.department ? { department: report.department } : {}),
    /** Kept for existing callers; totalDirectReports names it as a person's own entry does. */
    directReports: report.reportCount,
    totalDirectReports: report.reportCount,
  }
}

/**
 * A person's directory profile, as `search_people` and `search_experts` describe them, with the
 * direct manager the organization chart shows, so any profile answers "who is their manager".
 */
export function personFacts(
  person: DirectoryIdentity & Partial<Pick<PersonRecord, 'startDate' | 'timezone'>>
) {
  const { department, costCenter, division, employeeType, location, startDate, timezone } = person
  const { slackUserId, slackTeamId, manager } = person
  return {
    ...summaryFacts(person),
    email: person.email,
    ...(department ? { department } : {}),
    ...(costCenter ? { costCenter } : {}),
    ...(division ? { division } : {}),
    ...(employeeType ? { employeeType } : {}),
    ...(location ? { location } : {}),
    ...(startDate ? { startDate } : {}),
    ...(timezone ? { timezone } : {}),
    ...(slackUserId ? { slackUserId, slackTeamId } : {}),
    ...(manager
      ? { manager: manager.name, managerPersonId: manager.memberId, managerEmail: manager.email }
      : {}),
  }
}

/** One person with their reporting line: managers above them, direct manager first, and reports. */
export async function readDirectoryPerson({
  principal,
  organizationId,
  request,
  personId,
}: DirectoryLookupInput & { personId: string }) {
  const { person, chain, reports, totalReports, orgSize } = await getPerson.execute({
    principal,
    input: { organizationId, memberId: personId, withOrgSize: true },
    request,
  })
  return {
    person: {
      ...personFacts(person),
      ...(chain.length ? { managerChain: chain.map(summaryFacts) } : {}),
      ...(reports.length ? { directReports: reports.map(reportFacts) } : {}),
      totalDirectReports: totalReports,
      ...(orgSize === null ? {} : { totalOrgSize: orgSize }),
      ...(totalReports > reports.length
        ? {
            note: `directReports lists the first ${reports.length} of ${totalReports}; list them all with managerPersonId ${person.memberId}.`,
          }
        : {}),
    },
  }
}

/** A directory listing or count: who asks, where, and the filters, as `search_people` names them. */
type DirectoryQuery = DirectoryLookupInput &
  PeopleFieldFilters & {
    query?: string
    managerPersonId?: string
    underPersonId?: string
    startedAfter?: string
    startedBefore?: string
  }

/**
 * The People use cases' scope for a query. Under a person, finding no one may mean the wrong
 * person, so an empty answer says so.
 */
function directoryScope({
  organizationId,
  query,
  managerPersonId,
  underPersonId,
  startedAfter,
  startedBefore,
  ...fields
}: Omit<DirectoryQuery, 'principal' | 'request'>) {
  return {
    scope: {
      organizationId,
      search: query,
      fields,
      managerId: managerPersonId,
      underId: underPersonId,
      startedAfter,
      startedBefore,
    },
    datesSet: Boolean(startedAfter || startedBefore),
    reportNote: managerPersonId || underPersonId ? NO_REPORT_MATCH_NOTE : undefined,
  }
}

/**
 * Finds people in the organization's directory through the People page's use cases. A first page
 * holding exactly one person answers with that person's reporting line, so "who is X's manager" or
 * "who reports to X" takes one call. The cursor resumes only the organization and query it was
 * minted for. With start dates, the first page also says how many people they leave out for
 * having no start date.
 */
export async function findDirectoryPeople({
  principal,
  request,
  cursor,
  ...filters
}: DirectoryQuery & { cursor?: string }) {
  const { scope, datesSet, reportNote } = directoryScope(filters)
  const { organizationId, query, ...cursorFilters } = filters
  const cursorScope = cursorScopeKey(cursorRoute(listPeopleContract, { id: organizationId }), {
    search: query,
    ...cursorFilters,
  })
  const [page, withoutStartDate] = await Promise.all([
    listPeople.execute({
      principal,
      input: { ...scope, cursorKeys: readSortedCursor(cursor, 'name', 'asc', cursorScope) },
      request,
    }),
    datesSet && !cursor
      ? countPeople
          .execute({ principal, input: scope, request })
          .then((count) => ({ withoutStartDate: count.withoutStartDate }))
      : undefined,
  ])
  const [only] = page.data
  if (only && page.data.length === 1 && !cursor)
    return {
      ...(await readDirectoryPerson({
        principal,
        organizationId,
        request,
        personId: only.memberId,
      })),
      ...withoutStartDate,
    }
  const nextCursor = writeSortedCursor(page.nextCursorKeys, 'name', 'asc', cursorScope)
  // No one starting in a date range is an answer, not a sign the person is outside the organization.
  const note = page.data.length
    ? undefined
    : (reportNote ?? (datesSet ? undefined : NO_PEOPLE_MATCH_NOTE))
  return {
    people: page.data.map((person) => ({
      ...personFacts(person),
      totalDirectReports: person.reportCount ?? 0,
    })),
    ...(nextCursor ? { nextCursor } : {}),
    ...withoutStartDate,
    ...(note ? { note } : {}),
  }
}

/**
 * Counts the people {@link findDirectoryPeople} would list for the same filters, broken down by a
 * field's values or by manager. A count of zero is itself the answer, so only one under a person
 * carries a note.
 */
async function countDirectoryPeople({
  principal,
  request,
  groupBy,
  ...filters
}: DirectoryQuery & { groupBy: PeopleGroupField }) {
  const { scope, datesSet, reportNote } = directoryScope(filters)
  const { total, groups, unset, other, withoutStartDate } = await countPeople.execute({
    principal,
    input: { ...scope, groupBy },
    request,
  })
  return {
    total,
    groups: groups.map(({ key, value, count }) =>
      groupBy === 'manager' ? { value, personId: key, count } : { value, count }
    ),
    unset,
    ...(other ? { other } : {}),
    ...(datesSet ? { withoutStartDate } : {}),
    ...(!total && reportNote ? { note: reportNote } : {}),
  }
}

/**
 * `search_people` on every surface: one person's reporting line with `personId`, counts with
 * `groupBy`, or else the people the filters match.
 */
export async function searchDirectoryPeople({
  personId,
  groupBy,
  cursor,
  ...filters
}: DirectoryQuery & { personId?: string; groupBy?: PeopleGroupField; cursor?: string }) {
  const { principal, organizationId, request } = filters
  if (personId) return readDirectoryPerson({ principal, organizationId, request, personId })
  if (groupBy) return countDirectoryPeople({ ...filters, groupBy })
  return findDirectoryPeople({ ...filters, cursor })
}
