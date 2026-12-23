import { db } from '@sim/db'
import {
  foldedEmail,
  member,
  memberProfile,
  peopleDirectoryChange,
  peopleDirectoryEntry,
  peopleDirectorySync,
  peopleSlackIdentity,
  scimConnection,
  scimUser,
  user,
} from '@sim/db/schema'
import { normalizeEmail, WHITESPACE_CHARACTER_CLASS } from '@sim/utils/string'
import { and, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm'
import {
  PEOPLE_GRAPH_MAX_PEOPLE,
  PEOPLE_IMPORT_MAX_ROWS,
  type PeopleGraph,
  type Person,
  type PersonSummary,
} from '@/lib/api/contracts/people'
import {
  type CursorKey,
  keysetOrderBy,
  type KeysetPage,
  keysetPage,
  preciseTimestampKey,
  preciseTimestampText,
  resumeKeyset,
  searchFilter,
  textKey,
} from '@/lib/api/list-query'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { acquireAdvisoryXactLock, withLockTimeout } from '@/lib/db/advisory-locks'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  changedFields,
  DIRECTORY_CHANGE_RETENTION_DAYS,
  type DirectoryChangeField,
  type DirectorySnapshot,
  personKey,
} from '@/lib/people/changes'
import { MAX_CHAIN_DEPTH } from '@/lib/people/hierarchy'
import type { PeopleImportMember } from '@/lib/people/import'
import { type MemberProfileFields, PEOPLE_SEARCH_MAX_TERMS } from '@/lib/people/validation'

const PAGE_SIZE = 50
/** A search matches people whose name, email, title, department, or location holds every word. */
const SEARCHED_FIELDS = ['name', 'email', 'title', 'department', 'location'] as const
/** Fields a people search can narrow on one at a time, each matching anywhere in its text. */
const FILTERED_FIELDS = [
  'name',
  'title',
  'department',
  'location',
  'costCenter',
  'division',
] as const
type TextField =
  (typeof SEARCHED_FIELDS)[number] | (typeof FILTERED_FIELDS)[number] | 'employeeType'
/** Each text field's column on `people p`. */
const PEOPLE_COLUMNS: Record<TextField, SQL> = {
  name: sql`p.name`,
  email: sql`p.email`,
  title: sql`p.title`,
  department: sql`p.department`,
  location: sql`p.location`,
  costCenter: sql`p.cost_center`,
  division: sql`p.division`,
  employeeType: sql`p.employee_type`,
}

/**
 * One filter per searched field, plus `email`, which matches the whole address, and
 * `employeeType`, a category matched whole so "Employee" never matches "Non-Employee".
 */
export type PeopleFieldFilters = Partial<
  Record<(typeof FILTERED_FIELDS)[number] | 'email' | 'employeeType', string>
>
const PROFILE_LOCK_TIMEOUT_MS = 5_000
/** Eight bound parameters a row keeps a chunk far below Postgres's 65,535-parameter limit. */
const UPSERT_CHUNK_SIZE = 5_000

type PersonRow = Omit<Person, 'joinedAt' | 'departmentKey'> & {
  joinedMs: number | null
  sortName: string
}

export type PersonRecord = Omit<Person, 'joinedAt' | 'departmentKey'> & { joinedAt: Date | null }

const ACTIVE_USER = isNull(user.suspendedAt)
const SUMMARY_FIELDS = sql`p.id AS "memberId", p.user_id AS "userId", p.name, p.email, p.image, p.title`

/** Hide retired SCIM identities immediately while the previous snapshot awaits cleanup. */
function visibleDirectoryEntry(organizationId: string) {
  return sql`(d.source <> 'scim' OR EXISTS (
    SELECT 1 FROM ${scimUser} su JOIN ${user} account ON account.id = su.user_id
    WHERE su.id = d.external_id AND su.active AND account.suspended_at IS NULL
      AND su.connection_id = (SELECT c.id FROM ${peopleDirectorySync} s
        JOIN ${scimConnection} c ON c.id = s.source_target AND c.organization_id = s.organization_id
        WHERE s.organization_id = ${organizationId} AND s.source = 'scim')
  ))`
}

/**
 * Compact identity/manager edges. Names, avatars, and other profile data are joined only when
 * needed. Publication already clears a source's self-references; an entry an older publication
 * left naming its own manager gets no manager here, so it reads as a leader, never its own report.
 */
function identityRelations(organizationId: string) {
  return sql`
    identities AS (
      SELECT m.id AS member_id, NULL::text AS directory_id, NULL::text AS external_id,
        NULL::text AS manager_external_id, lower(u.name) AS sort_name, ${foldedEmail(sql`u.email`)} AS email,
        u.suspended_at IS NOT NULL AS suspended
      FROM ${member} m CROSS JOIN LATERAL (
        SELECT name, email, suspended_at FROM ${user} WHERE id = m.user_id LIMIT 1
      ) u WHERE m.organization_id = ${organizationId}
      UNION ALL
      SELECT NULL, d.id, d.external_id, d.manager_external_id, lower(d.name), d.email, false
      FROM ${peopleDirectoryEntry} d WHERE d.organization_id = ${organizationId} AND ${visibleDirectoryEntry(organizationId)}
    ),
    matched AS (
      SELECT i.*, count(member_id) OVER address AS member_count, max(member_id) OVER address AS match_id,
        bool_or(suspended) OVER address AS has_suspended, bool_or(directory_id IS NOT NULL) OVER address AS has_entry
      FROM identities i WINDOW address AS (PARTITION BY email)
    ),
    directory AS (
      SELECT directory_id AS id, external_id, manager_external_id, sort_name,
        CASE WHEN member_count = 1 THEN match_id END AS member_id
      FROM matched WHERE directory_id IS NOT NULL AND NOT has_suspended
    ),
    directory_links AS (
      SELECT d.id, d.member_id, d.sort_name, ref.child,
        max(CASE WHEN NOT ref.child THEN coalesce(d.member_id,d.id) END) OVER (PARTITION BY ref.key) AS manager_id
      FROM directory d CROSS JOIN LATERAL (VALUES (d.external_id,false), (d.manager_external_id,true)) ref(key,child)
    ),
    links AS (
      SELECT coalesce(d.member_id,d.id) AS id, d.member_id, d.id AS directory_id,
        nullif(d.manager_id, coalesce(d.member_id,d.id)) AS manager_id, d.sort_name
      FROM directory_links d WHERE d.child
      UNION ALL
      SELECT a.member_id, a.member_id, NULL, mp.manager_member_id, a.sort_name
      FROM matched a LEFT JOIN ${memberProfile} mp ON mp.member_id = a.member_id
      WHERE a.member_id IS NOT NULL AND NOT a.suspended AND NOT (a.has_entry AND a.member_count = 1)
    )
  `
}

