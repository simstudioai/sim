import {
  getWorkflowEdgeDropKind,
  getWorkflowEdgeScopeDropReason,
  type WorkflowEdgeDropKind,
} from '@sim/workflow-types/workflow'
import type { Edge } from '@xyflow/react'
import { TriggerUtils } from '@/lib/workflows/triggers/triggers'
import type { BlockState } from '@/stores/workflows/workflow/types'

/** Why an edge was dropped; `scope` is an edge crossing a loop's or parallel's boundary. */
export type DroppedEdgeKind = WorkflowEdgeDropKind

interface DroppedEdge {
  edge: Edge
  kind: DroppedEdgeKind
  reason: string
}

export interface EdgeValidationResult {
  valid: Edge[]
  dropped: DroppedEdge[]
}

const DROP_REASONS: Record<Exclude<DroppedEdgeKind, 'scope'>, string> = {
  missing_block: 'edge references a missing block',
  annotation_only: 'edge references an annotation-only block',
  trigger_target: 'trigger blocks cannot be edge targets',
}

export function validateEdges(
  edges: Edge[],
  blocks: Record<string, BlockState>
): EdgeValidationResult {
  const valid: Edge[] = []
  const dropped: DroppedEdge[] = []

  for (const edge of edges) {
    const kind = getWorkflowEdgeDropKind(edge, blocks, TriggerUtils.isTriggerBlock)
    if (kind === null) {
      valid.push(edge)
      continue
    }
    const reason =
      kind === 'scope'
        ? (getWorkflowEdgeScopeDropReason(edge, blocks) ?? 'edge crosses a subflow scope')
        : DROP_REASONS[kind]
    dropped.push({ edge, kind, reason })
  }

  return { valid, dropped }
}
