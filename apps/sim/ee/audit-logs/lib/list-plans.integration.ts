/**
 * The plans an organization's audit log must get, proven on the exact SQL its listing and its data
 * drain send: one keyset scan of an organization index, directly under the limit that stops it
 * after a page, never a collect-and-sort of the organization's history. A listing narrowed to one
 * actor, resource or workspace must not walk that history either, however old its matches are.
 *
 * No bound is promised for a resource type, an actor email or a search: none has an index in the
 * listing's order, so one with few or only old matches may read the organization's whole log.
 */
import { db } from '@sim/db'
import { auditLog, user, workspace } from '@sim/db/schema'
import { explainCaptured, type PlanNode } from '@sim/db/testing/explain'
import { captureQueries } from '@sim/db/testing/statements'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray, like, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { type AuditLogFilterParams, queryAuditLogs } from '@/lib/audit-logs/query'
import { auditLogsSource } from '@/ee/data-drains/lib/sources/audit-logs'

const organizationId = generateId()
const memberId = generateId()
const departedId = generateId()
const veteranId = generateId()
const oldWorkspaceId = generateId()
const oldResourceId = generateId()
const idPrefix = `audit_plan_${generateId()}_`
const UNCOMMON_ACTION = 'organization.updated'

const OLD_ENTRIES = 400

const position = { createdAt: '2026-01-01T03:00:00.000Z', id: `${idPrefix}~` }
const cursor = Buffer.from(JSON.stringify(position)).toString('base64')

/** The scans that a page limit stops directly, with no sort in between. */
const limitedScans = (nodes: PlanNode[]) =>
  nodes.filter((node) => node['Node Type'] === 'Limit').map((node) => node.Plans?.[0])

/** Audit rows the statement fetched, whether it kept them or not. */
const rowsRead = (nodes: PlanNode[]) =>
  nodes
    .filter((node) => node['Relation Name'] === 'audit_log')
    .reduce(
      (total, node) =>
        total +
        ((node['Actual Rows'] ?? 0) + (node['Rows Removed by Filter'] ?? 0)) *
          (node['Actual Loops'] ?? 0),
      0
    )

const NARROWED: [string, AuditLogFilterParams][] = [
  ['an actor', { actorId: veteranId }],
  ['a resource', { resourceId: oldResourceId }],
  ['a resource and its type', { resourceType: 'workflow', resourceId: oldResourceId }],
  ['a workspace', { workspaceId: oldWorkspaceId }],
]

const LISTINGS: [string, AuditLogFilterParams, { includeDeparted?: boolean; cursor?: string }][] = [
  ['no filter, current members', {}, {}],
  ['no filter, departed members included', {}, { includeDeparted: true }],
  ['no filter, after a cursor', {}, { cursor }],
  ['a start date', { startDate: '2026-01-01T01:00:00.000Z' }, {}],
  [
    'a date range, after a cursor',
    { startDate: '2026-01-01T01:00:00.000Z', endDate: '2026-01-01T04:00:00.000Z' },
    { includeDeparted: true, cursor },
  ],
  ['a resource type most entries have', { resourceType: 'workflow' }, { includeDeparted: true }],
  ['a search most entries match', { search: 'workflow' }, { includeDeparted: true }],
  ['an uncommon action', { action: UNCOMMON_ACTION }, { includeDeparted: true }],
  [
    'an uncommon action and a start date, after a cursor',
    { action: UNCOMMON_ACTION, startDate: '2026-01-01T01:00:00.000Z' },
    { includeDeparted: true, cursor },
  ],
]