/** A leader has visible reports and no visible manager, including when their stored manager is suspended. */
const ROOT_LINKS = sql`
  root_links AS (
    SELECT id, member_id, directory_id, manager_id, sort_name FROM (
      SELECT l.*, ref.self, bool_or(ref.self) OVER node AS present, bool_or(NOT ref.self) OVER node AS has_reports
      FROM links l CROSS JOIN LATERAL (VALUES (l.id,true), (l.manager_id,false)) ref(key,self)
      WINDOW node AS (PARTITION BY ref.key)
    ) nodes GROUP BY id, member_id, directory_id, manager_id, sort_name
    HAVING bool_or(self AND has_reports) AND NOT bool_or(NOT self AND present)
  ),
`

/** Whether the `links` row `l` is the person an account or directory ID names. */
function isPerson(personId: string) {
  return sql`(l.id = ${personId} OR l.directory_id = ${personId})`
}

/**
 * `descendants`: everyone under the person `root` selects (an `id` column), at any depth, once
 * each. The walk stops where it reaches someone already found, so a reporting loop ends, and the
 * person is never under themselves.
 */
function descendantRelations(root: SQL) {
  return sql`
    under_root AS (${root}),
    reach(id) AS (
      SELECT l.id FROM links l JOIN under_root r ON l.manager_id = r.id
      UNION
      SELECT l.id FROM reach d JOIN links l ON l.manager_id = d.id
    ),
    descendants AS (SELECT id FROM reach WHERE id NOT IN (SELECT id FROM under_root))
  `
}

function profileRelations(source = sql`links`) {
  return sql`
    people AS (
      SELECT l.*, m.user_id, d.source, coalesce(d.name,u.name) AS name, coalesce(d.email,u.email) AS email,
        u.image, CASE WHEN d.id IS NULL THEN mp.title ELSE d.title END AS title,
        CASE WHEN d.id IS NULL THEN mp.department ELSE d.department END AS department,
        CASE WHEN d.source = 'scim' THEN coalesce(d.location, mp.location)
          WHEN d.id IS NULL THEN mp.location ELSE d.location END AS location,
        coalesce(d.start_date, mp.start_date) AS start_date, m.created_at AS joined_at,
        d.timezone, d.cost_center, d.division, d.employee_type
      FROM ${source} l
      LEFT JOIN LATERAL (SELECT user_id, created_at FROM ${member} WHERE id = l.member_id LIMIT 1) m ON true
      LEFT JOIN LATERAL (SELECT name, email, image FROM ${user} WHERE id = m.user_id LIMIT 1) u ON true
      LEFT JOIN ${peopleDirectoryEntry} d ON d.id = l.directory_id
      LEFT JOIN ${memberProfile} mp ON mp.member_id = l.member_id
    ),
    summaries AS (SELECT ${SUMMARY_FIELDS} FROM people p)
  `
}

/**
 * The time zone a person's profile shows, read with their Slack identity ({@link slackJoin}).
 * Every source validates a time zone as it writes it, so a directory zone is read as stored;
 * without one the Slack zone stands.
 */
const PROFILE_TIMEZONE = sql`coalesce(p.timezone, slack.timezone)`

/**
 * A person's full record, read from `people p` joined to `summaries manager` and to the person's
 * Slack identity by {@link personJoins}.
 */
const PERSON_FIELDS = sql`${SUMMARY_FIELDS}, lower(p.name) AS "sortName",
  p.department, p.location, p.start_date::text AS "startDate",
  ${PROFILE_TIMEZONE} AS timezone,
  p.cost_center AS "costCenter", p.division, p.employee_type AS "employeeType",
  slack.slack_user_id AS "slackUserId", slack.slack_team_id AS "slackTeamId",
  p.source AS "directorySource",
  p.manager_id AS "managerMemberId", to_jsonb(manager) AS manager,
  (extract(epoch from p.joined_at) * 1000)::float8 AS "joinedMs"`

/** The person's shown manager, as `manager`. */
const MANAGER_JOIN = sql`LEFT JOIN summaries manager ON manager."memberId" = p.manager_id`

/**
 * The person's Slack identity, as `slack`. A person in several Slack workspaces shows one of
 * them, the same one each time.
 */
function slackJoin(organizationId: string) {
  return sql`LEFT JOIN LATERAL (
    SELECT s.slack_team_id, s.slack_user_id, s.timezone FROM ${peopleSlackIdentity} s
    WHERE s.organization_id = ${organizationId} AND s.email = ${foldedEmail(sql`p.email`)}
    ORDER BY s.slack_team_id LIMIT 1
  ) slack ON true`
}

/** The person's shown manager and Slack identity, joined only to the rows a query returns. */
function personJoins(organizationId: string) {
  return sql`${MANAGER_JOIN} ${slackJoin(organizationId)}`
}

const PEOPLE_KEYS = [
  textKey<PersonRow>(sql`lower(p.name)`, (row) => row.sortName),
  textKey<PersonRow>(sql`p.id`, (row) => row.memberId),
]

function toPerson({ joinedMs, sortName, ...row }: PersonRow): PersonRecord {
  return { ...row, joinedAt: joinedMs === null ? null : new Date(joinedMs) }
}

/** Who a directory listing or count covers. Both apply it the same way, so they always agree. */
export interface PeopleScope {
  search?: string
  /** Each set field narrows to people whose field holds it; `email` matches the whole address. */
  fields?: PeopleFieldFilters
  /** Only the direct reports of this person, by account or directory ID. */
  managerId?: string
  /** Only the people under this person at any depth, by account or directory ID. */
  underId?: string
  /** Only people whose start date is on or after this `YYYY-MM-DD` date. */
  startedAfter?: string
  /** Only people whose start date is on or before this `YYYY-MM-DD` date. */
  startedBefore?: string
}

/**
 * `under_links`: the person `underId` names and everyone under them, followed by a comma. One `IN`
 * lets Postgres hash the ids; two joined by `OR` would rescan the whole org for every person.
 */
function underRelations(underId: string) {
  return sql`${descendantRelations(sql`SELECT l.id FROM links l WHERE ${isPerson(underId)} LIMIT 1`)},
    under_links AS (
      SELECT l.* FROM links l
      WHERE l.id IN (SELECT id FROM descendants UNION ALL SELECT id FROM under_root)
    ),`
}

