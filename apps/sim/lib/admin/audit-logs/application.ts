import { db, dbReplica } from '@sim/db'
import { auditLog } from '@sim/db/schema'
import { and, count, desc, eq } from 'drizzle-orm'
import { adminAuditLogOperations } from '@/lib/admin/audit-logs/operations'
import { defineAdminUseCase } from '@/lib/admin/operation'
import { type AdminPageInput, adminPagination } from '@/lib/admin/pagination'
import { type AuditLogFilterParams, buildFilterConditions } from '@/ee/audit-logs/lib/query'
import { OrchestrationError } from '@/lib/core/orchestration/types'

function toAdminAuditLog(log: typeof auditLog.$inferSelect) {
  return {
    id: log.id,
    workspaceId: log.workspaceId,
    actorId: log.actorId,
    actorName: log.actorName,
    actorEmail: log.actorEmail,
    action: log.action,
    resourceType: log.resourceType,
    resourceId: log.resourceId,
    resourceName: log.resourceName,
    description: log.description,
    metadata: log.metadata,
    ipAddress: log.ipAddress,
    userAgent: log.userAgent,
    createdAt: log.createdAt.toISOString(),
  }
}

export const listAdminAuditLogs = defineAdminUseCase(
  adminAuditLogOperations.list,
  async ({ input }: { input: AuditLogFilterParams & AdminPageInput }) => {
    const { limit, offset, ...filters } = input
    const conditions = buildFilterConditions(filters)
    const where = conditions.length > 0 ? and(...conditions) : undefined
    const [[{ total }], logs] = await Promise.all([
      dbReplica.select({ total: count() }).from(auditLog).where(where),
      dbReplica
        .select()
        .from(auditLog)
        .where(where)
        .orderBy(desc(auditLog.createdAt))
        .limit(limit)
        .offset(offset),
    ])
    return { data: logs.map(toAdminAuditLog), pagination: adminPagination(total, limit, offset) }
  }
)

export const getAdminAuditLog = defineAdminUseCase(
  adminAuditLogOperations.get,
  async ({ input }: { input: { id: string } }) => {
    const [log] = await db.select().from(auditLog).where(eq(auditLog.id, input.id)).limit(1)
    if (!log) throw new OrchestrationError('not_found', 'AuditLog not found')
    return { data: toAdminAuditLog(log) }
  }
)
