import { db } from '@sim/db'
import {
  chat,
  pinnedItem,
  webhook,
  workflow,
  workflowBlocks,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workspace,
} from '@sim/db/schema'
import { sealBlockSubBlocks, sealWorkflowSecrets } from '@sim/db/sealed-json'
import type { BlockState, WorkflowState } from '@sim/workflow-types/workflow'
import { and, asc, eq, inArray, isNull, sql } from 'drizzle-orm'
import type { RetiredItemBlocker } from '@/lib/api/contracts/v2/retired-workspaces'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvents } from '@/lib/core/outbox/service'
import { generateRequestId } from '@/lib/core/utils/request'
import { clearCredentialInValue } from '@/lib/credentials/deletion'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { removeMcpToolsForWorkflow } from '@/lib/mcp/workflow-mcp-sync'
import {
  type LockedPausedExecution,
  PauseResumeManager,
} from '@/lib/workflows/executor/human-in-the-loop-manager'
import { undeployWorkflow } from '@/lib/workflows/persistence/utils'
import {
  collectWorkflowReferences,
  findMissingDependencies,
  type MissingDependency,
  type MovingItems,
  type WorkflowReferences,
} from '@/lib/workspaces/retirement/move/dependencies'
import { WORKSPACE_ITEM_RESTAMP_EVENT } from '@/lib/workspaces/retirement/move/restamp-event'
import { freeName, type MoveScope } from '@/lib/workspaces/retirement/move/scope'
import { enqueueMovedWebhookCleanup } from '@/lib/workspaces/retirement/move/webhook-cleanup-event'

/** A workflow's graph as it was when the move read it: its draft and its live version. */
interface PreparedWorkflow {
  draft: Record<string, BlockState>
  live: { id: string; state: WorkflowState } | null
}

type LockedWorkflow = Pick<
  typeof workflow.$inferSelect,
  'id' | 'name' | 'userId' | 'ownerIsStandIn'
>

/** What the move writes into a workflow that moves with its accounts cleared. */
interface WorkflowClearing {
  credentials: Array<{ id: string; name: string }>
  /** The draft blocks that named one of them, cleared. */
  blocks: BlockState[]
  live: { id: string; state: WorkflowState } | null
}

/** The work a move of workflows stopped, to report once it commits. */
export interface StoppedWorkflowWork {
  pausedRuns: Array<{ executionId: string; workflowId: string }>
  mcpServers: Array<{ serverId: string }>
}

/** The live workflows of the source among `ids`. */
function liveWorkflows(executor: DbOrTx, sourceWorkspaceId: string, ids: readonly string[]) {
  return executor
    .select({
      id: workflow.id,
      name: workflow.name,
      userId: workflow.userId,
      ownerIsStandIn: workflow.ownerIsStandIn,
    })
    .from(workflow)
    .where(
      and(
        inArray(workflow.id, [...ids]),
        eq(workflow.workspaceId, sourceWorkspaceId),
        isNull(workflow.archivedAt)
      )
    )
    .orderBy(asc(workflow.id))
}

/**
 * Reads the workflows' drafts and live versions ahead of the transaction, opened as their columns
 * read them. The retired workspace is read-only, so they cannot change before the move.
 */
export async function prepareWorkflows(
  sourceWorkspaceId: string,
  ids: readonly string[]
): Promise<Map<string, PreparedWorkflow>> {
  if (ids.length === 0) return new Map()
  const live = (await liveWorkflows(db, sourceWorkspaceId, ids)).map((row) => row.id)
  if (live.length === 0) return new Map()
  const blocks = await db
    .select()
    .from(workflowBlocks)
    .where(inArray(workflowBlocks.workflowId, live))
  const versions = await db
    .select({
      id: workflowDeploymentVersion.id,
      workflowId: workflowDeploymentVersion.workflowId,
      state: workflowDeploymentVersion.state,
    })
    .from(workflowDeploymentVersion)
    .where(
      and(
        inArray(workflowDeploymentVersion.workflowId, live),
        eq(workflowDeploymentVersion.isActive, true)
      )
    )
  return new Map(
    live.map((id) => {
      const draft: Record<string, BlockState> = {}
      for (const row of blocks) {
        if (row.workflowId !== id) continue
        draft[row.id] = {
          id: row.id,
          type: row.type,
          name: row.name,
          position: { x: Number(row.positionX), y: Number(row.positionY) },
          subBlocks: row.subBlocks as BlockState['subBlocks'],
          outputs: row.outputs as BlockState['outputs'],
          enabled: row.enabled,
          triggerMode: row.triggerMode,
          data: (row.data ?? {}) as BlockState['data'],
        }
      }
      const version = versions.find((candidate) => candidate.workflowId === id)
      return [
        id,
        {
          draft,
          live: version ? { id: version.id, state: version.state as WorkflowState } : null,
        },
      ] as const
    })
  )
}

