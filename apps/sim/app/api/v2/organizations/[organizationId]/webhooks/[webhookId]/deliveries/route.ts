import { v2ListOrganizationWebhookDeliveriesContract } from '@/lib/api/contracts/v2/organization-webhooks'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { listOrganizationWebhookDeliveries } from '@/lib/organization-webhooks/application/deliveries'
import { organizationWebhookOperations } from '@/lib/organization-webhooks/application/operations'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

export const GET = defineV2JsonRoute({
  contract: v2ListOrganizationWebhookDeliveriesContract,
  operation: organizationWebhookOperations.listDeliveries,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, query }) => ({
    ...params,
    status: query.status,
    sortOrder: query.sortOrder,
    limit: query.limit,
    cursorKeys: readSortedCursor(
      query.cursor,
      query.sortBy,
      query.sortOrder,
      cursorScopeKey(cursorRoute(v2ListOrganizationWebhookDeliveriesContract, params), {
        status: query.status,
      })
    ),
  }),
  useCase: listOrganizationWebhookDeliveries,
  present: ({ data, nextCursorKeys }, { params, query }) => ({
    data,
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      query.sortBy,
      query.sortOrder,
      cursorScopeKey(cursorRoute(v2ListOrganizationWebhookDeliveriesContract, params), {
        status: query.status,
      })
    ),
  }),
})
