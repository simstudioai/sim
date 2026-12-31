import { db } from '@sim/db'
import {
  apiKey,
  chat,
  folder as folderTable,
  webhook,
  workflow,
  workflowDeploymentVersion,
  workflowMcpTool,
  workflowSchedule,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import { chunkArray } from '@sim/utils/helpers'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { env } from '@/lib/core/config/env'
import { PlatformEvents } from '@/lib/core/telemetry'
import { generateRequestId } from '@/lib/core/utils/request'
import { getSocketServerUrl } from '@/lib/core/utils/urls'
import type { DbTransaction } from '@/lib/db/types'
import { mcpPubSub } from '@/lib/mcp/pubsub'
import { releaseWebhookPathClaims } from '@/lib/webhooks/path-claims'
import { supersedeInFlightDeploymentOperations } from '@/lib/workflows/persistence/deployment-operations'
import { getWorkflowById } from '@/lib/workflows/utils'
import { lockActiveWorkspace } from '@/lib/workspaces/active-workspace'
import { notOwnedByMove } from '@/lib/workspaces/retirement/move/webhook-cleanup-event'

const logger = createLogger('WorkflowLifecycle')

/** Workflows archived per statement batch inside an archive transaction. */
export const WORKFLOW_ARCHIVE_BATCH_SIZE = 1_000
/** Archived workflows announced at once: socket, webhook-provider and MCP calls. */
export const ARCHIVE_NOTIFICATION_CONCURRENCY = 8

interface ArchiveWorkflowOptions {
  requestId: string
  notifySocket?: boolean
  archivedAt?: Date
  strictExternalCleanup?: boolean
}

async function notifyWorkflowArchived(workflowId: string, requestId: string): Promise<void> {
  try {
    const socketResponse = await fetch(`${getSocketServerUrl()}/api/workflow-deleted`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': env.INTERNAL_API_SECRET,
      },
      body: JSON.stringify({ workflowId }),
    })

    if (!socketResponse.ok) {
      logger.warn(`Failed to notify Socket.IO about archived workflow ${workflowId}`, { requestId })
    }
  } catch (error) {
    logger.warn(`Error notifying Socket.IO about archived workflow ${workflowId}`, {
      requestId,
      error,
    })
  }
}

/**
 * The workflows' webhooks to unsubscribe, the archived ones included: the archive itself archives
 * them first. A row a move of the workflow took is left to the move's own cleanup, which
 * unsubscribes it in the workspace that made it.
 */
function selectWebhooksForCleanup(workflowIds: string[]) {
  return db
    .select({
      webhook: webhook,
      workflow: {
        id: workflow.id,
        userId: workflow.userId,
        ownerIsStandIn: workflow.ownerIsStandIn,
        workspaceId: workflow.workspaceId,
      },
    })
    .from(webhook)
    .innerJoin(workflow, eq(webhook.workflowId, workflow.id))
    .where(and(inArray(webhook.workflowId, workflowIds), notOwnedByMove(webhook)))
}

type WebhookCleanupRow = Awaited<ReturnType<typeof selectWebhooksForCleanup>>[number]

/** Every listed workflow's webhooks, keyed by workflow, one statement per batch of workflows. */
async function loadWebhooksForCleanup(
  workflowIds: readonly string[]
): Promise<Map<string, WebhookCleanupRow[]>> {
  const webhooksByWorkflow = new Map<string, WebhookCleanupRow[]>(
    workflowIds.map((workflowId) => [workflowId, []])
  )
  for (const batch of chunkArray([...workflowIds], WORKFLOW_ARCHIVE_BATCH_SIZE)) {
    for (const row of await selectWebhooksForCleanup(batch)) {
      webhooksByWorkflow.get(row.workflow.id)?.push(row)
    }
  }
  return webhooksByWorkflow
}

