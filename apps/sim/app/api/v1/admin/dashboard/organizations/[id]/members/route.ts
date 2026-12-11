import { addMemberUseCase } from '@/lib/admin/dashboard-members'
import { adminDashboardAddMemberContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardAddMemberContract,
  operation: addMemberUseCase.operation,
  useCase: addMemberUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to add member'),
  mapInput: ({ params, body: { operationId, ...values } }) => ({
    operationId,
    organizationId: params.id,
    values,
  }),
})
