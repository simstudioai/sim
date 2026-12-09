import { AuditAction, type AuditActionType, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { subscription } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq, notInArray } from 'drizzle-orm'
import type Stripe from 'stripe'
import { z } from 'zod'
import {
  applySponsorshipStripeTarget,
  cancelSponsoredStripeSubscription,
  carriesSponsorshipCoupon,
  IssuedSubscriptionError,
  isNonterminalSubscriptionStatus,
  metadataRecord,
  metadataString,
  parseSponsorshipEnd,
  releaseContinuedSponsorshipSchedule,
  type SponsorshipPaidPhase,
  type SponsorshipStripeTarget,
} from '@/lib/billing/issued-subscriptions'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { isEnterprise } from '@/lib/billing/plan-helpers'
import { getPlanByName } from '@/lib/billing/plans'
import { SPONSORSHIP_SYNC_EVENT_TYPE } from '@/lib/billing/sponsorships/continuation-events'
import { SPONSORSHIP_LIFECYCLE_METADATA_KEY } from '@/lib/billing/sponsorships/lifecycle-metadata'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import {
  hasUsableSubscriptionStatus,
  isSponsoredSubscription,
  TERMINAL_SUBSCRIPTION_STATUSES,
} from '@/lib/billing/subscriptions/utils'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  enqueueOrReschedulePendingOutboxEvent,
  type OutboxHandler,
} from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'

const logger = createLogger('SponsorshipLifecycle')

/** How many times one sync run re-applies when the lifecycle keeps changing underneath it. */
const MAX_SYNC_PASSES = 5

const isoDate = z.string().datetime({ offset: true })

const continuationSchema = z.object({
  /** An owner's own choice, which the owner may withdraw, or an admin conversion, which they may not. */
  source: z.enum(['owner', 'admin']),
  requestedAt: isoDate,
  requestedByUserId: z.string().nullable(),
  /** The card the owner saved for a Team continuation. */
  card: z
    .object({
      paymentMethodId: z.string().min(1),
      setupSessionId: z.string().min(1),
      label: z.string(),
    })
    .optional(),
  /** The contract an admin converted an Enterprise sponsorship to. */
  contract: z
    .object({
      priceId: z.string().min(1),
      invoiceAmountCents: z.number().int().positive(),
      billingInterval: z.enum(['month', 'year']),
    })
    .optional(),
})

const lifecycleSchema = z.object({
  /** Bumped by every change; the sync handler records the revision it applied. */
  revision: z.number().int().nonnegative(),
  endsAt: isoDate,
  /** The end date the sponsorship was issued with, so a moved date shows as extended. */
  originalEndsAt: isoDate,
  appliedRevision: z.number().int().nonnegative().optional(),
  /** The outbox operation that last applied (or is applying) this lifecycle to Stripe. */
  syncOperationId: z.string().optional(),
  continuation: continuationSchema.nullable(),
  /** Set when an admin ended the sponsorship now; nothing is synced to Stripe after it. */
  endRequestedAt: isoDate.optional(),
  /** Set when the paid phase started; the row is an ordinary paid subscription from then on. */
  continuedAt: isoDate.optional(),
})

export type SponsorshipContinuation = z.infer<typeof continuationSchema>
export type SponsorshipLifecycle = z.infer<typeof lifecycleSchema>
type SubscriptionRow = typeof subscription.$inferSelect

/** A refused lifecycle change, with a message the caller can show as is. */
export class SponsorshipLifecycleError extends OrchestrationError {
  constructor(code: 'not_found' | 'conflict' | 'validation' | 'forbidden', message: string) {
    super(code, message)
    this.name = 'SponsorshipLifecycleError'
  }
}

/**
 * The row's lifecycle, or the one it was issued with when nothing has changed it yet: a Team row
 * records its end in `metadata.sponsorshipEndsAt`, an Enterprise row in the Stripe metadata it
 * copies, and both in `cancelAt`.
 */
