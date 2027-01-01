import {
  executionLargeValueReferences,
  jobExecutionLogs,
  pausedExecutions,
  resumeQueue,
  workflowExecutionLogs,
} from '@sim/db/schema'
import { and, eq, inArray } from 'drizzle-orm'
import { markWorkflowActivityDirty } from '@/lib/billing/activity-rollup/marks'
import type { DbTransaction } from '@/lib/db/types'
import type { PurgeTree } from '@/lib/logs/purge/plan'
import { isTerminalWorkflowExecutionStatus } from '@/lib/logs/types'
import { clearRunOutputFromCells } from '@/lib/table/rows/executions'
import { markExecutionsPurged } from '@/lib/workflows/executor/execution-id-claim'

/**
 * Deletes the rows of every run in `trees` and returns the ids of the runs it deleted. A tree with a
 * run that moved to another workspace or is in progress again keeps all its rows.
 */
export async function deleteRunRecords(
  tx: DbTransaction,
  trees: readonly PurgeTree[]
): Promise<Set<string>> {
  const planned = new Map(
    trees.flatMap((tree) => tree.targets.map((target) => [target.runId, target]))
  )
  const logs = await tx
    .select({
      runId: workflowExecutionLogs.executionId,
      workspaceId: workflowExecutionLogs.workspaceId,
      status: workflowExecutionLogs.status,
      startedAt: workflowExecutionLogs.startedAt,
    })
    .from(workflowExecutionLogs)
    .where(inArray(workflowExecutionLogs.executionId, [...planned.keys()]))
    .orderBy(workflowExecutionLogs.executionId)
    .for('update')
  const changed = new Set(
    logs
      .filter(
        (log) =>
          log.workspaceId !== planned.get(log.runId)?.workspaceId ||
          !isTerminalWorkflowExecutionStatus(log.status)
      )
      .map((log) => log.runId)
  )
  const targets = trees
    .filter((tree) => !tree.targets.some((target) => changed.has(target.runId)))
    .flatMap((tree) => tree.targets)
  const deleted = new Set(targets.map((target) => target.runId))
  if (deleted.size === 0) return deleted
  const runIds = [...deleted]

  await tx
    .delete(executionLargeValueReferences)
    .where(
      and(
        inArray(executionLargeValueReferences.workspaceId, [
          ...new Set(targets.map((target) => target.workspaceId)),
        ]),
        inArray(executionLargeValueReferences.executionId, runIds)
      )
    )
  const resumes = await tx
    .select({ runId: resumeQueue.newExecutionId })
    .from(resumeQueue)
    .innerJoin(pausedExecutions, eq(pausedExecutions.id, resumeQueue.pausedExecutionId))
    .where(inArray(pausedExecutions.executionId, runIds))
  /** The records of their deleted values stay, and would pass for something left to purge. */
  await markExecutionsPurged(tx, [...runIds, ...resumes.map((resume) => resume.runId)], 'purged')
  await clearRunOutputFromCells(tx, runIds)
  /** Takes the run's `resume_queue` rows with it. */
  await tx.delete(pausedExecutions).where(inArray(pausedExecutions.executionId, runIds))
  await tx.delete(jobExecutionLogs).where(inArray(jobExecutionLogs.executionId, runIds))
  await tx.delete(workflowExecutionLogs).where(inArray(workflowExecutionLogs.executionId, runIds))

  const deletedLogs = logs.filter((log) => deleted.has(log.runId))
  await markWorkflowActivityDirty(tx, deletedLogs)
  return deleted
}
