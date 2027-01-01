/**
 * The plans the Workspaces drill-down reads get in PostgreSQL, proven on the exact SQL the
 * analytics queries send: every read narrowed to one workspace over a `created_at` window is an
 * index-only scan of `usage_log_workspace_created_at_cost_idx`, bounded by that workspace's rows
 * in the window, whether the workspace holds a sliver of its organization's usage or nearly all
 * of it. Every other index leaves the workspace or the entity to a heap fetch per matched row.
 */
import { db } from '@sim/db'
import { usageLog, user, workflow, workspace } from '@sim/db/schema'
import { explainCaptured, type PlanNode } from '@sim/db/testing/explain'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, getTableName, inArray, type SQL, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { buildUsageAnalyticsScope } from '@/lib/billing/core/usage-analytics'
import {
  readUsageBreakdown,
  readUsageBreakdownOverTime,
} from '@/lib/billing/core/usage-analytics-queries'

const COVERING_INDEX = 'usage_log_workspace_created_at_cost_idx'

const member = generateId()
const organization = { type: 'organization', id: `org-${generateId()}` } as const
const otherOrganization = `org-${generateId()}`
const workspaces = { dominant: generateId(), minor: generateId(), other: generateId() }
const workflowIds = [generateId(), generateId(), generateId()]
const anchor = new Date('2026-06-01T00:00:00Z')
const window = {
  kind: 'range',
  from: new Date(anchor.getTime() - 30 * 24 * 60 * 60 * 1000),
  to: anchor,
} as const

/** The organization's rows {@link seedLedger} puts in the window: in each workspace, and in all. */
const WINDOW_ROWS = { dominant: 16_200, minor: 2_700, organization: 18_900 } as const

/**
 * Ledger rows a minute apart over sixty days. The organization's rows go mostly to the dominant
 * workspace and an eighth to the minor one, and an unrelated organization's workspace holds as
 * many again, so a scan bounded by the organization or by the whole window is never the cheap
 * one. The minor workspace also carries rows billed to its creator before it joined the
 * organization, which the drill-down must skip.
 */
async function seedLedger() {
  const [{ seeded }] = await db.execute<{ seeded: string }>(sql`
    WITH inserted AS (INSERT INTO ${usageLog} (id, user_id, category, source, description, cost,
      billing_entity_type, billing_entity_id, billing_period_start, billing_period_end,
      workspace_id, workflow_id, created_at)
    SELECT 'ul_plan_' || n || '_' || ${member}, ${member}, 'fixed',
      (ARRAY['workflow', 'copilot', 'wand']::usage_log_source[])[1 + n % 3], 'run', 0.01,
      CASE WHEN n % 16 = 15 THEN 'user' ELSE 'organization' END::billing_entity_type,
      CASE WHEN n % 16 = 15 THEN ${member} WHEN n % 2 = 0 THEN ${otherOrganization}
        ELSE ${organization.id} END,
      timestamp '2026-03-01', timestamp '2026-07-01',
      CASE WHEN n % 2 = 0 THEN ${workspaces.other} WHEN n % 16 IN (7, 15) THEN ${workspaces.minor}
        ELSE ${workspaces.dominant} END,
      CASE WHEN n % 2 = 1 AND n % 5 < 3 THEN (ARRAY[${workflowIds[0]}, ${workflowIds[1]},
        ${workflowIds[2]}])[1 + n % 3] END,
      ${anchor.toISOString()}::timestamp - n * interval '1 minute'
    FROM generate_series(1, 86400) AS n
    RETURNING 1)
    SELECT pg_current_xact_id()::text AS seeded FROM inserted LIMIT 1`)
  const holders = await awaitSnapshotsAfter(seeded)
  // A plain VACUUM leaves two kinds of page unmarked: one another process has pinned at that moment
  // (FREEZE waits for it instead), and one still holding rows earlier files deleted, because with
  // under 2% of pages affected it skips index cleanup (INDEX_CLEANUP ON forces it).
  await db.execute(sql`VACUUM (FREEZE, INDEX_CLEANUP ON, ANALYZE) ${usageLog}`)
  const [pages] = await db.execute<{ relpages: number; relallvisible: number }>(sql`
    SELECT relpages, relallvisible FROM pg_class WHERE oid = ${getTableName(usageLog)}::regclass`)
  expect(
    pages.relallvisible,
    `VACUUM left usage_log pages not all-visible; sessions at or before the seed: ${JSON.stringify(holders)}`
  ).toBe(pages.relpages)
}

/**
 * An index-only scan skips the heap only on pages VACUUM marked all-visible, and VACUUM marks none
 * while a session in this database holds a snapshot whose xmin is at or before the seed.
 * Autovacuum's ANALYZE of another table holds one while it runs. A new snapshot's xmin is the
 * oldest transaction running in any database, so wait until no snapshot here and no transaction
 * anywhere is that old; after that none can be. Gives up after 10 s and returns who is left, since
 * autovacuum's own VACUUM shows an old xmin that VACUUM ignores; the all-visible check decides.
 */
