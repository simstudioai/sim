import { AuditAction, AuditResourceType } from '@sim/audit'
import { type Principal, requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  knowledgeBase,
  retiredWorkspaceItemOutcome,
  userTableDefinitions,
  workflow,
  workspace,
  workspaceFiles,
} from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { compareStrings } from '@sim/utils/string'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import {
  MOVABLE_RETIRED_ITEM_KINDS,
  type MovableRetiredItemKind,
  type MovedRetiredWorkspaceItems,
  type RetiredItemBlocker,
} from '@/lib/api/contracts/v2/retired-workspaces'
import { resolveSystemBillingAttribution } from '@/lib/billing/core/attribution'
import { applyStorageUsageDeltasInTx, resolveStorageBillingContext } from '@/lib/billing/storage'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import type { WorkspaceUseCaseAuditEntry } from '@/lib/core/application/authorized-workspace-use-case'
import { getAsyncExecutionTimeoutForBillingAttribution } from '@/lib/core/execution-limits'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
import { notifyMcpToolServers } from '@/lib/mcp/workflow-mcp-sync'
import { lockWorkspaceProject } from '@/lib/projects/membership'
import {
  notifyFileListChanged,
  notifyWorkflowDeleted,
  notifyWorkspaceTablesChanged,
  notifyWorkspaceWorkflowsChanged,
} from '@/lib/realtime/notify'
import { announceCancelledTableWork } from '@/lib/table/cancelled-work'
import { signalTableSchemaChanged, signalTableViewsChanged } from '@/lib/table/events'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import { lockFileDirectories } from '@/lib/workspace-files/locks'
import type { EditableFileOwner } from '@/lib/workspace-files/ownership'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import {
  copyCustomBlockIcons,
  discardUnrecordedIconCopies,
  type MovedCustomBlockIcon,
  repointCustomBlockIcons,
} from '@/lib/workspaces/retirement/move/custom-block-icons'
import { RetiredItemsNotMovableError } from '@/lib/workspaces/retirement/move/errors'
import {
  findFileBlockers,
  lockFiles,
  prepareFiles,
  rehomeFiles,
} from '@/lib/workspaces/retirement/move/files'
import {
  type ClearedCredential,
  findKnowledgeBaseBlockers,
  lockKnowledgeBases,
  rehomeKnowledgeBases,
} from '@/lib/workspaces/retirement/move/knowledge-bases'
import type { MoveScope } from '@/lib/workspaces/retirement/move/scope'
import {
  type CancelledTableWork,
  findTableBlockers,
  lockTables,
  rehomeTables,
} from '@/lib/workspaces/retirement/move/tables'
import {
  findWorkflowBlockers,
  lockWorkflows,
  prepareWorkflows,
  rehomeWorkflows,
  type StoppedWorkflowWork,
} from '@/lib/workspaces/retirement/move/workflows'
import { recordItemOutcomesTx, type RetiredItemActor } from '@/lib/workspaces/retirement/outcomes'

/** Bounds a move that meets more work than expected, so it never holds its locks for long. */
const MOVE_STATEMENT_TIMEOUT = '60s'

interface RetiredItemRef {
  kind: MovableRetiredItemKind
  id: string
}

/** An item that moved without the accounts of the old workspace it used. */
interface ClearedItem extends RetiredItemRef {
  credentials: ClearedCredential[]
}

interface MoveRetiredItemsInput {
  organizationId: string
  workspaceId: string
  targetWorkspaceId: string
  items: RetiredItemRef[]
  /** Move items whose only missing dependencies are accounts, with those references cleared. */
  clearCredentials?: boolean
}

interface MoveResult extends MovedRetiredWorkspaceItems {
  /** The items this call moved; a repeated request moves none. */
  movedItems: MovedRetiredWorkspaceItems['items']
  source: MoveWorkspace
  target: MoveWorkspace | null
  /** Table runs the move stopped, announced once it commits. */
  cancelled: CancelledTableWork
  /** Workflow runs and MCP tools the move stopped, reported once it commits. */
  stopped: StoppedWorkflowWork
}

