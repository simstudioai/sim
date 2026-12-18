import {
  apiKey,
  document,
  invitation,
  invitationWorkspaceGrant,
  knowledgeBase,
  knowledgeConnector,
  mcpServers,
  userTableDefinitions,
  workflow,
  workflowMcpServer,
  workspace,
  workspaceFiles,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { chunkArray } from '@sim/utils/helpers'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { withLockTimeout } from '@/lib/db/advisory-locks'
import { TransactionRetryRequestedError, withTransactionRetry } from '@/lib/db/transaction'
import type { DbTransaction } from '@/lib/db/types'
import {
  acquireInvitationMutationLocks,
  INVITATION_MUTATION_LOCK_TIMEOUT_MS,
} from '@/lib/invitations/locks'
import { mcpPubSub } from '@/lib/mcp/pubsub'
import { mcpService } from '@/lib/mcp/service'
import { type StoppedRun, stopLiveRunsTx } from '@/lib/mothership/async-runs/repository'
import {
  archiveProjectWithLastEnvironment,
  lockWorkspaceProjectExclusive,
} from '@/lib/projects/membership'
import {
  ARCHIVE_NOTIFICATION_CONCURRENCY,
  archiveWorkflowBatchInTransaction,
  finishWorkflowArchive,
  WORKFLOW_ARCHIVE_BATCH_SIZE,
} from '@/lib/workflows/lifecycle'
import { getWorkspaceWithOwner } from '@/lib/workspaces/permissions/utils'
import {
  recordRetiredWorkspaceDeletionTx,
  type WorkspaceArchiveActor,
} from '@/lib/workspaces/retirement/outcomes'
import { cancelPendingAccessRequestsTx } from '@/ee/access-requests/lib/filing'

const logger = createLogger('WorkspaceLifecycle')

/** What an environment archive must announce once its transaction commits. */
export interface EnvironmentArchiveEffects {
  workspaceId: string
  workflows: { id: string; serverIds: string[] }[]
  serverIds: string[]
  /**
   * Chat runs the archive stopped. The caller delivers their Stop with `deliverRunStops`:
   * this module sits in page graphs that must not load that delivery.
   */
  stoppedRuns: StoppedRun[]
}

interface ArchiveWorkspaceOptions {
  requestId: string
  /** Who the record of a retired workspace's deleted items names. */
  actor: WorkspaceArchiveActor
  expectedOwnerId?: string
  /**
   * Archives only a workspace retired before this time, so a concurrent restore wins and a
   * workspace retired again since it was read keeps its full retention window.
   */
  retiredBefore?: Date
  /**
   * Starts delivering the Stop the archive committed for its live Chat runs, before the slower
   * post-commit cleanup. Injected because this module sits in page graphs that must not load
   * the delivery; without it the runs stop on run control's next read.
   */
  deliverStops?: (runs: StoppedRun[]) => void
}

interface ArchiveWorkspaceResult {
  archived: boolean
  workspaceName?: string
  /** The Project archived with its last active environment, for the caller's audit. */
  archivedProject?: { id: string; name: string }
}

const DELETION_ATTEMPTS = 5

/** What a deletion must lock grew before it held all of it; a fresh attempt locks the new set. */
export class DeletionLockSetChangedError extends TransactionRetryRequestedError {
  constructor(message: string) {
    super(message)
    this.name = 'DeletionLockSetChangedError'
  }
}

/**
 * The transaction a workspace or project deletion runs in. It starts over when what it must lock
 * grew meanwhile, and is refused with a conflict once that outlasts every attempt. A lock timeout
 * is a conflict at once, so nobody waits one out several times.
 */
export async function withDeletionTransaction<T>(
  fn: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  try {
    return await withTransactionRetry(fn, { attempts: DELETION_ATTEMPTS, label: 'deletion' })
  } catch (error) {
    if (!(error instanceof DeletionLockSetChangedError)) throw error
    throw new OrchestrationError('conflict', error.message)
  }
}

async function readPendingInvitationIds(
  tx: DbTransaction,
  workspaceIds: string[]
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ id: invitation.id })
    .from(invitation)
    .innerJoin(invitationWorkspaceGrant, eq(invitationWorkspaceGrant.invitationId, invitation.id))
    .where(
      and(
        eq(invitation.status, 'pending'),
        inArray(invitationWorkspaceGrant.workspaceId, workspaceIds)
      )
    )
  return rows.map((row) => row.id)
}

/**
 * Takes the invitation locks of the workspaces `deleting` covers and of every pending invitation to
 * them, ahead of the project and workspace rows: acceptance holds its invitation while it waits for
 * the workspace, so cancelling that invitation with the row already held would deadlock. Sending an
 * invitation takes the workspace's key, so the set cannot grow once it is held; if it grew before
 * that, the new invitation's own lock would now be taken out of order, so
 * {@link withDeletionTransaction}, which the caller runs in, starts over.
 */
