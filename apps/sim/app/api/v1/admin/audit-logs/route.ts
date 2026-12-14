import { listAdminAuditLogs } from '@/lib/admin/audit-logs/application'
import { v1AdminListAuditLogsContract } from '@/lib/api/contracts/v1/audit-logs'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: v1AdminListAuditLogsContract,
  operation: listAdminAuditLogs.operation,
  useCase: listAdminAuditLogs,
  errorPolicy: adminErrorPolicy('Failed to list audit logs'),
  mapInput: ({ query }) => query,
})
