import {
  expectBootstrapped,
  preProjectDatabase,
  projectSchema,
  REFUSAL,
  registerPreProjectTemplate,
  runPush,
} from '@sim/db/scripts/project-push-bootstrap.test-helpers'
import { describe, expect, it } from 'vitest'

const MIGRATION_LOCK_KEY = 4_961_002_270n

describe('development schema push of a database that predates Projects', () => {
  registerPreProjectTemplate()

  it('rolls the foundation back with the expansion when the workspace barrier is busy', async () => {
    await preProjectDatabase(async (sql, url) => {
      const holder = await sql.reserve()
      try {
        await holder`BEGIN`
        await holder`SELECT 1 FROM workspace LIMIT 1`
        const busy = runPush(url, true)
        expect(busy.status, busy.output).toBe(1)
        expect(busy.output).toContain('55P03')
        await holder`ROLLBACK`
      } finally {
        holder.release()
      }
      expect(await projectSchema(sql)).toEqual({
        project: false,
        connector: false,
        rollout: false,
        required: null,
      })
      const pushed = runPush(url, true)
      expect(pushed.status, pushed.output).toBe(0)
      await expectBootstrapped(sql)
    })
  }, 240_000)

  it('bootstraps into public when the connection search path lists another schema first', async () => {
    await preProjectDatabase(async (sql, url) => {
      await sql`CREATE SCHEMA shadow`
      const shadowed = new URL(url)
      shadowed.searchParams.set('options', '-c search_path=shadow,public')
      const pushed = runPush(shadowed.toString(), true)
      expect(pushed.status, pushed.output).toBe(0)
      const shadowTables = await sql`SELECT tablename FROM pg_tables WHERE schemaname = 'shadow'
        AND tablename IN ('project', 'project_workspace', 'project_membership_rollout')`
      await expectBootstrapped(sql)
      expect(shadowTables).toEqual([])
    })
  }, 240_000)

  it('leaves the database untouched outside development push mode', async () => {
    await preProjectDatabase(async (sql, url) => {
      const refused = runPush(url, false)
      expect(refused.status, refused.output).toBe(1)
      expect(refused.output).toContain(REFUSAL)
      expect(await projectSchema(sql)).toEqual({
        project: false,
        connector: false,
        rollout: false,
        required: null,
      })
      expect(
        await sql`SELECT name FROM script_migrations WHERE name = '0032_project_membership'`
      ).toEqual([])
    })
  }, 120_000)

  it('refuses to bootstrap while a migration holds the schema lock', async () => {
    await preProjectDatabase(async (sql, url) => {
      const migrator = await sql.reserve()
      try {
        await migrator`SELECT pg_advisory_lock(${MIGRATION_LOCK_KEY})`
        const fenced = runPush(url, true)
        expect(fenced.status, fenced.output).toBe(1)
        expect(fenced.output).toContain('A migration is running')
        await migrator`SELECT pg_advisory_unlock(${MIGRATION_LOCK_KEY})`
      } finally {
        migrator.release()
      }
      expect((await projectSchema(sql)).project).toBe(false)
    })
  }, 120_000)
})
