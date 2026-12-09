import { db } from '@sim/db'
import { issuedSubscriptionOffer, outboxEvent } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { normalizeEmail } from '@sim/utils/string'
import { and, count, desc, eq, exists, gt, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { dollarsToCredits } from '@/lib/billing/credits/conversion'
import {
  ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE,
  ENTERPRISE_OWNER_CLAIM_EVENT_TYPE,
} from '@/lib/billing/enterprise-owner-claim-events'
import {
  getEnterpriseProvisioningById,
  issueEnterpriseProvisioning,
  retryEnterpriseProvisioning,
} from '@/lib/billing/enterprise-provisioning'
import { IssuedSubscriptionError } from '@/lib/billing/issued-subscriptions'
import { SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE } from '@/lib/billing/issued-subscriptions/offers/events'
import {
  getSubscriptionOfferView,
  issueSubscriptionOffers,
  readOfferActor,
  readOfferInvitations,
  resendSubscriptionOffer,
  reviewSubscriptionOffer,
  revokeSubscriptionOffer,
  type SubscriptionOfferActor,
  SubscriptionOfferRecipientBusyError,
  type SubscriptionOfferRow,
  sendSubscriptionOfferEmail,
  toSubscriptionOfferView,
} from '@/lib/billing/issued-subscriptions/offers/issue'
import { ensureLegacyOwnerClaimOffer } from '@/lib/billing/issued-subscriptions/offers/legacy-claim-state'
import {
  type OutboxHandler,
  type OutboxHandlerRegistry,
  patchOutboxEventPayload,
  processOutboxEventById,
} from '@/lib/core/outbox/service'

/**
 * Compatibility for the Enterprise owner claim, which offers replaced: the outbox handlers for
 * events the previous release queued, and the `enterprise-owner-claims` admin routes the admin UI
 * calls until it moves to `subscription-offers`. Both go in the cleanup after that move.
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
    invitations: z.array(
      z.object({
        email: z.string().min(1),
        role: z.enum(['admin', 'member']),
        permission: z.enum(['admin', 'write', 'read']),
      })
    ),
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

/** Puts a dead-lettered owner activation back in the queue; false when the id is not one. */
async function resetDeadActivation(eventId: string): Promise<boolean> {
  const reset = await db
    .update(outboxEvent)
    .set({
      status: 'pending',
      attempts: 0,
      lastError: null,
      availableAt: new Date(),
      lockedAt: null,
      processedAt: null,
    })
    .where(
      and(
        eq(outboxEvent.id, eventId),
        eq(outboxEvent.eventType, ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE),
        eq(outboxEvent.status, 'dead_letter')
      )
    )
    .returning({ id: outboxEvent.id })
  return reset.length > 0
}

/** The owner-claim body the `enterprise-owner-claims` admin routes still accept. */
export interface LegacyOwnerClaimInput {
  ownerEmail: string
  organizationName: string
  invoiceAmountUsd: number
  billingInterval: 'month' | 'year'
  invitations: Array<{
    email: string
    role: 'admin' | 'member'
    permission: 'admin' | 'write' | 'read'
  }>
  usageLimitDollars?: number
  seats: number
  concurrencyLimit?: number
  workflowExecutionTimeoutSeconds?: number
  pausePaymentCollection?: boolean
}

export interface LegacyOwnerClaimView {
  id: string
  ownerEmail: string
  organizationName: string
  organizationId: string | null
  provisioningOperationId: string | null
  stage: 'owner_email' | 'owner_acceptance' | 'activation' | 'stripe_provisioning' | 'complete'
  status:
    | 'sending'
    | 'awaiting_owner'
    | 'activating'
    | 'provisioning'
    | 'applied'
    | 'failed'
    | 'expired'
    | 'revoked'
  error: string | null
  expiresAt: string
  createdAt: string
  updatedAt: string
}

function toPaidOfferTerms(input: LegacyOwnerClaimInput) {
  return {
    kind: 'paid' as const,
    plan: 'enterprise' as const,
    email: input.ownerEmail,
    organizationName: input.organizationName,
    invitations: input.invitations,
    seats: input.seats,
    invoiceAmountUsd: input.invoiceAmountUsd,
    billingInterval: input.billingInterval,
    pausePaymentCollection: input.pausePaymentCollection ?? false,
    usageLimitCredits:
      input.usageLimitDollars === undefined
        ? dollarsToCredits(input.invoiceAmountUsd)
        : dollarsToCredits(input.usageLimitDollars),
    ...(input.concurrencyLimit !== undefined ? { concurrencyLimit: input.concurrencyLimit } : {}),
    ...(input.workflowExecutionTimeoutSeconds !== undefined
      ? { workflowExecutionTimeoutSeconds: input.workflowExecutionTimeoutSeconds }
      : {}),
  }
}

async function toLegacyView(row: SubscriptionOfferRow): Promise<LegacyOwnerClaimView> {
  const offer = toSubscriptionOfferView(row)
  const base = {
    id: offer.id,
    ownerEmail: offer.recipientEmail,
    organizationName: offer.organizationName ?? '',
    organizationId: offer.organizationId,
    provisioningOperationId: offer.issueOperationId,
    error: null,
    expiresAt: offer.claimExpiresAt,
    createdAt: offer.createdAt,
    updatedAt: offer.updatedAt,
  }
  if (offer.status === 'open') {
    // The admin UI tells a link still sending, or one whose email stopped retrying, from one
    // waiting on the owner, as it did when the claim event sent its own email.
    const email = await readOfferEmail(row)
    if (!email || email.status === 'completed') {
      return { ...base, stage: 'owner_acceptance', status: 'awaiting_owner' }
    }
    return {
      ...base,
      stage: 'owner_email',
      status: email.status === 'dead_letter' ? 'failed' : 'sending',
      error: email.lastError,
    }
  }
  if (offer.status === 'revoked' || offer.status === 'expired') {
    return { ...base, stage: 'owner_acceptance', status: offer.status }
  }
  const provisioning = offer.issueOperationId
    ? await getEnterpriseProvisioningById(offer.issueOperationId)
    : null
  if (!provisioning) {
    // A claim the previous release accepted points at its activation until that starts
    // provisioning; one that stopped retrying needs an admin retry.
    const activation = offer.issueOperationId ? await readActivation(offer.issueOperationId) : null
    if (activation?.status === 'dead_letter') {
      return { ...base, stage: 'activation', status: 'failed', error: activation.lastError }
    }
    return { ...base, stage: 'activation', status: 'activating' }
  }
  const updatedAt = new Date(provisioning.updatedAt).toISOString()
  if (provisioning.status === 'applied') {
    return { ...base, updatedAt, stage: 'complete', status: 'applied' }
  }
  return {
    ...base,
    updatedAt,
    stage: 'stripe_provisioning',
    status: provisioning.status === 'dead_letter' ? 'failed' : 'provisioning',
    error: provisioning.error,
  }
}

/**
 * The email carrying the offer's current link: the newest offer email for its token, or the
 * owner claim's own event when that release sent the link and no resend has replaced it.
 */
async function readOfferEmail(row: SubscriptionOfferRow) {
  const [email] = await db
    .select({ status: outboxEvent.status, lastError: outboxEvent.lastError })
    .from(outboxEvent)
    .where(
      or(
        and(
          eq(outboxEvent.eventType, SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE),
          sql`${outboxEvent.payload}->>'offerId' = ${row.id}`,
          sql`${outboxEvent.payload}->>'tokenHash' = ${row.tokenHash}`
        ),
        and(
          eq(outboxEvent.id, row.id),
          eq(outboxEvent.eventType, ENTERPRISE_OWNER_CLAIM_EVENT_TYPE),
          sql`encode(sha256(convert_to(${outboxEvent.payload}->>'token', 'UTF8')), 'hex') = ${row.tokenHash}`
        )
      )
    )
    .orderBy(desc(outboxEvent.createdAt))
    .limit(1)
  return email ?? null
}

async function readActivation(eventId: string) {
  const [row] = await db
    .select({ status: outboxEvent.status, lastError: outboxEvent.lastError })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.id, eventId),
        eq(outboxEvent.eventType, ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE)
      )
    )
    .limit(1)
  return row ?? null
}

