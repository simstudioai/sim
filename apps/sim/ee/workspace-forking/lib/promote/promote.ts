import { db } from '@sim/db'
import { chat, credential, credentialMember, workflow, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type {
  BackgroundWorkMetadata,
  ForkSyncBlocker,
  PromoteCopyResources,
} from '@/lib/api/contracts/workspace-fork'
import { generateRequestId } from '@/lib/core/utils/request'
import type { DbOrTx } from '@/lib/db/types'
import { MAX_FOLDERS_PER_WORKSPACE } from '@/lib/folders/constants'
import { isFolderPathEffectivelyLocked } from '@/lib/folders/paths'
import { loadActiveFolderPathIndex } from '@/lib/folders/queries'
import { notifyMcpToolServers } from '@/lib/mcp/workflow-mcp-sync'
import {
  enqueueWorkflowUndeploySideEffects,
  processWorkflowDeploymentOutboxEvent,
} from '@/lib/workflows/deployment-outbox'
import type { DeploymentAuditActor } from '@/lib/workflows/deployment-outbox'
import { finishPreparedWorkflowDeployment } from '@/lib/workflows/orchestration/deploy'
import { undeployWorkflow } from '@/lib/workflows/persistence/utils'
import { collectForkCustomBlockReconfigs } from '@/lib/workflows/references/custom-block-reconfigs'
import { collectForkDependentReconfigs } from '@/lib/workflows/references/dependent-reconfigs'
import {
  createForkSubBlockTransform,
  type ForkReference,
  type ForkReferenceResolver,
  type ForkRemapKind,
} from '@/lib/workflows/references/remap-references'
import { getMcpServerMetaByIds } from '@/lib/workflows/references/resources'
import { lockActiveWorkspace } from '@/lib/workspaces/active-workspace'
import {
  findWorkspaceOperationReceipt,
  lockWorkspaceOperationRequest,
  WorkspaceOperationConflict,
  type WorkspaceOperationReport,
} from '@/lib/workspaces/operations/receipts'
import { filterWorkspaceMemberUserIds } from '@/lib/workspaces/permissions/utils'
import { admitForkSync } from '@/ee/workspace-forking/application/admit-sync'
import {
  assertForkPreviewFresh,
  assertForkSourceVersions,
  type ForkMutationAdmission,
  lockForkRevision,
} from '@/ee/workspace-forking/application/revision'
import { validateForkWorkflowBindings } from '@/ee/workspace-forking/application/validate-bindings'
import {
  recordBackgroundWork,
  startBackgroundWork,
} from '@/ee/workspace-forking/lib/background-work/store'
import {
  type ForkContentCopyPayload,
  hasForkContentToCopy,
  scheduleForkContentCopy,
  type SerializableForkContentRefMaps,
} from '@/ee/workspace-forking/lib/copy/content-copy-runner'
import { copyForkChatDeployments } from '@/ee/workspace-forking/lib/copy/copy-chats'
import type { BlobCopyTask } from '@/ee/workspace-forking/lib/copy/copy-files'
import type { ForkContentPlan } from '@/ee/workspace-forking/lib/copy/copy-resources'
import {
  copyWorkflowStateIntoTarget,
  loadTargetDraftSubBlocks,
  loadWorkflowNameRegistry,
  resolveForkFolderMapping,
} from '@/ee/workspace-forking/lib/copy/copy-workflows'
import {
  getActiveDeploymentVersionNumbers,
  loadSourceDeployedStates,
  loadTargetWebhookPathsByBlock,
} from '@/ee/workspace-forking/lib/copy/deploy-bridge'
import {
  assertForkStorageHeadroom,
  sumForkCopyBytes,
} from '@/ee/workspace-forking/lib/copy/storage-quota'
import { reconcileForkWorkflowMcpAttachments } from '@/ee/workspace-forking/lib/copy/workflow-mcp-attachments'
import {
  acquireForkEdgeLock,
  acquireForkTargetLock,
  type ForkEdge,
  setForkLockTimeout,
} from '@/ee/workspace-forking/lib/lineage/lineage'
import {
  type ForkBlockPair,
  loadForkBlockMap,
  reconcileForkBlockPairs,
  toForkBlockPairs,
} from '@/ee/workspace-forking/lib/mapping/block-map-store'
import {
  type ForkDependentValue,
  loadForkDependentValues,
  reconcileForkDependentValues,
  translateForkDependentValues,
} from '@/ee/workspace-forking/lib/mapping/dependent-value-store'
import {
  applyForkMappingEntries,
  type ApplyForkMappingEntry,
  overlayForkMappingEntries,
  validateForkMappingTargets,
} from '@/ee/workspace-forking/lib/mapping/mapping-service'
import {
  deleteWorkflowIdentityByIds,
  type ForkMappingUpsert,
  getEdgeMappingRows,
  upsertEdgeMappings,
} from '@/ee/workspace-forking/lib/mapping/mapping-store'
import {
  collectForkSyncBlockers,
  verifyForkDropAcknowledgments,
} from '@/ee/workspace-forking/lib/promote/cleared-refs'
import {
  augmentForkResolver,
  buildPromoteCopySelection,
  copyPromoteUnmappedResources,
  hasPromoteCopySelection,
} from '@/ee/workspace-forking/lib/promote/copy-unmapped'
import {
  type PreparedForkDeployment,
  prepareForkSyncDeployments,
} from '@/ee/workspace-forking/lib/promote/prepare-deployments'
import {
  computeForkPromotePlan,
  type ForkPromotePlan,
} from '@/ee/workspace-forking/lib/promote/promote-plan'
import {
  type PromoteRunWorkflowSnapshot,
  upsertPromoteRun,
} from '@/ee/workspace-forking/lib/promote/promote-run-store'
import {
  buildForkTriggerPlan,
  type ForkTriggerMappingInput,
  type ForkTriggerUrlChange,
  resolveForkTriggerPaths,
} from '@/ee/workspace-forking/lib/promote/trigger-urls'
import { buildForkBlockIdResolver } from '@/ee/workspace-forking/lib/remap/block-identity'
import { createForkBlockTypeTransform } from '@/ee/workspace-forking/lib/remap/fork-bootstrap'
import { notifyForkWorkflowChanged } from '@/ee/workspace-forking/lib/socket'

const logger = createLogger('WorkspaceForkPromote')

export interface PromoteForkParams {
  edge: ForkEdge
  sourceWorkspaceId: string
  targetWorkspaceId: string
  direction: 'push' | 'pull'
  userId: string
  /** Whether the initiator is the person acting, so their access grants count. */
  userHoldsGrants: boolean
  auditActor: DeploymentAuditActor
  /** Initiator's display name, stamped on the sync's Activity row. */
  actorName?: string
  /** Display name of the edge's other side, for the sync's Activity row title. */
  otherWorkspaceName: string
  /**
   * The full stored mapping of dependent-field values the caller is committing (target
   * workflow id + deterministic block id + subblock key -> value). Applied to the target
   * blocks during the merge and persisted as the stored mapping. OMITTING the field (passing
   * `undefined`) leaves the existing stored mapping untouched - the store is the sole source
   * of truth and is loaded + applied as-is; an explicit `[]` clears the written replace
   * targets' mapping. This distinction keeps a programmatic promote that omits the field from
   * silently wiping the user's saved selections.
   */
  dependentValues?: Array<{
    workflowId: string
    blockId: string
    subBlockKey: string
    value: string
  }>
  /**
   * Unmapped resources (by source id) the caller chose to copy into the target before the sync
   * gate - referenced ones (their references then resolve to the new copy instead of blocking)
   * and unreferenced ones (new in the source, brought along untouched). Validated against the
   * plan's copyable candidates, so an arbitrary id is ignored.
   */
  copyResources?: PromoteCopyResources
  /**
   * References the caller explicitly acknowledged dropping, so the sync clears them in the target
   * instead of blocking. Honoured only where the source resource is genuinely gone (re-derived
   * in-transaction), so a live reference can never be dropped by a crafted payload.
   */
  dropReferences?: Array<{ kind: ForkRemapKind; sourceId: string }>
  /**
   * Which retiring public URL each arriving trigger takes over. Re-validated in-transaction
   * Source workflow/block choices are validated against the live adoptable set. Legacy
   * block-only callers retain their existing behavior of ignoring unsupported choices.
   */
  triggerMappings?: ForkTriggerMappingInput[]
  requestId?: string
  admission?: ForkMutationAdmission
  mappings?: ApplyForkMappingEntry[]
  sourceDependentValues?: Array<{
    sourceWorkflowId: string
    sourceBlockId: string
    subBlockKey: string
    value: string
  }>
  expectedSourceVersions?: Array<{ workflowId: string; deploymentVersionId: string }>
}

export interface PromoteForkResult {
  operation?: WorkspaceOperationReport
  replayed?: boolean
  promoteRunId: string
  updated: number
  created: number
  archived: number
  redeployed: number
  /**
   * Targets whose state was written but whose post-transaction deploy failed. The
   * draft holds the synced state; the active deployment still runs the prior version
   * until a redeploy. Surfaced (rather than swallowed) so the caller can warn.
   */
  deployFailed: number
  /**
   * Deploys that succeeded but left something pending - a cutover still activating, a side
   * effect still queued - as `<workflow> — <warning>`. The target is not yet running what the
   * sync wrote, so the sync's Activity row must not read as clean.
   */
  deployWarnings: string[]
  unmappedRequired: Array<Pick<ForkReference, 'kind' | 'sourceId' | 'required' | 'blockName'>>
  /**
   * References the sync would have cleared in the target, so it was blocked without writing
   * (`blocked: 'cleared-refs'`). The authoritative in-tx re-check of the diff's would-clear
   * preview: normally the client blocks first, so a non-empty list means the state changed
   * between preview and Sync.
   */
  blockers: ForkSyncBlocker[]
  blocked: 'unmapped' | 'cleared-refs' | null
  /** Names of the workflows the sync changed, by action, for the activity report. */
  updatedNames: string[]
  createdNames: string[]
  archivedNames: string[]
  /**
   * Workflows whose required dependent fields a parent change cleared - the target
   * must re-pick them. These were written but intentionally NOT redeployed (the prior
   * version keeps running), so the sync never deploys a broken workflow.
   */
  needsConfiguration: Array<{ workflowName: string; blocks: string[] }>
  /**
   * Workflows whose OPTIONAL dependent fields a parent change cleared (e.g. a trigger
   * label filter). Redeployed as-is, but surfaced so a cleared filter that would broaden
   * behavior is never silent.
   */
  clearedOptional: Array<{ workflowName: string; blocks: string[] }>
  /**
   * Source-deleted references the user acknowledged dropping that this sync actually cleared in
   * the target. Only entries whose source was verified gone in-transaction appear here.
   */
  droppedReferences: Array<{ kind: ForkRemapKind; sourceId: string }>
  /**
   * Public trigger URLs this sync stopped serving in the target - a URL that retired with no
   * arriving trigger adopting it. Whatever calls it externally has to be repointed.
   */
  triggerUrlChanges: ForkTriggerUrlChange[]
}

interface SyncActivity {
  /** The workspace the sync was initiated from, whose Manage Forks -> Activity records it. */
  workspaceId: string
  status: 'completed' | 'completed_with_warnings'
  message: string
  metadata: NonNullable<BackgroundWorkMetadata>
}

/**
 * The sync's Activity row: the in-request outcome (what was written, deployed, and archived, and
 * what the target still has to re-pick), phrased from the initiating workspace's side and keyed
 * to the edge's other side so the partner's Activity surfaces the same row.
 */
function buildSyncActivity(
  result: PromoteForkResult,
  params: Pick<
    PromoteForkParams,
    'direction' | 'sourceWorkspaceId' | 'targetWorkspaceId' | 'otherWorkspaceName' | 'actorName'
  >
): SyncActivity {
  const { direction, sourceWorkspaceId, targetWorkspaceId, otherWorkspaceName, actorName } = params
  const warnings =
    result.deployFailed > 0 ||
    result.deployWarnings.length > 0 ||
    result.needsConfiguration.length > 0 ||
    result.clearedOptional.length > 0 ||
    result.droppedReferences.length > 0 ||
    result.triggerUrlChanges.length > 0
  return {
    workspaceId: direction === 'push' ? sourceWorkspaceId : targetWorkspaceId,
    status: warnings ? 'completed_with_warnings' : 'completed',
    message:
      direction === 'pull'
        ? `Pulled from "${otherWorkspaceName}"`
        : `Pushed to "${otherWorkspaceName}"`,
    metadata: {
      actorName,
      otherWorkspaceId: direction === 'push' ? targetWorkspaceId : sourceWorkspaceId,
      otherWorkspaceName,
      direction,
      updated: result.updated,
      created: result.created,
      archived: result.archived,
      redeployed: result.redeployed,
      deployFailed: result.deployFailed,
      deployWarnings: result.deployWarnings,
      updatedNames: result.updatedNames,
      createdNames: result.createdNames,
      archivedNames: result.archivedNames,
      needsConfiguration: result.needsConfiguration,
      clearedOptional: result.clearedOptional,
      droppedReferences: result.droppedReferences.length,
      triggerUrlChanges: result.triggerUrlChanges.length,
    },
  }
}

function collectCredentialPairs(plan: ForkPromotePlan): Array<[string, string]> {
  const pairs = new Map<string, string>()
  for (const reference of plan.references) {
    if (reference.kind !== 'credential') continue
    const target = plan.resolver('credential', reference.sourceId)
    if (target) pairs.set(reference.sourceId, target)
  }
  return Array.from(pairs.entries())
}

/**
 * Grant each mapped target credential the same active members its source credential has,
 * intersected with the target workspace's members, so a promoted workflow's collaborators
 * can use the remapped credential. Both sides are validated to actually exist in their
 * workspace first (so a crafted/stale mapping can't drive cross-workspace access), member
 * reads are batched, and inserts are conflict-safe. Side-effect only on `credentialMember`.
 */
async function propagateCredentialAccess(
  tx: DbOrTx,
  params: {
    plan: ForkPromotePlan
    sourceWorkspaceId: string
    targetWorkspaceId: string
    now: Date
  }
): Promise<void> {
  const { plan, sourceWorkspaceId, targetWorkspaceId, now } = params
  const credentialPairs = collectCredentialPairs(plan)
  const propagationTargetIds = credentialPairs.map(([, targetCredId]) => targetCredId)
  const propagationSourceIds = credentialPairs.map(([sourceCredId]) => sourceCredId)

  const validTargetCredentialIds = new Set<string>()
  if (propagationTargetIds.length > 0) {
    const validRows = await tx
      .select({ id: credential.id })
      .from(credential)
      .where(
        and(
          inArray(credential.id, propagationTargetIds),
          eq(credential.workspaceId, targetWorkspaceId)
        )
      )
    for (const row of validRows) validTargetCredentialIds.add(row.id)
  }

  const validSourceCredentialIds = new Set<string>()
  if (propagationSourceIds.length > 0) {
    const validRows = await tx
      .select({ id: credential.id })
      .from(credential)
      .where(
        and(
          inArray(credential.id, propagationSourceIds),
          eq(credential.workspaceId, sourceWorkspaceId)
        )
      )
    for (const row of validRows) validSourceCredentialIds.add(row.id)
  }

  const validPairs = credentialPairs.filter(
    ([sourceCredId, targetCredId]) =>
      validSourceCredentialIds.has(sourceCredId) && validTargetCredentialIds.has(targetCredId)
  )
  if (validPairs.length === 0) return

  // Batch all source credentials' active members in one query (instead of one per pair),
  // then keep those who are members of the target and build a single insert.
  const memberRows = await tx
    .select({
      credentialId: credentialMember.credentialId,
      userId: credentialMember.userId,
      role: credentialMember.role,
    })
    .from(credentialMember)
    .where(
      and(
        inArray(
          credentialMember.credentialId,
          validPairs.map(([sourceCredId]) => sourceCredId)
        ),
        eq(credentialMember.status, 'active')
      )
    )
  const targetMemberSet = await filterWorkspaceMemberUserIds(
    targetWorkspaceId,
    memberRows.map((row) => row.userId),
    tx
  )
  const membersBySource = new Map<
    string,
    Array<Pick<(typeof memberRows)[number], 'userId' | 'role'>>
  >()
  for (const row of memberRows) {
    if (!targetMemberSet.has(row.userId)) continue
    const list = membersBySource.get(row.credentialId)
    if (list) list.push({ userId: row.userId, role: row.role })
    else membersBySource.set(row.credentialId, [{ userId: row.userId, role: row.role }])
  }
  const memberInserts = validPairs.flatMap(([sourceCredId, targetCredId]) =>
    (membersBySource.get(sourceCredId) ?? []).map((member) => ({
      id: generateId(),
      credentialId: targetCredId,
      userId: member.userId,
      role: member.role,
      status: 'active' as const,
      joinedAt: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  if (memberInserts.length > 0) {
    await tx
      .insert(credentialMember)
      .values(memberInserts)
      .onConflictDoNothing({
        target: [credentialMember.credentialId, credentialMember.userId],
      })
  }
}

type PromoteTxBlocked =
  | { blocked: 'unmapped'; unmappedRequired: PromoteForkResult['unmappedRequired'] }
  | { blocked: 'cleared-refs'; blockers: ForkSyncBlocker[] }

interface PromoteTxApplied {
  deployments: Map<string, PreparedForkDeployment>
  operation?: WorkspaceOperationReport
  blocked: null
  promoteRunId: string
  deployTargetIds: string[]
  /** Actual written/archived counts (post-skip), not the pre-copy plan totals. */
  updated: number
  created: number
  archived: number
  /** Source workflows skipped because their deployment vanished between plan and apply. */
  skippedItems: Array<{ id: string; name: string }>
  /** Target workflow id -> source name, so the deploy-failure report can show names. */
  writtenNames: Record<string, string>
  /** Names of the changed workflows, by action, for the activity report. */
  updatedNames: string[]
  createdNames: string[]
  archivedNames: string[]
  /** Outbox event ids enqueued for archived orphans' undeploy side-effects. */
  undeployEventIds: string[]
  /**
   * Per-target required dependents a parent change cleared (with workflow id so the
   * post-commit deploy loop can skip them, keeping the prior version running).
   */
  needsConfiguration: Array<{ workflowId: string; workflowName: string; blocks: string[] }>
  /** Per-workflow optional dependents a parent change cleared (surfaced, not gated). */
  clearedOptional: Array<{ workflowName: string; blocks: string[] }>
  /** Acknowledged source-deleted references this sync cleared instead of blocking on. */
  droppedReferences: Array<{ kind: ForkRemapKind; sourceId: string }>
  /** Public trigger URLs this sync stopped serving (nothing adopted them). */
  triggerUrlChanges: ForkTriggerUrlChange[]
  /** Heavy content for resources copied into the target this sync, filled best-effort post-commit. */
  copyContentPlan: ForkContentPlan | null
  /** Serialized in-content maps for the post-commit skill-body rewrite (paired with the plan). */
  copyContentRefMaps: SerializableForkContentRefMaps | null
  /** File blob duplications for copied workspace files, run post-commit by the content-copy runner. */
  copyContentBlobTasks: BlobCopyTask[]
  /** Workflow-publishing MCP servers whose tool attachments changed, notified post-commit. */
  mcpAttachmentServerIds: string[]
}

/**
 * Group flat dependent values into the apply map `target workflow -> block id -> subblock -> value`
 * that {@link copyWorkflowStateIntoTarget} consumes. Pure (no DB). Built inside the tx from the
 * TRANSLATED values (see {@link translateForkDependentValues}) once the post-copy resolver exists.
 */
function groupDependentOverrides(
  values: ForkDependentValue[]
): Map<string, Map<string, Map<string, string>>> {
  const byWorkflow = new Map<string, Map<string, Map<string, string>>>()
  for (const entry of values) {
    let byBlock = byWorkflow.get(entry.targetWorkflowId)
    if (!byBlock) {
      byBlock = new Map()
      byWorkflow.set(entry.targetWorkflowId, byBlock)
    }
    let byKey = byBlock.get(entry.targetBlockId)
    if (!byKey) {
      byKey = new Map()
      byBlock.set(entry.targetBlockId, byKey)
    }
    byKey.set(entry.subBlockKey, entry.value)
  }
  return byWorkflow
}

/**
 * Execute a force promote along the edge. Only the source's deployed workflows
 * participate: each one's active deployed state is remapped into the target
 * (replacing mapped targets in place with deterministic block ids, creating new
 * ones, archiving previously-mapped orphans whose source is no longer deployed),
 * a version-reference rollback snapshot is captured, credential access is
 * propagated, and every promoted target is deployed. The plan is computed inside
 * the edge lock so concurrent promotes serialize. A sync always force-replaces the
 * target's deployed state (the modal confirms the overwrite up front); it blocks
 * without mutating when required references (credentials / secrets) are unmapped OR
 * when any reference would clear in a synced target workflow (the zero-cleared-refs
 * gate - every reference must be mapped, selected for copy, or carried by the sync).
 */
export async function promoteFork(params: PromoteForkParams): Promise<PromoteForkResult> {
  const { edge, sourceWorkspaceId, targetWorkspaceId, direction, userId } = params
  const requestId = params.requestId ?? generateRequestId()
  const admission = params.admission
  const revisionScope = { sourceWorkspaceId, targetWorkspaceId, edge }
  if (admission) {
    const receipt = await findWorkspaceOperationReceipt(
      db,
      admission.workspaceId,
      admission.requestId,
      admission.requestHash
    )
    if (receipt?.syncResult) return { ...receipt.syncResult, operation: receipt, replayed: true }
    await assertForkPreviewFresh(db, revisionScope, admission)
  }

  // Distinguish an OMITTED dependent mapping (leave the store as-is) from an explicit empty
  // array (clear it). Provided values are normalized to the store row shape here - BEFORE the
  // transaction (pure in-memory, no DB) - mirroring how the source states are pre-loaded above.
  // The apply map itself is built inside the tx: its values are translated through the
  // post-copy resolver (a source document id picked under a copy-resolved KB must land as the
  // copied counterpart), which only exists once the copy has run. The OMITTED path loads the
  // store rows inside the tx too, where the plan's targets are known.
  const dependentValuesProvided =
    params.dependentValues !== undefined || params.sourceDependentValues !== undefined
  const providedDependentValues: ForkDependentValue[] | null =
    params.dependentValues !== undefined
      ? (params.dependentValues ?? []).map((entry) => ({
          targetWorkflowId: entry.workflowId,
          targetBlockId: entry.blockId,
          subBlockKey: entry.subBlockKey,
          value: entry.value,
        }))
      : null

  // UX-only preflight against the actual target workspace payer. Authoritative per-blob
  // admission + increments happen later with metadata activation in short transactions.
  const requestedCopyBytes = await sumForkCopyBytes(db, sourceWorkspaceId, {
    fileKeys: params.copyResources?.files,
    knowledgeBaseIds: params.copyResources?.knowledgeBases,
  })
  await assertForkStorageHeadroom({ targetWorkspaceId, bytes: requestedCopyBytes })

  // The target workspace's display name seeds carried chat identifiers
  // (`{target-workspace}-{workflow}-{randomnum}`); read pre-tx like the other lookups.
  const [targetWorkspaceRow] = await db
    .select({ name: workspace.name })
    .from(workspace)
    .where(eq(workspace.id, targetWorkspaceId))
    .limit(1)
  const targetWorkspaceName = targetWorkspaceRow?.name ?? 'workspace'

  // Read the source's deployed workflows + states BEFORE the transaction so these
  // heavy per-workflow reads never check out a second pooled connection from inside
  // the promote tx (which can deadlock the pool at saturation). The source is
  // read-only here, so this pre-tx snapshot is exactly what gets force-pushed.
  const { deployedWorkflows, sourceStates, sourceVersionIds } =
    await loadSourceDeployedStates(sourceWorkspaceId)

  const sourceItems = deployedWorkflows.map((item) => ({
    sourceWorkflowId: item.id,
    targetWorkflowId: item.id,
    mode: 'create' as const,
  }))
  const sourceFields = params.sourceDependentValues
    ? collectForkDependentReconfigs(
        sourceItems,
        sourceStates,
        (_workflowId, blockId) => blockId,
        'create'
      )
    : []
  if (params.sourceDependentValues) {
    const previewPlan = await computeForkPromotePlan({
      executor: db,
      edge,
      sourceWorkspaceId,
      targetWorkspaceId,
      direction,
      deployedSourceWorkflows: deployedWorkflows,
      sourceStates,
      mappingRows: overlayForkMappingEntries(
        await getEdgeMappingRows(db, edge.childWorkspaceId),
        edge,
        sourceWorkspaceId,
        params.mappings ?? []
      ),
    })
    sourceFields.push(
      ...(await collectForkCustomBlockReconfigs({
        items: sourceItems,
        sourceStates,
        resolveTargetBlockId: (_workflowId, blockId) => blockId,
        resolve: previewPlan.resolver,
        targetWorkspaceId,
      }))
    )
  }
  const txResult: PromoteTxBlocked | PromoteTxApplied | { receipt: WorkspaceOperationReport } =
    await db.transaction(async (tx) => {
      // Bound lock waits so a contended sync into this target fails fast instead of
      // stagnating the pool. Must run before acquiring the advisory locks below.
      await setForkLockTimeout(tx)
      if (admission) {
        await lockWorkspaceOperationRequest(tx, admission.workspaceId, admission.requestId)
        const receipt = await findWorkspaceOperationReceipt(
          tx,
          admission.workspaceId,
          admission.requestId,
          admission.requestHash
        )
        if (receipt?.syncResult) return { receipt }
      }
      // Target lock before edge lock (consistent ordering): the target lock serializes
      // every sync into this target so sibling forks can't interleave writes, and so
      // rollback's "newest sync" check stays race-free against a concurrent promote.
      // Ranks 3, 4, then 5 below - see the rank table on `acquireForkLineageLock`.
      await acquireForkTargetLock(tx, targetWorkspaceId)
      await acquireForkEdgeLock(tx, edge.childWorkspaceId)
      await lockForkRevision(tx, revisionScope)
      /** Before any target write, so a concurrent archive and this promote lock in one order. */
      await lockActiveWorkspace(tx, targetWorkspaceId)
      if (admission) {
        await assertForkPreviewFresh(tx, revisionScope, admission)
      }
      await assertForkSourceVersions(
        tx,
        sourceWorkspaceId,
        sourceVersionIds,
        params.expectedSourceVersions
      )
      if (params.mappings)
        await validateForkMappingTargets(sourceWorkspaceId, targetWorkspaceId, params.mappings, tx)

      const plan = await computeForkPromotePlan({
        executor: tx,
        edge,
        sourceWorkspaceId,
        targetWorkspaceId,
        direction,
        deployedSourceWorkflows: deployedWorkflows,
        sourceStates,
        ...(params.mappings
          ? {
              mappingRows: overlayForkMappingEntries(
                await getEdgeMappingRows(tx, edge.childWorkspaceId),
                edge,
                sourceWorkspaceId,
                params.mappings
              ),
            }
          : {}),
      })

      if (admission) {
        await validateForkWorkflowBindings({
          executor: tx,
          workspaceId: targetWorkspaceId,
          sourceStates,
          items: plan.items,
          resolve: plan.resolver,
          lock: true,
        })
        await assertForkPreviewFresh(tx, revisionScope, admission)
        const targets = plan.items
          .filter((item) => item.mode === 'replace')
          .map((item) => item.targetWorkflowId)
        if (targets.length) {
          const folderIndex = await loadActiveFolderPathIndex(targetWorkspaceId, 'workflow', tx, {
            maxRows: MAX_FOLDERS_PER_WORKSPACE,
          })
          const targetsWithLocks = await tx
            .select({ id: workflow.id, folderId: workflow.folderId, locked: workflow.locked })
            .from(workflow)
            .where(inArray(workflow.id, targets))
          const locked = targetsWithLocks.find(
            (item) =>
              item.locked ||
              (item.folderId && isFolderPathEffectivelyLocked(folderIndex, item.folderId))
          )
          if (locked)
            throw new WorkspaceOperationConflict('A sync target or its folder is locked', {
              applied: false,
              reason: 'target_locked',
              workflowId: locked.id,
            })
        }
      }

      if (plan.excludedTargets.length > 0) {
        logger.info(
          `Promote leaving ${plan.excludedTargets.length} sync-excluded target workflow(s) untouched`,
          {
            requestId,
            sourceWorkspaceId,
            targetWorkspaceId,
            excludedTargets: plan.excludedTargets.map((target) => target.name),
          }
        )
      }

      const now = new Date()

      // Copy the selected unmapped resources (referenced and unreferenced) into the target BEFORE
      // the gate, so a user can copy rather than map each one. The gate is evaluated against the
      // post-copy state (the copy resolves the selected refs), so the copy only runs when the sync
      // will actually proceed - if required refs remain unmapped, we block without copying anything.
      const { selection: copySelection, willResolve } = buildPromoteCopySelection(
        params.copyResources,
        plan.copyableUnmapped
      )
      // Drop acknowledgments the server will honour, verified against the SOURCE inside this same
      // locked tx. Resolved BEFORE the unmapped gate because a source-deleted reference on a
      // required field is in `unmappedRequired`: gating on it first would reject the sync with
      // "map all required ... first" no matter what the user dropped, making Drop inert for the
      // required references it exists to unblock.
      const verifiedDrops = await verifyForkDropAcknowledgments(
        tx,
        sourceWorkspaceId,
        params.dropReferences
      )
      const droppedKeys = new Set(verifiedDrops.map((entry) => `${entry.kind}:${entry.sourceId}`))
      // plan.unmappedRequired is already references.filter(resolver == null).filter(required), so
      // subtracting the refs the copy will resolve is equivalent to re-scanning the predicate.
      const postCopyUnmappedRequired = plan.unmappedRequired.filter(
        (reference) =>
          !willResolve.has(`${reference.kind}:${reference.sourceId}`) &&
          !droppedKeys.has(`${reference.kind}:${reference.sourceId}`)
      )
      if (postCopyUnmappedRequired.length > 0) {
        if (admission)
          throw new WorkspaceOperationConflict('Sync requires resource mappings', {
            applied: false,
            reason: 'unresolved_bindings',
            unresolvedBindings: postCopyUnmappedRequired,
          })
        return {
          blocked: 'unmapped',
          unmappedRequired: postCopyUnmappedRequired.map((reference) => ({
            kind: reference.kind,
            sourceId: reference.sourceId,
            required: reference.required,
            blockName: reference.blockName,
          })),
        }
      }

      // Resolve each source block to its counterpart's EXISTING id (via the persisted block
      // map) instead of re-deriving, so a push keeps the parent's original block ids - and the
      // webhook URLs derived from them - stable. Falls back to derive for blocks with no pair
      // yet (added since the last sync). Loaded here (read-only) so the would-clear gate below
      // and the write loop share one block map.
      const sourceIsParent = sourceWorkspaceId === edge.parentWorkspaceId
      const blockMap = await loadForkBlockMap(tx, edge.childWorkspaceId)
      const resolveBlockId = buildForkBlockIdResolver(sourceIsParent, blockMap)

      // Zero-cleared-refs gate: the sync proceeds only when NO reference would clear in any
      // synced target workflow (source fully operational -> target fully operational). Evaluated
      // against the plan resolver overlaid with the validated copy selection (a selected copy
      // resolves its references), BEFORE any write. Authoritative versus the diff's unlocked
      // preview - state drift between preview and Sync re-blocks here (TOCTOU) - and it makes the
      // in-tx remap's clear-unresolved behavior an unreachable defense-in-depth backstop. The
      // plan's unmapped references are threaded through so the gate's happy path reuses the plan's
      // scan (computed moments earlier over the same states, inside this same locked tx) instead of
      // re-running the full per-block reference scan; the scan re-runs only when something blocks.
      let droppedReferences: Array<{ kind: ForkRemapKind; sourceId: string }> = []
      const gateResolver: ForkReferenceResolver = (kind, sourceId) =>
        willResolve.has(`${kind}:${sourceId}`) ? sourceId : plan.resolver(kind, sourceId)
      const { blockers, appliedDrops } = await collectForkSyncBlockers({
        executor: tx,
        sourceWorkspaceId,
        items: plan.items,
        sourceStates,
        resolver: gateResolver,
        workflowIdMap: plan.workflowIdMap,
        resolveBlockId,
        planUnmapped: [...plan.unmappedRequired, ...plan.unmappedOptional],
        droppedReferences: verifiedDrops,
      })
      if (blockers.length > 0) {
        if (admission)
          throw new WorkspaceOperationConflict('Sync would clear unresolved references', {
            applied: false,
            reason: 'unresolved_bindings',
            blockers,
          })
        return { blocked: 'cleared-refs', blockers }
      }
      droppedReferences = appliedDrops
      if (params.mappings)
        await applyForkMappingEntries(tx, edge, userId, sourceWorkspaceId, params.mappings)
      const sourceDependentValues = params.sourceDependentValues?.map((entry) => {
        const item = plan.items.find((item) => item.sourceWorkflowId === entry.sourceWorkflowId)
        if (
          !item ||
          !sourceFields.some(
            (field) =>
              field.targetWorkflowId === entry.sourceWorkflowId &&
              field.targetBlockId === entry.sourceBlockId &&
              field.subBlockKey === entry.subBlockKey
          )
        ) {
          throw new WorkspaceOperationConflict(
            'Dependent override does not address a configurable source field',
            { applied: false, reason: 'invalid_binding', ...entry, value: undefined }
          )
        }
        return {
          targetWorkflowId: item.targetWorkflowId,
          targetBlockId: resolveBlockId(item.targetWorkflowId, entry.sourceBlockId),
          subBlockKey: entry.subBlockKey,
          value: entry.value,
        }
      })

      // Resolve the source->target folder map BEFORE the copy so the folders already exist in the
      // target and the copy can rewrite `sim:folder/<id>` references inside copied skill / markdown
      // bodies (the post-commit content rewrite reads this map). Idempotent: it reuses target
      // folders that already match by name within the same mapped parent. Creation is scoped to
      // the folders that will hold a synced workflow (plus ancestors) - a folder whose subtree
      // syncs nothing is never created empty in the target, though it still maps onto a matching
      // existing target folder so prior syncs' refs keep resolving.
      const { folderIdMap } = await resolveForkFolderMapping({
        tx,
        sourceWorkspaceId,
        targetWorkspaceId,
        userId,
        now,
        resourceType: 'workflow',
        contentFolderIds: plan.items.map((item) => item.sourceMeta.folderId),
      })

      let resolver = plan.resolver
      let copyContentPlan: ForkContentPlan | null = null
      let copyContentRefMaps: SerializableForkContentRefMaps | null = null
      let copyContentBlobTasks: BlobCopyTask[] = []
      // Every dependent value this sync will apply, as flat store rows: the provided payload, or
      // (omitted) the persisted store for the plan's targets - loaded here, BEFORE the copy, so
      // document picks can join the copy's discovery set below. The apply map + reconcile further
      // down consume these after translating them through the post-copy resolver.
      const flatDependentValues =
        sourceDependentValues ??
        providedDependentValues ??
        (await loadForkDependentValues(
          tx,
          edge.childWorkspaceId,
          plan.items.map((item) => item.targetWorkflowId)
        ))

      // Knowledge-document ids the synced workflows reference, from the plan's already-scanned
      // references (never a re-scan inside this locked tx) - UNIONED with the dependent-value
      // picks: a document re-picked in the sync page's reconfigure selector under a copy-resolved
      // KB isn't referenced by the source STATE, but must still be copied so the applied pick
      // resolves in the target. Non-document values ride along harmlessly: every consumer filters
      // candidates through `inArray(document.id, ...)`, so a label or column id matches no row.
      const referencedDocumentIds = [
        ...new Set([
          ...plan.references
            .filter((reference) => reference.kind === 'knowledge-document')
            .map((reference) => reference.sourceId),
          ...flatDependentValues.map((entry) => entry.value).filter((value) => value !== ''),
        ]),
      ]
      // Run the copy when the user selected resources to copy OR any document is referenced (a
      // referenced document under an already-mapped KB is auto-copied into that KB so its reference
      // remaps instead of clearing). It runs only after the required-reference gate above, so a
      // blocked sync copies nothing.
      let copyIdMapByKind: Map<ForkRemapKind, Map<string, string>> | null = null
      if (hasPromoteCopySelection(copySelection) || referencedDocumentIds.length > 0) {
        const copyResult = await copyPromoteUnmappedResources({
          tx,
          edge,
          sourceWorkspaceId,
          targetWorkspaceId,
          userId,
          now,
          selection: copySelection,
          workflowIdMap: plan.workflowIdMap,
          folderIdMap,
          resolver: plan.resolver,
          // The block map loaded above backs this resolver; copied tables' workflow-group
          // outputs must land on the same target block ids the workflow writes below assign.
          resolveBlockId,
          referencedDocumentIds,
        })
        resolver = augmentForkResolver(plan.resolver, copyResult.copyIdMapByKind)
        copyIdMapByKind = copyResult.copyIdMapByKind
        copyContentPlan = copyResult.contentPlan
        copyContentRefMaps = copyResult.contentRefMaps
        copyContentBlobTasks = copyResult.blobTasks
      }

      // Target rows for the MAPPED (or just-copied) MCP servers this sync references, so remapped
      // tool-input entries rewrite their embedded `serverUrl`/`serverName` from the target server
      // instead of carrying the source's (which would show a false "URL changed" stale badge in
      // the target UI). Bounded: the plan's references are deduped per (kind, id), so this is one
      // `inArray` read over the distinct referenced servers. Uses the post-copy resolver, so a
      // server copied this sync resolves to its fresh row (same name/url - the rewrite is a no-op).
      const mappedMcpServerTargetIds = [
        ...new Set(
          plan.references
            .filter((reference) => reference.kind === 'mcp-server')
            .map((reference) => resolver('mcp-server', reference.sourceId))
            .filter((targetId): targetId is string => targetId != null)
        ),
      ]
      const mcpServerMetaById = await getMcpServerMetaByIds(
        tx,
        targetWorkspaceId,
        mappedMcpServerTargetIds
      )

      const transform = createForkSubBlockTransform(resolver, {
        resolveMcpServerMeta: (targetServerId) => mcpServerMetaById.get(targetServerId),
        // Copy provenance: a parent resolved through THIS sync's copy selection keeps its
        // copy-faithful dependents (a copied table's column picks) instead of clearing them.
        isCopiedTarget: (kind, sourceId) => copyIdMapByKind?.get(kind)?.has(sourceId) ?? false,
      })
      // Custom blocks reference by block TYPE, not by a sub-block value, so their rewrite runs
      // on its own channel. An unmapped one keeps the source's type — the sync gate has already
      // refused the promote by then (`unmapped-custom-block`), so this never silently ships.
      const blockTypeTransform = createForkBlockTypeTransform(
        (kind, sourceId) => resolver(kind, sourceId) ?? null
      )

      // Batch every prior-version read (replace + archive targets) into one query before any
      // write, so the locked apply phase doesn't do N round-trips. Reads are pre-write, so
      // they still reflect the active version each target had before this sync.
      const priorVersionByTarget = await getActiveDeploymentVersionNumbers(tx, [
        ...plan.items
          .filter((item) => item.mode === 'replace')
          .map((item) => item.targetWorkflowId),
        ...plan.archivedTargetIds,
      ])

      // Preload the target's active workflow names so per-workflow collision checks read from
      // memory instead of one query each inside this locked tx. The DB unique index remains
      // the correctness backstop (a stale snapshot only risks a rare, retry-able conflict).
      const nameRegistry = await loadWorkflowNameRegistry(tx, targetWorkspaceId)

      // Replace targets (the only mode with a prior target state) - reused by the draft preload
      // and the dependent-value apply/load below.
      const replaceTargetIds = plan.items
        .filter((item) => item.mode === 'replace')
        .map((item) => item.targetWorkflowId)

      // Preload the target's current draft subBlocks (replace targets only) so the copy can
      // detect dependent fields a parent change cleared that the stored mapping didn't refill
      // (surfaced as needs-configuration). One batched query pre-write, so it reflects the
      // pre-sync target state.
      const targetDraftByWorkflow = await loadTargetDraftSubBlocks(tx, replaceTargetIds)

      // The dependent-value apply map (target workflow -> block id -> subblock -> value), built
      // from the flat values loaded above (the provided payload, or - omitted - the stored
      // mapping, which stays the sole source of truth; the reconcile below is skipped then so an
      // omitted field never wipes it). Values are translated through the post-copy resolver
      // FIRST: the apply runs AFTER the reference remap inside `copyWorkflowStateIntoTarget` and
      // wins for its subblock, so a SOURCE document id picked under a copy-resolved KB must
      // become the copied counterpart here - otherwise the stale source id would clobber the
      // remapped value in the written state. Create targets are included: a value pre-configured
      // for a never-synced workflow (keyed by its deterministic target id) applies on the first
      // sync that creates it.
      const appliedDependentValues = translateForkDependentValues(flatDependentValues, resolver)
      const overridesByWorkflow = groupDependentOverrides(appliedDependentValues)

      // New block pairs recorded by the write loop (blocks added since the last sync), using the
      // block map + resolver loaded before the would-clear gate above.
      const blockPairs: ForkBlockPair[] = []

      // Every trigger block's final public path, resolved ONCE for the whole sync: the path a
      // target block already serves, or a retiring one it adopts. Rebuilt here rather than trusted
      // from the caller, so an adoption is re-validated against the live webhooks inside this same
      // locked transaction and a stale preview can never move a URL the plan no longer offers.
      const triggerPlan = buildForkTriggerPlan({
        items: plan.items,
        sourceStates,
        resolveBlockId,
        targetWebhooks: await loadTargetWebhookPathsByBlock(
          tx,
          plan.items.map((item) => item.targetWorkflowId)
        ),
      })
      const { pathByTargetBlockId: triggerPathByBlockId, changes: triggerUrlChanges } =
        resolveForkTriggerPaths(triggerPlan, params.triggerMappings)

      const updatedSnapshots: PromoteRunWorkflowSnapshot[] = []
      const createdTargetIds: string[] = []
      const writtenItems: typeof plan.items = []
      const needsConfiguration: PromoteTxApplied['needsConfiguration'] = []
      const clearedOptional: PromoteTxApplied['clearedOptional'] = []
      for (const item of plan.items) {
        // Use the pre-read source state (loaded above, before the tx). An item only
        // exists when its state was present at read time, so this lookup hits; the
        // guard stays as defense so the written counts below never over-report.
        const sourceState = sourceStates.get(item.sourceWorkflowId)
        if (!sourceState) continue
        if (item.mode === 'replace') {
          const priorVersion = priorVersionByTarget.get(item.targetWorkflowId) ?? null
          updatedSnapshots.push({ workflowId: item.targetWorkflowId, priorVersion })
        } else {
          createdTargetIds.push(item.targetWorkflowId)
        }
        const copyResult = await copyWorkflowStateIntoTarget({
          tx,
          targetWorkflowId: item.targetWorkflowId,
          targetWorkspaceId,
          userId,
          mode: item.mode,
          now,
          sourceState,
          sourceMeta: item.sourceMeta,
          sourceMetaFromWorkflowId: item.sourceWorkflowId,
          workflowIdMap: plan.workflowIdMap,
          folderIdMap,
          transformSubBlocks: transform,
          transformBlockType: blockTypeTransform,
          targetCurrentBlocks:
            item.mode === 'replace' ? targetDraftByWorkflow.get(item.targetWorkflowId) : undefined,
          dependentOverrides: overridesByWorkflow.get(item.targetWorkflowId),
          nameRegistry,
          resolveBlockId,
          triggerPathByBlockId,
          requestId,
        })
        blockPairs.push(
          ...toForkBlockPairs(
            copyResult.blockIdMapping,
            sourceIsParent,
            item.sourceWorkflowId,
            item.targetWorkflowId
          )
        )
        const requiredCleared = copyResult.clearedDependents.filter((field) => field.required)
        const optionalCleared = copyResult.clearedDependents.filter((field) => !field.required)
        if (requiredCleared.length > 0) {
          needsConfiguration.push({
            workflowId: item.targetWorkflowId,
            workflowName: item.sourceMeta.name,
            // Surface the block names (deduped) - the field titles ("Label") aren't useful.
            blocks: [...new Set(requiredCleared.map((field) => field.blockName))],
          })
        }
        if (optionalCleared.length > 0) {
          clearedOptional.push({
            workflowName: item.sourceMeta.name,
            blocks: [...new Set(optionalCleared.map((field) => field.blockName))],
          })
        }
        writtenItems.push(item)
      }

      // Reconcile block-identity pairs for the written source workflows: clears pairs for
      // blocks the source dropped (e.g. a deleted trigger) and any stale pair from a re-created
      // target, then records the live ones - so the next promote resolves these blocks to these
      // same ids and never re-homes one onto an archived workflow's block.
      await reconcileForkBlockPairs(
        tx,
        edge.childWorkspaceId,
        sourceIsParent,
        writtenItems.map((item) => item.sourceWorkflowId),
        blockPairs
      )

      // Carry chat deployments for written targets that have NO chat row yet (typically
      // create-mode targets): a fresh `{target-workspace}-{workflow}-{randomnum}` identifier with
      // the source's config, live once this sync's deploy lands. Targets with any existing chat
      // (live or archived) are left untouched - an earlier carry-over keeps its URL on every
      // subsequent sync, and a deliberately archived chat is never resurrected. Targets whose
      // redeploy this sync SKIPS (required dependents cleared) are excluded: their chat would
      // squat a live identifier while nothing can serve - the next successful sync carries it.
      const needsConfigurationTargetIds = new Set(
        needsConfiguration.map((entry) => entry.workflowId)
      )
      await copyForkChatDeployments({
        tx,
        pairs: writtenItems.flatMap((item) =>
          needsConfigurationTargetIds.has(item.targetWorkflowId)
            ? []
            : [
                {
                  sourceWorkflowId: item.sourceWorkflowId,
                  targetWorkflowId: item.targetWorkflowId,
                  workflowName: item.sourceMeta.name,
                },
              ]
        ),
        targetWorkspaceName,
        userId,
        now,
        resolveBlockId,
        requestId,
      })

      // Mirror workflow-as-MCP-tool attachments onto MAPPED workflow-publishing servers for the
      // written pairs: missing target attachments are created, drifted metadata refreshed, and a
      // detached source's counterpart archived. The deployment outbox re-derives each affected
      // tool's parameter schema when the target deploys below.
      const mcpAttachmentResult = await reconcileForkWorkflowMcpAttachments({
        tx,
        childWorkspaceId: edge.childWorkspaceId,
        sourceIsParent,
        now,
        writtenPairs: writtenItems.map((item) => ({
          sourceWorkflowId: item.sourceWorkflowId,
          targetWorkflowId: item.targetWorkflowId,
        })),
      })

      // Persist / prune the stored dependent mapping. When the caller PROVIDED values, replace
      // every written target's stored set (cleared/removed fields drop out so the store equals
      // exactly what was applied) AND prune the archived targets' now-dead rows (their workflow
      // no longer exists and has no FK to cascade). The TRANSLATED values are persisted - a
      // source document id picked under a copy-resolved KB is stored as its copied counterpart,
      // so the next sync (whose parent is then MAPPED via the persisted copy mapping) pre-fills
      // a value that resolves in the target. Written CREATE targets persist too - they exist
      // as of this sync, and their sent values (pre-configured in the mapping editor or the
      // modal) must survive as the stored mapping for future syncs. Scope the inserted values
      // to the delete's workflows so a value for a workflow skipped this pass (its source state
      // vanished) can't be inserted without first clearing its old row and trip the unique
      // constraint. When OMITTED, the store stays the source of truth (already applied above) -
      // only prune archived targets, never touch the live targets' mapping.
      const dependentTargetIds = new Set(writtenItems.map((item) => item.targetWorkflowId))
      if (dependentValuesProvided) {
        await reconcileForkDependentValues(
          tx,
          edge.childWorkspaceId,
          [...dependentTargetIds, ...plan.archivedTargetIds],
          appliedDependentValues.filter((entry) => dependentTargetIds.has(entry.targetWorkflowId))
        )
      } else if (plan.archivedTargetIds.length > 0) {
        await reconcileForkDependentValues(tx, edge.childWorkspaceId, plan.archivedTargetIds, [])
      }

      const archivedNames =
        plan.archivedTargetIds.length > 0
          ? (
              await tx
                .select({ name: workflow.name })
                .from(workflow)
                .where(inArray(workflow.id, plan.archivedTargetIds))
            ).map((row) => row.name)
          : []

      const undeployEventIds: string[] = []
      const archivedSnapshots: PromoteRunWorkflowSnapshot[] = []
      for (const targetWorkflowId of plan.archivedTargetIds) {
        const priorVersion = priorVersionByTarget.get(targetWorkflowId) ?? null
        archivedSnapshots.push({ workflowId: targetWorkflowId, priorVersion })
        // Enqueue undeploy side-effects (webhook + MCP-tool cleanup) so an archived orphan
        // doesn't leak its subscriptions/registrations - mirrors rollback's undeploy path.
        await undeployWorkflow({
          workflowId: targetWorkflowId,
          tx,
          onUndeployTransaction: async (innerTx, { deploymentVersionIds }) => {
            if (deploymentVersionIds.length === 0) return
            const eventId = await enqueueWorkflowUndeploySideEffects(innerTx, {
              workflowId: targetWorkflowId,
              deploymentVersionIds,
              userId,
              requestId,
            })
            undeployEventIds.push(eventId)
          },
        })
        await tx
          .update(workflow)
          .set({ archivedAt: now, updatedAt: now })
          .where(eq(workflow.id, targetWorkflowId))
      }
      // Archive the archived targets' chat deployments too (matching `archiveWorkflow`): a live
      // chat row would keep squatting its unique identifier and serving a dead workflow. The
      // undeploy side-effects above cover webhooks + MCP tools; chats have no undeploy hook.
      if (plan.archivedTargetIds.length > 0) {
        await tx
          .update(chat)
          .set({ archivedAt: now, isActive: false, updatedAt: now })
          .where(and(inArray(chat.workflowId, plan.archivedTargetIds), isNull(chat.archivedAt)))
      }

      const identityEntries: ForkMappingUpsert[] = writtenItems.map((item) => ({
        resourceType: 'workflow' as const,
        parentResourceId: sourceIsParent ? item.sourceWorkflowId : item.targetWorkflowId,
        childResourceId: sourceIsParent ? item.targetWorkflowId : item.sourceWorkflowId,
      }))
      // The identity upsert keys on the parent side, which on push is the TARGET. A
      // source whose previously-mapped target was archived gets a freshly-generated
      // target id here, so its old (stale-target) identity row wouldn't be overwritten
      // and would leak a second mapping for the same source. Delete every prior identity
      // row for these sources (by the source side) first so exactly one row per source
      // remains - this also converges any pre-existing duplicates.
      await deleteWorkflowIdentityByIds(
        tx,
        edge.childWorkspaceId,
        sourceIsParent ? 'parent' : 'child',
        writtenItems.map((item) => item.sourceWorkflowId)
      )
      await upsertEdgeMappings(tx, edge.childWorkspaceId, userId, identityEntries)

      await propagateCredentialAccess(tx, {
        plan,
        sourceWorkspaceId,
        targetWorkspaceId,
        now,
      })

      const promoteRunId = await upsertPromoteRun(tx, {
        childWorkspaceId: edge.childWorkspaceId,
        sourceWorkspaceId,
        targetWorkspaceId,
        direction,
        userId,
        snapshot: {
          updated: updatedSnapshots,
          created: createdTargetIds,
          archived: archivedSnapshots,
        },
      })

      // A source whose active deployment vanished between plan and copy is skipped
      // above, so report what was actually written - the plan totals would overstate.
      const writtenSourceIds = new Set(writtenItems.map((item) => item.sourceWorkflowId))
      const skippedItems = plan.items
        .filter((item) => !writtenSourceIds.has(item.sourceWorkflowId))
        .map((item) => ({ id: item.sourceWorkflowId, name: item.sourceMeta.name }))
      if (skippedItems.length > 0) {
        logger.warn(
          `Promote skipped ${skippedItems.length} source workflow(s) whose deployment disappeared between plan and apply`,
          { requestId, sourceWorkspaceId, targetWorkspaceId, skipped: skippedItems.length }
        )
      }

      const applied: PromoteTxApplied = {
        deployments: new Map(),
        blocked: null,
        promoteRunId,
        deployTargetIds: writtenItems.map((item) => item.targetWorkflowId),
        updated: updatedSnapshots.length,
        created: createdTargetIds.length,
        archived: archivedSnapshots.length,
        skippedItems,
        writtenNames: Object.fromEntries(
          writtenItems.map((item) => [item.targetWorkflowId, item.sourceMeta.name])
        ),
        updatedNames: writtenItems
          .filter((item) => item.mode === 'replace')
          .map((item) => item.sourceMeta.name),
        createdNames: writtenItems
          .filter((item) => item.mode !== 'replace')
          .map((item) => item.sourceMeta.name),
        archivedNames,
        undeployEventIds,
        needsConfiguration,
        clearedOptional,
        droppedReferences,
        triggerUrlChanges,
        copyContentPlan,
        copyContentRefMaps,
        copyContentBlobTasks,
        mcpAttachmentServerIds: mcpAttachmentResult.affectedServerIds,
      }
      if (admission) {
        const result: PromoteForkResult = {
          promoteRunId,
          updated: applied.updated,
          created: applied.created,
          archived: applied.archived,
          redeployed: 0,
          deployFailed: 0,
          deployWarnings: [],
          unmappedRequired: [],
          blockers: [],
          blocked: null,
          updatedNames: applied.updatedNames,
          createdNames: applied.createdNames,
          archivedNames,
          needsConfiguration: needsConfiguration.map(({ workflowName, blocks }) => ({
            workflowName,
            blocks,
          })),
          clearedOptional,
          droppedReferences,
          triggerUrlChanges,
        }
        applied.operation = await admitForkSync(tx, {
          admission,
          targetWorkspaceId,
          direction,
          userId,
          userHoldsGrants: params.userHoldsGrants,
          auditActor: params.auditActor,
          result,
          targetIds: applied.deployTargetIds,
          undeployEventIds,
          mcpAttachmentServerIds: applied.mcpAttachmentServerIds,
          needsConfigurationIds: needsConfigurationTargetIds,
          deploymentSources: {
            childWorkspaceId: edge.childWorkspaceId,
            items: writtenItems,
            sourceVersions: sourceVersionIds,
          },
          ...(copyContentPlan
            ? {
                copy: {
                  contentPlan: copyContentPlan,
                  blobTasks: copyContentBlobTasks,
                  contentRefMaps: copyContentRefMaps ?? undefined,
                  deployedTargetWorkflowIds: applied.deployTargetIds,
                  requestId,
                },
              }
            : {}),
        })
      } else {
        applied.deployments = await prepareForkSyncDeployments(tx, {
          childWorkspaceId: edge.childWorkspaceId,
          targetWorkspaceId,
          promoteRunId,
          items: writtenItems,
          sourceVersions: sourceVersionIds,
          needsConfigurationIds: needsConfigurationTargetIds,
          userId,
          userHoldsGrants: params.userHoldsGrants,
          auditActor: params.auditActor,
          requestId,
        })
      }
      return applied
    })

  if ('receipt' in txResult) {
    if (!txResult.receipt.syncResult) throw new Error('Sync receipt is incomplete')
    return { ...txResult.receipt.syncResult, operation: txResult.receipt, replayed: true }
  }
  if (txResult.blocked === null && txResult.operation?.syncResult)
    return { ...txResult.operation.syncResult, operation: txResult.operation }
  if (txResult.blocked !== null) {
    return {
      promoteRunId: '',
      updated: 0,
      created: 0,
      archived: 0,
      redeployed: 0,
      deployFailed: 0,
      deployWarnings: [],
      unmappedRequired: txResult.blocked === 'unmapped' ? txResult.unmappedRequired : [],
      blockers: txResult.blocked === 'cleared-refs' ? txResult.blockers : [],
      blocked: txResult.blocked,
      updatedNames: [],
      createdNames: [],
      archivedNames: [],
      needsConfiguration: [],
      clearedOptional: [],
      droppedReferences: [],
      triggerUrlChanges: [],
    }
  }

  // Process archived orphans' undeploy side-effects after commit (durably retried by the
  // outbox cron if this dies first), so the locked transaction never held a network call.
  for (const eventId of txResult.undeployEventIds) {
    try {
      await processWorkflowDeploymentOutboxEvent(eventId)
    } catch (error) {
      logger.warn('Deferred archive undeploy side-effect failed (will retry)', {
        requestId,
        eventId,
        error: getErrorMessage(error),
      })
    }
  }

  // Post-commit only: tell the affected workflow-publishing MCP servers their tool set changed
  // (the deploy loop's outbox covers deployed targets; archived-attachment servers need this).
  if (txResult.mcpAttachmentServerIds.length > 0) {
    notifyMcpToolServers(txResult.mcpAttachmentServerIds.map((serverId) => ({ serverId })))
  }

  let redeployed = 0
  const deployFailures: string[] = []
  const deployWarnings: string[] = []
  // Targets whose required dependents a parent change cleared: their draft holds the
  // synced state, but we intentionally skip the redeploy so the prior deployed version
  // keeps running instead of going live with an empty required field. The user re-picks
  // the field (surfaced via `needsConfiguration`), then a redeploy/next sync deploys it.
  const needsConfigTargetIds = new Set(txResult.needsConfiguration.map((n) => n.workflowId))
  // Deploy in a deterministic (sorted) order so this UNLOCKED loop acquires workflow
  // row locks in the same order as a concurrent rollback's atomic tx (and a sibling
  // promote's deploy loop), avoiding deadlocks - see rollback.ts lock ordering.
  const deployTargetIds = [...txResult.deployTargetIds].sort((a, b) => a.localeCompare(b))
  for (const targetWorkflowId of deployTargetIds) {
    // The transaction already force-replaced this target's draft state, so connected
    // canvas clients must adopt it (mothership-edit semantics) whether or not the
    // subsequent deploy succeeds - otherwise they keep, and may clobber, stale state.
    void notifyForkWorkflowChanged(targetWorkflowId)
    if (needsConfigTargetIds.has(targetWorkflowId)) continue
    try {
      const prepared = txResult.deployments.get(targetWorkflowId)
      if (!prepared) throw new Error('A synced workflow is missing its deployment admission')
      const result = prepared.success
        ? await finishPreparedWorkflowDeployment(prepared, requestId)
        : prepared
      if (result.success) {
        redeployed += 1
        // A deploy can succeed but defer/queue some side-effects (trigger/schedule/MCP
        // sync). Surface those instead of swallowing them into a clean success.
        if (result.warnings?.length) {
          const name = txResult.writtenNames[targetWorkflowId] ?? targetWorkflowId
          for (const warning of result.warnings) deployWarnings.push(`${name} — ${warning}`)
        }
      } else {
        deployFailures.push(targetWorkflowId)
        logger.warn('Deploy after promote failed', {
          requestId,
          workflowId: targetWorkflowId,
          error: result.error,
        })
      }
    } catch (error) {
      deployFailures.push(targetWorkflowId)
      logger.error('Deploy after promote threw', {
        requestId,
        workflowId: targetWorkflowId,
        error: getErrorMessage(error),
      })
    }
  }

  const result: PromoteForkResult = {
    promoteRunId: txResult.promoteRunId,
    updated: txResult.updated,
    created: txResult.created,
    archived: txResult.archived,
    redeployed,
    deployFailed: deployFailures.length,
    deployWarnings,
    unmappedRequired: [],
    blockers: [],
    blocked: null,
    updatedNames: txResult.updatedNames,
    createdNames: txResult.createdNames,
    archivedNames: txResult.archivedNames,
    needsConfiguration: txResult.needsConfiguration.map(({ workflowName, blocks }) => ({
      workflowName,
      blocks,
    })),
    clearedOptional: txResult.clearedOptional,
    droppedReferences: txResult.droppedReferences,
    triggerUrlChanges: txResult.triggerUrlChanges,
  }

  // Fill the heavy content (table rows, KB documents + embeddings) of resources copied into the
  // target this sync and rewrite copied skill bodies, off the request path. Scheduled AFTER the
  // deploy loop so every deployed version this sync cut already EXISTS: a failed content fill's
  // cleanup sweep unions `deployedTargetWorkflowIds`, so it must not race ahead of those versions.
  // Mirrors fork: a durable status row + Trigger.dev task surfaces a crash as a failed Activity
  // entry rather than a silently-empty placeholder (runDetached is the non-Trigger fallback); the
  // runner also clears references + drops the placeholder for any resource whose fill fails.
  const copyContentPlan = txResult.copyContentPlan
  const copyBlobTasks = txResult.copyContentBlobTasks
  const contentFill =
    copyContentPlan != null && hasForkContentToCopy(copyContentPlan, copyBlobTasks)
      ? { contentPlan: copyContentPlan, blobTasks: copyBlobTasks }
      : null

  // One Activity row per sync. The content fill is part of that row, not an entry of its own:
  // when there is one, the row stays `processing` and the runner finishes it, merging the fill's
  // copied/failed counts into the sync's report. The sync already committed, so failing to record
  // the row must not turn it into a 500 - the runner no-ops its status updates when statusId is
  // absent, and the copy still runs.
  const activity = buildSyncActivity(result, {
    direction,
    sourceWorkspaceId,
    targetWorkspaceId,
    otherWorkspaceName: params.otherWorkspaceName,
    actorName: params.actorName,
  })
  let statusId: string | undefined
  try {
    if (contentFill) {
      statusId = await startBackgroundWork(db, {
        workspaceId: activity.workspaceId,
        kind: 'fork_sync',
        // Append-only: each sync is a distinct entry in the Activity history.
        supersede: false,
        message: activity.message,
        metadata: {
          ...activity.metadata,
          tables: contentFill.contentPlan.tables.length,
          knowledgeBases: contentFill.contentPlan.knowledgeBases.length,
          files: contentFill.blobTasks.length,
          skills: contentFill.contentPlan.skills.length,
          documents: contentFill.contentPlan.documents.length,
        },
      })
    } else {
      await recordBackgroundWork(db, {
        workspaceId: activity.workspaceId,
        kind: 'fork_sync',
        status: activity.status,
        message: activity.message,
        metadata: activity.metadata,
      })
    }
  } catch (error) {
    logger.error('Failed to record sync activity', {
      requestId,
      targetWorkspaceId,
      error: getErrorMessage(error),
    })
  }

  if (contentFill) {
    const payload: ForkContentCopyPayload = {
      contentPlan: contentFill.contentPlan,
      blobTasks: contentFill.blobTasks,
      contentRefMaps: txResult.copyContentRefMaps ?? undefined,
      statusId,
      completionStatus: activity.status,
      // The targets this sync wrote and deployed above, so a failed content fill can sweep the
      // dropped placeholder from their DEPLOYED version states too, not just drafts.
      deployedTargetWorkflowIds: txResult.deployTargetIds,
      requestId,
    }
    await scheduleForkContentCopy(payload, { detachedLabel: 'fork-sync-content-copy', requestId })
  }

  if (deployFailures.length > 0) {
    logger.warn('Promote wrote state but some targets failed to deploy', {
      requestId,
      sourceWorkspaceId,
      targetWorkspaceId,
      deployFailed: deployFailures.length,
      deployFailures,
    })
  }

  if (deployWarnings.length > 0) {
    logger.warn('Promote deploys emitted warnings', { requestId, deployWarnings })
  }
  if (txResult.skippedItems.length > 0) {
    logger.warn('Promote skipped undeployed source workflows', {
      requestId,
      skipped: txResult.skippedItems.map((item) => item.name),
    })
  }
  if (txResult.needsConfiguration.length > 0) {
    logger.warn('Promote left required dependent fields needing configuration', {
      requestId,
      sourceWorkspaceId,
      targetWorkspaceId,
      needsConfiguration: txResult.needsConfiguration.map((n) => n.workflowName),
    })
  }
  logger.info(`Promoted ${sourceWorkspaceId} -> ${targetWorkspaceId}`, {
    requestId,
    updated: txResult.updated,
    created: txResult.created,
    archived: txResult.archived,
    redeployed,
    deployFailed: deployFailures.length,
    needsConfiguration: txResult.needsConfiguration.length,
  })

  return result
}
