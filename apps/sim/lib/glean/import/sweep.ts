import { db } from '@sim/db'
import { member, sourceImport, sourceImportRun, sourceImportSettings } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { describeError, getErrorMessage } from '@sim/utils/errors'
import { and, asc, desc, eq, exists, inArray, lt, lte, ne, notExists, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { IMPORT_SOURCE } from '@/lib/glean/import/conditions'
import { dispatchRun } from '@/lib/glean/import/dispatch'
import { RUN_STALE_AFTER_MS, startRun } from '@/lib/glean/import/runs'
import { deleteDepartedImports } from '@/lib/source-import/departures'
import { runUnfinished } from '@/lib/source-import/unfinished'

const logger = createLogger('GleanImportSweep')

const SWEEP_LIMIT = 200
const DISPATCH_CONCURRENCY = 10
/** A run just started or handed back has a worker on its way. */
const QUEUED_GRACE_MS = 60_000
const RUN_RETENTION_MS = 30 * 24 * 60 * 60_000
/** Most runs deleted in one sweep. Later ones get to the rest. */
const PRUNE_BATCH_SIZE = 1_000

/** Gets a worker for each run that should have one and does not. */
async function pickUpRuns(now: Date): Promise<number> {
  const waitedSince = new Date(now.getTime() - QUEUED_GRACE_MS)
  const silentSince = new Date(now.getTime() - RUN_STALE_AFTER_MS)
  const rows = await db
    .select({ id: sourceImportRun.id })
    .from(sourceImportRun)
    .innerJoin(sourceImport, eq(sourceImport.id, sourceImportRun.importId))
    .where(
      and(
        eq(sourceImport.source, IMPORT_SOURCE),
        runUnfinished,
        or(
          and(
            eq(sourceImportRun.status, 'queued'),
            lte(sourceImportRun.heartbeatAt, waitedSince),
            sql`coalesce((${sourceImportRun.progress} ->> 'resumeAt')::timestamptz, '-infinity') <= ${now.toISOString()}::timestamptz`
          ),
          and(eq(sourceImportRun.status, 'running'), lte(sourceImportRun.heartbeatAt, silentSince))
        )
      )
    )
    // A waiting run may only be in its queue, and enough of them would fill every sweep: first come
    // those that lost a worker, then each organization's oldest before any's next.
    .orderBy(
      desc(eq(sourceImportRun.status, 'running')),
      sql`row_number() OVER (PARTITION BY ${sourceImport.organizationId} ORDER BY ${sourceImportRun.heartbeatAt})`,
      asc(sourceImportRun.heartbeatAt)
    )
    .limit(SWEEP_LIMIT)
  await mapWithConcurrency(rows, DISPATCH_CONCURRENCY, ({ id }) => dispatchRun(id))
  return rows.length
}

/**
 * Starts the scheduled run of everyone whose time has come. Someone whose last run is still going is
 * left out, or enough of them would fill every sweep and keep the rest waiting.
 */
async function startDueRuns(now: Date): Promise<number> {
  const due = await db
    .select({
      id: sourceImport.id,
      organizationId: sourceImport.organizationId,
      userId: member.userId,
    })
    .from(sourceImport)
    .innerJoin(
      sourceImportSettings,
      and(
        eq(sourceImportSettings.organizationId, sourceImport.organizationId),
        eq(sourceImportSettings.source, sourceImport.source)
      )
    )
    // One whose person is no longer a member cannot start, and would be the first found each time.
    .innerJoin(
      member,
      and(
        eq(member.organizationId, sourceImport.organizationId),
        eq(member.userId, sourceImport.userId)
      )
    )
    .where(
      and(
        eq(sourceImport.source, IMPORT_SOURCE),
        sql`${sourceImport.keepImporting} AND ${sourceImport.nextRunAt} IS NOT NULL`,
        lte(sourceImport.nextRunAt, now),
        eq(sourceImportSettings.enabled, true),
        notExists(
          db
            .select({ id: sourceImportRun.id })
            .from(sourceImportRun)
            .where(and(eq(sourceImportRun.importId, sourceImport.id), runUnfinished))
        )
      )
    )
    .orderBy(asc(sourceImport.nextRunAt))
    .limit(SWEEP_LIMIT)
  const started = await mapWithConcurrency(due, DISPATCH_CONCURRENCY, async ({ id, ...person }) => {
    try {
      const result = await startRun(person, 'scheduled', { now })
      if (result.started) await dispatchRun(result.run.id)
      return result.started
    } catch (error) {
      /** Left the organization, or an admin turned it off, since the list was read. */
      const expected = asOrchestrationError(error) !== null
      logger[expected ? 'info' : 'error']('Scheduled Glean import was not started', {
        importId: id,
        error: getErrorMessage(error),
      })
      return false
    }
  })
  return started.filter(Boolean).length
}

/**
 * Deletes a batch of the runs that ended long enough ago. Of each import it keeps the latest run and
 * the latest that is not a preview, however old: the import's pages and its schedule go by those.
 * Looked for import by import, so that each step reads one import's runs through their index.
 */
async function pruneRuns(now: Date): Promise<number> {
  const cutoff = new Date(now.getTime() - RUN_RETENTION_MS)
  const later = alias(sourceImportRun, 'later')
  try {
    return await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT set_config('statement_timeout', '10000', true)`)
      const old = tx
        .select({ id: sourceImportRun.id })
        .from(sourceImportRun)
        .where(
          and(
            eq(sourceImportRun.importId, sourceImport.id),
            // Null until a run ends. The time it was created is what the index has.
            lt(sourceImportRun.completedAt, cutoff),
            lt(sourceImportRun.createdAt, cutoff),
            exists(
              tx
                .select({ id: later.id })
                .from(later)
                .where(
                  and(
                    eq(later.importId, sourceImport.id),
                    sql`(${later.createdAt}, ${later.id}) > (${sourceImportRun.createdAt}, ${sourceImportRun.id})`,
                    or(ne(later.trigger, 'preview'), eq(sourceImportRun.trigger, 'preview'))
                  )
                )
            )
          )
        )
        .for('update', { skipLocked: true })
        .as('old')
      const runs = await tx
        .select({ id: old.id })
        .from(sourceImport)
        .crossJoinLateral(old)
        .where(eq(sourceImport.source, IMPORT_SOURCE))
        .limit(PRUNE_BATCH_SIZE)
      if (runs.length === 0) return 0
      const deleted = await tx.delete(sourceImportRun).where(
        inArray(
          sourceImportRun.id,
          runs.map(({ id }) => id)
        )
      )
      return deleted.count
    })
  } catch (error) {
    logger.error('Old Glean import runs were not deleted', { error: describeError(error) })
    return 0
  }
}

/**
 * Keeps every import from Glean going: scheduled runs, and runs that lost their worker. It only
 * starts that work, so it is safe to run often and to overlap itself. After that it deletes the
 * records of people who left long enough ago, and old runs.
 */
export async function sweepGleanImports(now = new Date()): Promise<void> {
  const pickedUp = await pickUpRuns(now)
  const started = await startDueRuns(now)
  const deleted = await deleteDepartedImports(now)
  const pruned = await pruneRuns(now)
  if (pickedUp + started + deleted + pruned > 0) {
    logger.info('Glean imports swept', { pickedUp, started, deleted, pruned })
  }
}
