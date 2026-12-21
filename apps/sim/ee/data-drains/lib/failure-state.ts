import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { db } from '@sim/db'
import { auditLog, dataDrainRuns, dataDrains } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, desc, eq, ne } from 'drizzle-orm'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { DATA_DRAIN_FAILING_NOTICE_EVENT } from '@/ee/data-drains/lib/failure-notice-event'
import { FAILING_RUN_THRESHOLD } from '@/ee/data-drains/lib/limits'

const logger = createLogger('DataDrainFailureState')

type Drain = Pick<
  typeof dataDrains.$inferSelect,
  'id' | 'organizationId' | 'name' | 'source' | 'destinationType' | 'lastSuccessAt'
>

/**
 * The id of the entry that says a drain started failing. A streak of failures starts after the last
 * success, so every run of one streak computes the same id and the streak is announced once.
 */
function failedEntryId(drain: Drain): string {
  return `data-drain-failed:${drain.id}:${drain.lastSuccessAt?.getTime() ?? 'never'}`
}

async function hasEntry(executor: Pick<typeof db, 'select'>, id: string): Promise<boolean> {
  const [entry] = await executor
    .select({ id: auditLog.id })
    .from(auditLog)
    .where(eq(auditLog.id, id))
    .limit(1)
  return entry !== undefined
}

function drainEntry(drain: Drain) {
  return {
    actorId: null,
    actorName: 'System',
    resourceType: AuditResourceType.DATA_DRAIN,
    resourceId: drain.id,
    resourceName: drain.name,
    metadata: {
      organizationId: drain.organizationId,
      source: drain.source,
      destinationType: drain.destinationType,
      lastSuccessAt: drain.lastSuccessAt?.toISOString() ?? null,
    },
  }
}

/**
 * Call after a run is stored as failed. When the drain's last {@link FAILING_RUN_THRESHOLD} runs
 * all failed, records that it is failing and queues the email to the organization's owners and
 * admins, once until it next succeeds. Never throws: the run's own failure is what the caller reports.
 */
export async function recordDrainFailure(drainId: string): Promise<void> {
  try {
    await db.transaction(async (tx) => {
      const [drain] = await tx
        .select()
        .from(dataDrains)
        .where(eq(dataDrains.id, drainId))
        .limit(1)
        .for('update')
      if (!drain) return
      const recentRuns = await tx
        .select({ status: dataDrainRuns.status })
        .from(dataDrainRuns)
        .where(and(eq(dataDrainRuns.drainId, drainId), ne(dataDrainRuns.status, 'running')))
        .orderBy(desc(dataDrainRuns.startedAt))
        .limit(FAILING_RUN_THRESHOLD)
      const failing =
        recentRuns.length === FAILING_RUN_THRESHOLD &&
        recentRuns.every((run) => run.status === 'failed')
      if (!failing) return
      const entryId = failedEntryId(drain)
      if (await hasEntry(tx, entryId)) return
      await recordAuditOnce(
        entryId,
        {
          ...drainEntry(drain),
          action: AuditAction.DATA_DRAIN_FAILED,
          description: `Data drain '${drain.name}' is failing`,
        },
        tx
      )
      await enqueueOutboxEvent(tx, DATA_DRAIN_FAILING_NOTICE_EVENT, {
        drainId,
        lastSuccessAt: drain.lastSuccessAt?.toISOString() ?? null,
      })
    })
  } catch (error) {
    logger.error('Failed to record that a data drain is failing', { drainId, error })
  }
}

/**
 * Call after a run succeeds, with the drain as it was before the run. Records the recovery when the
 * drain had been recorded as failing. Never throws: the rows are already delivered.
 */
export async function recordDrainRecovery(drain: Drain): Promise<void> {
  try {
    const entryId = failedEntryId(drain)
    if (!(await hasEntry(db, entryId))) return
    await recordAuditOnce(`${entryId}:recovered`, {
      ...drainEntry(drain),
      action: AuditAction.DATA_DRAIN_RECOVERED,
      description: `Data drain '${drain.name}' is delivering again`,
    })
  } catch (error) {
    logger.error('Failed to record that a data drain recovered', { drainId: drain.id, error })
  }
}