async function cleanupExternalWebhooksForWorkflow(
  workflowId: string,
  requestId: string,
  strict = false,
  preloaded?: WebhookCleanupRow[]
): Promise<void> {
  try {
    const webhooksToCleanup = preloaded ?? (await selectWebhooksForCleanup([workflowId]))
    if (webhooksToCleanup.length === 0) return
    const { cleanupExternalWebhook } = await import('@/lib/webhooks/provider-subscriptions')

    for (const webhookData of webhooksToCleanup) {
      try {
        await cleanupExternalWebhook(webhookData.webhook, webhookData.workflow, requestId, {
          throwOnError: strict,
        })
      } catch (error) {
        if (strict) throw error
        logger.warn(
          `Failed to cleanup external webhook ${webhookData.webhook.id} for workflow ${workflowId}`,
          { requestId, error }
        )
      }
    }
  } catch (error) {
    if (strict) throw error
    logger.warn(`Error during external webhook cleanup for workflow ${workflowId}`, {
      requestId,
      error,
    })
  }
}

export async function archiveWorkflow(
  workflowId: string,
  options: ArchiveWorkflowOptions
): Promise<{ archived: boolean; workflow: Awaited<ReturnType<typeof getWorkflowById>> | null }> {
  const existingWorkflow = await getWorkflowById(workflowId, { includeArchived: true })

  if (!existingWorkflow) {
    return { archived: false, workflow: null }
  }

  if (existingWorkflow.archivedAt) {
    return { archived: false, workflow: existingWorkflow }
  }

  const now = options.archivedAt ?? new Date()
  const affectedWorkflowMcpServers = await db
    .select({ serverId: workflowMcpTool.serverId })
    .from(workflowMcpTool)
    .where(and(eq(workflowMcpTool.workflowId, workflowId), isNull(workflowMcpTool.archivedAt)))

  await db.transaction((tx) => archiveWorkflowsInTransaction(tx, [workflowId], now))

  await finishWorkflowArchive(
    workflowId,
    existingWorkflow.workspaceId,
    affectedWorkflowMcpServers.map((row) => row.serverId),
    options
  )

  return {
    archived: true,
    workflow: await getWorkflowById(workflowId, { includeArchived: true }),
  }
}

interface RestoreWorkflowOptions {
  requestId: string
}

export async function restoreWorkflow(
  workflowId: string,
  options: RestoreWorkflowOptions
): Promise<{ restored: boolean; workflow: Awaited<ReturnType<typeof getWorkflowById>> | null }> {
  const existingWorkflow = await getWorkflowById(workflowId, { includeArchived: true })

  if (!existingWorkflow) {
    return { restored: false, workflow: null }
  }

  if (!existingWorkflow.archivedAt) {
    return { restored: false, workflow: existingWorkflow }
  }

  if (existingWorkflow.workspaceId) {
    const { getWorkspaceWithOwner } = await import('@/lib/workspaces/permissions/utils')
    const ws = await getWorkspaceWithOwner(existingWorkflow.workspaceId)
    if (!ws || ws.archivedAt) {
      throw new Error('Cannot restore workflow into an archived workspace')
    }
  }

  let clearFolderId = false
  if (existingWorkflow.folderId) {
    const [folder] = await db
      .select({ archivedAt: folderTable.deletedAt })
      .from(folderTable)
      .where(
        and(eq(folderTable.id, existingWorkflow.folderId), eq(folderTable.resourceType, 'workflow'))
      )

    if (!folder || folder.archivedAt) {
      clearFolderId = true
    }
  }

  const now = new Date()

  /**
   * `archiveWorkflow` stamps the workflow and its dependents with ONE timestamp, and only
   * touches dependents that were still active. So the workflow's own `archivedAt` identifies
   * exactly the rows this archive took down.
   *
   * Restoring by `workflowId` alone instead resurrects a webhook or chat the user had archived
   * independently, days earlier — it was never part of this archive and the user never asked
   * for it back. Matching the stamp is the same rule the folder cascade uses, and it is what
   * the restore semantics documented for this feature actually promise.
   */
  const archivedAt = existingWorkflow.archivedAt

  await db.transaction(async (tx) => {
    if (existingWorkflow.workspaceId) await lockActiveWorkspace(tx, existingWorkflow.workspaceId)

    await tx
      .update(workflow)
      .set({
        archivedAt: null,
        updatedAt: now,
        ...(clearFolderId && { folderId: null }),
      })
      .where(eq(workflow.id, workflowId))

    await tx
      .update(workflowSchedule)
      .set({ archivedAt: null, updatedAt: now })
      .where(
        and(
          eq(workflowSchedule.workflowId, workflowId),
          eq(workflowSchedule.archivedAt, archivedAt)
        )
      )

    await tx
      .update(webhook)
      .set({ archivedAt: null, updatedAt: now })
      .where(and(eq(webhook.workflowId, workflowId), eq(webhook.archivedAt, archivedAt)))

    await tx
      .update(chat)
      .set({ archivedAt: null, updatedAt: now })
      .where(and(eq(chat.workflowId, workflowId), eq(chat.archivedAt, archivedAt)))

    await tx
      .update(workflowMcpTool)
      .set({ archivedAt: null, updatedAt: now })
      .where(
        and(eq(workflowMcpTool.workflowId, workflowId), eq(workflowMcpTool.archivedAt, archivedAt))
      )
  })

  logger.info(`Restored workflow ${workflowId}`, { requestId: options.requestId })

  return {
    restored: true,
    workflow: await getWorkflowById(workflowId),
  }
}

