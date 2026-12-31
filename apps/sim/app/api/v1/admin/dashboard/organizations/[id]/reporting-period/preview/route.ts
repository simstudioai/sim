import { previewReportingPeriodUseCase } from '@/lib/admin/dashboard-enterprise-plan'
import { adminDashboardPreviewReportingPeriodContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardPreviewReportingPeriodContract,
  operation: previewReportingPeriodUseCase.operation,
  useCase: previewReportingPeriodUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to preview Enterprise reporting period'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, values: body }),
})