/** A value with each run of whitespace made one space and the ends trimmed; blank is no value. */
function tidied(value: SQL) {
  return sql`nullif(btrim(regexp_replace(${value}, '${sql.raw(WHITESPACE_CHARACTER_CLASS)}+', ' ', 'g')), '')`
}

/** A filter's text tidied as {@link tidied} tidies the values it is matched against. */
function tidiedText(text: string) {
  return text.replace(/\s+/g, ' ').trim()
}

/**
 * The search and field filters on the text `read` returns for each field, one reader for each
 * version of a person's details: a filter matches when any version does. Field filters ignore case
 * and spacing, as a count groups values, so listing a group finds everyone the count put in it.
 */
function textFilters(
  { search, fields }: Pick<PeopleScope, 'search' | 'fields'>,
  ...read: ((field: TextField) => SQL)[]
) {
  const any = (match: (value: (field: TextField) => SQL) => SQL | undefined) =>
    or(...read.map(match))
  const terms = search?.trim().split(/\s+/).filter(Boolean).slice(0, PEOPLE_SEARCH_MAX_TERMS) ?? []
  const { email, employeeType } = fields ?? {}
  return [
    ...terms.map((term) =>
      any((value) => or(...SEARCHED_FIELDS.map((field) => searchFilter(value(field), term))))
    ),
    ...FILTERED_FIELDS.map((field) => {
      const text = fields?.[field]
      return text === undefined
        ? undefined
        : any((value) => searchFilter(tidied(value(field)), tidiedText(text)))
    }),
    email ? any((value) => eq(foldedEmail(value('email')), normalizeEmail(email))) : undefined,
    employeeType
      ? any(
          (value) =>
            sql`lower(${tidied(value('employeeType'))}) = lower(${tidiedText(employeeType)})`
        )
      : undefined,
  ]
}

/** The scope's conditions on `people p`, apart from its start dates ({@link startedFilter}). */
function scopeFilters({ managerId, underId, ...text }: PeopleScope) {
  return [
    ...textFilters(text, (field) => PEOPLE_COLUMNS[field]),
    managerId
      ? sql`p.manager_id = (SELECT l.id FROM links l WHERE ${isPerson(managerId)} LIMIT 1)`
      : undefined,
    underId ? sql`p.id IN (SELECT id FROM descendants)` : undefined,
  ]
}

/** The scope's start dates on `p.start_date`, both inclusive; a person with no start date fails it. */
function startedFilter({ startedAfter, startedBefore }: PeopleScope) {
  return and(
    startedAfter ? sql`p.start_date >= ${startedAfter}::date` : undefined,
    startedBefore ? sql`p.start_date <= ${startedBefore}::date` : undefined
  )
}

export async function listPeople(
  organizationId: string,
  {
    department,
    departmentKey,
    scope,
    cursorKeys,
    ...peopleScope
  }: PeopleScope & {
    department?: string
    departmentKey?: string
    scope?: 'roots' | 'members'
    cursorKeys?: CursorKey[]
  }
): Promise<KeysetPage<PersonRecord> & { selectedDepartment: string | null }> {
  if (departmentKey && department)
    throw new OrchestrationError('validation', 'Choose a department by name or by key.')
  if (cursorKeys?.length === 1 && typeof cursorKeys[0] === 'string') {
    const [anchor] = await db.execute<{ name: string }>(sql`
      WITH ${identityRelations(organizationId)} SELECT sort_name AS name FROM links WHERE id=${cursorKeys[0]}
    `)
    if (!anchor)
      throw new OrchestrationError(
        'validation',
        'This page changed. Restart pagination without a cursor.'
      )
    cursorKeys = [anchor.name, cursorKeys[0]]
  }
  const departmentFilter = departmentKey
    ? eq(sql`encode(sha256(convert_to(p.department,'UTF8')),'hex')`, departmentKey)
    : department
      ? eq(sql`p.department`, department)
      : undefined
  const { underId } = peopleScope
  const where = and(
    ...scopeFilters(peopleScope),
    startedFilter(peopleScope),
    departmentFilter,
    scope === 'members' ? sql`p.user_id IS NOT NULL` : undefined,
    resumeKeyset(PEOPLE_KEYS, cursorKeys, 'asc')
  )
  const roots = scope === 'roots'
  const rows = await db.execute<PersonRow>(sql`
    WITH RECURSIVE ${identityRelations(organizationId)}, ${roots ? ROOT_LINKS : sql``}
      ${underId ? underRelations(underId) : sql``}
      ${profileRelations(roots ? sql`root_links` : underId ? sql`under_links` : sql`links`)},
    page AS MATERIALIZED (
      SELECT p.* FROM people p ${where ? sql`WHERE ${where}` : sql``}
      ORDER BY ${sql.join(keysetOrderBy(PEOPLE_KEYS, 'asc'), sql`, `)} LIMIT ${PAGE_SIZE + 1}
    ),
    report_counts AS (
      SELECT l.manager_id AS id, count(*)::int AS total FROM links l
      WHERE l.manager_id IN (SELECT id FROM page) GROUP BY l.manager_id
    )
    SELECT ${PERSON_FIELDS}, coalesce(rc.total, 0) AS "reportCount"
    FROM page p ${personJoins(organizationId)}
    LEFT JOIN report_counts rc ON rc.id = p.id
    ORDER BY ${sql.join(keysetOrderBy(PEOPLE_KEYS, 'asc'), sql`, `)}
  `)
  const page = keysetPage(PEOPLE_KEYS, rows, PAGE_SIZE)
  let selectedDepartment = department ?? rows[0]?.department ?? null
  if (departmentKey && !rows.length && !cursorKeys) {
    const [selected] = await db.execute<{ name: string }>(sql`
      WITH ${identityRelations(organizationId)}, ${profileRelations()}
      SELECT p.department AS name FROM people p WHERE ${departmentFilter} LIMIT 1
    `)
    selectedDepartment = selected?.name ?? null
  }
  const keys = page.nextCursorKeys
  // Oversized names resume from the same member in the scoped directory without sending the name in a URL.
  const nextCursorKeys = keys && Buffer.byteLength(JSON.stringify(keys)) > 512 ? [keys[1]] : keys
  return {
    data: page.data.map(toPerson),
    nextCursorKeys,
    selectedDepartment: department || departmentKey ? selectedDepartment : null,
  }
}

