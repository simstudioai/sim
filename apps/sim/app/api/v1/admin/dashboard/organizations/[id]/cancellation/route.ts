import { cancelSubscriptionUseCase } from '@/lib/admin/dashboard-subscription-billing'
import { adminDashboardCancelSubscriptionContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardCancelSubscriptionContract,
  operation: cancelSubscriptionUseCase.operation,
  useCase: cancelSubscriptionUseCase,
  errorPolicy: adminDashboardErrorPolicy('Could not cancel subscription'),
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
})
