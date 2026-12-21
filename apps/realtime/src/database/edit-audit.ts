import { AuditAction, AuditResourceType, recordAuditRollup } from '@sim/audit'
import {
  BLOCK_OPERATIONS,
  BLOCKS_OPERATIONS,
  EDGE_OPERATIONS,
  EDGES_OPERATIONS,
  OPERATION_TARGETS,
  VARIABLE_OPERATIONS,
} from '@sim/realtime-protocol/constants'

/** One person's edits to one workflow within this window become one audit entry. */
const EDIT_WINDOW_MS = 5 * 60_000

/** How many of each kind of change an edit made. Never what was changed. */
type WorkflowEditCounts = Partial<
  Record<
    | 'blocksAdded'
    | 'blocksRemoved'
    | 'blocksUpdated'
    | 'connectionsAdded'
    | 'connectionsRemoved'
    | 'fieldsUpdated'
    | 'variablesAdded'
    | 'variablesRemoved'
    | 'graphReplacements',
    number
  >
>

/** Operations that only change how the canvas looks, which no reader of an audit log needs. */
const LAYOUT_OPERATIONS = new Set<string>([
  BLOCK_OPERATIONS.UPDATE_POSITION,
  BLOCK_OPERATIONS.TOGGLE_HANDLES,
  BLOCKS_OPERATIONS.BATCH_UPDATE_POSITIONS,
  BLOCKS_OPERATIONS.BATCH_TOGGLE_HANDLES,
])

function countOf(list: unknown): number {
  return Array.isArray(list) ? list.length : 0
}

/** The changes a persisted canvas operation made, or `null` when it only changed the layout. */
export function countWorkflowEdits(
  target: string,
  operation: string,
  payload: Record<string, unknown>
): WorkflowEditCounts | null {
  if (LAYOUT_OPERATIONS.has(operation)) return null

  switch (target) {
    case OPERATION_TARGETS.BLOCKS:
      if (operation === BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS) {
        return {
          blocksAdded: countOf(payload.blocks),
          connectionsAdded: countOf(payload.edges),
        }
      }
      if (operation === BLOCKS_OPERATIONS.BATCH_REMOVE_BLOCKS) {
        return { blocksRemoved: countOf(payload.ids) }
      }
      return { blocksUpdated: countOf(payload.blockIds ?? payload.updates) }
    case OPERATION_TARGETS.EDGE:
      return operation === EDGE_OPERATIONS.ADD ? { connectionsAdded: 1 } : { connectionsRemoved: 1 }
    case OPERATION_TARGETS.EDGES:
      return operation === EDGES_OPERATIONS.BATCH_ADD_EDGES
        ? { connectionsAdded: countOf(payload.edges) }
        : { connectionsRemoved: countOf(payload.ids) }
    case OPERATION_TARGETS.SUBBLOCK:
      return { fieldsUpdated: countOf(payload.updates) || 1 }
    case OPERATION_TARGETS.VARIABLE:
      return operation === VARIABLE_OPERATIONS.ADD ? { variablesAdded: 1 } : { variablesRemoved: 1 }
    case OPERATION_TARGETS.WORKFLOW:
      return { graphReplacements: 1 }
    default:
      return { blocksUpdated: 1 }
  }
}

/**
 * Records a person's canvas edit, merged with their other edits to the workflow. It only touches
 * memory until the window closes, so it adds nothing to the save it follows.
 */
export function recordWorkflowEdit(edit: {
  workflowId: string
  workflowName: string
  workspaceId: string | null
  actorId: string
  counts: WorkflowEditCounts
}): void {
  const { workflowId, workflowName, workspaceId, actorId } = edit
  const counters = Object.fromEntries(Object.entries(edit.counts).filter(([, count]) => count > 0))
  if (Object.keys(counters).length === 0) return

  const shared = { source: 'canvas' }
  recordAuditRollup({
    key: 'canvas-edit',
    params: {
      workspaceId,
      actorId,
      action: AuditAction.WORKFLOW_UPDATED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: workflowId,
      resourceName: workflowName,
      description: `Edited workflow "${workflowName}"`,
      metadata: { ...shared, ...counters },
    },
    rollupMetadata: shared,
    counters,
    identifiers: {},
    windowMs: EDIT_WINDOW_MS,
    describe: ({ entries }) => `Edited workflow "${workflowName}" (${entries} edits)`,
  })
}

/** Records an edit to a workflow variable, merged with the person's repeats while they type. */
export function recordVariableEdit(edit: {
  workflowId: string
  workflowName: string
  workspaceId: string | null
  actorId: string
  actorName?: string
  variableId: string
  field: string
}): void {
  const metadata = { variableId: edit.variableId, field: edit.field }
  recordAuditRollup({
    key: JSON.stringify(metadata),
    params: {
      workspaceId: edit.workspaceId,
      actorId: edit.actorId,
      actorName: edit.actorName,
      action: AuditAction.WORKFLOW_VARIABLES_UPDATED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: edit.workflowId,
      resourceName: edit.workflowName,
      description: 'Updated workflow variables',
      metadata,
    },
    rollupMetadata: metadata,
    counters: {},
    identifiers: {},
    windowMs: EDIT_WINDOW_MS,
    describe: ({ entries }) => `Updated a workflow variable (${entries} edits)`,
  })
}