/** The profile fields a count can break people down by, each read as the person's profile shows it. */
const GROUPED_COLUMNS = {
  department: sql`p.department`,
  division: sql`p.division`,
  costCenter: sql`p.cost_center`,
  employeeType: sql`p.employee_type`,
  location: sql`p.location`,
  timezone: PROFILE_TIMEZONE,
}

/** What a count breaks people down by: a profile field, or `manager` for each manager's direct reports. */
export type PeopleGroupField = keyof typeof GROUPED_COLUMNS | 'manager'

/** Values past this many are summed into `other`, so a long tail can't flood the result. */
const MAX_GROUPS = 50

type PeopleCount = {
  /** People in the scope. */
  total: number
  /**
   * The largest groups, largest first. A field's values group ignoring case and spacing, named by
   * their most common spelling; a manager's group is keyed by their ID and named by their name.
   */
  groups: { key: string; value: string; count: number }[]
  /** People in the scope with no value, or no manager the chart shows. */
  unset: number
  /** The groups past the largest {@link MAX_GROUPS} and the people in them, if there are any. */
  other: { values: number; people: number } | null
  /** People who would be in the scope but for its start dates, having no start date. */
  withoutStartDate: number
}

/**
 * Counts the people a listing with the same scope would list, from the same relations and
 * conditions, optionally broken down by `groupBy`.
 */
export async function countPeople(
  organizationId: string,
  { groupBy, ...peopleScope }: PeopleScope & { groupBy?: PeopleGroupField }
): Promise<PeopleCount> {
  const { underId } = peopleScope
  const value = !groupBy
    ? sql`NULL::text`
    : groupBy === 'manager'
      ? sql`manager.name`
      : tidied(GROUPED_COLUMNS[groupBy])
  const key = groupBy === 'manager' ? sql`manager."memberId"` : sql`lower(${value})`
  const joins =
    groupBy === 'manager'
      ? MANAGER_JOIN
      : groupBy === 'timezone'
        ? slackJoin(organizationId)
        : sql``
  const filters = and(...scopeFilters(peopleScope))
  const [row] = await db.execute<PeopleCount>(sql`
    WITH RECURSIVE ${identityRelations(organizationId)}, ${underId ? underRelations(underId) : sql``}
      ${profileRelations(underId ? sql`under_links` : sql`links`)},
    scoped AS (
      SELECT p.start_date, ${startedFilter(peopleScope) ?? sql`true`} AS started,
        ${key} AS key, ${value} AS value
      FROM people p ${joins} ${filters ? sql`WHERE ${filters}` : sql``}
    ),
    value_groups AS (
      SELECT key, mode() WITHIN GROUP (ORDER BY value COLLATE "C") AS value, count(*)::int AS count
      FROM scoped WHERE started AND key IS NOT NULL GROUP BY key
    ),
    ranked AS (
      SELECT g.*, row_number() OVER (ORDER BY count DESC, value COLLATE "C", key COLLATE "C") AS rank
      FROM value_groups g
    )
    SELECT count(*) FILTER (WHERE started)::int AS total,
      count(*) FILTER (WHERE started AND key IS NULL)::int AS unset,
      count(*) FILTER (WHERE start_date IS NULL)::int AS "withoutStartDate",
      coalesce((
        SELECT jsonb_agg(jsonb_build_object('key', key, 'value', value, 'count', count) ORDER BY rank)
        FROM ranked WHERE rank <= ${MAX_GROUPS}
      ), '[]'::jsonb) AS groups,
      (
        SELECT jsonb_build_object('values', count(*)::int, 'people', sum(count)::int)
        FROM ranked WHERE rank > ${MAX_GROUPS} HAVING count(*) > 0
      ) AS other
    FROM scoped
  `)
  if (!row) throw new Error('A people count returned no row')
  return row
}

/**
 * Whose departures a caller may see: everyone's, those of the people who reported to them at any
 * level, or no one's.
 */
export type DepartureAccess = 'all' | 'reported' | 'none'

/** A directory change as a caller may see it. */
export type PeopleChangeRecord = {
  id: string
  kind: (typeof peopleDirectoryChange.$inferSelect)['kind']
  /** A join of someone the directory listed before, which the caller may see left. */
  returned: boolean
  publishedAt: string
  /** The person's ID in the directory now; null once they are no longer in it. */
  personId: string | null
  /** For a change, and for a returned join, the fields that differ between `before` and `after`. */
  fields: DirectoryChangeField[] | null
  before: DirectorySnapshot | null
  after: DirectorySnapshot | null
}

type PeopleChangeRow = PeopleChangeRecord & {
  cursorAt: string
  counts: Partial<Record<PeopleChangeRecord['kind'], number>> | null
}

const PEOPLE_CHANGE_KEYS = [
  preciseTimestampKey<PeopleChangeRow>(sql`p.published_at`, (row) => row.cursorAt),
  textKey<PeopleChangeRow>(sql`p.id`, (row) => row.id),
]

/**
 * Changes since `since`, newest first, as `viewer` may see them. For a caller who can't see a
 * departure, someone who left and came back reads as the fields that differ, or not at all, and
 * someone who is gone never appears, even while only the chart has dropped them. The rule is
 * applied before filtering, counting and paging. Scoped by `underId`, a change counts when that
 * person is above the changed person now, was before or after a departure, join or manager change,
 * or was when the person left; by `managerId`, when they were the direct manager before or after
 * it. Filters match the details before or after.
 */
