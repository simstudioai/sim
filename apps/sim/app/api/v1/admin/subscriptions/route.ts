import { listAdminSubscriptions } from '@/lib/admin/subscriptions/application'
import { adminV1ListSubscriptionsContract } from '@/lib/api/contracts/v1/admin'
import { adminErrorPolicy, adminRoute } from '@/lib/api/server/admin'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'

export const GET = defineInternalJsonRoute({
  ...adminRoute,
  contract: adminV1ListSubscriptionsContract,
  operation: listAdminSubscriptions.operation,
  useCase: listAdminSubscriptions,
  errorPolicy: adminErrorPolicy('Failed to list subscriptions'),
  mapInput: ({ query }) => query,
})