describe('organization audit-log plans in PostgreSQL', () => {
  beforeAll(async () => {
    assertDisposableTestDatabaseUrl(process.env.DATABASE_URL ?? '')
    await db.insert(user).values(
      [memberId, departedId, veteranId].map((id) => ({
        id,
        name: 'Audit plan fixture',
        email: `${id}@audit-plan.test`,
        emailVerified: true,
        createdAt: new Date(),
        updatedAt: new Date(),
      }))
    )
    await insertWorkspaceFixture(db, {
      id: oldWorkspaceId,
      name: 'Audit plan fixture',
      ownerId: memberId,
      billedAccountUserId: memberId,
    })
    // Half the table is one organization's, written mostly by a departed member, so collecting and
    // sorting its history costs far more than a scan that stops at a page, even one that passes
    // over departed rows to fill it. One entry in 40 is of an uncommon action, enough to fill
    // several pages. The organization's first OLD_ENTRIES are the only ones of one actor, resource
    // and workspace: enough that the planner, expecting them spread evenly, would rather walk the
    // whole log for a page of them than sort them.
    await db.execute(sql`
      INSERT INTO ${auditLog} (id, organization_id, workspace_id, actor_id, action, resource_type,
        resource_id, created_at)
      SELECT ${idPrefix} || n,
        CASE WHEN n % 2 = 0 THEN ${organizationId} ELSE 'other-organization-' || (n % 400) END,
        CASE WHEN n % 2 = 0 AND n <= ${2 * OLD_ENTRIES}::int THEN ${oldWorkspaceId} END,
        CASE WHEN n % 2 = 0 AND n <= ${2 * OLD_ENTRIES}::int THEN ${veteranId} WHEN n % 10 = 0 THEN ${memberId} ELSE ${departedId} END,
        CASE WHEN n % 40 IN (0, 1) THEN ${UNCOMMON_ACTION} ELSE 'workflow.updated' END,
        'workflow',
        CASE WHEN n % 2 = 0 AND n <= ${2 * OLD_ENTRIES}::int THEN ${oldResourceId} ELSE 'resource-' || n END,
        timestamp '2026-01-01' + n * interval '1 second'
      FROM generate_series(1, 20000) AS n`)
    await db.execute(sql`VACUUM ANALYZE ${auditLog}`)
  })

  afterAll(async () => {
    await db.delete(auditLog).where(like(auditLog.id, `${idPrefix}%`))
    await deleteWorkspaceFixture(db, eq(workspace.id, oldWorkspaceId))
    await db.delete(user).where(inArray(user.id, [memberId, departedId, veteranId]))
  })

  it.each(LISTINGS)(
    'lists newest first through an organization index and stops after a page (%s)',
    async (_label, filters, { includeDeparted = false, cursor }) => {
      const nodes = await explainCaptured(db, () =>
        queryAuditLogs(
          { organizationId, orgMemberIds: [memberId], includeDeparted },
          filters,
          50,
          cursor
        )
      )
      const [scan] = limitedScans(nodes)
      expect(scan).toMatchObject({
        'Node Type': 'Index Scan',
        'Scan Direction': 'Backward',
        'Index Name': filters.action
          ? 'audit_log_organization_action_created_at_id_idx'
          : 'audit_log_organization_created_at_id_idx',
      })
      expect(scan?.['Index Cond']).toMatch(/organization_id = /)
      if (filters.action) expect(scan?.['Index Cond']).toMatch(/action = /)
      if (filters.startDate) expect(scan?.['Index Cond']).toMatch(/date_trunc\(.*\) >= /)
      if (filters.endDate) expect(scan?.['Index Cond']).toMatch(/date_trunc\(.*\) <= /)
      if (cursor) expect(scan?.['Index Cond']).toMatch(/ROW\(date_trunc/)
    }
  )

  it.each(NARROWED)(
    'reaches old matches without walking the organization (%s)',
    async (_label, filters) => {
      const nodes = await explainCaptured(
        db,
        async () => {
          const page = await queryAuditLogs(
            { organizationId, orgMemberIds: [], includeDeparted: true },
            filters,
            50
          )
          expect(page.data).toHaveLength(50)
        },
        { analyze: true }
      )
      expect(rowsRead(nodes)).toBeGreaterThan(50)
      expect(rowsRead(nodes)).toBeLessThanOrEqual(OLD_ENTRIES)
    }
  )

  it.each([
    ['from the start', null],
    ['after a cursor', JSON.stringify({ ts: position.createdAt, id: position.id })],
  ])('drains oldest first through the same index and stops after a page (%s)', async (_, from) => {
    // The page is read inside a transaction, so its statement is captured there and explained alone.
    const queries = await captureQueries(db, async () => {
      const pages = auditLogsSource.pages({
        organizationId,
        cursor: from,
        chunkSize: 50,
        signal: new AbortController().signal,
      })
      for await (const _page of pages) break
    })
    const page = queries.find(({ query }) => /octet_length/.test(query))
    if (!page) throw new Error('The drain read no page')
    const nodes = await explainCaptured(db, async () => {
      await db.$client.unsafe(page.query, page.params)
    })
    const [scan] = limitedScans(nodes)
    expect(scan).toMatchObject({
      'Node Type': 'Index Scan',
      'Scan Direction': 'Forward',
      'Index Name': 'audit_log_organization_created_at_id_idx',
    })
    expect(scan?.['Index Cond']).toMatch(/organization_id = /)
    if (from) expect(scan?.['Index Cond']).toMatch(/ROW\(date_trunc/)
  })
})
