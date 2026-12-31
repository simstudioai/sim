import { dbReplica } from '@sim/db'
import {
  member,
  memberProfile,
  organizationMemberActivityDaily,
  organizationSearchMcpInvocation,
  user,
} from '@sim/db/schema'
import { type SQL, sql } from 'drizzle-orm'
import {
  ADOPTION_PAGE_SIZE,
  ADOPTION_SURFACES,
  type AdoptionBreakdownDimension,
  type AdoptionMemberSort,
  type AdoptionSurface,
  type OrganizationAdoptionBreakdown,
  type OrganizationAdoptionMember,
  type OrganizationAdoptionSummary,
} from '@/lib/api/contracts/organization-adoption'
import { countedSearchMcpCall } from '@/ee/sim-search/lib/mcp/activity'

const DAY_MS = 86_400_000
/** Groups per breakdown; past this the response says it is truncated. */
const BREAKDOWN_MAX_ROWS = 500
/** The longest export, in members; an organization larger than this exports its most active. */
export const ADOPTION_EXPORT_MAX_ROWS = 10_000

/**
 * A window as the UTC calendar days every adoption read is keyed by, `[from, to)`: the daily
 * counts and the Search MCP log alike, so the two never disagree about a period's edges.
 */
export interface AdoptionDays {
  organizationId: string
  from: string
  to: string
  /** The exclusive day the headline 1/7/28-day counts end at: the window's end, or today. */
  asOf: string
}

function utcDay(instant: Date): string {
  return instant.toISOString().slice(0, 10)
}

/**
 * The UTC days of a window: from the day its start falls on to the day its end falls on
 * (exclusive), or through today when the window runs past now. A period in another time zone
 * therefore keeps its day count rather than gaining a partial UTC day at either edge.
 */
export function adoptionDays(
  organizationId: string,
  window: { start: Date; end: Date },
  now = new Date()
): AdoptionDays {
  const today = utcDay(now)
  // A window ending anywhere in today, as a trailing preset ending now does, runs through today.
  const to =
    window.end > new Date(`${today}T00:00:00.000Z`)
      ? utcDay(new Date(now.getTime() + DAY_MS))
      : utcDay(window.end)
  const from = utcDay(window.start)
  // A window that starts after it ends or after now is empty; any other
  // window keeps at least the day it starts on, as a short one inside one UTC day would not.
  if (window.start >= window.end || window.start >= now || from > to)
    return { organizationId, from: to, to, asOf: to }
  if (from === to) {
    const next = utcDay(new Date(new Date(`${from}T00:00:00.000Z`).getTime() + DAY_MS))
    return { organizationId, from, to: next, asOf: next }
  }
  return { organizationId, from, to, asOf: to }
}

function dayBefore(day: string, days: number): string {
  return utcDay(new Date(new Date(`${day}T00:00:00.000Z`).getTime() - days * DAY_MS))
}

/** Activity of current members only, so coverage and member lists agree with the member count. */
function memberActivity(days: { organizationId: string; from: string; to: string }): SQL {
  return sql`
    SELECT d.user_id, d.day, d.surface, d.event_count, d.last_at
    FROM ${organizationMemberActivityDaily} d
    JOIN ${member} m ON m.user_id = d.user_id AND m.organization_id = d.organization_id
    WHERE d.organization_id = ${days.organizationId}
      AND d.day >= ${days.from}::date AND d.day < ${days.to}::date`
}

function ratio(part: number, whole: number): number | null {
  return whole > 0 ? Math.min(1, part / whole) : null
}

