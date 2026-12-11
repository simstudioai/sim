import { ADMIN_API_ACTOR_ID, AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { folder as folderTable, workflow } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase, requireAdmin } from '@/lib/admin/operation'
import {
  exportArchiveFilename,
  type FolderExportPayload,
  loadWorkflowExports,
  toZipWorkflowEntries,
  type WorkflowExportState,
} from '@/lib/admin/workflows/export'
import { adminWorkspaceOperations } from '@/lib/admin/workspaces/operations'
import { requireAdminWorkspace } from '@/lib/admin/workspaces/records'
import type { OperationUseCase } from '@/lib/core/application'
import { exportWorkspaceToZip } from '@/lib/workflows/operations/import-export'

interface AdminWorkspaceExportInput {
  workspaceId: string
  format: 'zip' | 'json'
}

interface WorkspaceWorkflowExport {
  workflow: {
    id: string
    name: string
    description: string | null
    workspaceId: string | null
    folderId: string | null
  }
  state: WorkflowExportState
}

type AdminWorkspaceExport =
  | {
      format: 'json'
      payload: {
        version: '1.0'
        exportedAt: string
        workspace: { id: string; name: string }
        workflows: WorkspaceWorkflowExport[]
        folders: FolderExportPayload[]
      }
    }
  | { format: 'zip'; archive: ArrayBuffer; filename: string }

const exportWorkspace = defineAdminUseCase(
  adminWorkspaceOperations.export,
  async ({
    input,
    request,
  }: AdminUseCaseArgs<AdminWorkspaceExportInput>): Promise<AdminWorkspaceExport> => {
    const { workspaceId, format } = input
    const workspaceData = await requireAdminWorkspace(workspaceId, { includeArchived: true })

    const workflows = await db.select().from(workflow).where(eq(workflow.workspaceId, workspaceId))
    const folders = await db
      .select()
      .from(folderTable)
      .where(
        and(eq(folderTable.workspaceId, workspaceId), eq(folderTable.resourceType, 'workflow'))
      )

    const workflowExports: WorkspaceWorkflowExport[] = (await loadWorkflowExports(workflows)).map(
      ({ row, state }) => ({
        workflow: {
          id: row.id,
          name: row.name,
          description: row.description,
          workspaceId: row.workspaceId,
          folderId: row.folderId,
        },
        state,
      })
    )

    const folderExports: FolderExportPayload[] = folders.map((folder) => ({
      id: folder.id,
      name: folder.name,
      parentId: folder.parentId,
    }))

    const result: AdminWorkspaceExport =
      format === 'json'
        ? {
            format,
            payload: {
              version: '1.0',
              exportedAt: new Date().toISOString(),
              workspace: { id: workspaceData.id, name: workspaceData.name },
              workflows: workflowExports,
              folders: folderExports,
            },
          }
        : {
            format,
            archive: await (
              await exportWorkspaceToZip(
                workspaceData.name,
                toZipWorkflowEntries(workflowExports),
                folderExports
              )
            ).arrayBuffer(),
            filename: exportArchiveFilename(workspaceData.name),
          }

    recordAudit({
      workspaceId,
      actorId: ADMIN_API_ACTOR_ID,
      action: AuditAction.WORKSPACE_EXPORTED,
      resourceType: AuditResourceType.WORKSPACE,
      resourceId: workspaceId,
      resourceName: workspaceData.name,
      description: `Admin API exported workspace "${workspaceData.name}"`,
      metadata: {
        format,
        workflowCount: workflowExports.length,
        folderCount: folderExports.length,
      },
      request,
    })
    return result
  }
)

/**
 * Exporting records an audit entry, so a `HEAD` runs only {@link exportAdminWorkspace}'s
 * `authorize`: the Admin access check and the workspace lookup, without exporting or auditing.
 */
export const exportAdminWorkspace: OperationUseCase<
  typeof adminWorkspaceOperations.export,
  AdminWorkspaceExportInput,
  AdminWorkspaceExport
> = {
  ...exportWorkspace,
  async authorize({ principal, input }) {
    requireAdmin(principal, adminWorkspaceOperations.export.access)
    await requireAdminWorkspace(input.workspaceId, { includeArchived: true })
  },
}