type MoveWorkspace = Pick<
  typeof workspace.$inferSelect,
  | 'id'
  | 'name'
  | 'organizationId'
  | 'projectId'
  | 'billedAccountUserId'
  | 'memberUserId'
  | 'retiredAt'
  | 'archivedAt'
>

/**
 * Moves items out of a departed member's retired workspace into another workspace of the
 * organization, which its billing owner then owns. All of them move, or none does: an item whose
 * dependencies would stay behind refuses the request. Moving an item again to the same workspace
 * succeeds and changes nothing, so a request can be repeated.
 */
export const moveRetiredWorkspaceItems = defineAuthorizedOrganizationUseCase({
  operation: retiredWorkspaceOperations.moveItems,
  async execute({
    principal,
    input,
  }: {
    principal: Principal
    input: MoveRetiredItemsInput
  }): Promise<MoveResult> {
    const { source, target } = await readEndpoints(db, input)
    /** Contents are read, and compiled documents copied, only for a move that can go ahead. */
    const canGoAhead = source.archivedAt === null && isOpenTarget(target, input)
    const prepared = await prepareFiles(
      db,
      input.workspaceId,
      input.targetWorkspaceId,
      canGoAhead ? idsOf(input.items, 'file') : []
    )
    const workflows = await prepareWorkflows(
      input.workspaceId,
      canGoAhead ? idsOf(input.items, 'workflow') : []
    )
    const icons = canGoAhead
      ? await copyCustomBlockIcons({
          sourceWorkspaceId: input.workspaceId,
          targetWorkspaceId: input.targetWorkspaceId,
          workflowIds: [...workflows.keys()],
        })
      : []
    try {
      const cellRunLimitMs =
        canGoAhead && idsOf(input.items, 'table').length > 0
          ? getAsyncExecutionTimeoutForBillingAttribution(
              await resolveSystemBillingAttribution(input.workspaceId)
            )
          : 0
      return await db.transaction((tx) =>
        moveInTx(
          tx,
          input,
          actorOf(principal),
          { files: prepared, workflows, icons },
          cellRunLimitMs
        )
      )
    } catch (error) {
      await discardUnrecordedIconCopies(icons)
      if (getPostgresErrorCode(error) === '23505') {
        throw new OrchestrationError(
          'conflict',
          'A name was taken in the destination while the items were being moved. Try again.'
        )
      }
      throw error
    }
  },
  projectAudit: ({ result }) => auditEntries(result),
  async afterSuccess({ input, result }) {
    await announceCancelledTableWork(
      result.cancelled.dispatches,
      result.cancelled.cells,
      'retired workspace move'
    )
    notifyMcpToolServers(result.stopped.mcpServers)
    await PauseResumeManager.reportPausedCancellations(result.stopped.pausedRuns)
    const kinds = new Set(result.movedItems.map((item) => item.kind))
    /** An open table refetches its definition and views, which name the workspace it now sits in. */
    for (const item of result.movedItems) {
      if (item.kind !== 'table') continue
      signalTableSchemaChanged(item.id)
      signalTableViewsChanged(item.id)
    }
    await Promise.all([
      ...[input.workspaceId, input.targetWorkspaceId].flatMap((id) => [
        ...(kinds.has('file') ? [notifyFileListChanged(fileOwner(id))] : []),
        ...(kinds.has('table') ? [notifyWorkspaceTablesChanged(id)] : []),
        ...(kinds.has('workflow') ? [notifyWorkspaceWorkflowsChanged(id)] : []),
      ]),
      /** An open editor was admitted against the old workspace; it reopens where the workflow is. */
      ...idsOf(result.movedItems, 'workflow').map((id) => notifyWorkflowDeleted(id)),
    ])
  },
})

