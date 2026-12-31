import { markStandInWorkflowOwners } from '@sim/db/script-migrations/0044_mark_stand_in_workflow_owners'
import { withMigrationSchema } from '@sim/db/scripts/migration-fixture'
import { describe, expect, it } from 'vitest'

/** Each workflow's owner, and who its creation entry names (`undefined`: no entry). */
const WORKFLOWS = {
  authored: { owner: 'payer', maker: 'payer', marked: false },
  handedOver: { owner: 'payer', maker: 'departed', marked: true },
  madeByWorkspaceKey: { owner: 'payer', maker: null, marked: true },
  noRecord: { owner: 'payer', maker: undefined, marked: false },
  handedToFormerPayer: { owner: 'former-payer', maker: 'departed', marked: true },
}

describe('0044_mark_stand_in_workflow_owners', () => {
  it('marks only billing owners the audit log shows did not make the workflow', async () => {
    await withMigrationSchema('stand_in_owners', async (sql) => {
      await sql`CREATE TABLE workflow (id text PRIMARY KEY, user_id text,
        owner_is_stand_in boolean NOT NULL DEFAULT false)`
      await sql`CREATE TABLE audit_log (id text PRIMARY KEY, actor_id text, action text,
        resource_type text, resource_id text, created_at timestamp)`
      for (const [id, { owner, maker }] of Object.entries(WORKFLOWS)) {
        await sql`INSERT INTO workflow VALUES (${id}, ${owner})`
        await sql`INSERT INTO audit_log VALUES (${`${id}-edit`}, 'editor', 'workflow.updated',
          'workflow', ${id}, '2026-01-01')`
        if (maker === undefined) continue
        await sql`INSERT INTO audit_log VALUES (${`${id}-made`}, ${maker}, 'workflow.created',
          'workflow', ${id}, '2026-01-02')`
      }

      expect(await markStandInWorkflowOwners(sql, { batchSize: 2 })).toEqual({ read: 5, marked: 3 })
      expect(await markStandInWorkflowOwners(sql, { batchSize: 2 })).toEqual({ read: 5, marked: 0 })

      const rows = await sql<{ id: string; owner_is_stand_in: boolean }[]>`
        SELECT id, owner_is_stand_in FROM workflow`
      expect(Object.fromEntries(rows.map((row) => [row.id, row.owner_is_stand_in]))).toEqual(
        Object.fromEntries(Object.entries(WORKFLOWS).map(([id, { marked }]) => [id, marked]))
      )
    })
  })
})
