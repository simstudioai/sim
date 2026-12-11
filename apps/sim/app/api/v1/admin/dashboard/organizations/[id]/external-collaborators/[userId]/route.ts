import { updateExternalCollaboratorLimitUseCase } from '@/lib/admin/dashboard-organization-settings'
import { adminDashboardUpdateExternalCollaboratorLimitContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardUpdateExternalCollaboratorLimitContract,
  operation: updateExternalCollaboratorLimitUseCase.operation,
  useCase: updateExternalCollaboratorLimitUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to update external collaborator usage cap'),
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    userId: params.userId,
    usageLimitDollars: body.usageLimitDollars,
  }),
})
