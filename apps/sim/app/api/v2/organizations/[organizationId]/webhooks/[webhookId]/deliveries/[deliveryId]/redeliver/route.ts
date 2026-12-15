import { v2RedeliverOrganizationWebhookContract } from '@/lib/api/contracts/v2/organization-webhooks'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { redeliverOrganizationWebhook } from '@/lib/organization-webhooks/application'
import { organizationWebhookOperations } from '@/lib/organization-webhooks/application/operations'

export const POST = defineV2JsonRoute({
  contract: v2RedeliverOrganizationWebhookContract,
  operation: organizationWebhookOperations.redeliver,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  parseOptions: { optionalJsonBody: true },
  mapInput: ({ params }) => params,
  useCase: redeliverOrganizationWebhook,
  present: (delivery) => ({ data: delivery }),
})