/** Locks the requested workflows that are in the source workspace. */
export async function lockWorkflows(
  tx: DbTransaction,
  sourceWorkspaceId: string,
  ids: readonly string[]
): Promise<LockedWorkflow[]> {
  return ids.length === 0 ? [] : liveWorkflows(tx, sourceWorkspaceId, ids).for('update')
}

/**
 * The workflows with a run in progress: running or still redacting, or a paused run whose resume
 * was claimed. Moving one would hand it to a workspace it was not admitted in. A run that died is
 * swept to failed by the stale-execution cleanup, and stops holding its workflow then. `paused`
 * holds the workflows' paused runs locked, so no resume can be admitted after this reads them.
 */
async function findBusyWorkflows(
  tx: DbTransaction,
  ids: string[],
  paused: readonly LockedPausedExecution[]
): Promise<Set<string>> {
  const running = await tx
    .selectDistinct({ id: workflowExecutionLogs.workflowId })
    .from(workflowExecutionLogs)
    .where(
      and(
        inArray(workflowExecutionLogs.workflowId, ids),
        inArray(workflowExecutionLogs.status, ['running', 'redacting'])
      )
    )
  return new Set([
    ...running.flatMap(({ id }) => (id ? [id] : [])),
    ...paused.filter((run) => run.resumeClaimed).map((run) => run.workflowId),
  ])
}

function graphsOf({ draft, live }: Pick<PreparedWorkflow, 'draft' | 'live'>) {
  return live ? [draft, live.state.blocks] : [draft]
}

/** The graph with every reference to the credentials emptied, as deleting a credential does. */
function withoutCredentials(
  blocks: Record<string, BlockState>,
  credentialIds: readonly string[]
): Record<string, BlockState> {
  return Object.fromEntries(
    Object.entries(blocks).map(([blockId, block]) => {
      let subBlocks: unknown = block.subBlocks
      for (const id of credentialIds) subBlocks = clearCredentialInValue(subBlocks, id).value
      return [
        blockId,
        subBlocks === block.subBlocks
          ? block
          : { ...block, subBlocks: subBlocks as BlockState['subBlocks'] },
      ]
    })
  )
}

interface WorkflowCheck {
  scope: Pick<MoveScope, 'sourceWorkspaceId' | 'targetWorkspaceId'> & { organizationId: string }
  workflows: readonly LockedWorkflow[]
  prepared: ReadonlyMap<string, PreparedWorkflow>
  moving: MovingItems
  clearCredentials: boolean
}

/**
 * The workflows that cannot move, and how to clear the ones that move without their accounts.
 * Dependencies are read from the draft and the live version. An item whose only missing
 * dependencies are accounts of the old workspace is clearable when emptying those references
 * leaves nothing behind: a credential typed by hand into another field is not cleared, so it keeps
 * the workflow here.
 */
