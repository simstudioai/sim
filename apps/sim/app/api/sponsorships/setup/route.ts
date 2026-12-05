import { setupSponsorshipContract } from '@/lib/api/contracts/sponsorships'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { setupSponsorship } from '@/lib/billing/sponsorships/application'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'

export const POST = defineInternalJsonRoute({
  contract: setupSponsorshipContract,
  auth: internalSessionAuth,
  operation: sponsorshipOperations.setup,
  rateLimit: internalRateLimits.user({
    bucketName: 'sponsorships',
    config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ body }) => body,
  useCase: setupSponsorship,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
