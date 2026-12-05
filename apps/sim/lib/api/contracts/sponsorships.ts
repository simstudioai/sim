import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import {
  extendSponsorshipInput,
  issueSponsorshipInput,
  setupSponsorshipInput,
} from '@/lib/billing/sponsorships/inputs'

const receipt = z.object({
  sponsorshipId: z.string(),
  organizationId: z.string().nullable(),
  workspaceId: z.string().nullable(),
  revision: z.number().int(),
})
const sponsorship = receipt.extend({
  status: z.enum(['offered', 'active', 'revoked']),
  recipientEmail: z.string(),
  tier: z.string(),
  durationSeconds: z.number(),
  seatCap: z.number(),
  startsAt: z.string().nullable(),
  endsAt: z.string().nullable(),
})
export const issueSponsorshipContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/sponsorships',
  body: issueSponsorshipInput,
  response: { mode: 'json', schema: receipt },
})
export const getSponsorshipContract = defineRouteContract({
  method: 'GET',
  path: '/api/v1/admin/sponsorships/[sponsorshipId]',
  params: z.object({ sponsorshipId: z.string().min(1).max(200) }),
  response: {
    mode: 'json',
    schema: sponsorship.extend({
      paidContinuation: z
        .object({
          revision: z.number().int().positive(),
          state: z.string(),
          pendingOperationId: z.string().nullable(),
        })
        .nullable(),
    }),
  },
})
export const setupSponsorshipContract = defineRouteContract({
  method: 'POST',
  path: '/api/sponsorships/setup',
  body: setupSponsorshipInput,
  response: { mode: 'json', schema: receipt },
})
export const listRecipientSponsorshipsContract = defineRouteContract({
  method: 'GET',
  path: '/api/sponsorships',
  query: z.object({
    after: z.string().min(1).max(200).optional(),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  }),
  response: {
    mode: 'json',
    schema: z.object({ sponsorships: z.array(sponsorship), nextCursor: z.string().nullable() }),
  },
})

export const extendSponsorshipContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/sponsorships/[sponsorshipId]/extend',
  params: z.object({ sponsorshipId: z.string().min(1).max(200) }),
  body: extendSponsorshipInput.omit({ sponsorshipId: true }),
  response: {
    mode: 'json',
    schema: receipt.extend({
      status: z.enum(['applied', 'pending']),
      pendingOperationId: z.string().nullable(),
    }),
  },
})
