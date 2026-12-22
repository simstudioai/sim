import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { folder as folderTable, workflow, workspace } from '@sim/db/schema'
import { and, count, eq, type InferSelectModel, isNull } from 'drizzle-orm'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { adminWorkflowColumns, toAdminWorkflow } from '@/lib/admin/workflows/records'
import { adminWorkspaceOperations } from '@/lib/admin/workspaces/operations'
import { requireAdminWorkspace } from '@/lib/admin/workspaces/records'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { archiveWorkflowsForWorkspace } from '@/lib/workflows/lifecycle'

interface AdminWorkspacePage extends AdminPageInput {
  workspaceId: string
}

function toAdminWorkspace(row: InferSelectModel<typeof workspace>) {
  return {
    id: row.id,
    name: row.name,
    ownerId: row.ownerId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * The generic `folder` table has no `color` column, so `color` is always `null`; it stays in the
 * v1 Admin response so existing clients keep a documented field.
 */
function toAdminFolder(row: InferSelectModel<typeof folderTable>) {
  return {
    id: row.id,
    name: row.name,
    parentId: row.parentId,
    color: null,
    sortOrder: row.sortOrder,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

export const listAdminWorkspaces = defineAdminUseCase(
  adminWorkspaceOperations.list,
  async ({ input }: AdminUseCaseArgs<AdminPageInput>) => {
    const { limit, offset } = input
    const [[{ total }], rows] = await Promise.all([
      db.select({ total: count() }).from(workspace),
      db.select().from(workspace).orderBy(workspace.name).limit(limit).offset(offset),
    ])
    return { data: rows.map(toAdminWorkspace), pagination: adminPagination(total, limit, offset) }
  }
)

export const getAdminWorkspace = defineAdminUseCase(
  adminWorkspaceOperations.get,
  async ({ input }: AdminUseCaseArgs<{ workspaceId: string }>) => {
    const { workspaceId } = input
    const [row] = await db.select().from(workspace).where(eq(workspace.id, workspaceId)).limit(1)
    if (!row) throw new OrchestrationError('not_found', 'Workspace not found')

    const [[workflows], [folders]] = await Promise.all([
      db.select({ count: count() }).from(workflow).where(eq(workflow.workspaceId, workspaceId)),
      db
        .select({ count: count() })
        .from(folderTable)
        .where(
          and(eq(folderTable.workspaceId, workspaceId), eq(folderTable.resourceType, 'workflow'))
        ),
    ])
    return {
      data: {
        ...toAdminWorkspace(row),
        workflowCount: workflows.count,
        folderCount: folders.count,
      },
    }
  }
)

export const listAdminWorkspaceFolders = defineAdminUseCase(
  adminWorkspaceOperations.listFolders,
  async ({ input }: AdminUseCaseArgs<AdminWorkspacePage>) => {
    const { workspaceId, limit, offset } = input
    await requireAdminWorkspace(workspaceId, { includeArchived: true })

    /**
     * Without the `deletedAt` filter the count and the page both include rows in Recently
     * Deleted, so an operator sees phantom folders and an inflated total.
     */
    const activeWorkflowFolders = and(
      eq(folderTable.workspaceId, workspaceId),
      eq(folderTable.resourceType, 'workflow'),
      isNull(folderTable.deletedAt)
    )
    const [[{ total }], rows] = await Promise.all([
      db.select({ total: count() }).from(folderTable).where(activeWorkflowFolders),
      db
        .select()
        .from(folderTable)
        .where(activeWorkflowFolders)
        .orderBy(folderTable.sortOrder, folderTable.name)
        .limit(limit)
        .offset(offset),
    ])
    return { data: rows.map(toAdminFolder), pagination: adminPagination(total, limit, offset) }
  }
)

export const listAdminWorkspaceWorkflows = defineAdminUseCase(
  adminWorkspaceOperations.listWorkflows,
  async ({ input }: AdminUseCaseArgs<AdminWorkspacePage>) => {
    const { workspaceId, limit, offset } = input
    await requireAdminWorkspace(workspaceId, { includeArchived: false })

    const activeWorkflows = and(eq(workflow.workspaceId, workspaceId), isNull(workflow.archivedAt))
    const [[{ total }], rows] = await Promise.all([
      db.select({ total: count() }).from(workflow).where(activeWorkflows),
      db
        .select(adminWorkflowColumns)
        .from(workflow)
        .where(activeWorkflows)
        .orderBy(workflow.name)
        .limit(limit)
        .offset(offset),
    ])
    return { data: rows.map(toAdminWorkflow), pagination: adminPagination(total, limit, offset) }
  }
)

export const deleteAdminWorkspaceWorkflows = defineAdminUseCase(
  adminWorkspaceOperations.deleteWorkflows,
  async ({ input, audit }: AdminUseCaseArgs<{ workspaceId: string }>) => {
    const { workspaceId } = input
    const workspaceData = await requireAdminWorkspace(workspaceId, { includeArchived: false })

    const active = await db
      .select({ id: workflow.id })
      .from(workflow)
      .where(and(eq(workflow.workspaceId, workspaceId), isNull(workflow.archivedAt)))
    if (active.length === 0) return { success: true as const, deleted: 0 }

    const deleted = await archiveWorkflowsForWorkspace(workspaceId, {
      requestId: `admin-workspace-${workspaceId}`,
    })
    if (deleted > 0) {
      audit({
        workspaceId,
        action: AuditAction.WORKFLOW_DELETED,
        resourceType: AuditResourceType.WORKSPACE,
        resourceId: workspaceId,
        resourceName: workspaceData.name,
        description: `Admin API deleted ${deleted} workflow(s) in workspace "${workspaceData.name}"`,
        metadata: { deletedCount: deleted, workflowIds: active.map(({ id }) => id) },
      })
    }
    return { success: true as const, deleted }
  }
)
