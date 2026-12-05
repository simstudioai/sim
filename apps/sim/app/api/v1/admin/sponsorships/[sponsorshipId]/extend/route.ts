import { extendSponsorshipContract } from '@/lib/api/contracts/sponsorships'
import { adminApiAuth } from '@/lib/api/server/admin/auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { extendSponsorship } from '@/lib/billing/sponsorships/application'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'

export const POST = defineInternalJsonRoute({
  contract: extendSponsorshipContract,
  auth: adminApiAuth,
  operation: sponsorshipOperations.extend,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body, params }) => ({ ...body, sponsorshipId: params.sponsorshipId }),
  useCase: extendSponsorship,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
