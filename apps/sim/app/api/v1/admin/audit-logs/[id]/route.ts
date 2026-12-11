import { getAdminAuditLog } from '@/lib/admin/audit-logs/application'
import { v1AdminGetAuditLogContract } from '@/lib/api/contracts/v1/audit-logs'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: v1AdminGetAuditLogContract,
  operation: getAdminAuditLog.operation,
  useCase: getAdminAuditLog,
  errorPolicy: adminErrorPolicy('Failed to get audit log'),
  mapInput: ({ params }) => params,
})