/**
 * Archives the still-active workflows among `workflowIds` in one transaction, a fixed number of
 * statements per batch, then announces each archive after commit. Returns how many it archived:
 * a workflow another archive got to first is neither counted nor announced twice.
 */
async function archiveWorkflows(
  workflowIds: string[],
  options: ArchiveWorkflowOptions
): Promise<number> {
  const uniqueWorkflowIds = Array.from(new Set(workflowIds))
  if (uniqueWorkflowIds.length === 0) return 0
  const now = options.archivedAt ?? new Date()

  const archived = await db.transaction(async (tx) => {
    const rows: Array<{ id: string; workspaceId: string | null; serverIds: string[] }> = []
    for (const batch of chunkArray(uniqueWorkflowIds, WORKFLOW_ARCHIVE_BATCH_SIZE)) {
      // No row lock here: the archive takes its locks in the order every other archive path
      // does (dependents, then the workflow row), and its final update reports what it archived.
      const active = await tx
        .select({ id: workflow.id, workspaceId: workflow.workspaceId })
        .from(workflow)
        .where(and(inArray(workflow.id, batch), isNull(workflow.archivedAt)))
      if (active.length === 0) continue
      const workspaceIdById = new Map(active.map((row) => [row.id, row.workspaceId]))
      const archived = await archiveWorkflowBatchInTransaction(
        tx,
        active.map((row) => row.id),
        now
      )
      for (const row of archived) {
        rows.push({ ...row, workspaceId: workspaceIdById.get(row.id) ?? null })
      }
    }
    return rows
  })

  if (archived.length === 0) return 0
  // A failed batch read leaves each workflow to read its own webhooks, as a single archive does.
  const webhooksByWorkflow = await loadWebhooksForCleanup(archived.map((row) => row.id)).catch(
    (error: unknown) => {
      logger.warn('Batched webhook read for archive cleanup failed', {
        requestId: options.requestId,
        error,
      })
      return undefined
    }
  )
  const cleanupErrors: unknown[] = []
  await mapWithConcurrency(archived, ARCHIVE_NOTIFICATION_CONCURRENCY, (row) =>
    finishWorkflowArchive(
      row.id,
      row.workspaceId,
      row.serverIds,
      options,
      webhooksByWorkflow?.get(row.id)
    ).catch((error: unknown) => {
      if (options.strictExternalCleanup) {
        cleanupErrors.push(error)
        return
      }
      logger.warn('Post-archive notification failed', {
        workflowId: row.id,
        requestId: options.requestId,
        error,
      })
    })
  )
  if (cleanupErrors.length > 0) throw cleanupErrors[0]

  return archived.length
}

export async function archiveWorkflowsForWorkspace(
  workspaceId: string,
  options: ArchiveWorkflowOptions
): Promise<number> {
  const workflows = await db
    .select({ id: workflow.id })
    .from(workflow)
    .where(and(eq(workflow.workspaceId, workspaceId), isNull(workflow.archivedAt)))

  return archiveWorkflows(
    workflows.map((entry) => entry.id),
    options
  )
}

export async function archiveWorkflowsByIdsInWorkspace(
  workspaceId: string,
  workflowIds: string[],
  options: ArchiveWorkflowOptions
): Promise<number> {
  if (workflowIds.length === 0) {
    return 0
  }

  const workflows = await db
    .select({ id: workflow.id })
    .from(workflow)
    .where(
      and(
        eq(workflow.workspaceId, workspaceId),
        isNull(workflow.archivedAt),
        inArray(workflow.id, workflowIds)
      )
    )

  return archiveWorkflows(
    workflows.map((entry) => entry.id),
    options
  )
}

