import {
  v2CreateOrganizationWebhookContract,
  v2ListOrganizationWebhooksContract,
} from '@/lib/api/contracts/v2/organization-webhooks'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import {
  createOrganizationWebhook,
  listOrganizationWebhooks,
} from '@/lib/organization-webhooks/application/endpoints'
import { organizationWebhookOperations } from '@/lib/organization-webhooks/application/operations'

export const GET = defineV2JsonRoute({
  contract: v2ListOrganizationWebhooksContract,
  operation: organizationWebhookOperations.list,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: listOrganizationWebhooks,
  present: (webhooks) => ({ data: webhooks, nextCursor: null }),
})

export const POST = defineV2JsonRoute({
  contract: v2CreateOrganizationWebhookContract,
  operation: organizationWebhookOperations.create,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: createOrganizationWebhook,
  present: (webhook) => ({ data: webhook }),
})