async function readOffer(offerId: string): Promise<SubscriptionOfferRow> {
  const [row] = await db
    .select()
    .from(issuedSubscriptionOffer)
    .where(eq(issuedSubscriptionOffer.id, offerId))
    .limit(1)
  if (!row) throw new IssuedSubscriptionError('Owner invitation not found')
  return row
}

function sameLegacyTerms(row: SubscriptionOfferRow, terms: ReturnType<typeof toPaidOfferTerms>) {
  const invitations = readOfferInvitations(row)
    .map((invitation) => `${invitation.email},${invitation.role},${invitation.permission}`)
    .sort()
    .join(';')
  const requested = terms.invitations
    .map(
      (invitation) =>
        `${normalizeEmail(invitation.email)},${invitation.role},${invitation.permission}`
    )
    .sort()
    .join(';')
  return (
    row.organizationName === terms.organizationName.trim() &&
    row.seats === terms.seats &&
    row.invoiceAmountCents === Math.round(terms.invoiceAmountUsd * 100) &&
    row.billingInterval === terms.billingInterval &&
    row.pausePaymentCollection === terms.pausePaymentCollection &&
    row.usageLimitCredits === terms.usageLimitCredits &&
    row.concurrencyLimit === (terms.concurrencyLimit ?? null) &&
    row.workflowExecutionTimeoutSeconds === (terms.workflowExecutionTimeoutSeconds ?? null) &&
    invitations === requested
  )
}

