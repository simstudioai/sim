import { getAdminOrganizationSeats } from '@/lib/admin/organizations/billing'
import { adminV1GetOrganizationSeatsContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetOrganizationSeatsContract,
  operation: getAdminOrganizationSeats.operation,
  useCase: getAdminOrganizationSeats,
  errorPolicy: adminErrorPolicy('Failed to get organization seats'),
  mapInput: ({ params }) => ({ organizationId: params.id }),
})
