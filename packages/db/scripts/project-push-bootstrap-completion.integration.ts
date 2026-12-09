import {
  expectBootstrapped,
  preProjectDatabase,
  projectSchema,
  registerPreProjectTemplate,
  runPush,
} from '@sim/db/scripts/project-push-bootstrap.test-helpers'
import { describe, expect, it } from 'vitest'

describe('development schema push of a database that predates Projects', () => {
  registerPreProjectTemplate()

  it('bootstraps Projects, completes the push, and keeps memberships and constraints on replay', async () => {
    await preProjectDatabase(async (sql, url) => {
      const pushed = runPush(url, true)
      expect(pushed.status, pushed.output).toBe(0)
      await expectBootstrapped(sql)
      const before = await sql`SELECT id, project_id FROM workspace ORDER BY id`
      const replayed = runPush(url, true)
      expect(replayed.status, replayed.output).toBe(0)
      expect(await sql`SELECT id, project_id FROM workspace ORDER BY id`).toEqual(before)
      await expectBootstrapped(sql)
    })
  }, 240_000)

  it('pushes the columns the Project migration reads before running it', async () => {
    await preProjectDatabase(async (sql, url) => {
      await sql`ALTER TABLE workspace DROP COLUMN forked_from_workspace_id CASCADE`
      const pushed = runPush(url, true)
      expect(pushed.status, pushed.output).toBe(0)
      expect(await projectSchema(sql)).toEqual({
        project: true,
        connector: false,
        rollout: false,
        required: true,
      })
      expect(
        await sql`SELECT count(*)::int AS unassigned FROM workspace WHERE project_id IS NULL`
      ).toEqual([{ unassigned: 0 }])
      expect(
        await sql`SELECT count(*)::int AS restored FROM pg_attribute WHERE attrelid = 'workspace'::regclass
          AND attname = 'forked_from_workspace_id' AND NOT attisdropped`
      ).toEqual([{ restored: 1 }])
      expect(
        await sql`SELECT name FROM script_migrations WHERE name = '0032_project_membership'`
      ).toEqual([{ name: '0032_project_membership' }])
    })
  }, 240_000)

  it('resumes after the Project migration reports conflicts', async () => {
    await preProjectDatabase(async (sql, url) => {
      await sql`INSERT INTO workspace (id, name, owner_id, billed_account_user_id, forked_from_workspace_id)
        VALUES ('cycle-a', 'Cycle A', 'owner', 'owner', NULL), ('cycle-b', 'Cycle B', 'owner', 'owner', 'cycle-a')`
      await sql`UPDATE workspace SET forked_from_workspace_id = 'cycle-b' WHERE id = 'cycle-a'`
      const refused = runPush(url, true)
      expect(refused.status, refused.output).toBe(1)
      expect(refused.output).toContain('Project preparation requires operator remediation')
      expect(await projectSchema(sql)).toEqual({
        project: true,
        connector: true,
        rollout: true,
        required: false,
      })
      expect(await sql`SELECT phase FROM project_membership_rollout`).toEqual([{ phase: 'column' }])
      expect(
        await sql`SELECT name FROM script_migrations WHERE name = '0032_project_membership'`
      ).toEqual([])

      await sql`UPDATE workspace SET forked_from_workspace_id = NULL WHERE id = 'cycle-a'`
      const resumed = runPush(url, true)
      expect(resumed.status, resumed.output).toBe(0)
      await sql`DELETE FROM workspace WHERE id IN ('cycle-a', 'cycle-b')`
      await expectBootstrapped(sql)
    })
  }, 240_000)
})