export function readSponsorshipLifecycle(row: {
  metadata: unknown
  cancelAt: Date | null
}): SponsorshipLifecycle | null {
  const metadata = metadataRecord(row.metadata)
  const stored = lifecycleSchema.safeParse(metadata[SPONSORSHIP_LIFECYCLE_METADATA_KEY])
  if (stored.success) return stored.data
  const issuedEnd = metadataString(metadata, 'sponsorshipEndsAt') ?? row.cancelAt?.toISOString()
  if (!issuedEnd || !isoDate.safeParse(issuedEnd).success) return null
  return { revision: 0, endsAt: issuedEnd, originalEndsAt: issuedEnd, continuation: null }
}

export type SponsorshipKind = 'team' | 'enterprise'

export function sponsorshipKind(row: { plan: string }): SponsorshipKind {
  return isEnterprise(row.plan) ? 'enterprise' : 'team'
}

interface LockedSponsorship {
  row: SubscriptionRow
  lifecycle: SponsorshipLifecycle
}

/**
 * Locks the organization and its live sponsored row. Refuses a sponsorship still being issued, one
 * an admin already ended, and one whose paid phase already started.
 */
export async function lockLiveSponsorship(
  tx: DbTransaction,
  organizationId: string
): Promise<LockedSponsorship> {
  await acquireOrganizationMutationLock(tx, organizationId)
  const rows = await tx
    .select()
    .from(subscription)
    .where(
      and(
        eq(subscription.referenceId, organizationId),
        notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
      )
    )
    .for('update')
  const row = rows.find(isSponsoredSubscription)
  if (!row) {
    throw new SponsorshipLifecycleError('not_found', 'Organization has no live sponsorship')
  }
  if (!row.stripeSubscriptionId || !hasUsableSubscriptionStatus(row.status)) {
    throw new SponsorshipLifecycleError('conflict', 'The sponsorship is still being issued')
  }
  const lifecycle = readSponsorshipLifecycle(row)
  if (!lifecycle) {
    throw new SponsorshipLifecycleError('conflict', 'The sponsorship has no end date on record')
  }
  if (lifecycle.endRequestedAt) {
    throw new SponsorshipLifecycleError('conflict', 'The sponsorship is already ending')
  }
  if (lifecycle.continuedAt) {
    throw new SponsorshipLifecycleError('conflict', 'The sponsorship already continued on paid')
  }
  return { row, lifecycle }
}

/**
 * Writes the next lifecycle onto the locked row and schedules its sync to Stripe, coalesced with
 * any sync still pending for the same subscription. Returns the sync operation id.
 */
export async function commitSponsorshipLifecycle(
  tx: DbTransaction,
  locked: LockedSponsorship,
  changes: Partial<Pick<SponsorshipLifecycle, 'endsAt' | 'continuation'>>
): Promise<{ lifecycle: SponsorshipLifecycle; operationId: string }> {
  const { row } = locked
  const operationId = await enqueueOrReschedulePendingOutboxEvent(
    tx,
    SPONSORSHIP_SYNC_EVENT_TYPE,
    { subscriptionId: row.id },
    { coalesceOn: { payloadKey: 'subscriptionId', payloadValue: row.id } }
  )
  const lifecycle: SponsorshipLifecycle = {
    ...locked.lifecycle,
    ...changes,
    revision: locked.lifecycle.revision + 1,
    syncOperationId: operationId,
  }
  await tx
    .update(subscription)
    .set({
      metadata: {
        ...metadataRecord(row.metadata),
        sponsorshipEndsAt: lifecycle.endsAt,
        [SPONSORSHIP_LIFECYCLE_METADATA_KEY]: lifecycle,
      },
    })
    .where(eq(subscription.id, row.id))
  return { lifecycle, operationId }
}

export interface SponsorshipAdminActor {
  id: string | null
  name: string
  email: string | null
}

function recordLifecycleAudit(
  actor: SponsorshipAdminActor,
  action: AuditActionType,
  row: SubscriptionRow,
  description: string,
  metadata: Record<string, unknown>
) {
  recordAudit({
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action,
    resourceType: AuditResourceType.SUBSCRIPTION,
    resourceId: row.id,
    description,
    metadata: { organizationId: row.referenceId, plan: row.plan, ...metadata },
  })
}

function parseEnd(endsAt: string): Date {
  try {
    return parseSponsorshipEnd(endsAt)
  } catch (error) {
    if (error instanceof IssuedSubscriptionError) {
      throw new SponsorshipLifecycleError('validation', error.message)
    }
    throw error
  }
}