/**
 * Offers a paid Enterprise plan as the owner claim did: an open offer to the same email on the
 * same terms is returned again, and one on different terms must be revoked first.
 */
export async function createLegacyOwnerClaim(
  input: LegacyOwnerClaimInput,
  actor: SubscriptionOfferActor
): Promise<LegacyOwnerClaimView> {
  const terms = toPaidOfferTerms(input)
  const existing = await findOpenLegacyOffer(input.ownerEmail, terms)
  if (existing) return toLegacyView(existing)
  try {
    const [offer] = await issueSubscriptionOffers({
      offers: [terms],
      actor,
      exclusiveRecipients: true,
    })
    if (!offer) throw new Error('Owner invitation was not persisted')
    return toLegacyView(await readOffer(offer.id))
  } catch (error) {
    if (!(error instanceof SubscriptionOfferRecipientBusyError)) throw error
    // An overlapping request issued first; the same terms reuse its offer.
    const raced = await findOpenLegacyOffer(input.ownerEmail, terms)
    if (raced) return toLegacyView(raced)
    throw error
  }
}

/**
 * The recipient's open paid offer on these terms. Throws when the recipient has an open offer on
 * other terms, which must be revoked first.
 */
async function findOpenLegacyOffer(
  ownerEmail: string,
  terms: ReturnType<typeof toPaidOfferTerms>
): Promise<SubscriptionOfferRow | null> {
  const openOffers = await db
    .select()
    .from(issuedSubscriptionOffer)
    .where(
      and(
        eq(issuedSubscriptionOffer.recipientEmail, normalizeEmail(ownerEmail)),
        eq(issuedSubscriptionOffer.status, 'open'),
        gt(issuedSubscriptionOffer.claimExpiresAt, new Date())
      )
    )
    .orderBy(desc(issuedSubscriptionOffer.createdAt))
    .limit(10)
  for (const row of openOffers) {
    if (row.kind === 'paid' && sameLegacyTerms(row, terms)) return row
  }
  if (openOffers.length > 0) throw new SubscriptionOfferRecipientBusyError()
  return null
}

