import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts/types'
import {
  adminV1IdParamsSchema,
  adminV1QueryStringSchema,
  adminV1SingleResponseSchema,
  lastQueryValue,
} from '@/lib/api/contracts/v1/admin/shared'
import { MAX_BILLING_CONCURRENCY_LIMIT } from '@/lib/billing/concurrency-defaults'
import { MAX_WORKFLOW_EXECUTION_TIMEOUT_SECONDS } from '@/lib/billing/execution-timeout-defaults'
import { MAX_INVITE_EMAILS } from '@/lib/invitations/limits'

/** Most offers one issue call may carry. */
export const MAX_SUBSCRIPTION_OFFERS_PER_ISSUE = 500

const offerInvitationSchema = z.object({
  email: z.string().trim().email(),
  role: z.enum(['admin', 'member']).default('member'),
  permission: z.enum(['admin', 'write', 'read']).default('write'),
})

const offerBaseShape = {
  email: z.string().trim().email().max(320),
  organizationName: z.string().trim().min(1).max(120).optional(),
  invitations: z.array(offerInvitationSchema).max(MAX_INVITE_EMAILS).default([]),
  /** Caller-chosen key; reissuing the same key returns the offer it created instead of a new one. */
  issuanceKey: z.string().trim().min(1).max(200).optional(),
}

const enterpriseLimitsShape = {
  usageLimitCredits: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
  concurrencyLimit: z.number().int().positive().max(MAX_BILLING_CONCURRENCY_LIMIT).optional(),
  workflowExecutionTimeoutSeconds: z
    .number()
    .int()
    .positive()
    .max(MAX_WORKFLOW_EXECUTION_TIMEOUT_SECONDS)
    .optional(),
}

const sponsoredEndsAtSchema = z.string().datetime({ offset: true })

/**
 * One offer: a plan offered to an email address, claimed by whoever signs in with it. A sponsored
 * offer is free until `endsAt` (Pro for Teams or Max for Teams for hackathons, Enterprise for
 * pilots); a paid offer is an Enterprise contract, which is what the Enterprise owner claim was.
 */
export const adminSubscriptionOfferTermsSchema = z.discriminatedUnion('kind', [
  z.discriminatedUnion('plan', [
    z
      .object({
        ...offerBaseShape,
        kind: z.literal('sponsored'),
        plan: z.enum(['pro_for_teams', 'max_for_teams']),
        seats: z.number().int().positive().max(500),
        endsAt: sponsoredEndsAtSchema,
      })
      .strict(),
    z
      .object({
        ...offerBaseShape,
        ...enterpriseLimitsShape,
        kind: z.literal('sponsored'),
        plan: z.literal('enterprise'),
        seats: z.number().int().positive().max(100_000),
        endsAt: sponsoredEndsAtSchema,
        /** The pilot's whole allowance: a sponsorship has no price to derive one from. */
        usageLimitCredits: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
      })
      .strict(),
  ]),
  z
    .object({
      ...offerBaseShape,
      ...enterpriseLimitsShape,
      kind: z.literal('paid'),
      plan: z.literal('enterprise'),
      seats: z.number().int().positive().max(100_000),
      invoiceAmountUsd: z.number().min(0.01).max(10_000_000).multipleOf(0.01),
      billingInterval: z.enum(['month', 'year']).default('year'),
      /** True for AWS Marketplace customers, who pay through AWS. */
      pausePaymentCollection: z.boolean().default(false),
    })
    .strict(),
])

export const adminIssueSubscriptionOffersBodySchema = z
  .object({
    offers: z
      .array(adminSubscriptionOfferTermsSchema)
      .min(1)
      .max(MAX_SUBSCRIPTION_OFFERS_PER_ISSUE),
  })
  .strict()

export const subscriptionOfferStatusSchema = z.enum(['open', 'claimed', 'revoked', 'expired'])

