import { db } from '@sim/db'
import { auditLog } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { defineAuthorizedAuditLogUseCase } from '@/ee/audit-logs/application/authorized-audit-log-use-case'
import { auditLogOperations } from '@/ee/audit-logs/application/operations'

export interface GetAuditLogInput {
  /** Omitted when the caller belongs to exactly one organization and let it be derived. */
  organizationId?: string
  id: string
}

export interface GetAuditLogResult {
  log: typeof auditLog.$inferSelect
}

export const getAuditLog = defineAuthorizedAuditLogUseCase({
  operation: auditLogOperations.readDetail,
  organizationId: (input: GetAuditLogInput) => input.organizationId,
  execute: async ({ input, context }): Promise<GetAuditLogResult> => {
    const [log] = await db
      .select()
      .from(auditLog)
      .where(
        and(
          eq(auditLog.id, input.id),
          eq(auditLog.organizationId, context.organizationId),
          context.workspaceId ? eq(auditLog.workspaceId, context.workspaceId) : undefined
        )
      )
      .limit(1)
    if (!log) throw new OrchestrationError('not_found', 'Audit log not found')
    return { log }
  },
})
