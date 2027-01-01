import { AuditAction, AuditResourceType } from '@sim/audit'
import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { describeError } from '@sim/utils/errors'
import { and, eq, inArray } from 'drizzle-orm'
import type { PurgedRun } from '@/lib/api/contracts/logs'
import { defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import {
  recordUseCaseAuditTx,
  type UseCaseAuditSource,
} from '@/lib/core/application/authorized-workspace-use-case'
import { OrganizationAdminRequiredError } from '@/lib/core/application/organization-role'
import type { DbTransaction } from '@/lib/db/types'
import { logOperations } from '@/lib/logs/application/operations'
import { type PurgedContent, purgeRunContent } from '@/lib/logs/purge/content'
import { contentIdsOf, planRunPurge, type PurgeTarget, type PurgeTree } from '@/lib/logs/purge/plan'
import { deleteRunRecords } from '@/lib/logs/purge/records'
import { clearAgentTurnState } from '@/lib/memory/conversation-store'
import { findUnfinishedExecutionUploads } from '@/lib/uploads/upload-session/service'
import { markExecutionsPurged } from '@/lib/workflows/executor/execution-id-claim'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import { isOrganizationAdminOrOwner } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('PurgeRunLogs')

/** Runs whose content is deleted at a time. */
const RUN_CONCURRENCY = 5

/** Time one request may spend deleting content. Runs it does not reach are reported as failed. */
const CONTENT_BUDGET_MS = 45_000

const NOT_FOUND =
  'This workspace has no log for the run. It was already purged or has expired, or the ID belongs to another workspace.'
const INCOMPLETE =
  'Some of the content could not be deleted, so the log was kept. Purge the run again to finish.'
const OUT_OF_TIME = 'There was no time left to finish this run. Purge it again to finish.'
const CHANGED = 'The run changed while it was being purged. Try again.'

export interface PurgeRunLogsInput {
  workspaceId: string
  runIds: string[]
}

/**
 * Records the purge in every workspace whose logs it set out to delete, finished or not. A custom
 * block run is logged in the workspace that publishes the block, which is not always the one being
 * purged. An entry names runs only by id.
 */
async function recordPurge(
  tx: DbTransaction,
  source: UseCaseAuditSource,
  attempted: readonly PurgeTarget[],
  purged: ReadonlySet<string>
): Promise<void> {
  for (const workspaceId of new Set(attempted.map((target) => target.workspaceId))) {
    const runIds = attempted
      .filter((target) => target.workspaceId === workspaceId)
      .map((target) => target.runId)
    const done = runIds.filter((runId) => purged.has(runId))
    const unfinished = runIds.filter((runId) => !purged.has(runId))
    await recordUseCaseAuditTx(tx, source, {
      workspaceId,
      action: AuditAction.WORKFLOW_RUN_LOGS_PURGED,
      resourceType: AuditResourceType.WORKSPACE,
      resourceId: workspaceId,
      description: `Permanently purged ${done.length} run ${done.length === 1 ? 'log' : 'logs'}${
        unfinished.length > 0 ? `, and could not finish ${unfinished.length}` : ''
      }`,
      metadata: {
        purgedRunCount: done.length,
        purgedRunIds: done,
        unfinishedRunCount: unfinished.length,
        unfinishedRunIds: unfinished,
      },
    })
  }
}

/** Those of `workspaceIds` the organization owns, none of which can move until the transaction ends. */
async function holdWorkspacesOf(
  tx: DbTransaction,
  organizationId: string,
  workspaceIds: readonly string[]
): Promise<Set<string>> {
  const owned = await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(inArray(workspace.id, [...workspaceIds]), eq(workspace.organizationId, organizationId))
    )
    .orderBy(workspace.id)
    .for('share')
  return new Set(owned.map(({ id }) => id))
}

/** Deletes the content of every run in `targets`, each on its own, and says how each one ended. */
async function purgeContent(
  targets: readonly PurgeTarget[]
): Promise<{ purgedContent: Map<string, PurgedContent>; failures: Map<string, string> }> {
  const purging = targets.flatMap(contentIdsOf)
  const signal = AbortSignal.timeout(CONTENT_BUDGET_MS)
  /** Many of these runs can share a workflow, whose turns are then cleared for all of them at once. */
  const clearedTurns = new Map<string, Promise<void>>()
  async function clearAgentTurns(workflowIds: Iterable<string>) {
    await Promise.all(
      [...workflowIds].map((workflowId) => {
        const cleared = clearedTurns.get(workflowId) ?? clearAgentTurnState(workflowId, purging)
        clearedTurns.set(workflowId, cleared)
        return cleared
      })
    )
  }

  /** No index narrows this read to the runs, so it is made once for all of them. */
  let unfinishedUploads: ReturnType<typeof findUnfinishedExecutionUploads> | undefined
  const loadUnfinishedUploads = () =>
    (unfinishedUploads ??= findUnfinishedExecutionUploads(purging))

  const purgedContent = new Map<string, PurgedContent>()
  const failures = new Map<string, string>()
  await mapWithConcurrency(targets, RUN_CONCURRENCY, async (target) => {
    try {
      signal.throwIfAborted()
      purgedContent.set(
        target.runId,
        await purgeRunContent(target, {
          purging,
          clearAgentTurns,
          unfinishedUploads: await loadUnfinishedUploads(),
          signal,
        })
      )
    } catch (error) {
      logger.error('Run content could not be purged completely', {
        runId: target.runId,
        error: describeError(error),
      })
      failures.set(target.runId, signal.aborted ? OUT_OF_TIME : INCOMPLETE)
    }
  })
  return { purgedContent, failures }
}