async function awaitSnapshotsAfter(xid: string) {
  const deadline = Date.now() + 10_000
  for (;;) {
    const holders = await db.execute<Record<string, unknown>>(sql`
      SELECT pid, datname, backend_type, state, backend_xmin, backend_xid, xact_start,
        left(query, 200) AS query
      FROM pg_stat_activity
      WHERE pid <> pg_backend_pid() AND (
        (datname = current_database() AND age(backend_xmin) >= age(xid(${xid}::xid8)))
        OR age(backend_xid) >= age(xid(${xid}::xid8)))`)
    if (holders.length === 0 || Date.now() > deadline) return holders
    await sleep(50)
  }
}

const coveringScan = (nodes: PlanNode[]) =>
  nodes.find((node) => node['Index Name'] === COVERING_INDEX)

/** The rows a scan read in all its loops: those it returned and those its filter dropped. */
const rowsRead = (scan?: PlanNode) =>
  ((scan?.['Actual Rows'] ?? 0) + (scan?.['Rows Removed by Filter'] ?? 0)) *
  (scan?.['Actual Loops'] ?? 0)

/** The plan PostgreSQL chose, shown when a read does not use the index expected of it. */
const describePlan = (nodes: PlanNode[]) =>
  JSON.stringify(nodes.map((node) => [node['Node Type'], node['Index Name']]))

describe('Workspaces drill-down plans in PostgreSQL', () => {
  beforeAll(async () => {
    assertDisposableTestDatabaseUrl(process.env.DATABASE_URL ?? '')
    const now = new Date()
    await db.insert(user).values({
      id: member,
      name: 'Plan fixture',
      email: `${member}@fixture.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(
      db,
      Object.values(workspaces).map((id) => ({
        id,
        name: 'Plan fixture',
        ownerId: member,
        billedAccountUserId: member,
      }))
    )
    await db.insert(workflow).values(
      workflowIds.map((id, index) => ({
        id,
        userId: member,
        workspaceId: workspaces.dominant,
        name: `Plan fixture ${index}`,
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await seedLedger()
  })

  afterAll(async () => {
    await db.delete(usageLog).where(eq(usageLog.userId, member))
    await deleteWorkspaceFixture(db, inArray(workspace.id, Object.values(workspaces)))
    await db.delete(user).where(eq(user.id, member))
  })

  const reads: [string, (scope: SQL[]) => Promise<unknown>][] = [
    [
      'source series',
      (scope) => readUsageBreakdownOverTime(scope, 'source', 'America/Los_Angeles', 'hour'),
    ],
    [
      'member series',
      (scope) => readUsageBreakdownOverTime(scope, 'member', 'America/Los_Angeles', 'hour'),
    ],
    ['workflow ranking', (scope) => readUsageBreakdown(scope, 'workflow')],
  ]

  it.each(
    (['dominant', 'minor'] as const).flatMap((share) =>
      reads.map(([label, read]) => ({ label, share, read }))
    )
  )(
    'reads the $label of the $share workspace index-only from its rows in the window',
    async ({ share, read }) => {
      const scope = buildUsageAnalyticsScope(organization, window, workspaces[share])
      const nodes = await explainCaptured(db, () => read(scope), { analyze: true })
      const scan = coveringScan(nodes)
      expect(scan?.['Node Type'], describePlan(nodes)).toBe('Index Only Scan')
      expect(scan?.['Index Cond']).toMatch(/^\(\(workspace_id = .+\) AND \(created_at >= .+\)/)
      expect(rowsRead(scan), describePlan(nodes)).toBeGreaterThan(0)
      expect(rowsRead(scan), describePlan(nodes)).toBeLessThanOrEqual(WINDOW_ROWS[share])
    }
  )

  it('reads the organization-wide workflow ranking index-only from its rows with a workflow', async () => {
    const scope = buildUsageAnalyticsScope(organization, window)
    const nodes = await explainCaptured(db, () => readUsageBreakdown(scope, 'workflow'), {
      analyze: true,
    })
    const scan = nodes.find(
      (node) => node['Index Name'] === 'usage_log_billing_entity_workflow_created_at_idx'
    )
    expect(scan?.['Node Type'], describePlan(nodes)).toBe('Index Only Scan')
    expect(scan?.['Index Cond']).toMatch(/billing_entity_id = .+\) AND \(created_at >= /)
    expect(rowsRead(scan), describePlan(nodes)).toBeGreaterThan(0)
    expect(rowsRead(scan), describePlan(nodes)).toBeLessThanOrEqual(WINDOW_ROWS.organization)
  })
})