/** What a continuation shows outside the server: never the saved card's Stripe ids. */
export interface SponsorshipContinuationView {
  source: SponsorshipContinuation['source']
  requestedAt: string
  cardLabel: string | null
  contract?: { invoiceAmountCents: number; billingInterval: 'month' | 'year' }
}

export function toContinuationView(
  continuation: SponsorshipContinuation | null
): SponsorshipContinuationView | null {
  if (!continuation) return null
  return {
    source: continuation.source,
    requestedAt: continuation.requestedAt,
    cardLabel: continuation.card?.label ?? null,
    ...(continuation.contract
      ? {
          contract: {
            invoiceAmountCents: continuation.contract.invoiceAmountCents,
            billingInterval: continuation.contract.billingInterval,
          },
        }
      : {}),
  }
}

export interface SponsorshipChangeResult {
  organizationId: string
  subscriptionId: string
  endsAt: string
  continuation: SponsorshipContinuationView | null
  operationId: string
}

function changeResult(
  row: SubscriptionRow,
  lifecycle: SponsorshipLifecycle,
  operationId: string
): SponsorshipChangeResult {
  return {
    organizationId: row.referenceId,
    subscriptionId: row.id,
    endsAt: lifecycle.endsAt,
    continuation: toContinuationView(lifecycle.continuation),
    operationId,
  }
}

/**
 * Moves a sponsorship's end date, later or earlier (down to one day from now). Moves Stripe's
 * `cancel_at`, or the paid phase's start when the organization is continuing, so the first
 * charge moves with it.
 */
export async function extendSponsorship(input: {
  organizationId: string
  endsAt: string
  actor: SponsorshipAdminActor
}): Promise<SponsorshipChangeResult> {
  const endsAt = parseEnd(input.endsAt).toISOString()
  const { row, previousEndsAt, lifecycle, operationId } = await db.transaction(async (tx) => {
    const locked = await lockLiveSponsorship(tx, input.organizationId)
    const committed = await commitSponsorshipLifecycle(tx, locked, { endsAt })
    return { row: locked.row, previousEndsAt: locked.lifecycle.endsAt, ...committed }
  })
  recordLifecycleAudit(
    input.actor,
    AuditAction.SPONSORSHIP_EXTENDED,
    row,
    `Admin moved the sponsorship of organization ${row.referenceId} to end at ${endsAt}`,
    { previousEndsAt, endsAt, operationId }
  )
  return changeResult(row, lifecycle, operationId)
}

/**
 * Ends a sponsorship now. Stripe cancels the subscription (and any continuation schedule) at
 * once, and its `subscription.deleted` webhook moves the workspaces to the owner as it does for
 * any ended organization plan. Safe to repeat: a retry after a failed Stripe call cancels again.
 */
export async function endSponsorship(input: {
  organizationId: string
  actor: SponsorshipAdminActor
}): Promise<{ organizationId: string; subscriptionId: string }> {
  const row = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, input.organizationId)
    const [locked] = (
      await tx
        .select()
        .from(subscription)
        .where(
          and(
            eq(subscription.referenceId, input.organizationId),
            notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
          )
        )
        .for('update')
    ).filter(isSponsoredSubscription)
    if (!locked) {
      throw new SponsorshipLifecycleError('not_found', 'Organization has no live sponsorship')
    }
    if (!locked.stripeSubscriptionId) {
      throw new SponsorshipLifecycleError('conflict', 'The sponsorship is still being issued')
    }
    const lifecycle = readSponsorshipLifecycle(locked)
    if (lifecycle && !lifecycle.endRequestedAt) {
      await tx
        .update(subscription)
        .set({
          metadata: {
            ...metadataRecord(locked.metadata),
            [SPONSORSHIP_LIFECYCLE_METADATA_KEY]: {
              ...lifecycle,
              endRequestedAt: new Date().toISOString(),
            },
          },
        })
        .where(eq(subscription.id, locked.id))
    }
    return locked
  })
  const stripeSubscriptionId = row.stripeSubscriptionId
  if (!stripeSubscriptionId) throw new Error('Sponsored subscription lost its Stripe id')
  await cancelSponsoredStripeSubscription(requireStripeClient(), stripeSubscriptionId)
  recordLifecycleAudit(
    input.actor,
    AuditAction.SPONSORSHIP_ENDED,
    row,
    `Admin ended the sponsorship of organization ${row.referenceId}`,
    { stripeSubscriptionId }
  )
  return { organizationId: row.referenceId, subscriptionId: row.id }
}

