import { db } from '@sim/db'
import { gleanImport, gleanImportRun, gleanImportSettings } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, asc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm'
import { isFeatureEnabled } from '@/lib/core/config/feature-flags'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { runUnfinished } from '@/lib/glean/import/conditions'
import { dispatchRun } from '@/lib/glean/import/dispatch'
import { RUN_STALE_AFTER_MS, startRun } from '@/lib/glean/import/runs'
import { reportCutoff } from '@/lib/glean/import/schedule'
import { gleanImportWiring } from '@/lib/glean/import/wiring'

const logger = createLogger('GleanImportSweep')

const SWEEP_LIMIT = 200
/** A run just started or handed back has a worker on its way. */
const QUEUED_GRACE_MS = 60_000

/** Gets a worker for each run that should have one and does not. */
async function pickUpRuns(now: Date): Promise<number> {
  const waitedSince = new Date(now.getTime() - QUEUED_GRACE_MS)
  const silentSince = new Date(now.getTime() - RUN_STALE_AFTER_MS)
  const rows = await db
    .select({ id: gleanImportRun.id })
    .from(gleanImportRun)
    .where(
      and(
        runUnfinished,
        or(
          and(
            eq(gleanImportRun.status, 'queued'),
            lte(gleanImportRun.heartbeatAt, waitedSince),
            sql`coalesce((${gleanImportRun.progress} ->> 'resumeAt')::timestamptz, '-infinity') <= ${now.toISOString()}::timestamptz`
          ),
          and(eq(gleanImportRun.status, 'running'), lte(gleanImportRun.heartbeatAt, silentSince))
        )
      )
    )
    .orderBy(asc(gleanImportRun.createdAt))
    .limit(SWEEP_LIMIT)
  for (const { id } of rows) await dispatchRun(id)
  return rows.length
}

/** Starts the daily run of everyone whose time has come. */
async function startDueRuns(now: Date): Promise<number> {
  const due = await db
    .select({
      id: gleanImport.id,
      organizationId: gleanImport.organizationId,
      userId: gleanImport.userId,
    })
    .from(gleanImport)
    .innerJoin(
      gleanImportSettings,
      eq(gleanImportSettings.organizationId, gleanImport.organizationId)
    )
    .where(
      and(
        sql`${gleanImport.keepImporting} AND ${gleanImport.nextRunAt} IS NOT NULL`,
        lte(gleanImport.nextRunAt, now),
        isNull(gleanImportSettings.pausedAt),
        gt(gleanImportSettings.shutoffAt, now)
      )
    )
    .orderBy(asc(gleanImport.nextRunAt))
    .limit(SWEEP_LIMIT)
  let started = 0
  for (const { id, ...person } of due) {
    try {
      const result = await startRun(person, 'scheduled', { now })
      if (!result.started) continue
      started++
      await dispatchRun(result.run.id)
    } catch (error) {
      /** Left the organization, or an admin paused it, since the list was read. */
      const expected = asOrchestrationError(error) !== null
      logger[expected ? 'info' : 'error']('Daily Glean import was not started', {
        importId: id,
        error: getErrorMessage(error),
      })
    }
  }
  return started
}

/** Ends the Glean sign-ins of organizations whose Glean has shut off. */
async function signOutAfterShutoff(now: Date): Promise<void> {
  const rows = await db
    .select({ organizationId: gleanImportSettings.organizationId })
    .from(gleanImportSettings)
    .where(
      and(
        lte(gleanImportSettings.shutoffAt, now),
        gt(gleanImportSettings.shutoffAt, reportCutoff(now))
      )
    )
  for (const { organizationId } of rows) {
    try {
      await gleanImportWiring.source.signOutEveryone(organizationId)
    } catch (error) {
      logger.error('Glean sign-ins could not be ended', {
        organizationId,
        error: getErrorMessage(error),
      })
    }
  }
}

/**
 * Deletes people's import records once their organization's reports are over: one person's per
 * statement, since everything recorded of their items goes with it.
 */
async function deleteExpiredImports(now: Date): Promise<number> {
  if (!(await isFeatureEnabled('glean-import-cleanup'))) return 0
  const rows = await db
    .select({ id: gleanImport.id })
    .from(gleanImport)
    .innerJoin(
      gleanImportSettings,
      eq(gleanImportSettings.organizationId, gleanImport.organizationId)
    )
    .where(lte(gleanImportSettings.shutoffAt, reportCutoff(now)))
    .limit(SWEEP_LIMIT)
  for (const { id } of rows) await db.delete(gleanImport).where(eq(gleanImport.id, id))
  return rows.length
}

/**
 * Keeps every import from Glean going: daily runs, runs that lost their worker, and what is owed
 * once Glean has shut off. It starts work and never does any, so it is safe to run often and to
 * overlap itself.
 */
export async function sweepGleanImports(now = new Date()): Promise<void> {
  const pickedUp = await pickUpRuns(now)
  const started = await startDueRuns(now)
  await signOutAfterShutoff(now)
  const deleted = await deleteExpiredImports(now)
  if (pickedUp + started + deleted > 0) {
    logger.info('Glean imports swept', { pickedUp, started, deleted })
  }
}
