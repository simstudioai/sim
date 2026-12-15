import {
  v2DeleteOrganizationWebhookContract,
  v2GetOrganizationWebhookContract,
  v2UpdateOrganizationWebhookContract,
} from '@/lib/api/contracts/v2/organization-webhooks'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import {
  deleteOrganizationWebhook,
  getOrganizationWebhook,
  updateOrganizationWebhook,
} from '@/lib/organization-webhooks/application/endpoints'
import { organizationWebhookOperations } from '@/lib/organization-webhooks/application/operations'

export const GET = defineV2JsonRoute({
  contract: v2GetOrganizationWebhookContract,
  operation: organizationWebhookOperations.read,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: getOrganizationWebhook,
  present: (webhook) => ({ data: webhook }),
})

export const PATCH = defineV2JsonRoute({
  contract: v2UpdateOrganizationWebhookContract,
  operation: organizationWebhookOperations.update,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: updateOrganizationWebhook,
  present: (webhook) => ({ data: webhook }),
})

export const DELETE = defineV2JsonRoute({
  contract: v2DeleteOrganizationWebhookContract,
  operation: organizationWebhookOperations.delete,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: deleteOrganizationWebhook,
  present: ({ id }) => ({ data: { id, deleted: true as const } }),
})