/**
 * Disables all resources owned by a banned user by archiving every workspace
 * they own (cascading to workflows, chats, KBs, tables, files, etc.),
 * deleting their personal API keys, and stopping the workflow runs in progress
 * in every workspace they own once it is archived, including ones archived
 * earlier. Each archive records Stop for its Chat runs, which they read on their
 * next run-control call.
 *
 * Runs the user started in workspaces they do not own keep going. The log row
 * has no actor column, and the user it records is the billed account for
 * schedule and webhook runs, so it cannot tell whose run it is; revoking the
 * keys and sessions stops the user starting more.
 */
export async function disableUserResources(userId: string): Promise<void> {
  const requestId = generateRequestId()
  logger.info(`Disabling resources for banned user ${userId}`, { requestId })

  const { archiveWorkspace } = await import('@/lib/workspaces/lifecycle')

  /** Revoked first: the keys are the ban's access boundary, and an archive may fail. */
  await db.delete(apiKey).where(eq(apiKey.userId, userId))

  const owned = await db
    .select({ id: workspace.id, archivedAt: workspace.archivedAt })
    .from(workspace)
    .where(eq(workspace.ownerId, userId))
  const ownedWorkspaces = owned.filter((row) => !row.archivedAt)

  const { recordExecutionStops, signalExecutionStops } =
    await import('@/lib/execution/removal-stop-records')
  /**
   * Records the workspaces' stops and signals their in-flight runs; the recorded stop's queue
   * sweep and retries run in the outbox worker, since this module sits in page graphs that must
   * not load that delivery. Logged, not thrown: the ban and archives have committed, and banning
   * the user again records the stops again, since every owned workspace is stopped, archived or
   * not.
   */
  let stopFailed = false
  const stopRuns = async (workspaceIds: string[]): Promise<void> => {
    if (workspaceIds.length === 0) return
    try {
      const executions = await db.transaction((tx) =>
        recordExecutionStops(tx, { workspaceIds, ownerId: userId })
      )
      await signalExecutionStops(executions)
    } catch (error) {
      stopFailed = true
      logger.error(`Failed to stop runs for banned user ${userId}`, {
        requestId,
        workspaceIds,
        error: getErrorMessage(error),
      })
    }
  }

  const failures: { workspaceId: string; error: unknown }[] = []
  /** Workspaces archived before this ban still have the runs an archive leaves going. */
  const stopping = [stopRuns(owned.filter((row) => row.archivedAt).map((row) => row.id))]
  // Sequential: environments of one Project contend on its exclusive lock.
  for (const row of ownedWorkspaces) {
    try {
      await archiveWorkspace(row.id, {
        requestId,
        actor: { kind: 'system' },
        expectedOwnerId: userId,
        /** Called once the archive commits, before its slower post-commit cleanup. */
        deliverStops: () => {
          stopping.push(stopRuns([row.id]))
        },
      })
    } catch (error) {
      failures.push({ workspaceId: row.id, error })
    }
  }

  await Promise.all(stopping)

  if (failures.length > 0) {
    logger.error(`Failed to archive workspaces for banned user ${userId}`, {
      requestId,
      failures: failures.map(({ workspaceId, error }) => ({
        workspaceId,
        error: getErrorMessage(error),
      })),
    })
    throw new AggregateError(
      failures.map((failure) => failure.error),
      `Failed to archive ${failures.length} of ${ownedWorkspaces.length} workspaces for banned user ${userId}`
    )
  }

  logger.info(
    `Disabled resources for user ${userId}: archived ${ownedWorkspaces.length} workspaces, deleted API keys, ${stopFailed ? 'failed to stop some of their runs' : 'stopped their runs'}`,
    { requestId }
  )
}

/**
 * Archives one batch (at most {@link WORKFLOW_ARCHIVE_BATCH_SIZE}) of active workflows in the
 * caller's transaction. Returns each workflow this call archived with the deployed MCP servers
 * it was a tool on, for {@link finishWorkflowArchive} after commit.
 */
