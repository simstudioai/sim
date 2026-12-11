import { invitePeopleUseCase } from '@/lib/admin/dashboard-invitations'
import { adminDashboardInvitePeopleContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardInvitePeopleContract,
  operation: invitePeopleUseCase.operation,
  useCase: invitePeopleUseCase,
  errorPolicy: adminDashboardErrorPolicy('Failed to invite people'),
  mapInput: ({ params, body }) => ({
    operationId: body.operationId,
    organizationId: params.id,
    emails: body.emails,
    workspaceIds: body.workspaceIds,
    role: body.role,
    permission: body.permission,
  }),
})
