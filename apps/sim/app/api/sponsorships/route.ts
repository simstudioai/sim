import { listRecipientSponsorshipsContract } from '@/lib/api/contracts/sponsorships'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { listRecipientSponsorships } from '@/lib/billing/sponsorships/application'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'

export const GET = defineInternalJsonRoute({
  contract: listRecipientSponsorshipsContract,
  auth: internalSessionAuth,
  operation: sponsorshipOperations.listRecipient,
  rateLimit: internalRateLimits.user({
    bucketName: 'sponsorships',
    config: { maxTokens: 30, refillRate: 10, refillIntervalMs: 60000 },
  }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ query }) => query,
  useCase: listRecipientSponsorships,
  parseOptions: { maxBodyBytes: 256000 },
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
