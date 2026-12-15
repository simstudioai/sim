import type { Diagnostic } from '@sim/workflow-code'
import type { BlockState, WorkflowState } from '@sim/workflow-types/workflow'
import { refuseCopilotRetargetingLiveVersion } from '@/lib/workflows/application/confirmed-versions'
import type { ResolvedSubmission } from '@/lib/workflows/application/source-pipeline/evaluate/resolve'
import type { SourceEvaluationInput } from '@/lib/workflows/application/source-pipeline/evaluate/types'
import { gateSourceDiff } from '@/lib/workflows/code/apply/gates'
import { diffGraphs, type SourceGraph } from '@/lib/workflows/code/apply/graph-diff'
import { findLiveTriggerRemovals } from '@/lib/workflows/code/apply/live-triggers'
import { findLockedBlockRefusals } from '@/lib/workflows/code/apply/locked'
import { findInvalidSchedules } from '@/lib/workflows/code/apply/schedules'
import {
  isCopilotWrite,
  takeBackHumanConfirmations,
} from '@/lib/workflows/editing/human-confirmation'
import { validateEdges } from '@/stores/workflows/workflow/edge-validation'

/** The gates phase's result: the graph diff and every gate's findings. */
export interface GatedGraph {
  /**
   * The stored graph as every save keeps it: without the edges `validateEdges` drops, which the
   * source never holds (`W_CANON_DANGLING_EDGE`, `W_CANON_EDGE_DROPPED`), so their absence from
   * the materialized graph is no change for a gate to judge.
   */
  storedGraph: SourceGraph
  /** The stored edges every save drops, which `storedGraph` leaves out. */
  droppedStoredEdges: WorkflowState['edges']
  graphDiff: ReturnType<typeof diffGraphs>
  /** The materialized blocks, with every hosted key a gate drops cleared. */
  blocks: Record<string, BlockState>
  edges: WorkflowState['edges']
  /** Locked blocks, invalid schedules, engine gates and live triggers removed, in that order. */
  gateFindings: Diagnostic[]
}

/**
 * Diffs the materialized graph against the stored one and runs every gate on the diff: locked
 * blocks, schedules, the engine gates (block types, permission groups, hosted keys) and live
 * triggers a removal or retype would drop. A hosted key a gate drops is cleared from its block.
 */
export async function gateSourceGraph(
  input: SourceEvaluationInput,
  resolved: ResolvedSubmission,
  variablesChanged: boolean
): Promise<GatedGraph> {
  const { principal, scope, catalog } = input
  const { state } = input.stored
  const { materialized, keyOf, permissionConfig } = resolved
  const isCopilot = isCopilotWrite(principal)

  const validated = validateEdges(state.edges, state.blocks)
  const storedGraph: SourceGraph = { blocks: state.blocks, edges: validated.valid }
  const droppedStoredEdges = validated.dropped.map(({ edge }) => edge)
  let blocks = materialized.state.blocks
  const edges = materialized.state.edges
  const graphDiff = diffGraphs(storedGraph, { blocks, edges })

  const typeChanged = graphDiff.modified.filter((change) => change.typeChanged).map((c) => c.id)
  const [gateDiagnostics, liveTriggerRefusals] = await Promise.all([
    gateSourceDiff({
      base: storedGraph,
      target: { blocks, edges },
      diff: graphDiff,
      catalog,
      keyOf,
      permissionConfig,
      subjectUserId: scope.subjectUserId,
      workspaceId: scope.workspaceId,
      isCopilot,
    }),
    findLiveTriggerRemovals(
      scope.workflowId,
      [...graphDiff.removed, ...typeChanged].map((id) => state.blocks[id]),
      keyOf
    ),
  ])
  const gateFindings: Diagnostic[] = [
    ...findLockedBlockRefusals(storedGraph, { blocks, edges }, graphDiff, keyOf),
    ...findInvalidSchedules({ blocks, edges }, graphDiff, keyOf),
    ...gateDiagnostics,
    ...liveTriggerRefusals,
  ]

  for (const diagnostic of gateDiagnostics) {
    if (diagnostic.code !== 'W_APPLY_HOSTED_KEY_DROPPED' || !diagnostic.blockId) continue
    const { blockId, param } = diagnostic
    const block = blocks[blockId]
    if (!param || !block?.subBlocks?.[param]) continue
    blocks = {
      ...blocks,
      [blockId]: {
        ...block,
        subBlocks: { ...block.subBlocks, [param]: { ...block.subBlocks[param], value: null } },
      },
    }
  }

  // Source apply refuses whole, so a confirmation Copilot gave is an error; a reused one is cleared.
  if (isCopilot) {
    if (variablesChanged) await refuseCopilotRetargetingLiveVersion(scope.workflowId)
    const confirmations = takeBackHumanConfirmations(
      { ...storedGraph, variables: state.variables ?? {} },
      {
        blocks,
        edges,
        variables: variablesChanged ? (materialized.state.variables ?? {}) : undefined,
      }
    )
    blocks = confirmations.blocks
    const located = ({ blockId, field, message }: (typeof confirmations.given)[number]) => ({
      message,
      blockId,
      blockKey: keyOf(blockId),
      param: field,
    })
    gateFindings.push(
      ...confirmations.given.map((finding) => ({
        code: 'E_APPLY_INVALID_SUBBLOCK_FIELD' as const,
        severity: 'error' as const,
        ...located(finding),
      })),
      ...confirmations.cleared.map((finding) => ({
        code: 'W_APPLY_VALUE_NORMALIZED' as const,
        severity: 'warning' as const,
        ...located(finding),
      }))
    )
  }

  return { storedGraph, droppedStoredEdges, graphDiff, blocks, edges, gateFindings }
}
