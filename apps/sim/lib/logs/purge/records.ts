import {
  executionLargeValueReferences,
  jobExecutionLogs,
  pausedExecutions,
  workflowExecutionLogs,
  workspaceFiles,
} from '@sim/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import { markWorkflowActivityDirty } from '@/lib/billing/activity-rollup/marks'
import type { DbTransaction } from '@/lib/db/types'
import type { PurgedContent } from '@/lib/logs/purge/content'
import { contentIdsOf, isRunInProgress, livePausesOf, type PurgeTree } from '@/lib/logs/purge/plan'
import { clearRunOutputFromCells } from '@/lib/table/rows/executions'
import { markExecutionsPurged } from '@/lib/workflows/executor/execution-id-claim'

/**
 * Deletes the rows of every run in `trees`, whose content is already gone, and returns the ids of the runs it deleted. A tree with a
 * run that moved to another workspace, or is in progress or paused again, keeps all its rows.
 */
export async function deleteRunRecords(
  tx: DbTransaction,
  trees: readonly PurgeTree[],
  purgedContent: ReadonlyMap<string, PurgedContent>
): Promise<Set<string>> {
  const planned = new Map(
    trees.flatMap((tree) => tree.targets.map((target) => [target.runId, target]))
  )
  const plannedIds = [...planned.keys()]
  const logs = await tx
    .select({
      runId: workflowExecutionLogs.executionId,
      workspaceId: workflowExecutionLogs.workspaceId,
      status: workflowExecutionLogs.status,
      startedAt: workflowExecutionLogs.startedAt,
    })
    .from(workflowExecutionLogs)
    .where(inArray(workflowExecutionLogs.executionId, plannedIds))
    .orderBy(workflowExecutionLogs.executionId)
    .for('update')
  const jobLogs = await tx
    .select({
      runId: jobExecutionLogs.executionId,
      workspaceId: jobExecutionLogs.workspaceId,
      status: jobExecutionLogs.status,
    })
    .from(jobExecutionLogs)
    .where(inArray(jobExecutionLogs.executionId, plannedIds))
    .orderBy(jobExecutionLogs.executionId)
    .for('update')
  const livePauses = await tx
    .select({ runId: pausedExecutions.executionId })
    .from(pausedExecutions)
    .where(livePausesOf(plannedIds))
  const changed = new Set(livePauses.map((pause) => pause.runId))
  for (const [kind, runs] of [['workflow', logs] as const, ['job', jobLogs] as const])
    for (const { runId, workspaceId, status } of runs)
      if (workspaceId !== planned.get(runId)?.workspaceId || isRunInProgress(kind, status))
        changed.add(runId)
  const targets = trees
    .filter((tree) => !tree.targets.some((target) => changed.has(target.runId)))
    .flatMap((tree) => tree.targets)
  const deleted = new Set(targets.map((target) => target.runId))
  if (deleted.size === 0) return deleted
  const runIds = [...deleted]
  const contentIds = targets.flatMap(contentIdsOf)

  await tx
    .delete(executionLargeValueReferences)
    .where(
      and(
        inArray(executionLargeValueReferences.workspaceId, [
          ...new Set(targets.map((target) => target.workspaceId)),
        ]),
        inArray(executionLargeValueReferences.executionId, contentIds)
      )
    )
  /** The records of their deleted values stay, and would pass for something left to purge. */
  await markExecutionsPurged(tx, contentIds, 'purged')
  await clearRunOutputFromCells(tx, contentIds)
  const fileKeys = runIds.flatMap((runId) => purgedContent.get(runId)?.fileKeys ?? [])
  await tx
    .delete(workspaceFiles)
    .where(and(inArray(workspaceFiles.key, fileKeys), eq(workspaceFiles.context, 'execution')))
  /** Takes the run's `resume_queue` rows with it. */
  await tx.delete(pausedExecutions).where(inArray(pausedExecutions.executionId, runIds))
  await tx.delete(jobExecutionLogs).where(inArray(jobExecutionLogs.executionId, runIds))
  await tx.delete(workflowExecutionLogs).where(inArray(workflowExecutionLogs.executionId, runIds))

  const deletedLogs = logs.filter((log) => deleted.has(log.runId))
  await markWorkflowActivityDirty(tx, deletedLogs)
  return deleted
}
