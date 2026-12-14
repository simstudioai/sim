import { updateReportingPeriodUseCase } from '@/lib/admin/dashboard-enterprise-plan'
import { adminDashboardUpdateReportingPeriodContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardUpdateReportingPeriodContract,
  operation: updateReportingPeriodUseCase.operation,
  useCase: updateReportingPeriodUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to update Enterprise reporting period'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, values: body }),
})
