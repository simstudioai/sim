import { getSponsorshipContract } from '@/lib/api/contracts/sponsorships'
import { adminApiAuth } from '@/lib/api/server/admin/auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { getSponsorship } from '@/lib/billing/sponsorships/application'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'

export const GET = defineInternalJsonRoute({
  contract: getSponsorshipContract,
  auth: adminApiAuth,
  operation: sponsorshipOperations.get,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: getSponsorship,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