export async function archiveWorkflowBatchInTransaction(
  tx: DbTransaction,
  workflowIds: readonly string[],
  now: Date
): Promise<Array<{ id: string; serverIds: string[] }>> {
  if (workflowIds.length === 0) return []
  const tools = await tx
    .select({ workflowId: workflowMcpTool.workflowId, serverId: workflowMcpTool.serverId })
    .from(workflowMcpTool)
    .where(
      and(inArray(workflowMcpTool.workflowId, [...workflowIds]), isNull(workflowMcpTool.archivedAt))
    )
  const serverIdsByWorkflow = new Map<string, string[]>()
  for (const tool of tools) {
    const serverIds = serverIdsByWorkflow.get(tool.workflowId)
    if (serverIds) serverIds.push(tool.serverId)
    else serverIdsByWorkflow.set(tool.workflowId, [tool.serverId])
  }
  const archivedIds = await archiveWorkflowsInTransaction(tx, workflowIds, now)
  return workflowIds
    .filter((id) => archivedIds.has(id))
    .map((id) => ({ id, serverIds: serverIdsByWorkflow.get(id) ?? [] }))
}

/**
 * Durable archive state shared by single-workflow and batch archival. Each
 * statement covers the whole batch, so the round trips do not grow with its size. Returns the
 * workflows this call archived, leaving out any already archived.
 */
async function archiveWorkflowsInTransaction(
  tx: DbTransaction,
  workflowIds: readonly string[],
  now: Date
): Promise<Set<string>> {
  if (workflowIds.length === 0) return new Set()
  await supersedeInFlightDeploymentOperations(tx, workflowIds)
  await releaseWebhookPathClaims(tx, workflowIds)

  await tx
    .update(workflowSchedule)
    .set({
      archivedAt: now,
      updatedAt: now,
      status: 'disabled',
      nextRunAt: null,
      lastQueuedAt: null,
    })
    .where(
      and(inArray(workflowSchedule.workflowId, workflowIds), isNull(workflowSchedule.archivedAt))
    )

  await tx
    .update(webhook)
    .set({
      archivedAt: now,
      updatedAt: now,
      isActive: false,
    })
    .where(and(inArray(webhook.workflowId, workflowIds), isNull(webhook.archivedAt)))

  await tx
    .update(chat)
    .set({
      archivedAt: now,
      updatedAt: now,
      isActive: false,
    })
    .where(and(inArray(chat.workflowId, workflowIds), isNull(chat.archivedAt)))

  await tx
    .update(workflowMcpTool)
    .set({
      archivedAt: now,
      updatedAt: now,
    })
    .where(
      and(inArray(workflowMcpTool.workflowId, workflowIds), isNull(workflowMcpTool.archivedAt))
    )

  await tx
    .update(workflowDeploymentVersion)
    .set({
      isActive: false,
    })
    .where(
      and(
        inArray(workflowDeploymentVersion.workflowId, workflowIds),
        eq(workflowDeploymentVersion.isActive, true)
      )
    )

  const archived = await tx
    .update(workflow)
    .set({
      archivedAt: now,
      updatedAt: now,
      isDeployed: false,
      isPublicApi: false,
    })
    .where(and(inArray(workflow.id, workflowIds), isNull(workflow.archivedAt)))
    .returning({ id: workflow.id })
  return new Set(archived.map((row) => row.id))
}

/** Best-effort external notifications run only after durable archive state commits. */
export async function finishWorkflowArchive(
  workflowId: string,
  workspaceId: string | null,
  serverIds: string[],
  options: ArchiveWorkflowOptions,
  /** The workflow's webhooks, when a batch caller already read them; read here otherwise. */
  webhooks?: WebhookCleanupRow[]
): Promise<void> {
  try {
    PlatformEvents.workflowDeleted({
      workflowId,
      workspaceId: workspaceId || undefined,
    })
  } catch {}

  if (options.notifySocket !== false) {
    await notifyWorkflowArchived(workflowId, options.requestId)
  }

  await cleanupExternalWebhooksForWorkflow(
    workflowId,
    options.requestId,
    options.strictExternalCleanup,
    webhooks
  )

  if (workspaceId) {
    for (const serverId of new Set(serverIds)) {
      try {
        mcpPubSub.publishWorkflowToolsChanged({ serverId, workspaceId })
      } catch (error) {
        logger.warn(`MCP tools-changed publish failed for server ${serverId}`, {
          requestId: options.requestId,
          error,
        })
      }
    }
  }
}