export async function findWorkflowBlockers(
  tx: DbTransaction,
  check: WorkflowCheck
): Promise<{
  blockers: RetiredItemBlocker[]
  clearings: Map<string, WorkflowClearing>
  paused: LockedPausedExecution[]
}> {
  const { workflows, prepared, scope, moving } = check
  const clearings = new Map<string, WorkflowClearing>()
  if (workflows.length === 0) return { blockers: [], clearings, paused: [] }
  const ids = workflows.map((row) => row.id)
  const paused = await PauseResumeManager.lockPausedExecutionsInTx(tx, ids)
  const busy = await findBusyWorkflows(tx, ids, paused)
  const references = new Map<string, WorkflowReferences>()
  const tooLarge = new Set<string>()
  for (const row of workflows) {
    const graph = prepared.get(row.id)
    if (!graph) {
      throw new OrchestrationError(
        'conflict',
        'A workflow changed while it was being moved. Try again.'
      )
    }
    const collected = collectWorkflowReferences(graphsOf(graph))
    if (collected) references.set(row.id, collected)
    else tooLarge.add(row.id)
  }
  const missing = await findMissingDependencies(tx, scope, references, moving)

  const clearable = new Map<string, Pick<PreparedWorkflow, 'draft' | 'live'>>()
  const recheck = new Map<string, WorkflowReferences>()
  for (const row of workflows) {
    const left = missing.get(row.id)
    const graph = prepared.get(row.id)
    if (!left || !graph || left.some((dependency) => dependency.kind !== 'credential')) continue
    const ids = left.map((dependency) => dependency.id)
    const cleared = {
      draft: withoutCredentials(graph.draft, ids),
      live: graph.live
        ? {
            id: graph.live.id,
            state: {
              ...graph.live.state,
              blocks: withoutCredentials(graph.live.state.blocks, ids),
            },
          }
        : null,
    }
    const collected = collectWorkflowReferences(graphsOf(cleared))
    if (!collected) continue
    clearable.set(row.id, cleared)
    recheck.set(row.id, collected)
  }
  const stillMissing = await findMissingDependencies(tx, scope, recheck, moving)

  const blockers = workflows.flatMap((row): RetiredItemBlocker[] => {
    const item = { kind: 'workflow', id: row.id, name: row.name } as const
    if (busy.has(row.id)) return [{ ...item, reason: 'busy', missing: [], clearable: false }]
    if (tooLarge.has(row.id))
      return [{ ...item, reason: 'too_large', missing: [], clearable: false }]
    const left: MissingDependency[] = missing.get(row.id) ?? []
    if (left.length === 0) return []
    const cleared = clearable.get(row.id)
    const canClear = cleared !== undefined && !stillMissing.has(row.id)
    if (canClear && check.clearCredentials) {
      const original = prepared.get(row.id)
      const changed = (blocks: Record<string, BlockState>, before: Record<string, BlockState>) =>
        Object.values(blocks).filter((block) => block !== before[block.id])
      clearings.set(row.id, {
        credentials: left.map(({ id, name }) => ({ id, name })),
        blocks: changed(cleared.draft, original?.draft ?? {}),
        live:
          cleared.live &&
          changed(cleared.live.state.blocks, original?.live?.state.blocks ?? {}).length > 0
            ? cleared.live
            : null,
      })
      return []
    }
    return [{ ...item, reason: 'missing_dependency', missing: left, clearable: canClear }]
  })
  return { blockers, clearings, paused }
}

/**
 * Takes every webhook row of the workflows out of the deployment lifecycle, whatever its version
 * or registration state: archived, inactive and without a registration status, no deploy,
 * activation or cleanup in the destination selects it, nor does deleting the workflow there (see
 * `notOwnedByMove`). Their subscriptions were made with the old
 * workspace's secrets and owner, so a job of the move's own unsubscribes them in that context and
 * then deletes them.
 */
async function takeWebhooks(
  tx: DbTransaction,
  sourceWorkspaceId: string,
  workflows: readonly LockedWorkflow[],
  now: Date
) {
  for (const row of workflows) {
    const taken = await tx
      .update(webhook)
      .set({
        isActive: false,
        archivedAt: sql`COALESCE(${webhook.archivedAt}, ${now.toISOString()}::timestamp)`,
        registrationStatus: null,
        updatedAt: now,
      })
      .where(eq(webhook.workflowId, row.id))
      .returning({
        id: webhook.id,
        provider: webhook.provider,
        path: webhook.path,
        routingKey: webhook.routingKey,
        blockId: webhook.blockId,
        providerConfig: webhook.providerConfig,
      })
    if (taken.length === 0) continue
    await enqueueMovedWebhookCleanup(tx, {
      workflowId: row.id,
      workspaceId: sourceWorkspaceId,
      ownerUserId: row.userId,
      /** Sent only when set: a server on the previous release refuses a key it does not know. */
      ...(row.ownerIsStandIn ? { ownerIsStandIn: true } : {}),
      webhookIds: taken.map((hook) => hook.id),
      webhooks: taken.map(({ providerConfig, ...hook }) => ({
        ...hook,
        sealedProviderConfig: sealWorkflowSecrets(providerConfig, 'webhookConfig'),
      })),
    })
  }
}

