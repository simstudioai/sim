import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { folder as folderTable, workflow } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { adminFolderOperations } from '@/lib/admin/folders/operations'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import {
  exportArchiveFilename,
  type FolderExportPayload,
  loadWorkflowExports,
  toZipWorkflowEntries,
  type WorkflowExportState,
} from '@/lib/admin/workflows/export'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isWorkspaceFolder } from '@/lib/folders/scope'
import { collectWorkflowsInFolder } from '@/lib/folders/tree'
import { exportFolderToZip } from '@/lib/workflows/operations/import-export'

interface FolderWorkflowExport {
  workflow: { id: string; name: string; description: string | null; folderId: string | null }
  state: WorkflowExportState
}

/**
 * Every subfolder under `rootFolderId`, with the root's direct children re-parented to `null` so
 * the export is a standalone tree.
 */
function collectSubfolders(
  rootFolderId: string,
  allFolders: Array<{ id: string; name: string; parentId: string | null }>
): FolderExportPayload[] {
  const subfolders: FolderExportPayload[] = []
  function collect(parentId: string) {
    for (const folder of allFolders) {
      if (folder.parentId !== parentId) continue
      subfolders.push({
        id: folder.id,
        name: folder.name,
        parentId: folder.parentId === rootFolderId ? null : folder.parentId,
      })
      collect(folder.id)
    }
  }
  collect(rootFolderId)
  return subfolders
}

/** The workspace workflow folder to export, or a `not_found` failure. */
async function requireExportableFolder(folderId: string) {
  const [folderData] = await db
    .select({
      id: folderTable.id,
      name: folderTable.name,
      workspaceId: folderTable.workspaceId,
      projectId: folderTable.projectId,
    })
    .from(folderTable)
    .where(and(eq(folderTable.id, folderId), eq(folderTable.resourceType, 'workflow')))
    .limit(1)
  if (!folderData || !isWorkspaceFolder(folderData)) {
    throw new OrchestrationError('not_found', 'Folder not found')
  }
  return folderData
}

/**
 * The two formats are not equivalent: `json` carries the raw stored state for backup and restore,
 * while `zip` runs every workflow through `sanitizeForExport`, which withholds credentials and
 * other sub-block values, so a ZIP does not restore faithfully.
 */
export const exportAdminFolder = defineAdminUseCase(
  adminFolderOperations.export,
  async ({ input, audit }: AdminUseCaseArgs<{ folderId: string; format: 'zip' | 'json' }>) => {
    const { folderId, format } = input
    const folderData = await requireExportableFolder(folderId)

    const allWorkflows = await db
      .select({
        id: workflow.id,
        folderId: workflow.folderId,
        name: workflow.name,
        description: workflow.description,
        variables: workflow.variables,
      })
      .from(workflow)
      .where(eq(workflow.workspaceId, folderData.workspaceId))
    const allFolders = await db
      .select({ id: folderTable.id, name: folderTable.name, parentId: folderTable.parentId })
      .from(folderTable)
      .where(
        and(
          eq(folderTable.workspaceId, folderData.workspaceId),
          eq(folderTable.resourceType, 'workflow')
        )
      )

    const workflowsInFolder = collectWorkflowsInFolder(folderId, allWorkflows, allFolders)
    const subfolders = collectSubfolders(folderId, allFolders)

    const workflowsById = new Map(allWorkflows.map((row) => [row.id, row]))
    const rowsInFolder = workflowsInFolder.flatMap((collected) => {
      const row = workflowsById.get(collected.id)
      return row ? [row] : []
    })
    const workflowExports: FolderWorkflowExport[] = (await loadWorkflowExports(rowsInFolder)).map(
      ({ row, state }) => ({
        workflow: {
          id: row.id,
          name: row.name,
          description: row.description,
          folderId: row.folderId === folderId ? null : row.folderId,
        },
        state,
      })
    )

    const workflowIds = workflowExports.map((exported) => exported.workflow.id)
    const auditExport = (exportedIds: string[]) =>
      audit({
        workspaceId: folderData.workspaceId,
        action: AuditAction.WORKFLOW_EXPORTED,
        resourceType: AuditResourceType.FOLDER,
        resourceId: folderId,
        resourceName: folderData.name,
        description: `Admin API exported folder "${folderData.name}"`,
        metadata: { format, exportedCount: exportedIds.length, workflowIds: exportedIds },
      })

    if (format === 'json') {
      auditExport(workflowIds)
      return {
        format,
        payload: {
          version: '1.0' as const,
          exportedAt: new Date().toISOString(),
          folder: { id: folderData.id, name: folderData.name },
          workflows: workflowExports,
          folders: subfolders,
        },
      }
    }

    const omittedIds = new Set<string>()
    const zipBlob = await exportFolderToZip(
      folderData.name,
      toZipWorkflowEntries(workflowExports),
      subfolders,
      (_failure, workflowId) => omittedIds.add(workflowId)
    )
    const archive = await zipBlob.arrayBuffer()
    auditExport(workflowIds.filter((id) => !omittedIds.has(id)))
    return {
      format,
      archive,
      filename: exportArchiveFilename(folderData.name),
    }
  },
  {
    async authorize({ input }) {
      await requireExportableFolder(input.folderId)
    },
  }
)
