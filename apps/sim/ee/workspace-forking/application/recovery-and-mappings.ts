import { AuditAction, AuditResourceType } from '@sim/audit'
import { resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import { db } from '@sim/db'
import { user, workflow, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { and, eq, inArray, isNull, ne } from 'drizzle-orm'
import type { UpdateForkMappingBody } from '@/lib/api/contracts/workspace-fork'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { captureServerEvent } from '@/lib/posthog/server'
import { defineForkUseCase } from '@/lib/workspace-forking/application/authorized-fork-use-case'
import { forkOperations } from '@/lib/workspace-forking/application/operations'
import { recordBackgroundWork } from '@/ee/workspace-forking/lib/background-work/store'
import { acquireForkEdgeLock, setForkLockTimeout } from '@/ee/workspace-forking/lib/lineage/lineage'
import { unlinkForkEdge } from '@/ee/workspace-forking/lib/lineage/unlink'
import { reconcileForkDependentValues } from '@/ee/workspace-forking/lib/mapping/dependent-value-store'
import {
  applyForkMappingEntries,
  type ApplyForkMappingEntry,
  overlayForkMappingEntries,
  validateForkMappingTargets,
} from '@/ee/workspace-forking/lib/mapping/mapping-service'
import {
  type ForkMappingRow,
  getEdgeMappingRows,
} from '@/ee/workspace-forking/lib/mapping/mapping-store'
import { rollbackFork } from '@/ee/workspace-forking/lib/promote/rollback'

const logger = createLogger('WorkspaceForkRecovery')
const AUDIT_NAME_LIMIT = 20
const AUDIT_MAPPING_LIMIT = 100

interface EdgeInput {
  workspaceId: string
  otherWorkspaceId: string
}
interface MappingInput extends EdgeInput {
  direction: 'push' | 'pull'
  mappings: ApplyForkMappingEntry[]
  dependentValues?: UpdateForkMappingBody['dependentValues']
}

/** The workspaces a mapping edit reads from and applies to, which depend on its direction. */
function mappingSides({ direction, workspaceId, otherWorkspaceId }: MappingInput) {
  return direction === 'push'
    ? { sourceWorkspaceId: workspaceId, targetWorkspaceId: otherWorkspaceId }
    : { sourceWorkspaceId: otherWorkspaceId, targetWorkspaceId: workspaceId }
}

/**
 * The submitted mappings that change what is stored for their source. A source can be stored with
 * several targets, all of which a save replaces with the one submitted.
 */
function changedMappings(
  rows: readonly ForkMappingRow[],
  sourceIsParent: boolean,
  mappings: readonly ApplyForkMappingEntry[]
): ApplyForkMappingEntry[] {
  const keyOf = (resourceType: string, sourceId: string | null) =>
    JSON.stringify([resourceType, sourceId])
  const storedTargets = new Map<string, string[]>()
  for (const { resourceType, parentResourceId, childResourceId } of rows) {
    const [source, target] = sourceIsParent
      ? [parentResourceId, childResourceId]
      : [childResourceId, parentResourceId]
    if (target === null) continue
    const key = keyOf(resourceType, source)
    storedTargets.set(key, [...(storedTargets.get(key) ?? []), target])
  }
  return mappings.filter(({ resourceType, sourceId, targetId }) => {
    const stored = storedTargets.get(keyOf(resourceType, sourceId)) ?? []
    return targetId === null ? stored.length > 0 : stored.length !== 1 || stored[0] !== targetId
  })
}

export const updateWorkspaceForkMappings = defineForkUseCase<
  typeof forkOperations.mappingsUpdate,
  MappingInput,
  { updated: number; changed: ApplyForkMappingEntry[] }
>({
  operation: forkOperations.mappingsUpdate,
  bothSides: true,
  edge: true,
  async execute({ input, context }) {
    const edge = context.edge!
    const { sourceWorkspaceId, targetWorkspaceId } = mappingSides(input)
    return db.transaction(async (tx) => {
      await setForkLockTimeout(tx)
      // Rank 4 - see the rank table on `acquireForkLineageLock`. No target lock: this
      // rewrites only the edge's mapping rows.
      await acquireForkEdgeLock(tx, edge.childWorkspaceId)
      const [currentEdge] = await tx
        .select({ parentId: workspace.forkedFromWorkspaceId })
        .from(workspace)
        .where(and(eq(workspace.id, edge.childWorkspaceId), isNull(workspace.archivedAt)))
        .for('update')
        .limit(1)
      if (currentEdge?.parentId !== edge.parentWorkspaceId)
        throw new OrchestrationError('conflict', 'Fork lineage changed')
      await validateForkMappingTargets(sourceWorkspaceId, targetWorkspaceId, input.mappings, tx)
      const stored = await getEdgeMappingRows(tx, edge.childWorkspaceId)
      overlayForkMappingEntries(stored, edge, sourceWorkspaceId, input.mappings)
      const updated = await applyForkMappingEntries(
        tx,
        edge,
        context.userId,
        sourceWorkspaceId,
        input.mappings
      )
      if (input.dependentValues !== undefined) {
        const targetWorkflowIds = [
          ...new Set(input.dependentValues.map((value) => value.workflowId)),
        ]
        const targetRows = targetWorkflowIds.length
          ? await tx
              .select({ id: workflow.id })
              .from(workflow)
              .where(
                and(
                  inArray(workflow.id, targetWorkflowIds),
                  eq(workflow.workspaceId, targetWorkspaceId),
                  isNull(workflow.archivedAt)
                )
              )
          : []
        if (targetRows.length !== targetWorkflowIds.length)
          throw new OrchestrationError(
            'validation',
            'Dependent values must belong to destination workflows'
          )
        await reconcileForkDependentValues(
          tx,
          edge.childWorkspaceId,
          targetWorkflowIds,
          input.dependentValues.map((entry) => ({
            targetWorkflowId: entry.workflowId,
            targetBlockId: entry.blockId,
            subBlockKey: entry.subBlockKey,
            value: entry.value,
          }))
        )
      }
      return {
        updated,
        changed: changedMappings(
          stored,
          sourceWorkspaceId === edge.parentWorkspaceId,
          input.mappings
        ),
      }
    })
  },
  projectAudit({ input, context, result }) {
    const dependentValueCount = input.dependentValues?.length ?? 0
    const changedCount = result.changed.length
    if (changedCount === 0 && dependentValueCount === 0) return []
    const { sourceWorkspaceId, targetWorkspaceId } = mappingSides(input)
    return {
      workspaceId: targetWorkspaceId,
      action: AuditAction.WORKSPACE_FORK_MAPPINGS_UPDATED,
      resourceType: AuditResourceType.WORKSPACE,
      resourceId: targetWorkspaceId,
      resourceName: input.direction === 'push' ? context.other?.name : context.workspace.name,
      description:
        changedCount > 0
          ? `Changed what ${changedCount} resource(s) of a workspace fork map to`
          : 'Saved the dependent values of a workspace fork',
      metadata: {
        otherWorkspaceId: sourceWorkspaceId,
        direction: input.direction,
        mappingCount: changedCount,
        mappings: result.changed
          .slice(0, AUDIT_MAPPING_LIMIT)
          .map(({ resourceType, sourceId, targetId }) => ({ resourceType, sourceId, targetId })),
        dependentValueCount,
      },
    }
  },
})

export const rollbackWorkspaceFork = defineForkUseCase<
  typeof forkOperations.rollback,
  EdgeInput,
  Awaited<ReturnType<typeof rollbackFork>>
>({
  operation: forkOperations.rollback,
  execute: ({ principal, context, input }) =>
    rollbackFork({
      targetWorkspaceId: input.workspaceId,
      otherWorkspaceId: input.otherWorkspaceId,
      userId: context.userId,
      auditActor: resolvePrincipalAuditAttribution(principal),
      requestId: generateShortId(),
    }),
  projectAudit: ({ input, context, result }) => ({
    action: AuditAction.WORKSPACE_FORK_ROLLED_BACK,
    resourceType: AuditResourceType.WORKSPACE,
    resourceId: input.workspaceId,
    resourceName: context.workspace.name,
    description: `Rolled back the last promote into "${context.workspace.name}"`,
    metadata: { otherWorkspaceId: input.otherWorkspaceId, ...result },
  }),
  async afterSuccess({ principal, context, input, result }) {
    try {
      const attribution = resolvePrincipalAuditAttribution(principal)
      const [other] = await db
        .select({ name: workspace.name, actorName: user.name })
        .from(workspace)
        .leftJoin(user, eq(user.id, context.userId))
        .where(eq(workspace.id, input.otherWorkspaceId))
        .limit(1)
      const otherName = other?.name ?? 'the source workspace'
      const pendingActivations = result.pendingActivations.length
      await recordBackgroundWork(db, {
        workspaceId: input.workspaceId,
        kind: 'fork_rollback',
        status:
          result.skipped > 0 || pendingActivations > 0 ? 'completed_with_warnings' : 'completed',
        message:
          pendingActivations > 0
            ? `Undid the last sync from "${otherName}" — ${pendingActivations} deployment(s) still activating`
            : `Undid the last sync from "${otherName}"`,
        metadata: {
          actorName: attribution.actorId ? (other?.actorName ?? undefined) : attribution.actorName,
          otherWorkspaceId: input.otherWorkspaceId,
          otherWorkspaceName: otherName,
          restored: result.restored,
          removed: result.archived,
          unarchived: result.unarchived,
          skipped: result.skipped,
          pendingActivations,
        },
      })
    } catch (error) {
      logger.error('Failed to record rollback activity', { error: getErrorMessage(error) })
    }
  },
})

export const unlinkWorkspaceFork = defineForkUseCase<
  typeof forkOperations.unlink,
  EdgeInput,
  Awaited<ReturnType<typeof unlinkForkEdge>>
>({
  operation: forkOperations.unlink,
  edge: true,
  execute: ({ context }) => unlinkForkEdge(context.edge!, generateShortId()),
  projectAudit: ({ input, result }) =>
    result.unlinked
      ? {
          action: AuditAction.WORKSPACE_FORK_UNLINKED,
          resourceType: AuditResourceType.WORKSPACE,
          resourceId: input.workspaceId,
          metadata: { otherWorkspaceId: input.otherWorkspaceId },
        }
      : [],
})

export const updateWorkspaceForkExclusions = defineForkUseCase<
  typeof forkOperations.exclusions,
  { workspaceId: string; workflowIds: string[]; forkSyncExcluded: boolean },
  { updated: number; workflowNames: string[] }
>({
  operation: forkOperations.exclusions,
  async execute({ input }) {
    const rows = await db
      .update(workflow)
      .set({ forkSyncExcluded: input.forkSyncExcluded, updatedAt: new Date() })
      .where(
        and(
          inArray(workflow.id, input.workflowIds),
          eq(workflow.workspaceId, input.workspaceId),
          isNull(workflow.archivedAt),
          ne(workflow.forkSyncExcluded, input.forkSyncExcluded)
        )
      )
      .returning({ id: workflow.id, name: workflow.name })
    return {
      updated: rows.length,
      workflowNames: rows.slice(0, AUDIT_NAME_LIMIT).map((row) => row.name),
    }
  },
  projectAudit: ({ input, context, result }) =>
    result.updated
      ? {
          action: input.forkSyncExcluded
            ? AuditAction.WORKFLOW_FORK_SYNC_EXCLUDED
            : AuditAction.WORKFLOW_FORK_SYNC_INCLUDED,
          resourceType: AuditResourceType.WORKSPACE,
          resourceId: input.workspaceId,
          resourceName: context.workspace.name,
          description: `${input.forkSyncExcluded ? 'Excluded' : 'Included'} ${result.updated} workflow(s) ${input.forkSyncExcluded ? 'from' : 'in'} fork sync`,
          metadata: {
            forkSyncExcluded: input.forkSyncExcluded,
            workflowCount: result.updated,
            workflowNames: result.workflowNames,
          },
        }
      : [],
  afterSuccess({ context, input, result }) {
    if (!result.updated) return
    captureServerEvent(
      context.userId,
      'fork_excluded_workflows_updated',
      {
        workspace_id: input.workspaceId,
        workflow_count: result.updated,
        fork_sync_excluded: input.forkSyncExcluded,
      },
      { groups: { workspace: input.workspaceId } }
    )
  },
})
