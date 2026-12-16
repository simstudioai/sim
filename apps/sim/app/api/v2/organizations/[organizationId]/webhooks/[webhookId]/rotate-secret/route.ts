import { v2RotateOrganizationWebhookSecretContract } from '@/lib/api/contracts/v2/organization-webhooks'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { rotateOrganizationWebhookSecret } from '@/lib/organization-webhooks/application'
import { organizationWebhookOperations } from '@/lib/organization-webhooks/application/operations'

export const POST = defineV2JsonRoute({
  contract: v2RotateOrganizationWebhookSecretContract,
  operation: organizationWebhookOperations.rotateSecret,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  parseOptions: { optionalJsonBody: true },
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: rotateOrganizationWebhookSecret,
  present: (webhook) => ({ data: webhook }),
})
