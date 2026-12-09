import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { adminV1SingleResponseSchema } from '@/lib/api/contracts/v1/admin/shared'

const sponsoredOrganizationParamsSchema = z.object({
  organizationId: z.string().min(1),
})

const sponsorshipContinuationSchema = z.object({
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

const sponsorshipChangeResultSchema = z.object({
  organizationId: z.string(),
  subscriptionId: z.string(),
  endsAt: z.string(),
  continuation: sponsorshipContinuationSchema.nullable(),
  operationId: z.string(),
})

export const adminExtendSponsorshipContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/sponsored-organizations/[organizationId]/extend',
  params: sponsoredOrganizationParamsSchema,
  body: z.object({
    /** The new end, later or earlier; at least one day and at most two years from now. */
    endsAt: z.string().datetime({ offset: true }),
  }),
  response: {
    mode: 'json',
    schema: adminV1SingleResponseSchema(sponsorshipChangeResultSchema),
  },
})

export const adminEndSponsorshipContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/sponsored-organizations/[organizationId]/end',
  params: sponsoredOrganizationParamsSchema,
  response: {
    mode: 'json',
    schema: adminV1SingleResponseSchema(
      z.object({
        organizationId: z.string(),
        subscriptionId: z.string(),
        /** The end is committed; the Stripe cancel runs from the outbox until it lands. */
        status: z.literal('ending'),
        operationId: z.string(),
      })
    ),
  },
})

export const adminConvertSponsorshipContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/sponsored-organizations/[organizationId]/convert',
  params: sponsoredOrganizationParamsSchema,
  body: z.object({
    /** Required for an Enterprise sponsorship, refused for a Team one (which uses its catalog price). */
    enterprise: z
      .object({
        invoiceAmountUsd: z.number().min(0.01).max(10_000_000).multipleOf(0.01),
        billingInterval: z.enum(['month', 'year']),
      })
      .optional(),
  }),
  response: {
    mode: 'json',
    schema: adminV1SingleResponseSchema(sponsorshipChangeResultSchema),
  },
})
