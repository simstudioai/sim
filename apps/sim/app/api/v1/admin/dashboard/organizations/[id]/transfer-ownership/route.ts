import { adminMutated } from '@/lib/admin/operation'
import { transferAdminOrganizationOwnership } from '@/lib/admin/organizations/application'
import { adminDashboardTransferOwnershipContract } from '@/lib/api/contracts/v1/admin/dashboard'
import { adminDashboardErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const POST = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminDashboardTransferOwnershipContract,
  operation: transferAdminOrganizationOwnership.operation,
  useCase: transferAdminOrganizationOwnership,
  errorPolicy: adminDashboardErrorPolicy('Failed to transfer ownership'),
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    newOwnerUserId: body.newOwnerUserId,
  }),
  present: () => adminMutated,
})
