import { dbFor } from '@sim/db'
import {
  executionLargeValueDependencies,
  executionLargeValueReferences,
  executionLargeValues,
  jobExecutionLogs,
  pausedExecutions,
  workflowExecutionLogs,
  workspaceFiles,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { chunkArray } from '@sim/utils/helpers'
import { task } from '@trigger.dev/sdk'
import { and, asc, eq, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm'
import { markWorkflowActivityDirty } from '@/lib/billing/activity-rollup/marks'
import { type CleanupJobPayload, runCleanupWithLimits } from '@/lib/billing/cleanup-dispatcher'
import { type RetentionTally, withRetentionAudit } from '@/lib/cleanup/audit'
import {
  batchDeleteByWorkspaceAndTimestamp,
  chunkedBatchDelete,
  consumeRowBudget,
  type RowBudget,
  type TableCleanupResult,
} from '@/lib/cleanup/batch-delete'
import type { CleanupBudgets, LimitedCleanupPayload } from '@/lib/cleanup/limits'
import { retentionCleanupQueue } from '@/lib/cleanup/queue'
import {
  LIVE_PAUSED_REFERENCE_STATUSES,
  markLargeValuesDeleted,
  pruneLargeValueMetadata,
  unreferencedLargeValuePredicate,
} from '@/lib/execution/payloads/large-value-metadata'
import { snapshotService } from '@/lib/logs/execution/snapshot/service'
import { isUsingCloudStorage, StorageService } from '@/lib/uploads'
import { deleteFileMetadata } from '@/lib/uploads/server/metadata'

const logger = createLogger('CleanupLogs')

/** All cleanup queries run on the dedicated cleanup pool. */
const cleanupDb = dbFor('cleanup')

interface FileDeleteStats {
  filesTotal: number
  filesDeleted: number
  filesDeleteFailed: number
}

const WORKFLOW_LOG_CLEANUP_BATCH_SIZE = 500
const WORKFLOW_LOG_CLEANUP_MAX_BATCHES = 50
const WORKFLOW_LOG_CLEANUP_ROW_LIMIT =
  WORKFLOW_LOG_CLEANUP_BATCH_SIZE * WORKFLOW_LOG_CLEANUP_MAX_BATCHES
const LARGE_VALUE_CLEANUP_BATCH_SIZE = 500
const LARGE_VALUE_CLEANUP_TOTAL_KEY_LIMIT = 5_000
const LARGE_VALUE_CLEANUP_GRACE_HOURS = 7 * 24
const LEGACY_LARGE_VALUE_CLEANUP_GRACE_HOURS = 30 * 24
const LARGE_VALUE_TOMBSTONE_RETENTION_HOURS = 30 * 24

async function deleteExecutionFiles(files: unknown, stats: FileDeleteStats): Promise<void> {
  if (!isUsingCloudStorage() || !files || !Array.isArray(files)) return

  const keys = Array.from(
    new Set(files.filter((f) => f && typeof f === 'object' && f.key).map((f) => f.key as string))
  )
  stats.filesTotal += keys.length
  if (keys.length === 0) return

  let result: Awaited<ReturnType<typeof StorageService.deleteFiles>>
  try {
    result = await StorageService.deleteFiles(keys, 'execution')
  } catch (error) {
    stats.filesDeleteFailed += keys.length
    logger.error('Failed to bulk delete execution files:', { error })
    return
  }

  const failedKeys = new Set(result.failed.map(({ key }) => key))
  stats.filesDeleted += result.deleted
  stats.filesDeleteFailed += result.failed.length

  for (const { key, error } of result.failed) {
    logger.error(`Failed to delete file ${key}:`, { error })
  }
  for (const key of keys) {
    if (failedKeys.has(key)) continue
    try {
      await deleteFileMetadata(key)
    } catch (metadataError) {
      stats.filesDeleteFailed++
      logger.error(`Failed to delete file metadata ${key}:`, { metadataError })
    }
  }
}

interface LargeValueCleanupStats {
  largeValuesTotal: number
  largeValuesDeleted: number
  largeValuesDeleteFailed: number
}

async function deleteLargeValueKeys(keys: string[]): Promise<{ deleted: number; failed: number }> {
  if (!isUsingCloudStorage() || keys.length === 0) {
    return { deleted: 0, failed: 0 }
  }

  let result: Awaited<ReturnType<typeof StorageService.deleteFiles>>
  try {
    result = await StorageService.deleteFiles(keys, 'execution')
  } catch (error) {
    logger.error('Failed to bulk delete large execution values:', { error })
    return { deleted: 0, failed: keys.length }
  }

  const failedKeys = new Set(result.failed.map(({ key }) => key))
  const deletedKeys = keys.filter((key) => !failedKeys.has(key))

  if (deletedKeys.length > 0) {
    try {
      await markLargeValuesDeleted(deletedKeys, cleanupDb)
    } catch (error) {
      logger.error('Failed to mark large execution values as deleted:', { error })
      return { deleted: 0, failed: result.failed.length + deletedKeys.length }
    }
  }

  for (const { key, error } of result.failed) {
    logger.error(`Failed to delete large execution value ${key}:`, { error })
  }

  for (const key of deletedKeys) {
    try {
      await deleteFileMetadata(key)
    } catch (metadataError) {
      logger.error(`Failed to delete large execution value metadata ${key}:`, { metadataError })
    }
  }

  return { deleted: deletedKeys.length, failed: result.failed.length }
}

async function cleanupLargeExecutionValues(
  workspaceIds: string[],
  retentionDate: Date,
  label: string,
  budget?: RowBudget
): Promise<LargeValueCleanupStats> {
  const stats: LargeValueCleanupStats = {
    largeValuesTotal: 0,
    largeValuesDeleted: 0,
    largeValuesDeleteFailed: 0,
  }
  if (workspaceIds.length === 0) return stats

  const largeValueRetentionDate = new Date(
    retentionDate.getTime() - LARGE_VALUE_CLEANUP_GRACE_HOURS * 60 * 60 * 1000
  )
  const workspaceChunks = chunkArray(workspaceIds, 50)
  let attempted = 0

  for (const chunkIds of workspaceChunks) {
    while (attempted < LARGE_VALUE_CLEANUP_TOTAL_KEY_LIMIT && budget?.remaining !== 0) {
      const limit = Math.min(
        LARGE_VALUE_CLEANUP_BATCH_SIZE,
        LARGE_VALUE_CLEANUP_TOTAL_KEY_LIMIT - attempted,
        budget?.remaining ?? LARGE_VALUE_CLEANUP_BATCH_SIZE
      )
      const rows = await cleanupDb
        .select({ key: executionLargeValues.key })
        .from(executionLargeValues)
        .where(
          and(
            inArray(executionLargeValues.workspaceId, chunkIds),
            isNull(executionLargeValues.deletedAt),
            lt(executionLargeValues.createdAt, largeValueRetentionDate),
            unreferencedLargeValuePredicate()
          )
        )
        .orderBy(
          asc(executionLargeValues.workspaceId),
          asc(executionLargeValues.createdAt),
          asc(executionLargeValues.key)
        )
        .limit(limit)

      if (rows.length === 0) break

      consumeRowBudget(budget, rows.length)
      const keys = rows.map((row) => row.key)
      stats.largeValuesTotal += keys.length
      attempted += keys.length
      const result = await deleteLargeValueKeys(keys)
      stats.largeValuesDeleted += result.deleted
      stats.largeValuesDeleteFailed += result.failed
      if (budget && result.failed) throw new Error('Large value cleanup failed')

      if (result.deleted === 0) {
        break
      }
    }

    if (attempted >= LARGE_VALUE_CLEANUP_TOTAL_KEY_LIMIT || budget?.remaining === 0) break
  }

  logger.info(
    `Complete: ${stats.largeValuesDeleted}/${stats.largeValuesTotal} deleted, ${stats.largeValuesDeleteFailed} failed`,
    { label: `${label}/execution_large_values` }
  )

  return stats
}

async function cleanupLegacyLargeExecutionValues(
  workspaceIds: string[],
  retentionDate: Date,
  label: string,
  budget?: RowBudget
): Promise<LargeValueCleanupStats> {
  const stats: LargeValueCleanupStats = {
    largeValuesTotal: 0,
    largeValuesDeleted: 0,
    largeValuesDeleteFailed: 0,
  }
  if (workspaceIds.length === 0) return stats

  const legacyRetentionDate = new Date(
    retentionDate.getTime() - LEGACY_LARGE_VALUE_CLEANUP_GRACE_HOURS * 60 * 60 * 1000
  )
  const workspaceChunks = chunkArray(workspaceIds, 50)
  let attempted = 0

  for (const chunkIds of workspaceChunks) {
    while (attempted < LARGE_VALUE_CLEANUP_TOTAL_KEY_LIMIT && budget?.remaining !== 0) {
      const limit = Math.min(
        LARGE_VALUE_CLEANUP_BATCH_SIZE,
        LARGE_VALUE_CLEANUP_TOTAL_KEY_LIMIT - attempted,
        budget?.remaining ?? LARGE_VALUE_CLEANUP_BATCH_SIZE
      )
      const rows = await cleanupDb
        .select({ key: workspaceFiles.key })
        .from(workspaceFiles)
        .where(
          and(
            inArray(workspaceFiles.workspaceId, chunkIds),
            eq(workspaceFiles.context, 'execution'),
            isNull(workspaceFiles.deletedAt),
            lt(workspaceFiles.uploadedAt, legacyRetentionDate),
            sql`${workspaceFiles.key} LIKE 'execution/%/%/%/large-value-lv_%.json'`,
            sql`NOT EXISTS (
              SELECT 1
              FROM ${executionLargeValues} AS registered_value
              WHERE registered_value.key = ${workspaceFiles.key}
            )`,
            sql`NOT EXISTS (
              SELECT 1
              FROM ${executionLargeValueReferences} AS ref
              WHERE ref.key = ${workspaceFiles.key}
                AND (
                  (
                    ref.source = 'execution_log'
                    AND EXISTS (
                      SELECT 1
                      FROM ${workflowExecutionLogs} AS ref_wel
                      WHERE ref_wel.execution_id = ref.execution_id
                    )
                  )
                  OR (
                    ref.source = 'paused_snapshot'
                    AND EXISTS (
                      SELECT 1
                      FROM ${pausedExecutions} AS ref_pe
                      WHERE ref_pe.execution_id = ref.execution_id
                        AND ref_pe.status IN ${LIVE_PAUSED_REFERENCE_STATUSES}
                    )
                  )
                )
            )`,
            sql`NOT EXISTS (
              SELECT 1
              FROM ${executionLargeValueDependencies} AS dependency
              INNER JOIN ${executionLargeValues} AS parent_value
                ON parent_value.key = dependency.parent_key
               AND parent_value.deleted_at IS NULL
              WHERE dependency.child_key = ${workspaceFiles.key}
                AND dependency.workspace_id = ${workspaceFiles.workspaceId}
                AND (
                  EXISTS (
                    SELECT 1
                    FROM ${workflowExecutionLogs} AS parent_owner_wel
                    WHERE parent_owner_wel.execution_id = parent_value.owner_execution_id
                  )
                  OR EXISTS (
                    SELECT 1
                    FROM ${pausedExecutions} AS parent_owner_pe
                    WHERE parent_owner_pe.execution_id = parent_value.owner_execution_id
                      AND parent_owner_pe.status IN ${LIVE_PAUSED_REFERENCE_STATUSES}
                  )
                  OR EXISTS (
                    SELECT 1
                    FROM ${executionLargeValueReferences} AS parent_ref
                    WHERE parent_ref.key = parent_value.key
                      AND (
                        (
                          parent_ref.source = 'execution_log'
                          AND EXISTS (
                            SELECT 1
                            FROM ${workflowExecutionLogs} AS parent_ref_wel
                            WHERE parent_ref_wel.execution_id = parent_ref.execution_id
                          )
                        )
                        OR (
                          parent_ref.source = 'paused_snapshot'
                          AND EXISTS (
                            SELECT 1
                            FROM ${pausedExecutions} AS parent_ref_pe
                            WHERE parent_ref_pe.execution_id = parent_ref.execution_id
                              AND parent_ref_pe.status IN ${LIVE_PAUSED_REFERENCE_STATUSES}
                          )
                        )
                      )
                  )
                )
            )`,
            sql`NOT EXISTS (
              SELECT 1
              FROM ${workflowExecutionLogs} AS owner_wel
              WHERE owner_wel.execution_id = split_part(${workspaceFiles.key}, '/', 4)
            )`,
            sql`NOT EXISTS (
              SELECT 1
              FROM ${pausedExecutions} AS pe
              WHERE pe.execution_id = split_part(${workspaceFiles.key}, '/', 4)
                AND pe.status IN ${LIVE_PAUSED_REFERENCE_STATUSES}
            )`
          )
        )
        .orderBy(
          asc(workspaceFiles.workspaceId),
          asc(workspaceFiles.uploadedAt),
          asc(workspaceFiles.key)
        )
        .limit(limit)

      if (rows.length === 0) break

      consumeRowBudget(budget, rows.length)
      const keys = rows.map((row) => row.key)
      stats.largeValuesTotal += keys.length
      attempted += keys.length
      const result = await deleteLargeValueKeys(keys)
      stats.largeValuesDeleted += result.deleted
      stats.largeValuesDeleteFailed += result.failed
      if (budget && result.failed) throw new Error('Large value cleanup failed')

      if (result.deleted === 0) {
        break
      }
    }

    if (attempted >= LARGE_VALUE_CLEANUP_TOTAL_KEY_LIMIT || budget?.remaining === 0) break
  }

  logger.info(
    `Complete: ${stats.largeValuesDeleted}/${stats.largeValuesTotal} deleted, ${stats.largeValuesDeleteFailed} failed`,
    { label: `${label}/legacy_execution_large_values` }
  )

  return stats
}

async function cleanupLargeValueMetadata(
  workspaceIds: string[],
  label: string,
  budgets?: CleanupBudgets
): Promise<void> {
  try {
    const tombstonesDeletedBefore = new Date(
      Date.now() - LARGE_VALUE_TOMBSTONE_RETENTION_HOURS * 60 * 60 * 1000
    )
    const result = await pruneLargeValueMetadata({
      workspaceIds,
      tombstonesDeletedBefore,
      budgets,
      dbClient: cleanupDb,
    })
    logger.info(
      `Pruned ${result.referencesDeleted} stale references, ${result.dependenciesDeleted} dependencies, ${result.tombstonesDeleted} tombstones`,
      { label: `${label}/execution_large_value_metadata` }
    )
  } catch (error) {
    if (budgets) throw error
    logger.error('Failed to prune metadata', {
      label: `${label}/execution_large_value_metadata`,
      error,
    })
  }
}

async function cleanupWorkflowExecutionLogs(
  workspaceIds: string[],
  retentionDate: Date,
  label: string,
  budget?: RowBudget
): Promise<TableCleanupResult & FileDeleteStats> {
  const fileStats: FileDeleteStats = {
    filesTotal: 0,
    filesDeleted: 0,
    filesDeleteFailed: 0,
  }

  const dbStats = await chunkedBatchDelete({
    budget,
    tableDef: workflowExecutionLogs,
    workspaceIds,
    tableName: `${label}/workflow_execution_logs`,
    dbClient: cleanupDb,
    selectChunk: (chunkIds, limit) =>
      cleanupDb
        .select({
          id: workflowExecutionLogs.id,
          files: workflowExecutionLogs.files,
          workspaceId: workflowExecutionLogs.workspaceId,
          startedAt: workflowExecutionLogs.startedAt,
        })
        .from(workflowExecutionLogs)
        .leftJoin(
          pausedExecutions,
          eq(pausedExecutions.executionId, workflowExecutionLogs.executionId)
        )
        .where(
          and(
            inArray(workflowExecutionLogs.workspaceId, chunkIds),
            lt(workflowExecutionLogs.startedAt, retentionDate),
            or(
              isNull(pausedExecutions.status),
              notInArray(pausedExecutions.status, [...LIVE_PAUSED_REFERENCE_STATUSES])
            )
          )
        )
        .limit(limit),
    onBatch: async (rows) => {
      for (const row of rows) {
        await deleteExecutionFiles(row.files, fileStats)
        if (budget && fileStats.filesDeleteFailed) throw new Error('Log file cleanup failed')
      }
    },
    afterDelete: (tx, rows) => markWorkflowActivityDirty(tx, rows),
    batchSize: WORKFLOW_LOG_CLEANUP_BATCH_SIZE,
    maxBatches: WORKFLOW_LOG_CLEANUP_MAX_BATCHES,
    totalRowLimit: WORKFLOW_LOG_CLEANUP_ROW_LIMIT,
  })

  return { ...dbStats, ...fileStats }
}

async function cleanupFreePlanOrphanedSnapshots(
  retentionHours: number,
  budget?: RowBudget
): Promise<void> {
  try {
    const retentionDays = Math.floor(retentionHours / 24)
    const snapshotsCleaned = await snapshotService.cleanupOrphanedSnapshots(
      retentionDays + 1,
      budget
    )
    logger.info(`Cleaned up ${snapshotsCleaned} orphaned snapshots`)
  } catch (snapshotError) {
    if (budget) throw snapshotError
    logger.error('Error cleaning up orphaned snapshots:', { snapshotError })
  }
}

export function runCleanupLogs(
  payload: CleanupJobPayload,
  budgets?: CleanupBudgets
): Promise<void> {
  return withRetentionAudit(payload, (tally, cutoff) =>
    cleanupExpiredLogs(payload, cutoff, tally, budgets)
  )
}

async function cleanupExpiredLogs(
  payload: CleanupJobPayload,
  retentionDate: Date,
  tally: RetentionTally,
  budgets?: CleanupBudgets
): Promise<void> {
  const startTime = Date.now()
  const { workspaceIds, retentionHours, label, plan, runGlobalHousekeeping } = payload

  if (workspaceIds.length === 0) {
    logger.info('No workspaces to process', { label })
    if (runGlobalHousekeeping && plan === 'free') {
      await cleanupFreePlanOrphanedSnapshots(retentionHours, budgets?.orphanSnapshots)
    }
    return
  }

  logger.info(
    `Cleaning ${workspaceIds.length} workspaces, cutoff: ${retentionDate.toISOString()}`,
    { label }
  )

  const workflowResults = await cleanupWorkflowExecutionLogs(
    workspaceIds,
    retentionDate,
    label,
    budgets?.workflowLogs
  )
  tally('workflowRuns', workflowResults.deleted)
  logger.info(
    `workflow_execution_logs files: ${workflowResults.filesDeleted}/${workflowResults.filesTotal} deleted, ${workflowResults.filesDeleteFailed} failed`,
    { label }
  )
  const largeValueResults = await cleanupLargeExecutionValues(
    workspaceIds,
    retentionDate,
    label,
    budgets?.largeValues
  )
  tally('largeValues', largeValueResults.largeValuesDeleted)
  logger.info(
    `execution_large_values: ${largeValueResults.largeValuesDeleted}/${largeValueResults.largeValuesTotal} deleted, ${largeValueResults.largeValuesDeleteFailed} failed`,
    { label }
  )
  const legacyLargeValueResults = await cleanupLegacyLargeExecutionValues(
    workspaceIds,
    retentionDate,
    label,
    budgets?.legacyLargeValues
  )
  tally('largeValues', legacyLargeValueResults.largeValuesDeleted)
  logger.info(
    `legacy_execution_large_values: ${legacyLargeValueResults.largeValuesDeleted}/${legacyLargeValueResults.largeValuesTotal} deleted, ${legacyLargeValueResults.largeValuesDeleteFailed} failed`,
    { label }
  )
  await cleanupLargeValueMetadata(workspaceIds, label, budgets)

  const jobResults = await batchDeleteByWorkspaceAndTimestamp({
    budget: budgets?.jobLogs,
    tableDef: jobExecutionLogs,
    workspaceIdCol: jobExecutionLogs.workspaceId,
    timestampCol: jobExecutionLogs.startedAt,
    workspaceIds,
    retentionDate,
    tableName: `${label}/job_execution_logs`,
    dbClient: cleanupDb,
  })
  tally('jobRuns', jobResults.deleted)

  if (runGlobalHousekeeping && plan === 'free') {
    await cleanupFreePlanOrphanedSnapshots(retentionHours, budgets?.orphanSnapshots)
  }

  const timeElapsed = (Date.now() - startTime) / 1000
  logger.info(`Job completed in ${timeElapsed.toFixed(2)}s`, { label })
}

export const cleanupLogsTask = task({
  id: 'cleanup-logs',
  machine: 'large-1x',
  queue: retentionCleanupQueue,
  retry: { maxAttempts: 1 },
  run: (payload: CleanupJobPayload | LimitedCleanupPayload) =>
    'limits' in payload
      ? runCleanupWithLimits('cleanup-logs', payload.limits, runCleanupLogs)
      : runCleanupLogs(payload),
})
