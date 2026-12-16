import { ADMIN_API_ACTOR_ID } from '@sim/audit'
import { db } from '@sim/db'
import { workflow, workflowBlocks, workflowEdges } from '@sim/db/schema'
import { count, eq } from 'drizzle-orm'
import {
  AdminOperationFailedError,
  type AdminUseCaseArgs,
  defineAdminUseCase,
} from '@/lib/admin/operation'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { adminWorkflowOperations } from '@/lib/admin/workflows/operations'
import {
  adminWorkflowColumns,
  requireActiveWorkflow,
  toAdminWorkflow,
} from '@/lib/admin/workflows/records'
import { performDeleteWorkflow } from '@/lib/workflows/orchestration'
import { listWorkflowVersions } from '@/lib/workflows/persistence/utils'

export const listAdminWorkflows = defineAdminUseCase(
  adminWorkflowOperations.list,
  async ({ input }: AdminUseCaseArgs<AdminPageInput>) => {
    const { limit, offset } = input
    const [[{ total }], rows] = await Promise.all([
      db.select({ total: count() }).from(workflow),
      db
        .select(adminWorkflowColumns)
        .from(workflow)
        .orderBy(workflow.name)
        .limit(limit)
        .offset(offset),
    ])
    return { data: rows.map(toAdminWorkflow), pagination: adminPagination(total, limit, offset) }
  }
)

export const getAdminWorkflow = defineAdminUseCase(
  adminWorkflowOperations.get,
  async ({ input }: AdminUseCaseArgs<{ workflowId: string }>) => {
    const record = await requireActiveWorkflow(input.workflowId)
    const [[blocks], [edges]] = await Promise.all([
      db
        .select({ count: count() })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.workflowId, input.workflowId)),
      db
        .select({ count: count() })
        .from(workflowEdges)
        .where(eq(workflowEdges.workflowId, input.workflowId)),
    ])
    return {
      data: { ...toAdminWorkflow(record), blockCount: blocks.count, edgeCount: edges.count },
    }
  }
)

export const deleteAdminWorkflow = defineAdminUseCase(
  adminWorkflowOperations.delete,
  async ({ input }: AdminUseCaseArgs<{ workflowId: string }>) => {
    const { workflowId } = input
    const record = await requireActiveWorkflow(workflowId)
    const result = await performDeleteWorkflow({
      workflowId,
      userId: record.userId,
      skipLastWorkflowGuard: true,
      requestId: `admin-workflow-${workflowId}`,
      actorId: ADMIN_API_ACTOR_ID,
    })
    if (!result.success) {
      throw new AdminOperationFailedError(result.error || 'Failed to delete workflow')
    }
    return { success: true as const, workflowId }
  }
)

export const listAdminWorkflowVersions = defineAdminUseCase(
  adminWorkflowOperations.listVersions,
  async ({ input }: AdminUseCaseArgs<{ workflowId: string }>) => {
    await requireActiveWorkflow(input.workflowId)
    const { versions } = await listWorkflowVersions(input.workflowId)
    return {
      data: {
        versions: versions.map((version) => ({
          id: version.id,
          version: version.version,
          name: version.name,
          isActive: version.isActive,
          createdAt: version.createdAt.toISOString(),
          createdBy: version.createdBy,
          deployedByName: version.deployedByName,
        })),
      },
    }
  }
)
