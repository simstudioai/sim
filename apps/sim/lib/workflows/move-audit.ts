import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'

/** Records workflows dragged into another folder. A reorder that keeps its folder is not a move. */
export function recordWorkflowMoves(params: {
  workspaceId: string
  actorId: string
  workflows: ReadonlyMap<string, { name: string; folderId: string | null }>
  /** The folder each workflow was asked to be in; one that names none stays where it is. */
  updates: readonly { id: string; folderId?: string | null }[]
}): void {
  const { workspaceId, actorId, workflows, updates } = params
  const requested = new Map<string, string | null>()
  for (const { id, folderId } of updates) {
    if (folderId !== undefined) requested.set(id, folderId)
  }
  for (const [workflowId, folderId] of requested) {
    const moved = workflows.get(workflowId)
    if (!moved || moved.folderId === folderId) continue
    recordAudit({
      workspaceId,
      actorId,
      action: AuditAction.WORKFLOW_UPDATED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: workflowId,
      resourceName: moved.name,
      description: `Moved workflow "${moved.name}"`,
      metadata: { previousFolderId: moved.folderId, folderId },
    })
  }
}