async function moveInTx(
  tx: DbTransaction,
  input: MoveRetiredItemsInput,
  actor: RetiredItemActor,
  prepared: {
    files: Awaited<ReturnType<typeof prepareFiles>>
    workflows: Awaited<ReturnType<typeof prepareWorkflows>>
    /** Icons of the workflows' custom blocks, copied into the target ahead of the transaction. */
    icons: readonly MovedCustomBlockIcon[]
  },
  /** How long a cell of the source workspace can run, which ends the wait for one that died. */
  cellRunLimitMs: number
): Promise<MoveResult> {
  const { workspaceId, targetWorkspaceId, items } = input
  const { knowledgeBases, source, target } = await lockMove(tx, input)

  const earlier = await readOutcomes(tx, input)
  const pending = items.filter((item) => !earlier.has(itemKey(item)))
  const blockers: RetiredItemBlocker[] = items.flatMap((item): RetiredItemBlocker[] => {
    const outcome = earlier.get(itemKey(item))
    return outcome && outcome.targetWorkspaceId !== targetWorkspaceId
      ? [{ ...item, name: outcome.name, reason: 'already_moved', missing: [], clearable: false }]
      : []
  })
  if (pending.length > 0) {
    if (source.archivedAt) throw retiredWorkspaceNotFound()
    if (!isOpenTarget(target, input)) throw invalidTarget()
  }

  await lockFileDirectories(tx, [fileOwner(workspaceId), fileOwner(targetWorkspaceId)])
  const files = await lockFiles(tx, workspaceId, idsOf(pending, 'file'))
  const tables = await lockTables(tx, workspaceId, idsOf(pending, 'table'))
  const workflows = await lockWorkflows(tx, workspaceId, idsOf(pending, 'workflow'))
  const held = new Set([
    ...workflows.map((row) => itemKey({ kind: 'workflow', id: row.id })),
    ...files.map((file) => itemKey({ kind: 'file', id: file.id })),
    ...knowledgeBases.map((base) => itemKey({ kind: 'knowledge_base', id: base.id })),
    ...tables.map((table) => itemKey({ kind: 'table', id: table.id })),
  ])
  const clearCredentials = input.clearCredentials === true
  const bases = await findKnowledgeBaseBlockers(tx, knowledgeBases, clearCredentials)
  const movingWorkflowIds = new Set(workflows.map((row) => row.id))
  const workflowCheck = await findWorkflowBlockers(tx, {
    scope: {
      organizationId: input.organizationId,
      sourceWorkspaceId: workspaceId,
      targetWorkspaceId,
    },
    workflows,
    prepared: prepared.workflows,
    moving: {
      workflow: movingWorkflowIds,
      table: new Set(tables.map((table) => table.id)),
      knowledge_base: new Set(knowledgeBases.map((base) => base.id)),
      file: new Set(files.map((file) => file.id)),
    },
    clearCredentials,
  })
  blockers.push(
    ...pending
      .filter((item) => !held.has(itemKey(item)))
      .map((item) => ({
        ...item,
        name: null,
        reason: 'not_found' as const,
        missing: [],
        clearable: false,
      })),
    ...workflowCheck.blockers,
    ...bases.blockers,
    ...(await findTableBlockers(tx, workspaceId, tables, cellRunLimitMs, movingWorkflowIds)),
    ...(await findFileBlockers(tx, workspaceId, files, prepared.files))
  )
  if (blockers.length > 0) throw new RetiredItemsNotMovableError(blockers)
  const clearedItems: ClearedItem[] = [
    ...[...bases.clearings].map(([id, credentials]) => ({
      kind: 'knowledge_base' as const,
      id,
      credentials,
    })),
    ...[...workflowCheck.clearings].map(([id, clearing]) => ({
      kind: 'workflow' as const,
      id,
      credentials: clearing.credentials,
    })),
  ]
  const cleared = new Map(clearedItems.map((item) => [itemKey(item), item.credentials]))

  let cancelled: CancelledTableWork = { dispatches: [], cells: [] }
  let stopped: StoppedWorkflowWork = { pausedRuns: [], mcpServers: [] }
  if (pending.length > 0 && target) {
    for (const kind of MOVABLE_RETIRED_ITEM_KINDS) {
      const itemIds = idsOf(pending, kind)
      if (itemIds.length === 0) continue
      await recordItemOutcomesTx(tx, {
        workspaceId,
        kind,
        itemIds,
        actor,
        outcome: 'moved',
        targetWorkspaceId,
      })
      /** Before the undeploy that ends them: their record reads them while they are live. */
      if (kind === 'workflow') {
        for (const part of ['schedule', 'deployment'] as const) {
          await recordItemOutcomesTx(tx, {
            workspaceId,
            kind: part,
            parentItemIds: itemIds,
            actor,
            outcome: 'moved',
            targetWorkspaceId,
          })
        }
      }
    }
    await recordClearedCredentials(tx, workspaceId, clearedItems)
    const scope: MoveScope = {
      sourceWorkspaceId: workspaceId,
      targetWorkspaceId,
      ownerId: target.billedAccountUserId,
    }
    const storageBytes =
      (await rehomeKnowledgeBases(tx, scope, knowledgeBases, bases.clearings)) +
      (await rehomeFiles(tx, scope, files))
    cancelled = await rehomeTables(tx, scope, tables)
    stopped = await rehomeWorkflows(tx, scope, workflows, workflowCheck)
    await repointCustomBlockIcons(tx, scope, prepared.icons)
    await moveStorageUsage(tx, scope, storageBytes)
  }

  const names = await readNames(tx, targetWorkspaceId, items)
  const inTarget = (item: RetiredItemRef) => ({
    ...item,
    name: names.get(itemKey(item)) ?? earlier.get(itemKey(item))?.name ?? item.id,
    clearedCredentials:
      cleared.get(itemKey(item)) ?? earlier.get(itemKey(item))?.clearedCredentials ?? [],
  })
  return {
    workspaceId,
    targetWorkspaceId,
    items: items.map(inTarget),
    movedItems: pending.map(inTarget),
    source,
    target,
    cancelled,
    stopped,
  }
}

