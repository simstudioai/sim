import { transferOwnershipUseCase } from '@/lib/admin/dashboard-organization-settings'
import { adminDashboardTransferOwnershipContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardTransferOwnershipContract,
  operation: transferOwnershipUseCase.operation,
  useCase: transferOwnershipUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to transfer ownership'),
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    newOwnerUserId: body.newOwnerUserId,
  }),
})