export async function lockPendingWorkspaceInvitations(
  tx: DbTransaction,
  workspaceIds: string[],
  deleting: 'workspace' | 'project'
): Promise<void> {
  const locked = new Set(await readPendingInvitationIds(tx, workspaceIds))
  try {
    await withLockTimeout(tx, INVITATION_MUTATION_LOCK_TIMEOUT_MS, () =>
      acquireInvitationMutationLocks(tx, { invitationIds: [...locked], workspaceIds })
    )
  } catch (error) {
    if (getPostgresErrorCode(error) !== '55P03') throw error
    throw new OrchestrationError(
      'conflict',
      `Invitations to this ${deleting} are being changed. Try again.`
    )
  }
  const current = await readPendingInvitationIds(tx, workspaceIds)
  if (current.some((id) => !locked.has(id)))
    throw new DeletionLockSetChangedError(
      `Someone was invited to this ${deleting} while it was being deleted. Try again.`
    )
}

export async function archiveWorkspace(
  workspaceId: string,
  options: ArchiveWorkspaceOptions
): Promise<ArchiveWorkspaceResult> {
  const workspaceRecord = await getWorkspaceWithOwner(workspaceId, { includeArchived: true })

  if (!workspaceRecord) {
    return { archived: false }
  }

  /** Retrying deletion also archives children left active by an older or incomplete deletion. */
  const now = workspaceRecord.archivedAt ?? new Date()

  const outcome = await withDeletionTransaction(async (tx) => {
    await lockPendingWorkspaceInvitations(tx, [workspaceId], 'workspace')
    const owningProject = await lockWorkspaceProjectExclusive(tx, workspaceId)
    /** Waits out in-flight workflow creation and restore, so their rows are archived too. */
    const [current] = await tx
      .select({ ownerId: workspace.ownerId, retiredAt: workspace.retiredAt })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
      .for('no key update')
    if (!current) return null
    if (options.expectedOwnerId && current.ownerId !== options.expectedOwnerId) return null
    if (
      options.retiredBefore &&
      !(current.retiredAt && current.retiredAt < options.retiredBefore)
    ) {
      return null
    }
    await recordRetiredWorkspaceDeletionTx(tx, workspaceId, options.actor)
    const projectArchived =
      owningProject !== null &&
      (await archiveProjectWithLastEnvironment(tx, owningProject.id, workspaceId, now))
    return {
      effects: await archiveEnvironmentInTransaction(tx, workspaceId, now),
      archivedProject: projectArchived
        ? { id: owningProject.id, name: owningProject.name }
        : undefined,
    }
  })
  if (!outcome) return { archived: false }

  logger.info(`Archived workspace ${workspaceId}`, { requestId: options.requestId })
  options.deliverStops?.(outcome.effects.stoppedRuns)

  await finishEnvironmentArchive(outcome.effects, options.requestId)

  return {
    archived: !workspaceRecord.archivedAt,
    workspaceName: workspaceRecord.name,
    archivedProject: outcome.archivedProject,
  }
}

/**
 * Archives an environment, its active workflows and its live Chat runs in the caller's
 * transaction, batching the workflow statements; callers own the Project lifecycle. Announce
 * the returned effects with {@link finishEnvironmentArchive} after commit. The Project backfill
 * runs this before migrations, so it reads no column the oldest supported schema lacks; record a
 * retired workspace's items with `recordRetiredWorkspaceDeletionTx` before calling it.
 */
export async function archiveEnvironmentInTransaction(
  tx: DbTransaction,
  workspaceId: string,
  now: Date
): Promise<EnvironmentArchiveEffects> {
  const workflows: EnvironmentArchiveEffects['workflows'] = []
  const active = await tx
    .select({ id: workflow.id })
    .from(workflow)
    .where(and(eq(workflow.workspaceId, workspaceId), isNull(workflow.archivedAt)))
    .orderBy(asc(workflow.id))
  for (const batch of chunkArray(
    active.map((row) => row.id),
    WORKFLOW_ARCHIVE_BATCH_SIZE
  )) {
    workflows.push(...(await archiveWorkflowBatchInTransaction(tx, batch, now)))
  }
  const serverIds = await archiveWorkspaceRecordsInTransaction(tx, workspaceId, now)
  const stoppedRuns = await stopLiveRunsTx(tx, { workspaceId })
  return { workspaceId, workflows, serverIds, stoppedRuns }
}

/**
 * Announces a committed environment archive. Cleanup is best-effort by default; maintenance
 * callers can require provider cleanup to succeed before recording completion.
 */