/**
 * Keeps, on each item's record, the accounts its move cleared, so a repeated request answers as the
 * first did.
 */
async function recordClearedCredentials(
  tx: DbTransaction,
  workspaceId: string,
  cleared: readonly ClearedItem[]
) {
  for (const { kind, id, credentials } of cleared) {
    await tx
      .update(retiredWorkspaceItemOutcome)
      .set({
        details: sql`${retiredWorkspaceItemOutcome.details} || ${JSON.stringify({
          clearedCredentials: credentials,
        })}::jsonb`,
      })
      .where(
        and(
          eq(retiredWorkspaceItemOutcome.sourceWorkspaceId, workspaceId),
          eq(retiredWorkspaceItemOutcome.itemKind, kind),
          eq(retiredWorkspaceItemOutcome.itemId, id),
          sql`${retiredWorkspaceItemOutcome.retiredAt} = (SELECT ${workspace.retiredAt}
            FROM ${workspace} WHERE ${workspace.id} = ${workspaceId})`
        )
      )
  }
}

/**
 * Locks both workspaces in the order their other writers do: the mutation keys, which archiving
 * takes first; their Projects, by id; the knowledge bases, which connector work locks before a
 * workspace; then the workspace rows. A restore, a deletion or another move of either workspace
 * happens wholly before or after this one.
 */
async function lockMove(tx: DbTransaction, input: MoveRetiredItemsInput) {
  const workspaceIds = [input.workspaceId, input.targetWorkspaceId]
  /** Also leaves every later lock wait in the transaction bounded. */
  await acquireInvitationMutationLocks(tx, { invitationIds: [], workspaceIds })
  await tx.execute(sql`SELECT set_config('statement_timeout', ${MOVE_STATEMENT_TIMEOUT}, true)`)
  const { source, target } = await readEndpoints(tx, input)
  const byProject = [source, ...(target ? [target] : [])].sort((left, right) =>
    compareStrings(left.projectId, right.projectId)
  )
  for (const { id } of byProject) await lockWorkspaceProject(tx, id)
  const knowledgeBases = await lockKnowledgeBases(
    tx,
    input.workspaceId,
    idsOf(input.items, 'knowledge_base')
  )
  return { knowledgeBases, ...(await readEndpoints(tx, input, { lock: true })) }
}

/**
 * The retired workspace, deleted or not, and the target if it exists. A workspace that is not
 * retired, or is in another organization, answers not-found like one that never existed.
 */