export interface EnterpriseConversionTerms {
  invoiceAmountUsd: number
  billingInterval: 'month' | 'year'
}

/**
 * Converts a sponsorship to a signed contract that starts when the sponsorship ends. An Enterprise
 * sponsorship continues at the contract price, invoiced. A Team sponsorship continues at its
 * catalog price on the card its owner already saved; the conversion makes that choice the
 * admin's, so the owner can no longer withdraw it.
 */
export async function convertSponsorship(input: {
  organizationId: string
  enterprise?: EnterpriseConversionTerms
  actor: SponsorshipAdminActor
}): Promise<SponsorshipChangeResult> {
  const [current] = (
    await db
      .select()
      .from(subscription)
      .where(
        and(
          eq(subscription.referenceId, input.organizationId),
          notInArray(subscription.status, [...TERMINAL_SUBSCRIPTION_STATUSES])
        )
      )
  ).filter(isSponsoredSubscription)
  if (!current) {
    throw new SponsorshipLifecycleError('not_found', 'Organization has no live sponsorship')
  }
  const kind = sponsorshipKind(current)
  if (kind === 'enterprise' && !input.enterprise) {
    throw new SponsorshipLifecycleError(
      'validation',
      'Converting an Enterprise sponsorship needs the contract invoice amount and billing interval'
    )
  }
  if (kind === 'team' && input.enterprise) {
    throw new SponsorshipLifecycleError(
      'validation',
      'A Team sponsorship converts at its catalog price; contract terms apply only to Enterprise'
    )
  }

  const contract =
    kind === 'enterprise' && input.enterprise
      ? await createContractPrice(current, input.enterprise)
      : undefined

  const { row, lifecycle, operationId } = await db.transaction(async (tx) => {
    const locked = await lockLiveSponsorship(tx, input.organizationId)
    if (locked.row.id !== current.id) {
      throw new SponsorshipLifecycleError('conflict', 'The sponsorship changed; try again')
    }
    const existing = locked.lifecycle.continuation
    let continuation: SponsorshipContinuation
    if (contract) {
      continuation = {
        source: 'admin',
        requestedAt: new Date().toISOString(),
        requestedByUserId: input.actor.id,
        contract,
      }
    } else {
      if (!existing?.card) {
        throw new SponsorshipLifecycleError(
          'conflict',
          'The owner has not added a card to continue on; a Team sponsorship converts on the owner’s card'
        )
      }
      continuation = { ...existing, source: 'admin' }
    }
    const committed = await commitSponsorshipLifecycle(tx, locked, { continuation })
    return { row: locked.row, ...committed }
  })
  recordLifecycleAudit(
    input.actor,
    AuditAction.SPONSORSHIP_CONVERTED,
    row,
    `Admin converted the sponsorship of organization ${row.referenceId} to paid from ${lifecycle.endsAt}`,
    {
      endsAt: lifecycle.endsAt,
      operationId,
      ...(contract
        ? {
            invoiceAmountCents: contract.invoiceAmountCents,
            billingInterval: contract.billingInterval,
          }
        : {}),
    }
  )
  return changeResult(row, lifecycle, operationId)
}

/**
 * The Stripe price an Enterprise contract continues at, on the sponsorship's own product. The
 * idempotency key is the terms, so a repeated conversion reuses the price it created.
 */
