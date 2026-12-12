import { getAdminUserBilling, updateAdminUserBilling } from '@/lib/admin/users/application'
import {
  adminV1GetUserBillingContract,
  adminV1UpdateUserBillingContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetUserBillingContract,
  operation: getAdminUserBilling.operation,
  useCase: getAdminUserBilling,
  errorPolicy: adminErrorPolicy('Failed to get user billing'),
  mapInput: ({ params }) => params,
})

export const PATCH = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1UpdateUserBillingContract,
  operation: updateAdminUserBilling.operation,
  useCase: updateAdminUserBilling,
  errorPolicy: adminErrorPolicy('Failed to update user billing'),
  mapInput: ({ params, body }) => ({ userId: params.id, ...body }),
})
