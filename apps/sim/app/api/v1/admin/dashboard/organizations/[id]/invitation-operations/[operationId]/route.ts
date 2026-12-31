import { getInvitationOperationUseCase } from '@/lib/admin/dashboard-invitations'
import { adminDashboardGetInvitationOperationContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardGetInvitationOperationContract,
  operation: getInvitationOperationUseCase.operation,
  useCase: getInvitationOperationUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to load invitation operation'),
  mapInput: ({ params }) => ({ organizationId: params.id, operationId: params.operationId }),
})