export async function listPeopleChanges(
  organizationId: string,
  {
    viewer,
    since,
    kinds,
    managerId,
    underId,
    cursorKeys,
    ...text
  }: Pick<PeopleScope, 'search' | 'fields' | 'managerId' | 'underId'> & {
    viewer: { userId: string; departures: DepartureAccess }
    since: Date
    kinds: readonly PeopleChangeRecord['kind'][]
    cursorKeys?: CursorKey[]
  }
): Promise<KeysetPage<PeopleChangeRecord> & { counts: PeopleChangeRow['counts'] }> {
  /** The person key of the directory person an account or directory ID names. */
  const keyOf = (personId: string) =>
    sql`(SELECT l.key FROM link_keys l WHERE ${isPerson(personId)} LIMIT 1)`
  const where = and(
    inArray(sql`p.kind`, [...kinds]),
    underId
      ? sql`(${keyOf(underId)} = ANY(p.managers)
          OR p.person_key IN (SELECT key FROM link_keys WHERE id IN (SELECT id FROM descendants)))`
      : undefined,
    managerId
      ? sql`${keyOf(managerId)} IN (p.before->>'managerKey', p.after->>'managerKey')`
      : undefined,
    ...textFilters(
      text,
      (field) => sql.raw(`p.before->>'${field}'`),
      (field) => sql.raw(`p.after->>'${field}'`)
    )
  )
  // A purge that lags or doesn't run never brings back changes past the retention window.
  const retained = new Date(Date.now() - DIRECTORY_CHANGE_RETENTION_DAYS * 86_400_000)
  const sinceTime = sql`${(since > retained ? since : retained).toISOString()}::timestamp`
  /** Whether the caller may see a departure of someone who then reported to `managers`. */
  const sees = (managers: string) =>
    viewer.departures === 'reported'
      ? sql`coalesce((SELECT key FROM caller) = ANY(${sql.raw(managers)}), false)`
      : sql.raw(`${viewer.departures === 'all'}`)
  const rows = await db.execute<PeopleChangeRow>(sql`
    WITH RECURSIVE ${identityRelations(organizationId)},
    ${underId ? sql`${descendantRelations(sql`SELECT l.id FROM links l WHERE ${isPerson(underId)} LIMIT 1`)},` : sql``}
    link_keys AS MATERIALIZED (
      SELECT l.id, l.member_id, l.directory_id, ${personKey('d')} AS key
      FROM links l JOIN ${peopleDirectoryEntry} d ON d.id = l.directory_id
    ),
    caller AS (
      SELECT key FROM link_keys WHERE member_id = (
        SELECT m.id FROM ${member} m WHERE m.organization_id = ${organizationId} AND m.user_id = ${viewer.userId} LIMIT 1
      ) LIMIT 1
    ),
    recent AS (
      SELECT c.*, last_value(c.kind) OVER person = 'left' AS gone,
        last_value(c.managers) OVER person AS latest_managers
      FROM ${peopleDirectoryChange} c
      WHERE c.organization_id = ${organizationId} AND c.published_at >= ${sinceTime}
      WINDOW person AS (PARTITION BY c.person_key ORDER BY c.published_at, c.id
        ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING)
    ),
    seen AS (
      SELECT r.*, ${sees('r.managers')} AS sees_own,
        r.departed_managers IS NOT NULL AND ${sees('r.departed_managers')} AS returned,
        r.departed_managers IS NOT NULL AND NOT ${sees('r.departed_managers')} AS hides_return,
        CASE WHEN r.gone THEN ${sees('r.latest_managers')}
          ELSE ${viewer.departures === 'all' ? sql`true` : sql`r.person_key IN (SELECT key FROM link_keys)`}
        END AS sees_person,
        CASE WHEN r.before IS NOT NULL AND r.after IS NOT NULL
          THEN ${changedFields('r.before', 'r.after')} END AS fields
      FROM recent r
    ),
    shown AS (
      SELECT s.id, s.person_key, s.published_at, s.before, s.after, s.fields, s.returned,
        -- A hidden return is scoped as the plain change it reads as, or its scope would reveal it.
        CASE WHEN s.hides_return AND 'manager' <> ALL(s.fields) THEN '{}'
          ELSE s.managers || coalesce(s.departed_managers, '{}') END
          || CASE WHEN s.gone THEN s.latest_managers ELSE '{}' END AS managers,
        CASE
          WHEN s.kind = 'left' THEN CASE WHEN s.sees_own THEN 'left' END
          WHEN NOT s.sees_person THEN NULL
          WHEN s.hides_return THEN CASE WHEN cardinality(s.fields) > 0 THEN 'changed' END
          ELSE s.kind
        END AS kind
      FROM seen s
    ),
    wanted AS MATERIALIZED (SELECT p.* FROM shown p WHERE ${where}),
    page AS MATERIALIZED (
      SELECT p.* FROM wanted p ${cursorKeys ? sql`WHERE ${resumeKeyset(PEOPLE_CHANGE_KEYS, cursorKeys, 'desc')}` : sql``}
      ORDER BY ${sql.join(keysetOrderBy(PEOPLE_CHANGE_KEYS, 'desc'), sql`, `)} LIMIT ${PAGE_SIZE + 1}
    ),
    listed AS (
      SELECT key, min(id) AS id FROM link_keys WHERE key IN (SELECT person_key FROM page) GROUP BY key
    )
    SELECT p.id, p.kind, p.returned, to_jsonb(p.fields) AS fields, p.before, p.after, listed.id AS "personId",
      to_char(p.published_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "publishedAt",
      ${preciseTimestampText(sql`p.published_at`)} AS "cursorAt",
      ${
        cursorKeys
          ? sql`NULL::jsonb`
          : sql`(SELECT jsonb_object_agg(kind, total) FROM (
              SELECT kind, count(*)::int AS total FROM wanted GROUP BY kind) totals)`
      } AS counts
    FROM page p LEFT JOIN listed ON listed.key = p.person_key
    ORDER BY ${sql.join(keysetOrderBy(PEOPLE_CHANGE_KEYS, 'desc'), sql`, `)}
  `)
  const page = keysetPage(PEOPLE_CHANGE_KEYS, rows, PAGE_SIZE)
  return {
    data: page.data.map(({ cursorAt, counts, ...change }) => change),
    nextCursorKeys: page.nextCursorKeys,
    counts: cursorKeys ? null : (rows[0]?.counts ?? {}),
  }
}

type Department = { name: string; count: number }

export async function listDepartments(
  organizationId: string,
  { search, offset = 0 }: { search?: string; offset?: number }
) {
  if (!Number.isSafeInteger(offset) || offset < 0)
    throw new OrchestrationError('validation', 'Invalid department page offset.')
  const term = search?.trim()
  const rows = await db.execute<Department>(sql`
    WITH ${identityRelations(organizationId)}, ${profileRelations()}
    SELECT p.department AS name, count(*)::int AS count FROM people p
    WHERE p.department IS NOT NULL ${term ? sql`AND ${searchFilter(sql`p.department`, term)}` : sql``}
    GROUP BY p.department ORDER BY count DESC, p.department LIMIT ${PAGE_SIZE + 1} OFFSET ${offset}
  `)
  return {
    data: rows.slice(0, PAGE_SIZE),
    nextOffset: rows.length > PAGE_SIZE ? offset + PAGE_SIZE : null,
  }
}

/** A directory person as an expert search names them. */
export type DirectoryIdentity = Pick<
  PersonRecord,
  | 'memberId'
  | 'name'
  | 'email'
  | 'title'
  | 'department'
  | 'costCenter'
  | 'division'
  | 'employeeType'
  | 'location'
  | 'slackUserId'
  | 'slackTeamId'
  | 'manager'
