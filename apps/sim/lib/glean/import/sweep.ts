import { db } from '@sim/db'
import { member, sourceImport, sourceImportRun, sourceImportSettings } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import { and, asc, desc, eq, lte, notExists, or, sql } from 'drizzle-orm'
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
 * Keeps every import from Glean going: scheduled runs, and runs that lost their worker. It only
 * starts that work, so it is safe to run often and to overlap itself. It also deletes the records of
 * people who left long enough ago.
 */
export async function sweepGleanImports(now = new Date()): Promise<void> {
  const pickedUp = await pickUpRuns(now)
  const started = await startDueRuns(now)
  const deleted = await deleteDepartedImports(now)
  if (pickedUp + started + deleted > 0) {
    logger.info('Glean imports swept', { pickedUp, started, deleted })
  }
}
