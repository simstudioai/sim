import {
  cancelAdminSubscription,
  getAdminSubscription,
} from '@/lib/admin/subscriptions/application'
import {
  adminV1CancelSubscriptionContract,
  adminV1GetSubscriptionContract,
} from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1GetSubscriptionContract,
  operation: getAdminSubscription.operation,
  useCase: getAdminSubscription,
  errorPolicy: adminErrorPolicy('Failed to get subscription'),
  mapInput: ({ params }) => params,
})

export const DELETE = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1CancelSubscriptionContract,
  operation: cancelAdminSubscription.operation,
  useCase: cancelAdminSubscription,
  errorPolicy: adminErrorPolicy('Failed to cancel subscription'),
  mapInput: ({ params, query }) => ({
    subscriptionId: params.id,
    atPeriodEnd: query.atPeriodEnd,
    reason: query.reason,
  }),
})
