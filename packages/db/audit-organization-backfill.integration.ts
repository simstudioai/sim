import { backfillAuditOrganizations } from '@sim/db/audit-organization-backfill'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const ENTRIES = {
  owned: { workspace_id: 'ws-org' },
  personal: { workspace_id: 'ws-personal' },
  deletedWorkspace: { workspace_id: null, resource_type: 'workspace', resource_id: 'gone' },
  namedInMetadata: { workspace_id: null, metadata: { organizationId: 'org-2' } },
  organizationResource: { workspace_id: null, resource_type: 'organization', resource_id: 'org-3' },
  alreadyStored: { workspace_id: 'ws-org', organization_id: 'org-before-move' },
  writtenSince: { workspace_id: 'ws-org', created_at: '2026-06-02' },
} as const
const writtenBefore = new Date('2026-06-01T00:00:00Z')

/** The audit organization backfill against an isolated copy of its tables. */
describe('storing the organization of older audit entries', () => {
  let sql: Sql
  let admin: Sql
  const schemaName = `audit_org_${generateId().replaceAll('-', '')}`

  beforeAll(async () => {
    const databaseUrl = readTestDatabaseUrl()
    admin = postgres(databaseUrl, { max: 1, onnotice: () => undefined })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    await admin.unsafe(
      `CREATE TABLE "${schemaName}".audit_log (LIKE public.audit_log INCLUDING DEFAULTS INCLUDING INDEXES)`
    )
    await admin.unsafe(
      `CREATE TABLE "${schemaName}".workspace (id text PRIMARY KEY, organization_id text)`
    )
    sql = postgres(databaseUrl, {
      max: 1,
      connection: { search_path: schemaName },
      onnotice: () => undefined,
    })
    await sql`INSERT INTO workspace VALUES ('ws-org', 'org-1'), ('ws-personal', NULL)`
  })

  afterAll(async () => {
    await sql?.end()
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end()
    }
  })

  beforeEach(async () => {
    await sql`TRUNCATE audit_log`
    for (const [id, entry] of Object.entries(ENTRIES)) {
      await sql`INSERT INTO audit_log ${sql({
        id,
        action: 'test',
        resource_type: 'workspace',
        created_at: '2026-01-01',
        ...entry,
        metadata: sql.json('metadata' in entry ? entry.metadata : {}),
      })}`
    }
  })

  async function storedOrganizations() {
    const rows = await sql<{ id: string; organization_id: string | null }[]>`
      SELECT id, organization_id FROM audit_log WHERE id NOT LIKE 'bulk-%'`
    return Object.fromEntries(rows.map((row) => [row.id, row.organization_id]))
  }

  const FILLED = {
    owned: 'org-1',
    personal: null,
    deletedWorkspace: null,
    namedInMetadata: 'org-2',
    organizationResource: 'org-3',
    alreadyStored: 'org-before-move',
    writtenSince: null,
  }

  it('fills each entry as a new one is written, and never changes a stored organization', async () => {
    expect(await backfillAuditOrganizations(sql, { writtenBefore, pauseMs: 0 })).toMatchObject({
      done: true,
      updated: 3,
    })
    expect(await storedOrganizations()).toEqual(FILLED)
    expect(await backfillAuditOrganizations(sql, { writtenBefore, pauseMs: 0 })).toMatchObject({
      done: true,
      updated: 0,
    })
  })

  it('stops at its deadline and finishes from the block it returned', async () => {
    await sql`INSERT INTO audit_log (id, workspace_id, action, resource_type, created_at)
      SELECT 'bulk-' || n, 'ws-org', 'test', 'workspace', '2026-01-01' FROM generate_series(1, 2000) AS n`

    const stopped = await backfillAuditOrganizations(sql, {
      writtenBefore,
      batchBlocks: 1,
      pauseMs: 500,
      deadline: Date.now() + 250,
    })
    expect(stopped).toMatchObject({ done: false, stoppedBy: 'deadline' })
    expect(stopped.nextBlock).toBeGreaterThan(0)

    const resumed = await backfillAuditOrganizations(sql, {
      writtenBefore,
      startBlock: stopped.nextBlock,
      batchBlocks: 3,
      pauseMs: 0,
    })
    expect(resumed.done).toBe(true)
    expect(stopped.updated + resumed.updated).toBe(2003)
    expect(await storedOrganizations()).toEqual(FILLED)
  })

  it('returns the batch Postgres cancelled as the place to resume', async () => {
    const holder = await admin.reserve()
    try {
      await holder`BEGIN`
      await holder.unsafe(`SELECT id FROM "${schemaName}".audit_log WHERE id = 'owned' FOR UPDATE`)
      expect(await backfillAuditOrganizations(sql, { writtenBefore, pauseMs: 0 })).toMatchObject({
        done: false,
        stoppedBy: 'lock_timeout',
        updated: 0,
        nextBlock: 0,
      })
    } finally {
      await holder`ROLLBACK`
      holder.release()
    }

    expect(await backfillAuditOrganizations(sql, { writtenBefore, pauseMs: 0 })).toMatchObject({
      done: true,
      updated: 3,
    })
    expect(await storedOrganizations()).toEqual(FILLED)
  })
})