export const adminSubscriptionOfferSchema = z.object({
  id: z.string(),
  kind: z.enum(['sponsored', 'paid']),
  plan: z.enum(['pro_for_teams', 'max_for_teams', 'enterprise']),
  recipientEmail: z.string(),
  seats: z.number().int().positive(),
  organizationName: z.string().nullable(),
  endsAt: z.string().nullable(),
  usageLimitCredits: z.number().int().nonnegative().nullable(),
  concurrencyLimit: z.number().int().positive().nullable(),
  workflowExecutionTimeoutSeconds: z.number().int().positive().nullable(),
  invoiceAmountUsd: z.number().positive().nullable(),
  billingInterval: z.enum(['month', 'year']).nullable(),
  pausePaymentCollection: z.boolean().nullable(),
  invitationCount: z.number().int().nonnegative(),
  status: subscriptionOfferStatusSchema,
  claimExpiresAt: z.string(),
  issuanceKey: z.string().nullable(),
  organizationId: z.string().nullable(),
  claimantUserId: z.string().nullable(),
  issueOperationId: z.string().nullable(),
  claimedAt: z.string().nullable(),
  revokedAt: z.string().nullable(),
  createdAt: z.string(),
  updatedAt: z.string(),
})

const adminIssuedSubscriptionOfferSchema = adminSubscriptionOfferSchema.extend({
  /** False when the issuance key matched an offer an earlier call created. */
  created: z.boolean(),
})

const adminSubscriptionOfferReviewSchema = z.object({
  recipientEmail: z.string(),
  kind: z.enum(['sponsored', 'paid']),
  plan: z.enum(['pro_for_teams', 'max_for_teams', 'enterprise']),
  /** Set when the recipient already has a Sim account; null until they sign up. */
  recipientHasAccount: z.boolean(),
  /** Set when the recipient's account already belongs to an organization, which blocks the claim. */
  recipientInOrganization: z.boolean(),
  claimExpiresAt: z.string(),
  seats: z.object({
    ownerSeats: z.literal(1),
    newInvitationSeats: z.number().int().nonnegative(),
    requiredSeats: z.number().int().positive(),
    capacity: z.number().int().positive(),
    sufficient: z.boolean(),
  }),
  /** Workspaces are chosen by the recipient when they accept. */
  workspaces: z.object({ chosenAtClaim: z.literal(true) }),
})

export const adminListSubscriptionOffersQuerySchema = z.object({
  kind: z.preprocess(lastQueryValue, z.enum(['sponsored', 'paid']).optional()),
  status: z.preprocess(lastQueryValue, subscriptionOfferStatusSchema.optional()),
  limit: z.preprocess((value) => {
    const queryValue = lastQueryValue(value)
    return typeof queryValue === 'string' ? Number.parseInt(queryValue, 10) : queryValue
  }, z.number().int().min(1).max(250).default(50)),
  cursor: adminV1QueryStringSchema,
})

export const adminIssueSubscriptionOffersContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/subscription-offers',
  body: adminIssueSubscriptionOffersBodySchema,
  response: {
    mode: 'json',
    schema: adminV1SingleResponseSchema(
      z.object({ offers: z.array(adminIssuedSubscriptionOfferSchema) })
    ),
  },
})

export const adminListSubscriptionOffersContract = defineRouteContract({
  method: 'GET',
  path: '/api/v1/admin/dashboard/subscription-offers',
  query: adminListSubscriptionOffersQuerySchema,
  response: {
    mode: 'json',
    schema: z.object({
      data: z.array(adminSubscriptionOfferSchema),
      hasMore: z.boolean(),
      nextCursor: z.string().optional(),
    }),
  },
})

export const adminReviewSubscriptionOfferContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/subscription-offers/review',
  body: adminSubscriptionOfferTermsSchema,
  response: {
    mode: 'json',
    schema: adminV1SingleResponseSchema(adminSubscriptionOfferReviewSchema),
  },
})

export const adminRevokeSubscriptionOfferContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/subscription-offers/[id]/revoke',
  params: adminV1IdParamsSchema,
  response: {
    mode: 'json',
    schema: adminV1SingleResponseSchema(adminSubscriptionOfferSchema),
  },
})

export const adminResendSubscriptionOfferContract = defineRouteContract({
  method: 'POST',
  path: '/api/v1/admin/dashboard/subscription-offers/[id]/resend',
  params: adminV1IdParamsSchema,
  response: {
    mode: 'json',
    schema: adminV1SingleResponseSchema(adminSubscriptionOfferSchema),
  },
})

export type AdminSubscriptionOfferTerms = z.output<typeof adminSubscriptionOfferTermsSchema>
export type AdminSubscriptionOffer = z.output<typeof adminSubscriptionOfferSchema>
export type AdminSubscriptionOfferReview = z.output<typeof adminSubscriptionOfferReviewSchema>
