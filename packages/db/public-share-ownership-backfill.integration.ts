import {
  check,
  committedShareCount,
  databaseUrl,
  file,
  registerPublicShareSchema,
  retainedFileShareState,
  schemaName,
  seedLegacyFileShares,
  sql,
  waitForDatabaseLock,
} from '@sim/db/public-share-ownership.test-helpers'
import {
  backfillPublicShareEntities,
  backfillPublicShareEntitiesMigration,
} from '@sim/db/script-migrations/0034_backfill_public_share_entities'
import { runScriptMigrations } from '@sim/db/script-migrations/index'
import { createDeferred } from '@sim/testing/helpers/deferred'
import postgres from 'postgres'
import { describe, expect } from 'vitest'

describe('Public share canonical ownership in PostgreSQL', () => {
  registerPublicShareSchema('PUBLIC_SHARE_OWNERSHIP_BACKFILL_REPORT_PATH')

  check(
    'bounded backfill stamps compatible owners, preserves share settings, and quarantines stale targets',
    async () => {
      await file('valid-file', 'workspace-a', 'workspace')
      await file('foreign-file', 'workspace-b', 'workspace')
      await sql`INSERT INTO workspace_files (id, context, user_id, workspace_id)
      VALUES ('unknown-file', 'unreviewed-purpose', 'user-a', 'workspace-a')`
      await sql`ALTER TABLE public_share DISABLE TRIGGER public_share_entity_binding`
      try {
        await sql`INSERT INTO public_share (id, resource_type, resource_id, workspace_id, token, is_active)
        SELECT 'legacy-' || lpad(n::text, 4, '0'), 'folder', 'legacy-folder-' || n,
          'workspace-a', 'legacy-token-' || n, false FROM generate_series(1, 501) n`
        await sql`INSERT INTO public_share (id, resource_type, resource_id, workspace_id, token)
        VALUES ('valid', 'file', 'valid-file', 'workspace-a', 'valid-token'),
          ('foreign', 'file', 'foreign-file', 'workspace-a', 'foreign-token'),
          ('missing', 'file', 'missing-file', 'workspace-a', 'missing-token'),
          ('unknown', 'file', 'unknown-file', 'workspace-a', 'unknown-token')`
      } finally {
        await sql`ALTER TABLE public_share ENABLE TRIGGER public_share_entity_binding`
      }
      const before =
        await sql`SELECT id, resource_type, resource_id, workspace_id, token, is_active, updated_at FROM public_share ORDER BY id`
      const first = await backfillPublicShareEntities(sql)
      expect(first).toMatchObject({ backfilled: 502, unresolved: 3 })
      expect(first.sampleShareIds.sort()).toEqual(['foreign', 'missing', 'unknown'])
      expect(await sql`SELECT id FROM public_share WHERE entity_type IS NULL ORDER BY id`).toEqual([
        { id: 'foreign' },
        { id: 'missing' },
        { id: 'unknown' },
      ])
      expect(
        await sql`SELECT id, resource_type, resource_id, workspace_id, token, is_active, updated_at FROM public_share ORDER BY id`
      ).toEqual(before)
      expect(await backfillPublicShareEntities(sql)).toMatchObject({ backfilled: 0, unresolved: 3 })
    }
  )

  check(
    'cancelled backfill rolls back its incomplete batch, preserves progress, and resumes without missing concurrent legacy inserts',
    async () => {
      await seedLegacyFileShares()
      const before = await retainedFileShareState()
      await sql`CREATE SEQUENCE backfill_write_attempts`
      await sql`CREATE FUNCTION pause_backfill_batch() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        PERFORM nextval('backfill_write_attempts');
        IF NEW.id = 'share-0750' THEN PERFORM pg_advisory_xact_lock(86090034); END IF;
        RETURN NEW;
      END
    $$`
      await sql`CREATE TRIGGER pause_backfill_batch BEFORE UPDATE ON public_share
      FOR EACH ROW EXECUTE FUNCTION pause_backfill_batch()`
      const worker = postgres(databaseUrl, {
        max: 1,
        onnotice: () => undefined,
        connection: { search_path: schemaName },
      })
      const [connection] = await worker<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
      const held = createDeferred<number>()
      const release = createDeferred<void>()
      const holding = sql.begin(async (tx) => {
        await tx`SELECT pg_advisory_xact_lock(86090034)`
        const [holder] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`
        held.resolve(holder.pid)
        await release.promise
      })
      const holderPid = await Promise.race([held.promise, holding.then(() => 0)])
      const running = runScriptMigrations(worker, [backfillPublicShareEntitiesMigration]).then(
        () => null,
        (error: unknown) => error
      )
      try {
        expect(await waitForDatabaseLock(connection.pid, holderPid)).toBe(true)
        expect(await committedShareCount()).toBe(500)
        const [attempts] = await sql<
          { count: number }[]
        >`SELECT last_value::integer AS count FROM backfill_write_attempts`
        expect(attempts.count).toBeGreaterThan(501)
        await sql`INSERT INTO public_share (id, resource_type, resource_id, workspace_id, token)
        VALUES ('before-cursor', 'folder', 'concurrent-folder', 'workspace-a', 'concurrent-token')`
        expect(
          await sql`SELECT entity_type, entity_id FROM public_share WHERE id = 'before-cursor'`
        ).toEqual([{ entity_type: 'workspace', entity_id: 'workspace-a' }])
        await sql`SELECT pg_cancel_backend(${connection.pid})`
        expect(await running).toMatchObject({ code: '57014' })
        expect(await committedShareCount()).toBe(501)
        expect(await sql`SELECT name FROM script_migrations`).toEqual([])
        expect(await retainedFileShareState()).toEqual(before)
        release.resolve()
        await holding
        await runScriptMigrations(worker, [backfillPublicShareEntitiesMigration])
        expect(await committedShareCount()).toBe(1002)
        expect(await retainedFileShareState()).toEqual(before)
        expect(await sql`SELECT name FROM script_migrations`).toEqual([
          { name: backfillPublicShareEntitiesMigration.name },
        ])
      } finally {
        release.resolve()
        await holding
        await running
        await worker.end({ timeout: 1 })
        await sql`DROP TRIGGER pause_backfill_batch ON public_share`
        await sql`DROP FUNCTION pause_backfill_batch()`
        await sql`DROP SEQUENCE backfill_write_attempts`
      }
    }
  )
})
