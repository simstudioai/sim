import { issueEnterpriseUseCase } from '@/lib/admin/dashboard-enterprise'
import { adminDashboardIssueEnterpriseContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardIssueEnterpriseContract,
  operation: issueEnterpriseUseCase.operation,
  useCase: issueEnterpriseUseCase,
  errorPolicy: adminErrorPolicy('Failed to issue Enterprise plan', { exposeUnclassified: true }),
  mapInput: ({ body }) => body,
})
