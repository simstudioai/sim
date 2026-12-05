import { issueSponsorshipContract } from '@/lib/api/contracts/sponsorships'
import { adminApiAuth } from '@/lib/api/server/admin/auth'
import { adminApiRateLimit } from '@/lib/api/server/admin/rate-limit'
import { defineInternalJsonRoute, internalOrchestrationErrorPolicy } from '@/lib/api/server/routes'
import { issueSponsorship } from '@/lib/billing/sponsorships/application'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'

export const POST = defineInternalJsonRoute({
  contract: issueSponsorshipContract,
  auth: adminApiAuth,
  operation: sponsorshipOperations.issue,
  rateLimit: adminApiRateLimit,
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: issueSponsorship,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
