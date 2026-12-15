import { AuditAction, AuditResourceType } from '@sim/audit'
import {
  type Principal,
  PrincipalSubjectUserRequiredError,
  requirePrincipalSubjectUserId,
  resolvePrincipalAttribution,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import { createLogger } from '@sim/logger'
import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import type { BlockState, WorkflowState } from '@sim/workflow-types/workflow'
import { isEqual } from 'es-toolkit'
import { principalAuditSource } from '@/lib/core/application'
import { getBlockVisibility } from '@/lib/core/config/block-visibility'
import { getAllowedModelProvidersFromEnv } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { notifyWorkflowUpdated } from '@/lib/realtime/notify'
import { defineAuthorizedWorkflowUseCase } from '@/lib/workflows/application/authorized-workflow-use-case'
import { withWorkflowBlockScope } from '@/lib/workflows/application/block-scope'
import { refuseCopilotRetargetingLiveVersion } from '@/lib/workflows/application/confirmed-versions'
import {
  asGraph,
  assertStoredGraphUnchanged,
  loadStoredGraph,
  storedGraphFingerprint,
} from '@/lib/workflows/application/graph-write'
import { requireMutableWorkflow } from '@/lib/workflows/application/mutability'
import { workflowOperations } from '@/lib/workflows/application/operations'
import { resolvePrincipalWorkflowContext } from '@/lib/workflows/application/principal-scope'
import { normalizeWorkflowVariables } from '@/lib/workflows/application/workflow-variables'
import { checkNeedsRedeployment } from '@/lib/workflows/deployment-status'
import {
  holdsHumanConfirmation,
  isCopilotWrite,
  takeBackHumanConfirmations,
} from '@/lib/workflows/editing/human-confirmation'
import type { WorkflowLintReport } from '@/lib/workflows/editing/lint'
import { buildWorkflowLintReport } from '@/lib/workflows/editing/lint-report'
import { validateValueForSubBlockType } from '@/lib/workflows/editing/validation'
import { assertNoWithheldBlockType } from '@/lib/workflows/persistence/block-access-guard'
import { prepareWorkflowStateForPersistence } from '@/lib/workflows/persistence/prepare-state'
import {
  assertWorkflowGraphIdsUnclaimed,
  collectWorkflowGraphIds,
  replaceWorkflowNormalizedState,
} from '@/lib/workflows/persistence/replace-normalized-state'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'
import { validateWorkflowState } from '@/lib/workflows/sanitization/validation'
import { buildSubBlockValues } from '@/lib/workflows/subblocks/visibility'
import {
  getToolBindingAuthoringSchema,
  validateToolBindingAuthoring,
} from '@/lib/workflows/tool-input/authoring'
import { getBlock } from '@/blocks/registry'
import { isCatalogModelField } from '@/blocks/utils'
import { isHiddenUnder } from '@/blocks/visibility/context'

const logger = createLogger('ReplaceWorkflowState')

/**
 * The human a principal acts as, or `null` when it does not act as one.
 *
 * Deliberately not `resolvePrincipalAttribution`: that answers a workspace API
 * key with the workspace's billing owner, which is correct for billing and
 * wrong for anything that reads a person's own grants.
 *
 * `workflows.state.replace` now admits only principals that name a human, so
 * the `null` branch is unreachable through this operation. It is kept as a
 * fail-safe: if that policy is ever widened, the reference pass degrades and
 * says so in `lint.notes` rather than silently resolving one person's grants
 * against another's.
 */
function humanSubjectUserId(principal: Principal): string | null {
  try {
    return requirePrincipalSubjectUserId(principal)
  } catch (error) {
    if (error instanceof PrincipalSubjectUserRequiredError) return null
    throw error
  }
}

/**
 * Refuses a graph that places a block type the acting user cannot see (an unrevealed `preview`
 * block or a kill-switched one): on a block the stored graph lacks, or one it holds with another
 * type. The editing operations and source apply refuse the same placement through their
 * visibility gate; a block the stored graph already holds with that type stays writable, so a
 * workflow keeps saving after its type is hidden. The stored graph is read only when the body
 * names a hidden type at all.
 */
async function assertNoHiddenPlacement(
  blocks: Record<string, BlockState>,
  context: { workflowId: string; workspaceOrganizationId: string | null },
  subjectUserId: string | null,
  previous: Awaited<ReturnType<typeof loadWorkflowFromNormalizedTables>> | undefined
): Promise<void> {
  const visibility = await getBlockVisibility({
    ...(subjectUserId ? { userId: subjectUserId } : {}),
    ...(context.workspaceOrganizationId ? { orgId: context.workspaceOrganizationId } : {}),
  })
  const hidden = Object.values(blocks).filter((block) => {
    const config = getBlock(block.type)
    return config !== undefined && isHiddenUnder(visibility, config)
  })
  if (hidden.length === 0) return
  const stored = previous ?? (await loadWorkflowFromNormalizedTables(context.workflowId))
  const placed = hidden.find((block) => stored?.blocks[block.id]?.type !== block.type)
  if (placed) {
    throw new OrchestrationError('forbidden', `Block type "${placed.type}" is not available to you`)
  }
}

export interface ReplaceWorkflowStateInput {
  workflowId: string
  assertedWorkspaceId?: string
  blocks: Record<string, BlockState>
  edges: WorkflowState['edges']
  /** Omitted leaves the stored variables untouched. */
  variables?: Record<string, unknown>
  /**
   * Validate and lint without persisting. The response is byte-identical to a
   * committed write of the same body, so a caller can inspect the findings it
   * would get and then send the same request for real.
   */
  dryRun?: boolean
}

export interface ReplaceWorkflowStateResult {
  workflowId: string
  workflowName: string
  workspaceId: string
  blocksCount: number
  edgesCount: number
  warnings: string[]
  needsRedeployment: boolean
  /** Advisory findings about the graph. Never blocks the write. */
  lint: WorkflowLintReport
  /** True when nothing was persisted because the caller asked for a dry run. */
  dryRun: boolean
}

/**
 * Replaces a workflow's editable draft graph wholesale.
 *
 * Semantic validation runs **before** the write, not because the persistence
 * layer would accept nonsense but because it would fault on it — a well-formed
 * body describing an impossible graph would otherwise be a caller-reachable 500.
 *
 * Nothing here touches deployments, schedules, or webhooks: those are only
 * changed on the deploy/undeploy path. The one observable consequence is that
 * the live deployment now differs from the draft.
 */
export const replaceWorkflowState = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.replaceState,
  resolveContext: resolvePrincipalWorkflowContext<ReplaceWorkflowStateInput>,
  async execute({ principal, input, context }): Promise<ReplaceWorkflowStateResult> {
    await requireMutableWorkflow(context.workflowId)

    return withWorkflowBlockScope(context, async () => {
      const candidate = {
        blocks: input.blocks,
        edges: input.edges,
        loops: {},
        parallels: {},
      }
      const validation = validateWorkflowState(candidate, { sanitize: true })
      if (!validation.valid) {
        throw new OrchestrationError(
          'validation',
          `Invalid workflow state: ${validation.errors.join('; ')}`
        )
      }
      const sanitized = validation.sanitizedState ?? candidate

      /** Use registry control types, never the caller's subblock type, just as operation edits do. */
      let blocks = structuredClone(sanitized.blocks) as Record<string, BlockState>
      const isCopilot = isCopilotWrite(principal)
      const enforceToolBindings =
        isCopilot &&
        Object.values(blocks).some((block) => getToolBindingAuthoringSchema(block.type))
      const previous = enforceToolBindings
        ? await loadWorkflowFromNormalizedTables(context.workflowId)
        : undefined
      if (enforceToolBindings && !previous) {
        throw new OrchestrationError(
          'validation',
          'Cannot validate tool edits without the saved workflow state'
        )
      }
      /**
       * The saved state, read once and only for a model field with an allowlist set: a model the
       * workflow already holds stays writable after `ALLOWED_MODEL_PROVIDERS` hides it, so a
       * whole-state replace of a saved workflow is not refused for a block it leaves as it was.
       */
      let saved = previous
      const savedValueOf = async (blockId: string, blockType: string, fieldId: string) => {
        saved ??= (await loadWorkflowFromNormalizedTables(context.workflowId)) ?? undefined
        const savedBlock = saved?.blocks[blockId]
        return savedBlock?.type === blockType ? savedBlock.subBlocks[fieldId]?.value : undefined
      }
      for (const [blockId, block] of Object.entries(blocks)) {
        const config = getBlock(block.type)
        if (!config) continue
        const fields = new Map(config.subBlocks.map((field) => [field.id, field]))
        const values = buildSubBlockValues(block.subBlocks)
        for (const field of config.subBlocks) {
          if (evaluateSubBlockCondition(field.condition, values)) fields.set(field.id, field)
        }
        for (const [fieldId, stored] of Object.entries(block.subBlocks ?? {})) {
          const field = fields.get(fieldId)
          if (!field) continue
          if (enforceToolBindings && field.type === 'tool-input') {
            const savedBlock = previous?.blocks[blockId]
            const error = validateToolBindingAuthoring(
              block.type,
              stored.value,
              savedBlock?.type === block.type ? savedBlock.subBlocks[fieldId]?.value : undefined
            )
            if (error)
              throw new OrchestrationError('validation', `Block ${block.name || blockId}: ${error}`)
          }
          const result = validateValueForSubBlockType(
            field,
            stored.value,
            field.id,
            block.type,
            blockId,
            getAllowedModelProvidersFromEnv() !== null &&
              (isCatalogModelField(field) || field.type === 'model-fallback-list')
              ? await savedValueOf(blockId, block.type, fieldId)
              : undefined
          )
          if (!result.valid) {
            throw new OrchestrationError(
              'validation',
              `Block ${block.name || blockId}: ${result.error?.error ?? `Invalid field ${field.id}`}`
            )
          }
          stored.value = result.value
          stored.type = field.type
        }
      }

      // Judged against no graph first, so a write that confirms nothing never loads the saved one.
      const confirmationWarnings: string[] = []
      let confirmedFingerprint: string | undefined
      const edges = sanitized.edges as WorkflowState['edges']
      /**
       * Re-keyed by variable id and coerced onto each declared type by the
       * same helper `PATCH /workflows/{id}/variables` uses, so a full
       * replacement cannot write a shape the incremental path never
       * produces. Omitted stays omitted — that leaves the column untouched.
       */
      const variables =
        input.variables === undefined
          ? undefined
          : normalizeWorkflowVariables(input.variables, { coerceValues: true })
      if (
        isCopilot &&
        variables !== undefined &&
        !isEqual(
          normalizeWorkflowVariables(context.workflow.variables ?? {}, { coerceValues: true }),
          variables
        )
      ) {
        await refuseCopilotRetargetingLiveVersion(context.workflowId)
      }
      if (isCopilot && holdsHumanConfirmation(blocks)) {
        const storedGraph = await loadStoredGraph(context.workflowId)
        confirmedFingerprint = storedGraphFingerprint(storedGraph)
        const confirmations = takeBackHumanConfirmations(
          {
            ...asGraph(storedGraph),
            variables: normalizeWorkflowVariables(context.workflow.variables ?? {}, {
              coerceValues: true,
            }),
          },
          { blocks, edges, variables }
        )
        const [given] = confirmations.given
        if (given) {
          const name = blocks[given.blockId].name || given.blockId
          throw new OrchestrationError('validation', `Block ${name}: ${given.message}`)
        }
        blocks = confirmations.blocks
        confirmationWarnings.push(...confirmations.cleared.map(({ message }) => message))
      }

      const subjectUserId = humanSubjectUserId(principal)
      await assertNoHiddenPlacement(blocks, context, subjectUserId, previous)

      const graph = { blocks, edges }

      /**
       * Linted before the write so a dry run and a committed write report the
       * same findings for the same body. Unlike its sibling `applyOperations`,
       * this operation admits workspace API keys, which have no human subject —
       * the reference pass is skipped for them rather than resolved against the
       * billing owner. See {@link buildWorkflowLintReport}.
       */
      const lint = await buildWorkflowLintReport(graph, {
        workflowId: context.workflowId,
        workspaceId: context.workspaceId,
        subjectUserId,
      })

      if (input.dryRun) {
        /**
         * The same preparation the committed write runs, so a dry run reports the
         * notes that write would produce and checks the ids it would actually
         * insert — the prepared graph, not the caller's body. Preparing here and
         * again inside the write is the cost of the two paths never disagreeing.
         */
        const prepared = prepareWorkflowStateForPersistence(graph)
        await assertWorkflowGraphIdsUnclaimed(
          db,
          context.workflowId,
          collectWorkflowGraphIds(prepared.state)
        )

        logger.info('Validated workflow state without persisting', {
          workflowId: context.workflowId,
          workspaceId: context.workspaceId,
          principalKind: principal.kind,
        })
        return {
          workflowId: context.workflowId,
          workflowName: context.workflow.name,
          workspaceId: context.workspaceId,
          blocksCount: Object.keys(graph.blocks).length,
          edgesCount: graph.edges.length,
          warnings: [...validation.warnings, ...prepared.warnings, ...confirmationWarnings],
          needsRedeployment: await checkNeedsRedeployment(context.workflowId),
          lint,
          dryRun: true,
        }
      }

      const attribution = resolvePrincipalAttribution(principal, {
        workspaceBillingOwnerUserId: context.billedAccountUserId,
      })
      const nextState = { blocks: graph.blocks, edges: graph.edges, variables }
      if (confirmedFingerprint !== undefined) {
        // A locked write cannot look up the permission group, so it is resolved before the lock.
        await assertNoWithheldBlockType(
          { workspaceId: context.workspaceId, subjectUserId },
          Object.values(graph.blocks)
        )
      }
      const persisted = await replaceWorkflowNormalizedState({
        workflowId: context.workflowId,
        workspaceId: context.workspaceId,
        attributedUserId: attribution.attributedUserId,
        /**
         * The same human the lint pass resolved above, and never
         * `attribution.attributedUserId`: that answers a workspace API key with
         * the billing owner, so reusing it would judge a caller-supplied graph
         * against a bystander's grants. This operation admits only principals
         * that name a human, so the `null` branch is a fail-safe rather than a
         * reachable state.
         */
        subjectUserId,
        // A confirmation was judged against the stored graph, so a person's later change to it wins.
        state:
          confirmedFingerprint === undefined
            ? nextState
            : async (tx) => {
                await assertStoredGraphUnchanged(context.workflowId, confirmedFingerprint, tx)
                return nextState
              },
      })

      logger.info('Replaced workflow state', {
        workflowId: context.workflowId,
        workspaceId: context.workspaceId,
        principalKind: principal.kind,
      })

      return {
        workflowId: context.workflowId,
        workflowName: context.workflow.name,
        workspaceId: context.workspaceId,
        blocksCount: Object.keys(persisted.state.blocks).length,
        edgesCount: persisted.state.edges.length,
        warnings: [...validation.warnings, ...persisted.warnings, ...confirmationWarnings],
        needsRedeployment: await checkNeedsRedeployment(context.workflowId),
        lint,
        dryRun: false,
      }
    })
  },
  /** A dry run changes nothing, so it projects no audit entry. */
  projectAudit: ({ principal, context, result }) =>
    result.dryRun
      ? []
      : ({
          action: AuditAction.WORKFLOW_UPDATED,
          resourceType: AuditResourceType.WORKFLOW,
          resourceId: context.workflowId,
          resourceName: result.workflowName,
          description: `Replaced the draft graph of workflow "${result.workflowName}"`,
          metadata: {
            op: 'replace_state',
            blocksCount: result.blocksCount,
            edgesCount: result.edgesCount,
            warnings: result.warnings,
            source: principalAuditSource(principal),
          },
        } as const),
  afterSuccess: ({ context, result }) => {
    if (result.dryRun) return
    return notifyWorkflowUpdated(context.workflowId)
  },
})