export async function reviewLegacyOwnerClaim(input: LegacyOwnerClaimInput) {
  const terms = toPaidOfferTerms(input)
  const review = await reviewSubscriptionOffer(terms)
  return {
    ownerEmail: review.recipientEmail,
    organizationName: input.organizationName.trim(),
    activationTiming: 'after_owner_acceptance' as const,
    invoiceAmountUsd: Math.round(input.invoiceAmountUsd * 100) / 100,
    billingInterval: input.billingInterval,
    usageLimitCredits: terms.usageLimitCredits,
    invitations: { requested: review.seats.newInvitationSeats },
    workspaces: { resolvedAtAcceptance: true as const },
    seats: review.seats,
  }
}

/**
 * Paid offers the owner-claim list showed, newest first: open ones still inside their window, and
 * claims the previous release accepted whose activation has not yet started provisioning, so an
 * admin can find and retry one that stopped.
 */
export async function listLegacyOwnerClaims(params: {
  limit: number
  offset: number
}): Promise<{ data: LegacyOwnerClaimView[]; total: number }> {
  const open = and(
    eq(issuedSubscriptionOffer.kind, 'paid'),
    or(
      and(
        eq(issuedSubscriptionOffer.status, 'open'),
        gt(issuedSubscriptionOffer.claimExpiresAt, new Date())
      ),
      and(
        eq(issuedSubscriptionOffer.status, 'claimed'),
        exists(
          db
            .select({ id: outboxEvent.id })
            .from(outboxEvent)
            .where(
              and(
                eq(outboxEvent.id, issuedSubscriptionOffer.issueOperationId),
                eq(outboxEvent.eventType, ENTERPRISE_OWNER_ACTIVATION_EVENT_TYPE)
              )
            )
        )
      )
    )
  )
  const [countRows, rows] = await Promise.all([
    db.select({ value: count() }).from(issuedSubscriptionOffer).where(open),
    db
      .select()
      .from(issuedSubscriptionOffer)
      .where(open)
      .orderBy(desc(issuedSubscriptionOffer.createdAt), desc(issuedSubscriptionOffer.id))
      .limit(params.limit)
      .offset(params.offset),
  ])
  return { data: await Promise.all(rows.map(toLegacyView)), total: countRows[0]?.value ?? 0 }
}

/**
 * The owner claim's retry: an open offer is resent, and a claimed one whose Enterprise issue
 * dead-lettered is retried.
 */
export async function retryLegacyOwnerClaim(
  offerId: string,
  actor: SubscriptionOfferActor
): Promise<LegacyOwnerClaimView> {
  const row = await readOffer(offerId)
  const offer = await getSubscriptionOfferView(offerId)
  if (offer.status === 'open') {
    await resendSubscriptionOffer(offerId, actor)
  } else if (offer.status === 'claimed' && row.issueOperationId) {
    // A claim the old release accepted points at its activation until that starts provisioning.
    const activationRetried = await resetDeadActivation(row.issueOperationId)
    if (activationRetried) {
      await processOutboxEventById(row.issueOperationId, legacyOwnerClaimOutboxHandlers)
    } else {
      const provisioning = await getEnterpriseProvisioningById(row.issueOperationId)
      if (provisioning?.status === 'dead_letter') {
        await retryEnterpriseProvisioning(row.issueOperationId, readOfferActor(row))
      }
    }
  } else if (offer.status !== 'claimed') {
    throw new IssuedSubscriptionError(`Owner invitation is ${offer.status}; create a new one`)
  }
  return toLegacyView(await readOffer(offerId))
}

export async function revokeLegacyOwnerClaim(
  offerId: string,
  actor: SubscriptionOfferActor
): Promise<LegacyOwnerClaimView> {
  await revokeSubscriptionOffer(offerId, actor)
  return toLegacyView(await readOffer(offerId))
}