/**
 * Gives the workflows to the target workspace, at its root because folders cannot change
 * workspace, owned by its billing owner. They arrive undeployed with their version history:
 * schedules and paused runs end, chats and MCP tools are removed, webhooks stop at once and are
 * unsubscribed at the provider afterwards with the old workspace's secrets (see
 * {@link takeWebhooks}).
 * Their logs follow in the background, newest first. The caller holds both workspaces' locks and
 * the workflows' row locks, and has refused any workflow with a run in progress.
 */
export async function rehomeWorkflows(
  tx: DbTransaction,
  { sourceWorkspaceId, targetWorkspaceId, ownerId }: MoveScope,
  workflows: readonly LockedWorkflow[],
  {
    clearings,
    paused,
  }: Pick<Awaited<ReturnType<typeof findWorkflowBlockers>>, 'clearings' | 'paused'>
): Promise<StoppedWorkflowWork> {
  if (workflows.length === 0) return { pausedRuns: [], mcpServers: [] }
  const ids = workflows.map((row) => row.id)
  const now = new Date()
  const requestId = generateRequestId()

  const pausedRuns = await PauseResumeManager.cancelLockedPausedExecutionsInTx(tx, paused)
  const mcpServers: Array<{ serverId: string }> = []
  for (const row of workflows) {
    const undeployed = await undeployWorkflow({ workflowId: row.id, tx })
    if (!undeployed.success) {
      throw new Error(`Could not undeploy workflow ${row.id}: ${undeployed.error ?? 'unknown'}`)
    }
    mcpServers.push(...(await removeMcpToolsForWorkflow(row.id, requestId, tx, true)))
  }
  await takeWebhooks(tx, sourceWorkspaceId, workflows, now)
  /** A chat keeps its public address; the destination's first deploy would reopen it. */
  await tx.delete(chat).where(inArray(chat.workflowId, ids))
  await tx
    .delete(pinnedItem)
    .where(and(eq(pinnedItem.resourceType, 'workflow'), inArray(pinnedItem.resourceId, ids)))

  for (const [workflowId, clearing] of clearings) {
    for (const block of clearing.blocks) {
      await tx
        .update(workflowBlocks)
        /** The column alone seals only ids secret in every block; the type seals its own. */
        .set({ subBlocks: sealBlockSubBlocks(block.type, block.subBlocks), updatedAt: now })
        .where(and(eq(workflowBlocks.id, block.id), eq(workflowBlocks.workflowId, workflowId)))
    }
    if (clearing.live) {
      await tx
        .update(workflowDeploymentVersion)
        .set({ state: clearing.live.state })
        .where(eq(workflowDeploymentVersion.id, clearing.live.id))
    }
  }

  const [target] = await tx
    .select({ forkSyncExcluded: workspace.forkSyncNewWorkflowsExcluded })
    .from(workspace)
    .where(eq(workspace.id, targetWorkspaceId))
  for (const row of workflows) {
    const name = await freeName(
      (copy) => (copy === 1 ? row.name : `${row.name} (${copy})`),
      async (candidate) => {
        const [taken] = await tx
          .select({ id: workflow.id })
          .from(workflow)
          .where(
            and(
              eq(workflow.workspaceId, targetWorkspaceId),
              isNull(workflow.folderId),
              eq(workflow.name, candidate),
              isNull(workflow.archivedAt)
            )
          )
          .limit(1)
        return taken !== undefined
      }
    )
    await tx
      .update(workflow)
      .set({
        workspaceId: targetWorkspaceId,
        userId: ownerId,
        ownerIsStandIn: row.ownerIsStandIn || row.userId !== ownerId,
        folderId: null,
        name,
        isDeployed: false,
        deployedAt: null,
        isPublicApi: false,
        forkSyncExcluded: target?.forkSyncExcluded ?? false,
        updatedAt: now,
      })
      .where(eq(workflow.id, row.id))
  }
  await enqueueOutboxEvents(
    tx,
    WORKSPACE_ITEM_RESTAMP_EVENT,
    ids.map((itemId) => ({ kind: 'workflow', itemId }))
  )
  return { pausedRuns, mcpServers }
}
