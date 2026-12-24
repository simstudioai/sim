import { db } from '@sim/db'
import { auditLog, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  type AuditLogFilterParams,
  type AuditLogScope,
  queryAuditLogs,
} from '@/lib/audit-logs/query'

const organizationId = generateId()
const otherOrganizationId = generateId()
const memberId = generateId()
const departedId = generateId()
const workspaceA = generateId()
const workspaceB = generateId()
const workspaceIds = [workspaceA, workspaceB]

/**
 * Where an entry was written: only the stored organization places it, whatever its workspace, its
 * metadata or its resource say. Neither workspace is in an organization now, as if both had moved.
 */
const PLACEMENTS = [
  { organizationId, workspaceId: workspaceA, resourceId: 'workflow-a' },
  { organizationId, workspaceId: workspaceB, resourceId: 'workflow-b' },
  { organizationId, workspaceId: null, resourceId: organizationId },
  { organizationId: otherOrganizationId, workspaceId: workspaceA, resourceId: 'workflow-a' },
  { organizationId: otherOrganizationId, workspaceId: null, resourceId: organizationId },
  { organizationId: null, workspaceId: workspaceB, resourceId: 'workflow-b' },
]
const ACTORS = [memberId, departedId, null]

const idPrefix = generateId()
const rows = Array.from({ length: 84 }, (_, index) => {
  const placement = PLACEMENTS[index % PLACEMENTS.length]
  return {
    ...placement,
    id: `${idPrefix}-${String(index).padStart(2, '0')}`,
    index,
    actorId: ACTORS[Math.floor(index / PLACEMENTS.length) % ACTORS.length],
    action: index % 4 === 0 ? 'workflow.deployed' : 'workflow.updated',
    resourceType: placement.resourceId === organizationId ? 'organization' : 'workflow',
    resourceName: index % 5 === 0 ? 'Quarterly report' : 'Fixture resource',
    metadata: { organizationId, fixture: 'x'.repeat(200) },
  }
})
type Row = (typeof rows)[number]
const fixtureIds = rows.map((row) => row.id)

/**
 * The fixture clock: four rows per millisecond, 100µs apart and written in descending id order, so
 * a listing that ordered by the stored time instead of the millisecond and the id would differ.
 */
const millisecondOf = (row: Row) => Math.floor(row.index / 4)
const microsecondsOf = (row: Row) => (3 - (row.index % 4)) * 100
const millisecond = (offset: number) =>
  new Date(Date.UTC(2026, 0, 1, 12, 0, 0, offset)).toISOString()

/** The listing's contract: the matching rows stored with the organization, newest first. */
function expectedIds(scope: AuditLogScope, matches: (row: Row) => boolean) {
  return rows
    .filter(
      (row) =>
        row.organizationId === scope.organizationId &&
        (scope.includeDeparted ||
          row.actorId === null ||
          scope.orgMemberIds.includes(row.actorId)) &&
        matches(row)
    )
    .map((row) => row.id)
    .reverse()
}

async function paginate(
  scope: AuditLogScope,
  filters: AuditLogFilterParams,
  limit: number,
  maxBytes?: number
) {
  const seen: string[] = []
  let cursor: string | undefined
  for (let page = 0; page <= rows.length; page++) {
    const result = await queryAuditLogs(scope, filters, limit, cursor, maxBytes)
    expect(result.truncated ?? false).toBe(false)
    seen.push(...result.data.map((row) => row.id))
    if (!result.nextCursor) return seen
    cursor = result.nextCursor
  }
  throw new Error('pagination did not terminate')
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [memberId, departedId].map((id) => ({
      id,
      name: 'Audit scope fixture',
      email: `${id}@audit-scope.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(
    db,
    workspaceIds.map((id) => ({
      id,
      name: 'Audit scope fixture',
      ownerId: memberId,
      billedAccountUserId: memberId,
    }))
  )
  await db.insert(auditLog).values(rows.map(({ index: _index, ...row }) => row))
  for (const row of rows) {
    await db
      .update(auditLog)
      .set({
        createdAt: sql`timestamp '2026-01-01 12:00:00' + ${millisecondOf(row)} * interval '1 millisecond' + ${microsecondsOf(row)} * interval '1 microsecond'`,
      })
      .where(eq(auditLog.id, row.id))
  }
}, 30_000)

afterAll(async () => {
  await db.delete(auditLog).where(inArray(auditLog.id, fixtureIds))
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  await db.delete(user).where(inArray(user.id, [memberId, departedId]))
  await db.$client.end()
})

const startsAt = (offset: number) => (row: Row) => millisecondOf(row) >= offset
/** An end bound is an instant: of its own millisecond, only the row at exactly that time counts. */
const endsAt = (offset: number) => (row: Row) =>
  millisecondOf(row) < offset || (millisecondOf(row) === offset && microsecondsOf(row) === 0)

const FILTERS: { label: string; filters: AuditLogFilterParams; matches: (row: Row) => boolean }[] =
  [
    { label: 'no filter', filters: {}, matches: () => true },
    { label: 'a start date', filters: { startDate: millisecond(8) }, matches: startsAt(8) },
    { label: 'an end date', filters: { endDate: millisecond(13) }, matches: endsAt(13) },
    {
      label: 'a date range',
      filters: { startDate: millisecond(3), endDate: millisecond(13) },
      matches: (row) => startsAt(3)(row) && endsAt(13)(row),
    },
    {
      label: 'an action and a start date',
      filters: { action: 'workflow.deployed', startDate: millisecond(8) },
      matches: (row) => row.action === 'workflow.deployed' && startsAt(8)(row),
    },
    {
      label: 'a resource type',
      filters: { resourceType: 'organization' },
      matches: (row) => row.resourceType === 'organization',
    },
    {
      label: 'a resource',
      filters: { resourceId: 'workflow-a' },
      matches: (row) => row.resourceId === 'workflow-a',
    },
    {
      label: 'an actor',
      filters: { actorId: memberId },
      matches: (row) => row.actorId === memberId,
    },
    {
      label: 'a workspace',
      filters: { workspaceId: workspaceA },
      matches: (row) => row.workspaceId === workspaceA,
    },
    {
      label: 'a search',
      filters: { search: 'quarterly' },
      matches: (row) => row.resourceName === 'Quarterly report',
    },
  ]

describe('queryAuditLogs scope against real Postgres', () => {
  it.each(
    FILTERS.flatMap((filter) => [
      { ...filter, includeDeparted: false },
      { ...filter, includeDeparted: true },
    ])
  )(
    'pages through exactly the entries stored with the organization ($label, departed included: $includeDeparted)',
    async ({ includeDeparted, filters, matches }) => {
      const scope = { organizationId, orgMemberIds: [memberId], includeDeparted }
      const expected = expectedIds(scope, matches)
      expect(expected.length).toBeGreaterThan(0)

      for (const limit of [1, 3, 100]) {
        expect(await paginate(scope, filters, limit)).toEqual(expected)
        expect(await paginate(scope, filters, limit, 1_000_000)).toEqual(expected)
      }
    }
  )

  it('lists only actor-less entries when the organization has no current members', async () => {
    const scope = { organizationId, orgMemberIds: [], includeDeparted: false }
    const expected = expectedIds(scope, () => true)
    expect(expected.length).toBeGreaterThan(0)
    expect(await paginate(scope, {}, 100)).toEqual(expected)
  })
})