async function createContractPrice(
  row: SubscriptionRow,
  terms: EnterpriseConversionTerms
): Promise<NonNullable<SponsorshipContinuation['contract']>> {
  const invoiceAmountCents = Math.round(terms.invoiceAmountUsd * 100)
  if (!Number.isInteger(invoiceAmountCents) || invoiceAmountCents < 1) {
    throw new SponsorshipLifecycleError('validation', 'Invoice amount must be at least one cent')
  }
  if (!row.stripeSubscriptionId) {
    throw new SponsorshipLifecycleError('conflict', 'The sponsorship is still being issued')
  }
  const stripe = requireStripeClient()
  const live = await stripe.subscriptions.retrieve(row.stripeSubscriptionId)
  const product = live.items.data[0]?.price.product
  const productId = typeof product === 'string' ? product : product?.id
  if (!productId) throw new Error('Sponsored Enterprise subscription has no product')
  const price = await stripe.prices.create(
    {
      product: productId,
      currency: 'usd',
      unit_amount: invoiceAmountCents,
      recurring: { interval: terms.billingInterval, interval_count: 1 },
      metadata: { purpose: 'sponsorship-conversion', subscriptionId: row.id },
    },
    {
      idempotencyKey: `sponsorship-convert:${row.id}:${invoiceAmountCents}:${terms.billingInterval}`,
    }
  )
  return { priceId: price.id, invoiceAmountCents, billingInterval: terms.billingInterval }
}

/** Keys the paid phase writes onto the Stripe subscription; an empty string unsets a key. */
function paidPhaseMetadata(lifecycle: SponsorshipLifecycle): Record<string, string> {
  return { sponsored: '', sponsorshipEndsAt: '', continuedFromSponsorshipAt: lifecycle.endsAt }
}

function buildPaidPhase(
  row: SubscriptionRow,
  lifecycle: SponsorshipLifecycle
): SponsorshipPaidPhase | null {
  const continuation = lifecycle.continuation
  if (!continuation) return null
  if (sponsorshipKind(row) === 'enterprise') {
    const contract = continuation.contract
    if (!contract) throw new Error('An Enterprise continuation must carry its contract')
    const metadata = metadataRecord(row.metadata)
    return {
      priceId: contract.priceId,
      quantity: 1,
      collection: { kind: 'invoice' },
      interval: contract.billingInterval,
      metadata: {
        ...paidPhaseMetadata(lifecycle),
        invoiceAmountCents: String(contract.invoiceAmountCents),
        // The reconciler requires the reporting interval to match the price's.
        ...(typeof metadata.reportingPeriodInterval === 'string'
          ? { reportingPeriodInterval: contract.billingInterval }
          : {}),
      },
    }
  }
  const card = continuation.card
  if (!card) throw new Error('A Team continuation must carry the owner’s card')
  const priceId = getPlanByName(row.plan)?.priceId
  if (!priceId) throw new Error(`No Stripe price is configured for plan ${row.plan}`)
  return {
    priceId,
    quantity: row.seats ?? 1,
    collection: { kind: 'card', paymentMethodId: card.paymentMethodId },
    interval: 'month',
    metadata: paidPhaseMetadata(lifecycle),
  }
}

function buildStripeTarget(
  row: SubscriptionRow,
  lifecycle: SponsorshipLifecycle
): SponsorshipStripeTarget {
  return {
    endsAt: new Date(lifecycle.endsAt),
    paid: buildPaidPhase(row, lifecycle),
    metadata: { sponsorshipEndsAt: lifecycle.endsAt },
  }
}

const syncPayloadSchema = z.object({ subscriptionId: z.string().min(1) })

/**
 * Applies the row's lifecycle to Stripe, then records the revision it applied. When the lifecycle
 * changed while Stripe was being written, it applies again, so the last change always lands.
 *
 * It applies even when the latest revision is already recorded as applied. The outbox can run a
 * new event while an older one is still writing Stripe, so an older write can land after a newer
 * one was recorded; the older worker then sees the newer revision and must write it again rather
 * than trust the record, and a retry after that worker crashed must too. Applying reads Stripe
 * first, so a run with nothing to change costs reads and no meaningful writes.
 */
