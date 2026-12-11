import {
  getAdminOrganizationBilling,
  updateAdminOrganizationBilling,
} from '@/lib/admin/organizations/billing'
import {
  adminV1GetOrganizationBillingContract,
  adminV1UpdateOrganizationBillingContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetOrganizationBillingContract,
  operation: getAdminOrganizationBilling.operation,
  useCase: getAdminOrganizationBilling,
  errorPolicy: adminErrorPolicy('Failed to get organization billing'),
  mapInput: ({ params }) => ({ organizationId: params.id }),
})

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1UpdateOrganizationBillingContract,
  operation: updateAdminOrganizationBilling.operation,
  useCase: updateAdminOrganizationBilling,
  errorPolicy: adminErrorPolicy('Failed to update organization billing'),
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    orgUsageLimit: body.orgUsageLimit,
  }),
})
