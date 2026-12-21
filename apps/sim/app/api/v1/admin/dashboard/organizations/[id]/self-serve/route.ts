import { updateSelfServeUseCase } from '@/lib/admin/dashboard-enterprise-plan'
import { adminDashboardUpdateSelfServeContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardUpdateSelfServeContract,
  operation: updateSelfServeUseCase.operation,
  useCase: updateSelfServeUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to update self-serve billing'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, values: body }),
})