export const syncSponsorshipInStripe: OutboxHandler<unknown> = async (rawPayload, context) => {
  const payload = syncPayloadSchema.safeParse(rawPayload)
  if (!payload.success) throw new Error('Invalid sponsorship sync payload')
  const { subscriptionId } = payload.data
  const stripe = requireStripeClient()

  for (let pass = 0; pass < MAX_SYNC_PASSES; pass++) {
    const [row] = await db
      .select()
      .from(subscription)
      .where(eq(subscription.id, subscriptionId))
      .limit(1)
    const lifecycle = row ? readSponsorshipLifecycle(row) : null
    if (
      !row?.stripeSubscriptionId ||
      !lifecycle ||
      !isSponsoredSubscription(row) ||
      !isNonterminalSubscriptionStatus(row.status) ||
      lifecycle.endRequestedAt ||
      lifecycle.continuedAt
    ) {
      logger.info('Sponsorship sync has nothing to apply', { subscriptionId })
      return
    }
    const outcome = await applySponsorshipStripeTarget(
      stripe,
      row.stripeSubscriptionId,
      buildStripeTarget(row, lifecycle)
    )

    const recorded = await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, row.referenceId)
      const [current] = await tx
        .select()
        .from(subscription)
        .where(eq(subscription.id, subscriptionId))
        .for('update')
        .limit(1)
      const currentLifecycle = current ? readSponsorshipLifecycle(current) : null
      if (!current || currentLifecycle?.revision !== lifecycle.revision) return false
      await tx
        .update(subscription)
        .set({
          metadata: {
            ...metadataRecord(current.metadata),
            [SPONSORSHIP_LIFECYCLE_METADATA_KEY]: {
              ...currentLifecycle,
              appliedRevision: lifecycle.revision,
            },
          },
        })
        .where(eq(subscription.id, subscriptionId))
      return true
    })
    logger.info('Applied sponsorship lifecycle to Stripe', {
      subscriptionId,
      eventId: context.eventId,
      revision: lifecycle.revision,
      outcome,
      recorded,
    })
    if (recorded) return
  }
  throw new Error('Sponsorship lifecycle kept changing during sync; retrying')
}

export const sponsorshipLifecycleOutboxHandlers = {
  [SPONSORSHIP_SYNC_EVENT_TYPE]: syncSponsorshipInStripe,
}

/**
 * The webhook branch for a sponsorship whose paid phase started: Stripe dropped the coupon and
 * cleared `sponsored` from its metadata. The row stops being sponsored and records when it
 * continued, so overage billing, seat changes and the usual dunning apply from then on. This is the
 * only writer that clears a sponsorship. An Enterprise row already copied the cleared metadata
 * from Stripe; it only records the continuation here.
 */
export async function handleSponsorshipContinuationStarted(event: Stripe.Event): Promise<void> {
  if (event.type !== 'customer.subscription.updated') return
  const stripeSubscriptionId = (event.data.object as Stripe.Subscription).id
  const [row] = await db
    .select()
    .from(subscription)
    .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    .limit(1)
  const lifecycle = row ? readSponsorshipLifecycle(row) : null
  if (!row || !lifecycle?.continuation || lifecycle.continuedAt || lifecycle.endRequestedAt) return

  const live = await requireStripeClient().subscriptions.retrieve(stripeSubscriptionId, {
    expand: ['discounts'],
  })
  if (carriesSponsorshipCoupon(live) || live.metadata?.sponsored === 'true') return
  // Before the row changes, so a retry after a failed release still releases.
  const releasedSchedule = await releaseContinuedSponsorshipSchedule(requireStripeClient(), live)

  const continuedAt = new Date().toISOString()
  const changed = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, row.referenceId)
    const [current] = await tx
      .select()
      .from(subscription)
      .where(eq(subscription.id, row.id))
      .for('update')
      .limit(1)
    const currentLifecycle = current ? readSponsorshipLifecycle(current) : null
    if (!current || !currentLifecycle?.continuation || currentLifecycle.continuedAt) return false
    // A Team's limit needs no change: its sponsorship already held it at the allowance plus
    // prepaid credit, which is where a fresh paid Team starts, and closing the last sponsored
    // period spends that credit as sponsored (`continuedFromSponsorshipAt` tells cycle close).
    const { sponsored, sponsorshipEndsAt, ...rest } = metadataRecord(current.metadata)
    await tx
      .update(subscription)
      .set({
        metadata: {
          ...rest,
          continuedFromSponsorshipAt: currentLifecycle.endsAt,
          [SPONSORSHIP_LIFECYCLE_METADATA_KEY]: { ...currentLifecycle, continuedAt },
        },
      })
      .where(eq(subscription.id, current.id))
    return true
  })
  if (changed) {
    logger.info('Sponsorship continued on paid', {
      subscriptionId: row.id,
      organizationId: row.referenceId,
      stripeSubscriptionId,
      releasedSchedule,
    })
  }
}
