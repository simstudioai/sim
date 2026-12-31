import { getBillingActionsUseCase } from '@/lib/admin/dashboard-subscription-billing'
import { adminDashboardBillingActionsContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardBillingActionsContract,
  operation: getBillingActionsUseCase.operation,
  useCase: getBillingActionsUseCase,
  errorPolicy: adminDashboardErrorPolicy('Could not load billing actions'),
  mapInput: ({ params }) => ({ organizationId: params.id }),
})
