import { retryEnterpriseInvitationUseCase } from '@/lib/admin/dashboard-enterprise'
import { adminDashboardRetryEnterpriseInvitationContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardRetryEnterpriseInvitationContract,
  operation: retryEnterpriseInvitationUseCase.operation,
  useCase: retryEnterpriseInvitationUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to retry Enterprise invitation'),
  mapInput: ({ params }) => ({ provisioningId: params.id, stepId: params.inviteId }),
})
