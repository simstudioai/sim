import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'

/** A workflow a platform admin copied out of one workspace into another. */
interface SuperuserWorkflowCopy {
  actorId: string
  source: { id: string; name: string; workspaceId: string | null }
  target: { workspaceId: string; workflowId: string; name: string }
}

/** Records the copy in both workspaces, so the source's organization sees what left it. */
export function recordSuperuserWorkflowCopy({
  actorId,
  source,
  target,
}: SuperuserWorkflowCopy): void {
  recordAudit({
    workspaceId: source.workspaceId,
    actorId,
    action: AuditAction.WORKFLOW_EXPORTED,
    resourceType: AuditResourceType.WORKFLOW,
    resourceId: source.id,
    resourceName: source.name,
    description: `A platform admin copied workflow "${source.name}" with any chats it has`,
    metadata: { source: 'superuser_import' },
  })
  recordAudit({
    workspaceId: target.workspaceId,
    actorId,
    action: AuditAction.WORKFLOW_CREATED,
    resourceType: AuditResourceType.WORKFLOW,
    resourceId: target.workflowId,
    resourceName: target.name,
    description: `Imported workflow "${target.name}"`,
    metadata: { source: 'superuser_import', sourceWorkflowId: source.id },
  })
}