async function readEndpoints(
  executor: DbOrTx,
  input: MoveRetiredItemsInput,
  options: { lock?: boolean } = {}
): Promise<{ source: MoveWorkspace; target: MoveWorkspace | null }> {
  const query = executor
    .select({
      id: workspace.id,
      name: workspace.name,
      organizationId: workspace.organizationId,
      projectId: workspace.projectId,
      billedAccountUserId: workspace.billedAccountUserId,
      memberUserId: workspace.memberUserId,
      retiredAt: workspace.retiredAt,
      archivedAt: workspace.archivedAt,
    })
    .from(workspace)
    .where(inArray(workspace.id, [input.workspaceId, input.targetWorkspaceId]))
    .orderBy(asc(workspace.id))
  const rows = await (options.lock ? query.for('no key update') : query)
  const source = rows.find((row) => row.id === input.workspaceId)
  if (!source?.retiredAt || source.organizationId !== input.organizationId) {
    throw retiredWorkspaceNotFound()
  }
  return { source, target: rows.find((row) => row.id === input.targetWorkspaceId) ?? null }
}

/**
 * Whether items can be moved into `target`: an active workspace of the organization. That leaves out
 * the source, which is retired.
 */
function isOpenTarget(
  target: MoveWorkspace | null,
  input: MoveRetiredItemsInput
): target is MoveWorkspace {
  return (
    target !== null &&
    target.organizationId === input.organizationId &&
    target.archivedAt === null &&
    target.retiredAt === null
  )
}

function retiredWorkspaceNotFound() {
  return new OrchestrationError('not_found', 'Retired workspace not found')
}

/** One answer for every unusable target, so it says nothing about other organizations. */
function invalidTarget() {
  return new OrchestrationError(
    'validation',
    'targetWorkspaceId must be another active workspace of the organization'
  )
}

/** What already became of the requested items in this retirement, by {@link itemKey}. */
async function readOutcomes(tx: DbTransaction, { workspaceId, items }: MoveRetiredItemsInput) {
  const rows = await tx
    .select({
      kind: retiredWorkspaceItemOutcome.itemKind,
      id: retiredWorkspaceItemOutcome.itemId,
      name: retiredWorkspaceItemOutcome.itemName,
      targetWorkspaceId: retiredWorkspaceItemOutcome.targetWorkspaceId,
      clearedCredentials: sql<ClearedCredential[]>`COALESCE(
        ${retiredWorkspaceItemOutcome.details}->'clearedCredentials', '[]'::jsonb)`,
    })
    .from(retiredWorkspaceItemOutcome)
    .innerJoin(
      workspace,
      and(
        eq(workspace.id, retiredWorkspaceItemOutcome.sourceWorkspaceId),
        eq(workspace.retiredAt, retiredWorkspaceItemOutcome.retiredAt)
      )
    )
    .where(
      and(
        eq(retiredWorkspaceItemOutcome.sourceWorkspaceId, workspaceId),
        eq(retiredWorkspaceItemOutcome.outcome, 'moved'),
        inArray(
          retiredWorkspaceItemOutcome.itemId,
          items.map((item) => item.id)
        )
      )
    )
  return new Map(rows.map((row) => [itemKey(row), row]))
}

/** The workspace ledgers follow the bytes. Both belong to one organization, so its total stays. */
async function moveStorageUsage(
  tx: DbTransaction,
  { sourceWorkspaceId, targetWorkspaceId }: MoveScope,
  bytes: number
) {
  await applyStorageUsageDeltasInTx(tx, {
    workspaceDeltas: [
      {
        context: await resolveStorageBillingContext(sourceWorkspaceId, tx),
        deltaBytes: -bytes,
      },
      { context: await resolveStorageBillingContext(targetWorkspaceId, tx), deltaBytes: bytes },
    ],
    legacyDeltas: [],
  })
}

