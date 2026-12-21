import { updateLimitsUseCase } from '@/lib/admin/dashboard-organization-settings'
import { adminDashboardUpdateLimitsContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardUpdateLimitsContract,
  operation: updateLimitsUseCase.operation,
  useCase: updateLimitsUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to update limits'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, values: body }),
})