>

/**
 * The directory people behind verified contributor identities: by folded email, held by exactly
 * one person, and the email behind each Slack user ID of the organization's own workspaces.
 * Names never resolve: they are free text anyone can set.
 */
export async function resolveDirectoryIdentities(
  organizationId: string,
  {
    emails = [],
    slackUserIds = [],
  }: {
    emails?: readonly string[] | undefined
    slackUserIds?: readonly string[] | undefined
  }
) {
  const slackRows = slackUserIds.length
    ? await db
        .select({ slackUserId: peopleSlackIdentity.slackUserId, email: peopleSlackIdentity.email })
        .from(peopleSlackIdentity)
        .where(
          and(
            eq(peopleSlackIdentity.organizationId, organizationId),
            inArray(peopleSlackIdentity.slackUserId, [...slackUserIds])
          )
        )
    : []
  /** A Slack ID two workspaces give different people resolves to no one. */
  const slackEmails = new Map<string, string>()
  const conflicting = new Set<string>()
  for (const row of slackRows) {
    const email = normalizeEmail(row.email)
    const held = slackEmails.get(row.slackUserId)
    if (held !== undefined && held !== email) conflicting.add(row.slackUserId)
    else slackEmails.set(row.slackUserId, email)
  }
  for (const slackUserId of conflicting) slackEmails.delete(slackUserId)
  const wantedEmails = [...new Set([...emails, ...slackEmails.values()].map(normalizeEmail))]
  const rows = wantedEmails.length
    ? await db.execute<DirectoryIdentity & { foldedEmail: string }>(sql`
        WITH ${identityRelations(organizationId)}, ${profileRelations()}
        SELECT p.id AS "memberId", p.name, p.email, p.title, p.department, p.location,
          p.cost_center AS "costCenter", p.division, p.employee_type AS "employeeType",
          slack.slack_user_id AS "slackUserId", slack.slack_team_id AS "slackTeamId",
          to_jsonb(manager) AS manager, ${foldedEmail(sql`p.email`)} AS "foldedEmail"
        FROM people p ${personJoins(organizationId)}
        WHERE ${inArray(foldedEmail(sql`p.email`), wantedEmails)}
      `)
    : []
  /** An email two people share names neither of them. */
  const holders = new Map<string, DirectoryIdentity | null>()
  for (const { foldedEmail: email, ...person } of rows)
    holders.set(
      email,
      !holders.has(email) || holders.get(email)?.memberId === person.memberId ? person : null
    )
  const byEmail = new Map<string, DirectoryIdentity>()
  for (const [email, person] of holders) if (person) byEmail.set(email, person)
  return { byEmail, slackEmails }
}

export async function getPerson(
  executor: DbOrTx,
  organizationId: string,
  memberId: string
): Promise<PersonRecord | null> {
  const [row] = await executor.execute<PersonRow>(sql`
    WITH ${identityRelations(organizationId)}, ${profileRelations()}
    SELECT ${PERSON_FIELDS}
    FROM people p ${personJoins(organizationId)}
    WHERE p.id = ${memberId} OR p.directory_id = ${memberId} LIMIT 1
  `)
  return row ? toPerson(row) : null
}

/**
 * Resolves an account or directory ID once, then pages and traverses only that canonical person's
 * neighborhood. With `withOrgSize`, also counts everyone under the person at any depth, which walks
 * their whole org, so only callers that show the count ask for it.
 */
export async function getChartBranch(
  tx: DbTransaction,
  organizationId: string,
  focus: { memberId: string } | { userId: string },
  requestedPage: number,
  size: number,
  { withOrgSize = false }: { withOrgSize?: boolean } = {}
) {
  type BranchRow = {
    person: PersonRow
    chain: PersonSummary[]
    reports: (PersonSummary & { department: string | null; reportCount: number })[]
    totalReports: number
    /** Null unless `withOrgSize` was asked for. */
    orgSize: number | null
    page: number
  }
  const predicate =
    'memberId' in focus
      ? isPerson(focus.memberId)
      : sql`l.member_id = (SELECT m.id FROM ${member} m WHERE m.organization_id = ${organizationId} AND m.user_id = ${focus.userId} LIMIT 1)`
  const [row] = await tx.execute<BranchRow>(sql`
    WITH RECURSIVE ${identityRelations(organizationId)},
    focus AS (SELECT l.* FROM links l WHERE ${predicate} LIMIT 1),
    ${withOrgSize ? sql`${descendantRelations(sql`SELECT id FROM focus`)},` : sql``}
    native_ancestors(id, depth) AS (
      SELECT member_id, 0 FROM focus WHERE member_id IS NOT NULL
      UNION ALL
      SELECT p.manager_member_id, n.depth + 1 FROM native_ancestors n JOIN ${memberProfile} p ON p.member_id = n.id
      JOIN ${member} m ON m.id = p.manager_member_id AND m.organization_id = ${organizationId}
      WHERE n.depth < ${MAX_CHAIN_DEPTH}
    ),
    source_ancestors(id, parent, depth) AS (
      SELECT d.id, d.manager_external_id, 0 FROM directory d
      WHERE d.id = (SELECT directory_id FROM focus) OR d.member_id IN (SELECT id FROM native_ancestors)
      UNION ALL
      SELECT d.id, d.manager_external_id, a.depth + 1 FROM source_ancestors a
      CROSS JOIN LATERAL (
        SELECT d.id, d.manager_external_id FROM ${peopleDirectoryEntry} d
        WHERE d.organization_id = ${organizationId} AND d.external_id = a.parent AND ${visibleDirectoryEntry(organizationId)} LIMIT 1
      ) d WHERE a.depth < ${MAX_CHAIN_DEPTH}
    ),
    ancestor_links AS MATERIALIZED (
      SELECT l.id, l.manager_id FROM links l
      WHERE l.member_id IN (SELECT id FROM native_ancestors) OR l.directory_id IN (SELECT id FROM source_ancestors)
    ),
    chain(id, depth, path) AS (
      SELECT f.manager_id, 1, ARRAY[f.id, f.manager_id] FROM focus f
      WHERE f.manager_id IS NOT NULL
      UNION ALL
      SELECT l.manager_id, c.depth + 1, c.path || l.manager_id FROM chain c JOIN ancestor_links l ON l.id = c.id
      WHERE l.manager_id IS NOT NULL AND NOT l.manager_id = ANY(c.path) AND c.depth < ${MAX_CHAIN_DEPTH}
    ),
    direct AS (SELECT l.id, l.sort_name FROM links l JOIN focus f ON f.id = l.manager_id),
    pagination AS (
      SELECT count(*)::int AS total,
        least(${requestedPage}::int, greatest(1, ceil(count(*)::numeric / ${size})::int)) AS page
      FROM direct
    ),
    report_page AS (
      SELECT r.id FROM direct r ORDER BY r.sort_name, r.id LIMIT ${size} OFFSET (SELECT (page - 1) * ${size} FROM pagination)
    ),
    selected AS (SELECT id FROM focus UNION SELECT id FROM chain UNION SELECT id FROM report_page),
    selected_links AS MATERIALIZED (SELECT l.* FROM links l JOIN selected s ON s.id = l.id LIMIT ${1 + size + MAX_CHAIN_DEPTH}),
    ${profileRelations(sql`selected_links`)},
    person AS (
      SELECT ${PERSON_FIELDS} FROM people p JOIN focus f ON f.id = p.id
      ${personJoins(organizationId)}
    ),
    counts AS (
      SELECT r.id, count(l.id)::int AS total FROM report_page r LEFT JOIN links l ON l.manager_id = r.id GROUP BY r.id
    ),
    reports AS (
      SELECT ${SUMMARY_FIELDS}, p.department, c.total AS "reportCount" FROM people p JOIN counts c ON c.id = p.id
    )
    SELECT to_jsonb(person) AS person, pg.page, pg.total AS "totalReports",
      ${withOrgSize ? sql`(SELECT count(*)::int FROM descendants)` : sql`NULL::int`} AS "orgSize",
      coalesce((SELECT jsonb_agg(to_jsonb(s) ORDER BY c.depth) FROM chain c JOIN summaries s ON s."memberId" = c.id), '[]') AS chain,
      coalesce((SELECT jsonb_agg(to_jsonb(r) ORDER BY lower(r.name), r."memberId") FROM reports r), '[]') AS reports
    FROM person CROSS JOIN pagination pg
  `)
  return row ? { ...row, person: toPerson(row.person) } : null
}

