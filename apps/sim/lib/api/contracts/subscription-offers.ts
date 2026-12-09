import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'

const subscriptionOfferParamsSchema = z.object({ id: z.string().min(1) })

/** The plans an offer can carry. */
export const subscriptionOfferPlanSchema = z.enum(['pro_for_teams', 'max_for_teams', 'enterprise'])

/** Where an offer stands: open to claim, claimed, revoked by an admin, or past its claim window. */
export const subscriptionOfferStatusSchema = z.enum(['open', 'claimed', 'revoked', 'expired'])

/** How each offered plan is named to the people it is offered to. */
export const SUBSCRIPTION_OFFER_PLAN_NAMES: Record<
  z.output<typeof subscriptionOfferPlanSchema>,
  string
> = {
  pro_for_teams: 'Pro for Teams',
  max_for_teams: 'Max for Teams',
  enterprise: 'Enterprise',
}

const subscriptionOfferDetailsSchema = z.object({
  id: z.string(),
  kind: z.enum(['sponsored', 'paid']),
  plan: subscriptionOfferPlanSchema,
  recipientEmail: z.string(),
  organizationName: z.string().nullable(),
  seats: z.number().int().positive(),
  endsAt: z.string().nullable(),
  invoiceAmountUsd: z.number().positive().nullable(),
  billingInterval: z.enum(['month', 'year']).nullable(),
  invitationCount: z.number().int().nonnegative(),
  status: subscriptionOfferStatusSchema,
  claimExpiresAt: z.string(),
  organizationId: z.string().nullable(),
  workspaces: z
    .array(z.object({ id: z.string(), name: z.string(), archived: z.boolean() }))
    .nullable(),
  acceptanceReview: z
    .object({
      canAccept: z.boolean(),
      reason: z.string().nullable(),
      requiredSeats: z.number().int().positive().nullable(),
    })
    .nullable(),
  /**
   * For the claimant of a claimed offer: whether its plan and workspace moves have finished
   * (`ready`, with the active workspace to open), are still running or retrying, or failed.
   */
  setup: z
    .object({
      status: z.enum(['pending', 'retrying', 'ready', 'failed']),
      workspaceId: z.string().nullable(),
    })
    .nullable(),
})

export const getSubscriptionOfferContract = defineRouteContract({
  method: 'GET',
  path: '/api/subscription-offers/[id]',
  params: subscriptionOfferParamsSchema,
  /** The email link's token; without it the signed-in user's verified email stands in. */
  query: z.object({ token: z.string().min(1).max(512).optional() }),
  response: { mode: 'json', schema: subscriptionOfferDetailsSchema },
})

export const acceptSubscriptionOfferContract = defineRouteContract({
  method: 'POST',
  path: '/api/subscription-offers/[id]/accept',
  params: subscriptionOfferParamsSchema,
  body: z.object({
    token: z.string().min(1).max(512).nullable(),
    /** Personal workspaces to bring into the organization; none creates a default one. */
    workspaceIds: z.array(z.string().min(1)).max(1_000),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      success: z.literal(true),
      organizationId: z.string().nullable(),
      redirectPath: z.string().min(1),
    }),
  },
})

export const listPendingSubscriptionOffersContract = defineRouteContract({
  method: 'GET',
  path: '/api/subscription-offers',
  response: {
    mode: 'json',
    schema: z.object({
      offers: z.array(
        z.object({
          id: z.string(),
          plan: subscriptionOfferPlanSchema,
          organizationName: z.string().nullable(),
        })
      ),
    }),
  },
})

export type SubscriptionOfferDetails = z.output<typeof subscriptionOfferDetailsSchema>
