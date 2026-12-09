import { z } from 'zod'
import { organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'

/** The query param Stripe returns the owner with, carrying the completed card setup session id. */
export const SPONSORSHIP_SETUP_RETURN_PARAM = 'sponsorship_setup'

const sponsorshipSchema = z.object({
  kind: z.enum(['team', 'enterprise']),
  planName: z.string(),
  seats: z.number().int().positive(),
  endsAt: z.string(),
  originalEndsAt: z.string(),
  continuation: z
    .object({
      source: z.enum(['owner', 'admin']),
      requestedAt: z.string(),
      cardLabel: z.string().nullable(),
      contract: z
        .object({
          invoiceAmountCents: z.number().int().positive(),
          billingInterval: z.enum(['month', 'year']),
        })
        .optional(),
    })
    .nullable(),
  pricePerSeatDollars: z.number().nullable(),
  monthlyTotalDollars: z.number().nullable(),
  /** Only the owner of a Team sponsorship chooses how it ends. */
  canManage: z.boolean(),
})

export type OrganizationSponsorship = z.output<typeof sponsorshipSchema>

const sponsorshipResponseSchema = z.object({
  success: z.literal(true),
  data: z.object({ sponsorship: sponsorshipSchema.nullable() }),
})

/** The organization's sponsorship and how it ends; organization admins and owners. */
export const getOrganizationSponsorshipContract = defineRouteContract({
  method: 'GET',
  path: '/api/billing/sponsorship',
  query: z.object({ organizationId: organizationIdSchema }),
  response: { mode: 'json', schema: sponsorshipResponseSchema },
})

/** Opens Stripe's page that saves the card a Team sponsorship continues on; the owner only. */
export const startSponsorshipContinuationContract = defineRouteContract({
  method: 'POST',
  path: '/api/billing/sponsorship/continue/setup',
  body: z.object({ organizationId: organizationIdSchema, returnUrl: z.string().url().max(2048) }),
  response: { mode: 'json', schema: z.object({ url: z.string().url() }) },
})

/** Continues the sponsorship on paid from its end date, on the card just saved; the owner only. */
export const continueSponsorshipContract = defineRouteContract({
  method: 'POST',
  path: '/api/billing/sponsorship/continue',
  body: z.object({ organizationId: organizationIdSchema, setupSessionId: z.string().min(1) }),
  response: { mode: 'json', schema: sponsorshipResponseSchema },
})

/** Withdraws the choice to continue on paid; the owner only. */
export const withdrawSponsorshipContinuationContract = defineRouteContract({
  method: 'POST',
  path: '/api/billing/sponsorship/continue/withdraw',
  body: z.object({ organizationId: organizationIdSchema }),
  response: { mode: 'json', schema: sponsorshipResponseSchema },
})