/** The deepest reporting chain a graph read follows; anyone further down is listed after it. */
const MAX_GRAPH_DEPTH = 64
/** A graph node's text is cut to this length, and a longer image link is dropped, so a full graph stays small. */
const GRAPH_TEXT_MAX_LENGTH = 120
const GRAPH_IMAGE_MAX_LENGTH = 1024

type PeopleGraphPerson = PeopleGraph['people'][number]

/**
 * Everyone in the organization's reporting structure, at most {@link PEOPLE_GRAPH_MAX_PEOPLE}, read
 * from the same edges every chart read uses. Each level comes before the next, so a cut at the cap
 * drops the deepest people first and never keeps someone whose manager it dropped. A manager the
 * graph doesn't hold (suspended, or in a reporting loop the cut broke) reads as none.
 */
export async function getPeopleGraph(
  organizationId: string,
  viewerUserId: string
): Promise<PeopleGraph> {
  const rows = await db.execute<PeopleGraphPerson & { viewer: boolean }>(sql`
    WITH RECURSIVE ${identityRelations(organizationId)},
    graph_links AS MATERIALIZED (
      SELECT DISTINCT ON (l.id) l.id, l.member_id, l.directory_id, l.manager_id, l.sort_name
      FROM links l ORDER BY l.id
    ),
    levels(id, depth) AS (
      SELECT g.id, 0 FROM graph_links g
      WHERE g.manager_id IS NULL OR NOT EXISTS (SELECT 1 FROM graph_links m WHERE m.id = g.manager_id)
      UNION ALL
      SELECT g.id, v.depth + 1 FROM levels v JOIN graph_links g ON g.manager_id = v.id
      WHERE v.depth < ${MAX_GRAPH_DEPTH}
    ),
    ranked AS MATERIALIZED (
      SELECT g.*, v.depth FROM graph_links g
      LEFT JOIN (SELECT id, min(depth) AS depth FROM levels GROUP BY id) v ON v.id = g.id
      ORDER BY v.depth NULLS LAST, g.sort_name, g.id LIMIT ${PEOPLE_GRAPH_MAX_PEOPLE + 1}
    ),
    ${profileRelations(sql`ranked`)}
    SELECT p.id AS "memberId", p.manager_id AS "managerId", left(p.name, ${GRAPH_TEXT_MAX_LENGTH}) AS name,
      left(p.title, ${GRAPH_TEXT_MAX_LENGTH}) AS title, left(p.department, ${GRAPH_TEXT_MAX_LENGTH}) AS department,
      CASE WHEN length(p.image) <= ${GRAPH_IMAGE_MAX_LENGTH} THEN p.image END AS image,
      coalesce(p.user_id = ${viewerUserId}, false) AS viewer
    FROM people p ORDER BY p.depth NULLS LAST, p.sort_name, p.id
  `)
  const kept = rows.slice(0, PEOPLE_GRAPH_MAX_PEOPLE)
  const ids = new Set(kept.map((person) => person.memberId))
  return {
    people: kept.map(({ memberId, managerId, name, title, department, image }) => ({
      memberId,
      managerId: managerId && ids.has(managerId) ? managerId : null,
      name,
      title,
      department,
      image,
    })),
    truncated: rows.length > PEOPLE_GRAPH_MAX_PEOPLE,
    viewerId: kept.find((person) => person.viewer)?.memberId ?? null,
  }
}

/**
 * People the chart shows from the organization's directory with no manager who also lead no one,
 * read from the same reporting edges every chart read uses, so a leader at the top never counts.
 */
export async function countDirectoryPeopleWithoutManager(organizationId: string): Promise<number> {
  const [row] = await db.execute<{ count: number }>(sql`
    WITH ${identityRelations(organizationId)}
    SELECT count(DISTINCT l.directory_id)::int AS count FROM links l
    WHERE l.directory_id IS NOT NULL AND l.manager_id IS NULL
      AND NOT EXISTS (SELECT 1 FROM links r WHERE r.manager_id = l.id)
  `)
  return row?.count ?? 0
}

/**
 * Serializes profile writes in one organization for the rest of `tx`, so a reporting loop
 * can't be assembled from two writes that each checked a chain the other was changing.
 */
export async function lockProfiles(tx: DbTransaction, organizationId: string): Promise<void> {
  await withLockTimeout(tx, PROFILE_LOCK_TIMEOUT_MS, () =>
    acquireAdvisoryXactLock(tx, 'member_profiles', `member-profiles:${organizationId}`)
  )
}

