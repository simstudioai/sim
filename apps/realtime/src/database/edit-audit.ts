import { AuditAction, AuditResourceType, recordAuditRollup } from '@sim/audit'

/** One person's edits to one workflow within this window become one audit entry. */
const EDIT_WINDOW_MS = 5 * 60_000

/**
 * How many of each kind of change an edit wrote, as counted by the code that wrote it. Never what
 * was changed, and empty when it only changed the layout or wrote nothing.
 */
export type WorkflowEditCounts = Partial<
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