/** The items' names in the target workspace, by {@link itemKey}; one no longer there has none. */
async function readNames(
  tx: DbTransaction,
  targetWorkspaceId: string,
  items: readonly RetiredItemRef[]
): Promise<Map<string, string>> {
  const bases = await tx
    .select({ id: knowledgeBase.id, name: knowledgeBase.name })
    .from(knowledgeBase)
    .where(
      and(
        eq(knowledgeBase.workspaceId, targetWorkspaceId),
        inArray(knowledgeBase.id, idsOf(items, 'knowledge_base'))
      )
    )
  const files = await tx
    .select({ id: workspaceFiles.id, name: workspaceFiles.originalName })
    .from(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.workspaceId, targetWorkspaceId),
        inArray(workspaceFiles.id, idsOf(items, 'file'))
      )
    )
  const tables = await tx
    .select({ id: userTableDefinitions.id, name: userTableDefinitions.name })
    .from(userTableDefinitions)
    .where(
      and(
        eq(userTableDefinitions.workspaceId, targetWorkspaceId),
        inArray(userTableDefinitions.id, idsOf(items, 'table'))
      )
    )
  const workflows = await tx
    .select({ id: workflow.id, name: workflow.name })
    .from(workflow)
    .where(
      and(
        eq(workflow.workspaceId, targetWorkspaceId),
        inArray(workflow.id, idsOf(items, 'workflow'))
      )
    )
  return new Map([
    ...workflows.map(({ id, name }) => [itemKey({ kind: 'workflow', id }), name] as const),
    ...bases.map(({ id, name }) => [itemKey({ kind: 'knowledge_base', id }), name] as const),
    ...tables.map(({ id, name }) => [itemKey({ kind: 'table', id }), name] as const),
    ...files.map(({ id, name }) => [itemKey({ kind: 'file', id }), name] as const),
  ])
}

const ITEM_AUDITS = {
  workflow: {
    action: AuditAction.WORKFLOW_UPDATED,
    resourceType: AuditResourceType.WORKFLOW,
    label: 'workflow',
  },
  knowledge_base: {
    action: AuditAction.KNOWLEDGE_BASE_UPDATED,
    resourceType: AuditResourceType.KNOWLEDGE_BASE,
    label: 'knowledge base',
  },
  table: {
    action: AuditAction.TABLE_UPDATED,
    resourceType: AuditResourceType.TABLE,
    label: 'table',
  },
  file: {
    action: AuditAction.FILE_MOVED,
    resourceType: AuditResourceType.FILE,
    label: 'file',
  },
} as const satisfies Record<MovableRetiredItemKind, object>

/** One entry per item where it is now, and one for the workspace it left. */
function auditEntries({ movedItems, source, target }: MoveResult): WorkspaceUseCaseAuditEntry[] {
  if (movedItems.length === 0 || !target) return []
  const metadata = {
    sourceWorkspaceId: source.id,
    targetWorkspaceId: target.id,
    departedMemberId: source.memberUserId,
    ownerId: target.billedAccountUserId,
  }
  return [
    ...movedItems.map((item): WorkspaceUseCaseAuditEntry => {
      const { action, resourceType, label } = ITEM_AUDITS[item.kind]
      return {
        workspaceId: target.id,
        action,
        resourceType,
        resourceId: item.id,
        resourceName: item.name,
        description: `Moved ${label} "${item.name}" from retired workspace "${source.name}"`,
        metadata:
          item.clearedCredentials.length > 0
            ? { ...metadata, clearedCredentialIds: item.clearedCredentials.map(({ id }) => id) }
            : metadata,
      }
    }),
    {
      workspaceId: source.id,
      action: AuditAction.WORKSPACE_UPDATED,
      resourceType: AuditResourceType.WORKSPACE,
      resourceId: source.id,
      resourceName: source.name,
      description: `Moved ${movedItems.length} ${movedItems.length === 1 ? 'item' : 'items'} from retired workspace "${source.name}" to "${target.name}"`,
      metadata: { ...metadata, items: movedItems.map(({ kind, id }) => ({ kind, id })) },
    },
  ]
}

function actorOf(principal: Principal): RetiredItemActor {
  return principal.kind === 'organization_api_key'
    ? { kind: 'organization_api_key', id: principal.keyId }
    : { kind: 'user', id: requirePrincipalSubjectUserId(principal) }
}

function itemKey({ kind, id }: { kind: string; id: string }): string {
  return `${kind}:${id}`
}

function idsOf(items: readonly RetiredItemRef[], kind: MovableRetiredItemKind): string[] {
  return items.filter((item) => item.kind === kind).map((item) => item.id)
}

function fileOwner(workspaceId: string): EditableFileOwner {
  return { entityType: 'workspace', entityId: workspaceId }
}
