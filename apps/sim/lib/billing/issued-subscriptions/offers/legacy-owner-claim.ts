import { db } from '@sim/db'
import { ENTERPRISE_OWNER_CLAIM_EVENT_TYPE } from '@sim/db/legacy-owner-claim-offers'
import { issuedSubscriptionOffer, outboxEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { and, eq } from 'drizzle-orm'
import { z } from 'zod'
import { ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE } from '@/lib/billing/enterprise-owner-claim-events'
import { issueEnterpriseProvisioning } from '@/lib/billing/enterprise-provisioning'
import { issuanceInvitationSchema } from '@/lib/billing/issued-subscriptions'
import { sendSubscriptionOfferEmail } from '@/lib/billing/issued-subscriptions/offers/issue'
import { ensureLegacyOwnerClaimOffer } from '@/lib/billing/issued-subscriptions/offers/legacy-claim-state'
import {
  type OutboxHandler,
  type OutboxHandlerRegistry,
  patchOutboxEventPayload,
} from '@/lib/core/outbox/service'

/**
 * Outbox handlers for Enterprise owner-claim events the previous release queued, which offers
 * replaced. Remove in SIM-941 once that release has drained and the catch-up backfill has run.
 */

const logger = createLogger('LegacyEnterpriseOwnerClaim')

const legacyClaimPayloadSchema = z.object({
  version: z.literal(1),
  request: z.object({
    ownerEmail: z.string().min(1),
    organizationName: z.string().min(1),
    requestedByEmail: z.string().min(1),
    requestedByUserId: z.string().nullable(),
    requestedByName: z.string().min(1),
    invoiceAmountCents: z.number().int().positive(),
    billingInterval: z.enum(['month', 'year']),
    invitations: z.array(issuanceInvitationSchema),
    usageLimitCredits: z.number().int().nonnegative(),
    seats: z.number().int().positive(),
    concurrencyLimit: z.number().int().positive().optional(),
    workflowExecutionTimeoutSeconds: z.number().int().positive().optional(),
    pausePaymentCollection: z.boolean(),
  }),
  token: z.string().min(1),
  expiresAt: z.string().datetime(),
  revokedAt: z.string().datetime().optional(),
  delivery: z.object({ sentAt: z.string().datetime() }).optional(),
  acceptance: z
    .object({
      ownerUserId: z.string().min(1),
      workspaceIds: z.array(z.string().min(1)),
      reportingPeriodAnchorDate: z.string(),
    })
    .optional(),
  provisioningOperationId: z.string().min(1).optional(),
})

const legacyActivationPayloadSchema = z.object({
  claimId: z.string().min(1),
  provisioningOperationId: z.string().min(1).optional(),
})

/**
 * An owner-claim email the previous release queued and had not sent: sends the offer email with
 * the claim's own token, which the backfilled offer row verifies.
 */
const sendLegacyOwnerClaimEmail: OutboxHandler<unknown> = async (rawPayload, context) => {
  const parsed = legacyClaimPayloadSchema.safeParse(rawPayload)
  if (!parsed.success) throw new Error('Invalid Enterprise owner-claim payload')
  const payload = parsed.data
  if (payload.delivery || payload.acceptance || payload.revokedAt) return
  await ensureLegacyOwnerClaimOffer(context.eventId)
  const [offer] = await db
    .select({
      status: issuedSubscriptionOffer.status,
      tokenHash: issuedSubscriptionOffer.tokenHash,
    })
    .from(issuedSubscriptionOffer)
    .where(eq(issuedSubscriptionOffer.id, context.eventId))
    .limit(1)
  // A resend replaced the token; the resend's own email carries the one that works.
  if (offer && (offer.status !== 'open' || offer.tokenHash !== sha256Hex(payload.token))) return
  const claimExpiresAt = new Date(payload.expiresAt)
  if (claimExpiresAt.getTime() <= Date.now()) return
  await sendSubscriptionOfferEmail(
    {
      id: context.eventId,
      plan: 'enterprise',
      organizationName: payload.request.organizationName,
      endsAt: null,
      claimExpiresAt,
      recipientEmail: payload.request.ownerEmail,
    },
    payload.token
  )
  await context.checkpointPayload({ delivery: { sentAt: new Date().toISOString() } })
}

/**
 * An owner-claim activation the previous release queued at accept: starts the Enterprise issue as
 * it did, and points the backfilled offer at the issue operation.
 */
const activateLegacyOwnerClaim: OutboxHandler<unknown> = async (rawPayload, context) => {
  const parsed = legacyActivationPayloadSchema.safeParse(rawPayload)
  if (!parsed.success) throw new Error('Invalid Enterprise owner activation payload')
  const claimId = parsed.data.claimId
  const [row] = await db
    .select({ payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(
      and(eq(outboxEvent.id, claimId), eq(outboxEvent.eventType, ENTERPRISE_OWNER_CLAIM_EVENT_TYPE))
    )
    .limit(1)
  const claim = legacyClaimPayloadSchema.safeParse(row?.payload)
  if (!claim.success || !claim.data.acceptance) {
    throw new Error('Enterprise owner claim is not accepted')
  }
  const { request, acceptance } = claim.data

  let provisioningOperationId = parsed.data.provisioningOperationId
  if (!provisioningOperationId) {
    const provisioning = await issueEnterpriseProvisioning({
      ownerUserId: acceptance.ownerUserId,
      organizationName: request.organizationName,
      invoiceAmountUsd: request.invoiceAmountCents / 100,
      billingInterval: request.billingInterval,
      reportingPeriodAnchorDate: acceptance.reportingPeriodAnchorDate,
      workspaceIds: acceptance.workspaceIds,
      invitations: request.invitations,
      usageLimitCredits: request.usageLimitCredits,
      seats: request.seats,
      ...(request.concurrencyLimit !== undefined
        ? { concurrencyLimit: request.concurrencyLimit }
        : {}),
      ...(request.workflowExecutionTimeoutSeconds !== undefined
        ? { workflowExecutionTimeoutSeconds: request.workflowExecutionTimeoutSeconds }
        : {}),
      pausePaymentCollection: request.pausePaymentCollection,
      requestedByEmail: request.requestedByEmail,
      requestedByUserId: request.requestedByUserId,
      requestedByName: request.requestedByName,
    })
    provisioningOperationId = provisioning.id
    await context.checkpointPayload({ provisioningOperationId })
  }
  await patchOutboxEventPayload(db, claimId, { provisioningOperationId })
  await db
    .update(issuedSubscriptionOffer)
    .set({ issueOperationId: provisioningOperationId, updatedAt: new Date() })
    .where(
      and(eq(issuedSubscriptionOffer.id, claimId), eq(issuedSubscriptionOffer.status, 'claimed'))
    )
  logger.info('Activated a legacy Enterprise owner claim', { claimId, provisioningOperationId })
}

export const legacyOwnerClaimOutboxHandlers = {
  [ENTERPRISE_OWNER_CLAIM_EVENT_TYPE]: sendLegacyOwnerClaimEmail,
  [ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE]: activateLegacyOwnerClaim,
} as const satisfies OutboxHandlerRegistry