export async function finishEnvironmentArchive(
  effects: EnvironmentArchiveEffects,
  requestId: string,
  options: { strictExternalCleanup?: boolean } = {}
): Promise<void> {
  const { workspaceId } = effects
  try {
    const cleanupErrors: unknown[] = []
    await mapWithConcurrency(effects.workflows, ARCHIVE_NOTIFICATION_CONCURRENCY, (row) =>
      finishWorkflowArchive(row.id, workspaceId, row.serverIds, {
        requestId,
        strictExternalCleanup: options.strictExternalCleanup,
      }).catch((error: unknown) => {
        if (options.strictExternalCleanup) {
          cleanupErrors.push(error)
          return
        }
        logger.warn(`Post-archive notification failed for workflow ${row.id}`, { requestId, error })
      })
    )
    if (cleanupErrors.length > 0) throw cleanupErrors[0]
  } finally {
    await mcpService.clearCache(workspaceId).catch(() => undefined)
    for (const serverId of effects.serverIds) {
      try {
        mcpPubSub.publishWorkflowToolsChanged({ serverId, workspaceId })
      } catch (error) {
        logger.warn(`MCP tools-changed publish failed for server ${serverId}`, {
          requestId,
          error,
        })
      }
    }
  }
}

/** The workspace row and its non-workflow resources; returns the deployed MCP server ids. */
async function archiveWorkspaceRecordsInTransaction(
  tx: DbTransaction,
  workspaceId: string,
  now: Date
): Promise<string[]> {
  await tx
    .update(knowledgeBase)
    .set({
      deletedAt: now,
      updatedAt: now,
    })
    .where(and(eq(knowledgeBase.workspaceId, workspaceId), isNull(knowledgeBase.deletedAt)))

  const workspaceKbIds = await tx
    .select({ id: knowledgeBase.id })
    .from(knowledgeBase)
    .where(eq(knowledgeBase.workspaceId, workspaceId))

  const knowledgeBaseIds = workspaceKbIds.map((entry) => entry.id)
  if (knowledgeBaseIds.length > 0) {
    await tx
      .update(document)
      .set({ archivedAt: now })
      .where(
        and(
          inArray(document.knowledgeBaseId, knowledgeBaseIds),
          isNull(document.archivedAt),
          isNull(document.deletedAt)
        )
      )

    await tx
      .update(knowledgeConnector)
      .set({ archivedAt: now, status: 'paused', updatedAt: now })
      .where(
        and(
          inArray(knowledgeConnector.knowledgeBaseId, knowledgeBaseIds),
          isNull(knowledgeConnector.archivedAt),
          isNull(knowledgeConnector.deletedAt)
        )
      )
  }

  await tx
    .update(userTableDefinitions)
    .set({
      archivedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(userTableDefinitions.workspaceId, workspaceId),
        isNull(userTableDefinitions.archivedAt)
      )
    )

  await tx
    .update(workspaceFiles)
    .set({
      deletedAt: now,
    })
    .where(and(eq(workspaceFiles.workspaceId, workspaceId), isNull(workspaceFiles.deletedAt)))

  await tx
    .update(invitation)
    .set({
      status: 'cancelled',
      updatedAt: now,
    })
    .where(
      and(
        eq(invitation.status, 'pending'),
        sql`${invitation.id} IN (
            SELECT ${invitationWorkspaceGrant.invitationId}
            FROM ${invitationWorkspaceGrant}
            WHERE ${invitationWorkspaceGrant.workspaceId} = ${workspaceId}
          )`
      )
    )

  await cancelPendingAccessRequestsTx(tx, {
    workspaceIds: [workspaceId],
    reason: 'The workspace was deleted.',
  })

  await tx
    .delete(apiKey)
    .where(and(eq(apiKey.workspaceId, workspaceId), eq(apiKey.type, 'workspace')))

  /** Every server is announced, so a retry still invalidates; only live ones are stamped. */
  const servers = await tx
    .select({ id: workflowMcpServer.id })
    .from(workflowMcpServer)
    .where(eq(workflowMcpServer.workspaceId, workspaceId))
  await tx
    .update(workflowMcpServer)
    .set({
      deletedAt: now,
      isPublic: false,
      updatedAt: now,
    })
    .where(and(eq(workflowMcpServer.workspaceId, workspaceId), isNull(workflowMcpServer.deletedAt)))

  await tx
    .update(mcpServers)
    .set({
      deletedAt: now,
      enabled: false,
      updatedAt: now,
    })
    .where(and(eq(mcpServers.workspaceId, workspaceId), isNull(mcpServers.deletedAt)))

  await tx
    .update(workspace)
    .set({
      archivedAt: now,
      updatedAt: now,
    })
    .where(and(eq(workspace.id, workspaceId), isNull(workspace.archivedAt)))
  return servers.map((server) => server.id)
}