export async function readAdoptionSummary(
  days: AdoptionDays
): Promise<OrganizationAdoptionSummary> {
  const monthFrom = dayBefore(days.asOf, 28)
  const from = monthFrom < days.from ? monthFrom : days.from
  const activity = memberActivity({ organizationId: days.organizationId, from, to: days.asOf })
  const [[counts], surfaceRows, seriesRows] = await Promise.all([
    dbReplica.execute<{
      members: number
      day: number
      week: number
      month: number
      window_active: number
      history_starts_on: string | null
    }>(sql`
    WITH a AS (${activity})
    SELECT
      (SELECT count(*)::int FROM ${member} WHERE organization_id = ${days.organizationId}) AS members,
      (SELECT min(day)::text FROM ${organizationMemberActivityDaily}
        WHERE organization_id = ${days.organizationId}) AS history_starts_on,
      count(DISTINCT user_id) FILTER (WHERE day >= ${dayBefore(days.asOf, 1)}::date)::int AS day,
      count(DISTINCT user_id) FILTER (WHERE day >= ${dayBefore(days.asOf, 7)}::date)::int AS week,
      count(DISTINCT user_id) FILTER (WHERE day >= ${monthFrom}::date)::int AS month,
      count(DISTINCT user_id) FILTER (
        WHERE day >= ${days.from}::date AND day < ${days.to}::date
      )::int AS window_active
    FROM a`),
    dbReplica.execute<{
      surface: AdoptionSurface
      active_members: number
      uses: number
    }>(sql`
    SELECT surface, count(DISTINCT user_id)::int AS active_members, sum(event_count)::int AS uses
    FROM (${memberActivity(days)}) a
    GROUP BY surface`),
    dbReplica.execute<{ day: string; active_members: number }>(sql`
    SELECT g.day::date::text AS day, count(DISTINCT a.user_id)::int AS active_members
    FROM generate_series(${days.from}::date, ${days.to}::date - 1, interval '1 day') AS g(day)
    LEFT JOIN (${memberActivity(days)}) a ON a.day = g.day::date
    GROUP BY g.day
    ORDER BY g.day`),
  ])

  const members = counts?.members ?? 0
  const windowActive = counts?.window_active ?? 0
  const bySurface = new Map(surfaceRows.map((row) => [row.surface, row]))
  const dailyTotal = seriesRows.reduce((total, row) => total + row.active_members, 0)
  return {
    members,
    activeMembers: { day: counts?.day ?? 0, week: counts?.week ?? 0, month: counts?.month ?? 0 },
    windowActiveMembers: windowActive,
    historyStartsOn: counts?.history_starts_on ?? null,
    coverage: ratio(windowActive, members),
    stickiness: seriesRows.length ? ratio(dailyTotal / seriesRows.length, windowActive) : null,
    surfaces: ADOPTION_SURFACES.map((surface) => ({
      surface,
      activeMembers: bySurface.get(surface)?.active_members ?? 0,
      uses: bySurface.get(surface)?.uses ?? 0,
    })),
    series: seriesRows.map((row) => ({
      timestamp: `${row.day}T00:00:00.000Z`,
      activeMembers: row.active_members,
    })),
  }
}

const MEMBER_ORDER: Record<AdoptionMemberSort, SQL> = {
  days: sql`days_active DESC, uses DESC, name ASC, user_id ASC`,
  uses: sql`uses DESC, days_active DESC, name ASC, user_id ASC`,
  recent: sql`last_active_at DESC NULLS LAST, name ASC, user_id ASC`,
  name: sql`name ASC, user_id ASC`,
}

type MemberRow = {
  user_id: string
  name: string
  email: string
  image: string | null
  department: string | null
  days_active: number
  uses: number
  last_active_at: string | null
} & Record<AdoptionSurface, number>

/** Every current member with their use of each surface in the window, inactive members included. */
export async function readAdoptionMembers(
  days: AdoptionDays,
  sort: AdoptionMemberSort,
  { limit, offset }: { limit: number; offset: number }
): Promise<OrganizationAdoptionMember[]> {
  const perSurface = ADOPTION_SURFACES.map(
    (surface) =>
      sql`coalesce(sum(a.event_count) FILTER (WHERE a.surface = ${surface}), 0)::int AS ${sql.identifier(surface)}`
  )
  const rows = await dbReplica.execute<MemberRow>(sql`
    SELECT m.user_id, u.name, u.email, u.image, p.department,
      count(DISTINCT a.day)::int AS days_active,
      coalesce(sum(a.event_count), 0)::int AS uses,
      ${sql.join(perSurface, sql`, `)},
      max(a.last_at) AS last_active_at
    FROM ${member} m
    JOIN ${user} u ON u.id = m.user_id
    LEFT JOIN ${memberProfile} p ON p.member_id = m.id
    LEFT JOIN (${memberActivity(days)}) a ON a.user_id = m.user_id
    WHERE m.organization_id = ${days.organizationId}
    GROUP BY m.user_id, u.name, u.email, u.image, p.department
    ORDER BY ${MEMBER_ORDER[sort]}
    LIMIT ${limit} OFFSET ${offset}`)
  return rows.map((row) => ({
    userId: row.user_id,
    name: row.name,
    email: row.email,
    ...(row.image ? { image: row.image } : {}),
    department: row.department,
    daysActive: row.days_active,
    uses: {
      assistant: row.assistant,
      agent: row.agent,
      search: row.search,
      search_mcp: row.search_mcp,
      slack: row.slack,
      workflows: row.workflows,
      api: row.api,
    },
    lastActiveAt: row.last_active_at ? new Date(row.last_active_at).toISOString() : null,
  }))
}

