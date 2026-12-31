import { updateSeatsUseCase } from '@/lib/admin/dashboard-enterprise-plan'
import { adminDashboardUpdateSeatsContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardUpdateSeatsContract,
  operation: updateSeatsUseCase.operation,
  useCase: updateSeatsUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to update seats'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, seats: body.seats }),
})