/** Which of `memberIds` are active members of `organizationId`. */
export async function findActiveMembers(
  tx: DbTransaction,
  organizationId: string,
  memberIds: readonly string[]
): Promise<Set<string>> {
  if (!memberIds.length) return new Set()
  const rows = await tx
    .select({ id: member.id })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, organizationId),
        ACTIVE_USER,
        inArray(member.id, [...memberIds])
      )
    )
  return new Set(rows.map((row) => row.id))
}

/**
 * Whether `memberId` is `managerMemberId` or among the managers above them: the loop that making
 * `managerMemberId` the manager of `memberId` would close. Walks stored profiles without
 * revisiting anyone, so a loop already in the data can't trap it.
 */
export async function isInReportingChain(
  tx: DbTransaction,
  memberId: string,
  managerMemberId: string
): Promise<boolean> {
  const [row] = await tx.execute<{ found: boolean }>(sql`
    WITH RECURSIVE chain(member_id, path) AS (
      SELECT ${managerMemberId}::text, ARRAY[${managerMemberId}::text]
      UNION ALL
      SELECT p.manager_member_id, c.path || p.manager_member_id
      FROM chain c
      JOIN member_profile p ON p.member_id = c.member_id
      WHERE p.manager_member_id IS NOT NULL AND NOT p.manager_member_id = ANY(c.path)
    )
    SELECT EXISTS (SELECT 1 FROM chain WHERE member_id = ${memberId}) AS found
  `)
  return row?.found === true
}

/** One input row can name both a member and a manager. Ancestor-only links have a separate budget. */
const MAX_IMPORT_LOOKUP_ROWS = 2 * PEOPLE_IMPORT_MAX_ROWS

/**
 * Reads only the active members an import can match. The separate manager graph includes suspended
 * intermediates, but their email and profile fields never enter matching. UNION visits an ancestor
 * once even if several proposed managers share a chain or a legacy reporting line is cyclic.
 */
export async function listMemberProfiles(
  executor: DbOrTx,
  organizationId: string,
  emails: readonly string[],
  managerEmails: readonly string[]
) {
  const requested = [...new Set([...emails, ...managerEmails])]
  const managerAddresses = new Set(managerEmails)
  const query = executor
    .select({
      memberId: member.id,
      email: foldedEmail(user.email),
      title: memberProfile.title,
      department: memberProfile.department,
      location: memberProfile.location,
      startDate: memberProfile.startDate,
      managerMemberId: memberProfile.managerMemberId,
      hasProfile: sql<boolean>`${memberProfile.memberId} IS NOT NULL`,
      directoryManaged: sql<boolean>`EXISTS (SELECT 1 FROM ${peopleDirectoryEntry} d
        WHERE d.organization_id = ${organizationId} AND d.email = ${foldedEmail(user.email)} AND ${visibleDirectoryEntry(organizationId)}
          AND NOT EXISTS (
            SELECT 1 FROM ${member} other_member JOIN ${user} other_user ON other_user.id = other_member.user_id
            WHERE other_member.organization_id = ${organizationId} AND other_member.id <> ${member.id}
              AND ${foldedEmail(sql`other_user.email`)} = d.email
          ))`,
    })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .leftJoin(memberProfile, eq(memberProfile.memberId, member.id))
    .where(
      and(
        eq(member.organizationId, organizationId),
        ACTIVE_USER,
        inArray(foldedEmail(user.email), requested)
      )
    )
    .limit(MAX_IMPORT_LOOKUP_ROWS + 1)
  const rows = requested.length ? await query : []
  if (rows.length > MAX_IMPORT_LOOKUP_ROWS) {
    throw new OrchestrationError(
      'validation',
      'Too many matching member profiles. Split the import into smaller batches.'
    )
  }

  const members: PeopleImportMember[] = rows.map(
    ({ memberId, email, hasProfile, directoryManaged, ...profile }) => ({
      memberId,
      email,
      directoryManaged,
      profile: hasProfile ? profile : null,
    })
  )
  const parentByAddress = new Map<string, string | null>()
  for (const row of rows) {
    if (managerAddresses.has(row.email)) {
      parentByAddress.set(row.email, parentByAddress.has(row.email) ? null : row.managerMemberId)
    }
  }
  const parents = [...new Set(parentByAddress.values())].filter((id) => id !== null)
  const managerLinks = parents.length
    ? await executor.execute<{ memberId: string; managerMemberId: string | null }>(sql`
        WITH RECURSIVE lineage(member_id, manager_member_id) AS (
          SELECT m.id, p.manager_member_id FROM ${member} m
          LEFT JOIN ${memberProfile} p ON p.member_id = m.id
          WHERE m.organization_id = ${organizationId} AND ${inArray(sql`m.id`, parents)}
          UNION
          SELECT m.id, p.manager_member_id FROM lineage l
          JOIN ${member} m ON m.id = l.manager_member_id AND m.organization_id = ${organizationId}
          LEFT JOIN ${memberProfile} p ON p.member_id = m.id
        )
        SELECT member_id AS "memberId", manager_member_id AS "managerMemberId"
        FROM lineage LIMIT ${MAX_IMPORT_LOOKUP_ROWS + 1}
      `)
    : []
  if (managerLinks.length > MAX_IMPORT_LOOKUP_ROWS) {
    throw new OrchestrationError(
      'validation',
      'The managers in this import span too many reporting lines. Import smaller batches of managers or update reporting lines separately.'
    )
  }
  return { members, managerLinks }
}

/** Writes complete profiles, creating them for members who had none. */
export async function upsertProfiles(
  tx: DbTransaction,
  profiles: readonly (MemberProfileFields & { memberId: string })[],
  updatedBy: string
): Promise<void> {
  const updatedAt = new Date()
  for (let start = 0; start < profiles.length; start += UPSERT_CHUNK_SIZE) {
    await tx
      .insert(memberProfile)
      .values(
        profiles
          .slice(start, start + UPSERT_CHUNK_SIZE)
          .map((profile) => ({ ...profile, updatedBy, updatedAt }))
      )
      .onConflictDoUpdate({
        target: memberProfile.memberId,
        set: {
          title: sql`excluded.title`,
          department: sql`excluded.department`,
          location: sql`excluded.location`,
          startDate: sql`excluded.start_date`,
          managerMemberId: sql`excluded.manager_member_id`,
          updatedBy: sql`excluded.updated_by`,
          updatedAt: sql`excluded.updated_at`,
        },
      })
  }
}