/**
 * Permanently deletes the logs of chosen runs, with everything the runs stored: inputs, outputs,
 * traces, and files. Custom block runs they started go with them.
 *
 * Each run ends on its own. Content goes first and the rows that name it last, so a run whose
 * content could not all be deleted keeps its log, is reported as failed, and is finished by purging
 * it again. The rows, the check that the caller still administers the organization that owns the
 * workspace, and the audit entry commit together, so no log disappears without a record of who
 * purged it.
 */
export const purgeRunLogs = defineAuthorizedWorkspaceUseCase({
  operation: logOperations.purge,
  resolveContext: ({ input }: { input: PurgeRunLogsInput }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  /** A retired workspace is read-only, but what it holds about a person can still be removed. */
  authorizationOptions: { allowRetired: true },
  async authorizeResource({ principal, context }) {
    const userId = requirePrincipalSubjectUserId(principal)
    const organizationId = context.workspaceOrganizationId
    if (!organizationId || !(await isOrganizationAdminOrOwner(userId, organizationId)))
      throw new OrganizationAdminRequiredError()
  },
  async execute({ principal, input, context, request }): Promise<PurgedRun[]> {
    const userId = requirePrincipalSubjectUserId(principal)
    const organizationId = context.workspaceOrganizationId
    if (!organizationId) throw new OrganizationAdminRequiredError()
    const runIds = [...new Set(input.runIds)]
    const plan = await planRunPurge({ workspaceId: context.workspaceId, organizationId, runIds })
    const ready = [...plan.values()].filter((tree) => tree.refusal === null)
    const targets = [...new Set(ready.flatMap((tree) => tree.targets))]

    /** First, so that an interrupted purge never leaves a copy served that no retry would find. */
    await markExecutionsPurged(db, targets.flatMap(contentIdsOf), 'purging')
    const { purgedContent, failures } = await purgeContent(targets)
    const failureOf = (tree: PurgeTree) =>
      tree.targets.map((target) => failures.get(target.runId)).find(Boolean)

    /** Content is gone by now, so who removed it is recorded even when its rows cannot go. */
    const source = { operation: logOperations.purge, organizationId, principal, request }
    const { purged, authorized } = await db
      .transaction(async (tx) => {
        /** Membership is locked before workspaces, as every writer of workspace access does. */
        const administers = await isOrganizationAdminOrOwner(userId, organizationId, tx, 'share')
        const owned = await holdWorkspacesOf(tx, organizationId, [
          context.workspaceId,
          ...targets.map((target) => target.workspaceId),
        ])
        const authorized = administers && owned.has(context.workspaceId)
        const emptied = authorized
          ? ready.filter(
              (tree) =>
                !failureOf(tree) && tree.targets.every((target) => owned.has(target.workspaceId))
            )
          : []
        const purged = await deleteRunRecords(tx, emptied, purgedContent)
        await recordPurge(tx, source, targets, purged)
        return { purged, authorized }
      })
      .catch(async (error) => {
        await db
          .transaction((tx) => recordPurge(tx, source, targets, new Set()))
          .catch((auditError) =>
            logger.error('Unfinished purge could not be recorded', {
              runIds: targets.map((target) => target.runId),
              error: describeError(auditError),
            })
          )
        throw error
      })
    if (!authorized) throw new OrganizationAdminRequiredError()

    return runIds.map((runId) => {
      const tree = plan.get(runId)
      const result = { runId, message: null, customBlockRunCount: 0, keptValueCount: 0 }
      if (!tree) return { ...result, outcome: 'not_found', message: NOT_FOUND }
      if (tree.refusal) return { ...result, outcome: 'refused', message: tree.refusal }
      if (!purged.has(runId))
        return { ...result, outcome: 'failed', message: failureOf(tree) ?? CHANGED }
      return {
        ...result,
        outcome: 'purged',
        customBlockRunCount: tree.targets.length - 1,
        keptValueCount: tree.targets.reduce(
          (total, target) => total + (purgedContent.get(target.runId)?.keptValueCount ?? 0),
          0
        ),
      }
    })
  },
})
