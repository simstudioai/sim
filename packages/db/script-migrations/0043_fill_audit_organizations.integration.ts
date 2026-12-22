import { readFile } from 'node:fs/promises'
import { fillAuditOrganizations } from '@sim/db/script-migrations/0043_fill_audit_organizations'
import { applyMigration, withMigrationSchema } from '@sim/db/scripts/migration-fixture'
import type { Sql } from 'postgres'
import { describe, expect, it } from 'vitest'

const ENTRIES = {
  owned: { workspace_id: 'ws-org' },
  personal: { workspace_id: 'ws-personal' },
  deletedWorkspace: { workspace_id: null, resource_type: 'workspace', resource_id: 'gone' },
  namedInMetadata: {
    workspace_id: null,
    resource_type: 'organization',
    resource_id: 'org-3',
    metadata: { organizationId: 'org-2' },
  },
  unusableName: { workspace_id: null, metadata: { organizationId: 7 } },
  organizationResource: { workspace_id: null, resource_type: 'organization', resource_id: 'org-3' },
  alreadyStored: { workspace_id: 'ws-org', organization_id: 'org-before-move' },
} as const

const FILLED = {
  owned: 'org-1',
  personal: null,
  deletedWorkspace: null,
  namedInMetadata: 'org-2',
  unusableName: null,
  organizationResource: 'org-3',
  alreadyStored: 'org-before-move',
}

async function insertEntries(sql: Sql, prefix: string) {
  for (const [id, entry] of Object.entries(ENTRIES)) {
    await sql`INSERT INTO audit_log ${sql({
      id: `${prefix}${id}`,
      action: 'test',
      resource_type: 'workspace',
      created_at: '2026-01-01',
      ...entry,
      metadata: sql.json('metadata' in entry ? entry.metadata : {}),
    })}`
  }
}

async function storedOrganizations(sql: Sql, prefix: string) {
  const rows = await sql<{ id: string; organization_id: string | null }[]>`
    SELECT id, organization_id FROM audit_log WHERE starts_with(id, ${prefix})`
  return Object.fromEntries(rows.map((row) => [row.id.slice(prefix.length), row.organization_id]))
}

/** An audit log from before migration 0543, holding one of each entry, then migrated. */
async function withMigratedAuditLog(body: (sql: Sql) => Promise<void>) {
  const migration = await readFile(
    new URL('../migrations/0543_audit_log_organization_reads.sql', import.meta.url),
    'utf8'
  )
  await withMigrationSchema('audit_organization', async (sql) => {
    await sql`CREATE TABLE audit_log (LIKE public.audit_log INCLUDING DEFAULTS, PRIMARY KEY (id))`
    await sql`CREATE TABLE workspace (id text PRIMARY KEY, organization_id text)`
    await sql`INSERT INTO workspace VALUES ('ws-org', 'org-1'), ('ws-personal', NULL)`
    await insertEntries(sql, 'old-')
    await applyMigration(sql, migration)
    await applyMigration(sql, migration)
    await body(sql)
  })
}

describe('storing the organization of audit entries that lack it', () => {
  it('fills older entries by the rule new ones are written with, whatever the batch size', async () => {
    await withMigratedAuditLog(async (sql) => {
      expect(await fillAuditOrganizations(sql, 2)).toEqual({ read: 6, updated: 3 })
      expect(await storedOrganizations(sql, 'old-')).toEqual(FILLED)
      expect(await fillAuditOrganizations(sql, 2)).toEqual({ read: 3, updated: 0 })
    })
  })

  it('stores it for a server that writes entries without it, and never replaces a stored one', async () => {
    await withMigratedAuditLog(async (sql) => {
      await insertEntries(sql, 'new-')
      expect(await storedOrganizations(sql, 'new-')).toEqual(FILLED)
    })
  })

  it('reads a filled table through the index, only where the organization is missing', async () => {
    await withMigratedAuditLog(async (sql) => {
      await sql`INSERT INTO audit_log (id, organization_id, action, resource_type, created_at)
        SELECT 'bulk-' || n, 'org-1', 'test', 'workspace', timestamp '2026-01-01' + n * interval '1 second'
        FROM generate_series(1, 20000) AS n`
      await sql`ANALYZE audit_log`
      const plans: string[] = []
      const explaining = new Proxy(sql, {
        async apply(send, _self, [strings, ...values]: [TemplateStringsArray, ...string[]]) {
          const explain = Object.assign([`EXPLAIN ${strings[0]}`, ...strings.slice(1)], {
            raw: strings.raw,
          })
          const lines = await send<{ 'QUERY PLAN': string }[]>(explain, ...values)
          plans.push(lines.map((line) => line['QUERY PLAN']).join('\n'))
          return send(strings, ...values)
        },
      })

      expect(await fillAuditOrganizations(explaining)).toEqual({ read: 6, updated: 3 })
      expect(plans[0]).toMatch(
        /Limit .*\n\s*->\s+Index Scan using audit_log_organization_created_at_id_idx .*\n\s*Index Cond: .*organization_id IS NULL.*ROW\(date_trunc/
      )
      expect(plans[0]).not.toMatch(/Seq Scan on audit_log/)
    })
  })
})
