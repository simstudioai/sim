import {
  check,
  committedShareCount,
  databaseUrl,
  registerPublicShareSchema,
  retainedFileShareState,
  schemaName,
  seedLegacyFileShares,
  sql,
} from '@sim/db/public-share-ownership.test-helpers'
import { backfillPublicShareEntitiesMigration } from '@sim/db/script-migrations/0034_backfill_public_share_entities'
import { runScriptMigrations } from '@sim/db/script-migrations/index'
import { createDeferred } from '@sim/testing/helpers/deferred'
import postgres from 'postgres'
import { describe, expect } from 'vitest'

describe('Public share canonical ownership in PostgreSQL', () => {
  registerPublicShareSchema('PUBLIC_SHARE_OWNERSHIP_LOCK_CONTENTION_REPORT_PATH')

  for (const target of ['file', 'share'] as const) {
    for (const persistent of [false, true]) {
      check(
        `backfill ${persistent ? 'stops after bounded retries under persistent' : 'recovers after temporary'} ${target} lock contention without losing committed batches`,
        async () => {
          await seedLegacyFileShares()
          const before = await retainedFileShareState()
          const firstRollback = createDeferred<void>()
          let rollbacks = 0
          const worker = postgres(databaseUrl, {
            max: 1,
            onnotice: () => undefined,
            connection: { search_path: schemaName },
            debug: (_connection, query) => {
              if (query.toLowerCase() === 'rollback') {
                rollbacks += 1
                firstRollback.resolve()
              }
            },
          })
          const held = createDeferred<void>()
          const release = createDeferred<void>()
          const holding = sql.begin(async (tx) => {
            if (target === 'file')
              await tx`SELECT id FROM workspace_files WHERE id = 'file-0501' FOR UPDATE`
            else await tx`SELECT id FROM public_share WHERE id = 'share-0501' FOR UPDATE`
            held.resolve()
            await release.promise
          })
          await Promise.race([held.promise, holding])
          const running = runScriptMigrations(worker, [backfillPublicShareEntitiesMigration]).then(
            () => null,
            (error: unknown) => error
          )
          try {
            if (!persistent) {
              await Promise.race([firstRollback.promise, running])
              expect(await committedShareCount()).toBe(500)
              expect(await sql`SELECT name FROM script_migrations`).toEqual([])
              release.resolve()
              await holding
            }
            const error = await running
            if (persistent) {
              expect(error).toMatchObject({ code: '55P03' })
              expect(rollbacks).toBe(3)
              expect(await committedShareCount()).toBe(500)
              expect(await sql`SELECT name FROM script_migrations`).toEqual([])
              release.resolve()
              await holding
              await runScriptMigrations(worker, [backfillPublicShareEntitiesMigration])
            } else {
              expect(error).toBeNull()
              expect(rollbacks).toBe(1)
            }
            expect(await committedShareCount()).toBe(1001)
            expect(await retainedFileShareState()).toEqual(before)
            const receipts = await sql`SELECT * FROM script_migrations`
            expect(receipts).toHaveLength(1)
            expect(receipts[0].name).toBe(backfillPublicShareEntitiesMigration.name)
            await runScriptMigrations(worker, [backfillPublicShareEntitiesMigration])
            expect(await sql`SELECT * FROM script_migrations`).toEqual(receipts)
          } finally {
            release.resolve()
            await holding
            await running
            await worker.end({ timeout: 1 })
          }
        },
        40_000
      )
    }
  }
})