export async function readAdoptionMemberPage(
  days: AdoptionDays,
  sort: AdoptionMemberSort,
  page: number
) {
  const rows = await readAdoptionMembers(days, sort, {
    limit: ADOPTION_PAGE_SIZE + 1,
    offset: page * ADOPTION_PAGE_SIZE,
  })
  return { rows: rows.slice(0, ADOPTION_PAGE_SIZE), hasMore: rows.length > ADOPTION_PAGE_SIZE }
}

type BreakdownRow = { id: string; label: string; active_members: number; total: number }

export async function readAdoptionBreakdown(
  days: AdoptionDays,
  dimension: AdoptionBreakdownDimension
): Promise<OrganizationAdoptionBreakdown> {
  if (dimension === 'department') {
    const rows = await dbReplica.execute<BreakdownRow>(sql`
      SELECT coalesce(p.department, '') AS id, coalesce(p.department, '') AS label,
        count(DISTINCT a.user_id)::int AS active_members, count(DISTINCT m.user_id)::int AS total
      FROM ${member} m
      LEFT JOIN ${memberProfile} p ON p.member_id = m.id
      LEFT JOIN (${memberActivity(days)}) a ON a.user_id = m.user_id
      WHERE m.organization_id = ${days.organizationId}
      GROUP BY coalesce(p.department, '')
      ORDER BY active_members DESC, total DESC, label ASC
      LIMIT ${BREAKDOWN_MAX_ROWS + 1}`)
    return {
      truncated: rows.length > BREAKDOWN_MAX_ROWS,
      rows: rows.slice(0, BREAKDOWN_MAX_ROWS).map((row) => ({
        id: row.id,
        label: row.label,
        activeMembers: row.active_members,
        total: row.total,
      })),
    }
  }
  const key =
    dimension === 'mcp_tool'
      ? sql`i.tool_name`
      : sql`coalesce(i.client_name, CASE i.auth_kind
          WHEN 'personal_api_key' THEN 'Personal API key'
          WHEN 'workspace_api_key' THEN 'Workspace API key'
          ELSE '' END)`
  const rows = await dbReplica.execute<BreakdownRow & { failed: number }>(sql`
    SELECT ${key} AS id, ${key} AS label,
      count(DISTINCT i.user_id)::int AS active_members, count(*)::int AS total,
      count(*) FILTER (WHERE i.outcome = 'error')::int AS failed
    FROM ${organizationSearchMcpInvocation} i
    JOIN ${member} m ON m.user_id = i.user_id AND m.organization_id = i.organization_id
    WHERE i.organization_id = ${days.organizationId}
      AND ${countedSearchMcpCall(sql`i.outcome`)}
      AND i.created_at >= (${days.from}::timestamp AT TIME ZONE 'UTC')
      AND i.created_at < (${days.to}::timestamp AT TIME ZONE 'UTC')
    GROUP BY 1
    ORDER BY total DESC, label ASC
    LIMIT ${BREAKDOWN_MAX_ROWS + 1}`)
  return {
    truncated: rows.length > BREAKDOWN_MAX_ROWS,
    rows: rows.slice(0, BREAKDOWN_MAX_ROWS).map((row) => ({
      id: row.id,
      label: row.label,
      activeMembers: row.active_members,
      total: row.total,
      failed: row.failed,
    })),
  }
}
