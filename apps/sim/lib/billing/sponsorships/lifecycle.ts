import { AuditAction, type AuditActionType, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import {
  type SponsorshipContinuationRecord,
  subscription,
  subscriptionSponsorship,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toRecord } from '@sim/utils/object'
import { eq } from 'drizzle-orm'
import type Stripe from 'stripe'
import { z } from 'zod'
import {
  applySponsorshipStripeTarget,
  assertSponsorshipLength,
  cancelSponsoredStripeSubscription,
  carriesSponsorshipCoupon,
  IssuedSubscriptionError,
  isNonterminalSubscriptionStatus,
  parseSponsorshipEnd,
  releaseContinuedSponsorshipSchedule,
  type SponsorshipPaidPhase,
  type SponsorshipStripeTarget,
  stripeHoldsSponsorshipTarget,
} from '@/lib/billing/issued-subscriptions'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { getPlanByName } from '@/lib/billing/plans'
import {
  SPONSORSHIP_END_EVENT_TYPE,
  SPONSORSHIP_SYNC_EVENT_TYPE,
} from '@/lib/billing/sponsorships/constants'
import {
  type LiveSponsorship,
  type SubscriptionSponsorship,
  selectLiveSponsorship,
  selectSponsorship,
  sponsorshipKind,
} from '@/lib/billing/sponsorships/records'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { hasUsableSubscriptionStatus } from '@/lib/billing/subscriptions/utils'
import {
  assertSponsorshipStripeLeaseHeld,
  SponsorshipStripeBusyError,
  withSponsorshipStripeLease,
} from '@/lib/billing/webhooks/enterprise-reconciliation-lease'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  deferOutboxHandler,
  enqueueOrReschedulePendingOutboxEvent,
  type OutboxHandler,
  OutboxPermanentError,
} from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'

const logger = createLogger('SponsorshipLifecycle')

/** How many times one sync run re-applies when the lifecycle keeps changing underneath it. */
const MAX_SYNC_PASSES = 5
/** How long a sync waits before retrying when another write of the same terms is under way. */
const SYNC_BUSY_BACKOFF_MS = 5_000

export type SponsorshipContinuation = SponsorshipContinuationRecord
type SubscriptionRow = typeof subscription.$inferSelect

/** A refused lifecycle change, with a message the caller can show as is. */
export class SponsorshipLifecycleError extends OrchestrationError {
  constructor(code: 'not_found' | 'conflict' | 'validation' | 'forbidden', message: string) {
    super(code, message)
    this.name = 'SponsorshipLifecycleError'
  }
}

/**
 * The least time before the end date in which a sponsorship's lifecycle can still change, so the
 * change is in Stripe before the sponsored phase ends. Past it, Stripe may already be running the
 * paid phase, which a rewritten schedule would put back on the sponsorship coupon.
 */
const MIN_CHANGE_WINDOW_MS = 60 * 60 * 1000

/**
 * Locks the organization, its live sponsorship and the subscription it sponsors. Refuses a
 * sponsorship still being issued, one an admin already ended, and one ending within
 * {@link MIN_CHANGE_WINDOW_MS}.
 */
export async function lockLiveSponsorship(
  tx: DbTransaction,
  organizationId: string
): Promise<LiveSponsorship> {
  await acquireOrganizationMutationLock(tx, organizationId)
  const live = await selectLiveSponsorship(tx, organizationId, { forUpdate: true })
  if (!live) {
    throw new SponsorshipLifecycleError('not_found', 'Organization has no live sponsorship')
  }
  assertSponsorshipChangeable(live)
  return live
}

/**
 * Refuses a change to a sponsorship still being issued, one an admin already ended, and one
 * ending within {@link MIN_CHANGE_WINDOW_MS}, whose Stripe terms may already be the paid phase's.
 */
function assertSponsorshipChangeable(live: LiveSponsorship): void {
  if (
    !live.subscription.stripeSubscriptionId ||
    !hasUsableSubscriptionStatus(live.subscription.status)
  ) {
    throw new SponsorshipLifecycleError('conflict', 'The sponsorship is still being issued')
  }
  if (live.sponsorship.endRequestedAt) {
    throw new SponsorshipLifecycleError('conflict', 'The sponsorship is already ending')
  }
  if (live.sponsorship.endsAt.getTime() - Date.now() < MIN_CHANGE_WINDOW_MS) {
    throw new SponsorshipLifecycleError(
      'conflict',
      'The sponsorship ends within the hour; contact support to change how it ends'
    )
  }
}

/**
 * Schedules the sync that makes the subscription's Stripe terms match its sponsorship, coalesced
 * with any sync still pending for it. The sync reads the sponsorship when it runs and records the
 * revision it applied, so a later change is never overwritten with older terms. Returns the sync
 * operation id.
 */
export async function scheduleSponsorshipSync(
  tx: DbTransaction,
  subscriptionId: string
): Promise<string> {
  return enqueueOrReschedulePendingOutboxEvent(
    tx,
    SPONSORSHIP_SYNC_EVENT_TYPE,
    { subscriptionId },
    { coalesceOn: { payloadKey: 'subscriptionId', payloadValue: subscriptionId } }
  )
}

/**
 * Records an admin's seat change on a live sponsorship, under the organization lock the caller
 * holds: the sponsorship's seats are its cap, and the only writer of them after the issue. Moves
 * the revision and schedules the sync so Stripe follows. Refuses the change as the lifecycle
 * lock does when the sponsorship is ending or nearly over. Returns false when the subscription
 * has no live sponsorship.
 */
export async function recordSponsorshipSeatsTx(
  tx: DbTransaction,
  subscriptionId: string,
  seats: number
): Promise<boolean> {
  const [live] = await tx
    .select({ subscription, sponsorship: subscriptionSponsorship })
    .from(subscriptionSponsorship)
    .innerJoin(subscription, eq(subscription.id, subscriptionSponsorship.subscriptionId))
    .where(eq(subscriptionSponsorship.subscriptionId, subscriptionId))
    .for('update')
    .limit(1)
  if (!live || live.sponsorship.continuedAt) return false
  assertSponsorshipChangeable(live)
  const current = live.sponsorship
  if (current.seats === seats) return true
  await tx
    .update(subscriptionSponsorship)
    .set({ seats, revision: current.revision + 1, updatedAt: new Date() })
    .where(eq(subscriptionSponsorship.subscriptionId, subscriptionId))
  await scheduleSponsorshipSync(tx, subscriptionId)
  return true
}

/**
 * Writes the next lifecycle onto the locked sponsorship and schedules its sync to Stripe,
 * coalesced with any sync still pending for the same subscription. Returns the sync operation id.
 */
export async function commitSponsorshipLifecycle(
  tx: DbTransaction,
  locked: LiveSponsorship,
  changes: { endsAt?: Date; continuation?: SponsorshipContinuation | null }
): Promise<{ sponsorship: SubscriptionSponsorship; operationId: string }> {
  const subscriptionId = locked.subscription.id
  const operationId = await scheduleSponsorshipSync(tx, subscriptionId)
  const [sponsorship] = await tx
    .update(subscriptionSponsorship)
    .set({ ...changes, revision: locked.sponsorship.revision + 1, updatedAt: new Date() })
    .where(eq(subscriptionSponsorship.subscriptionId, subscriptionId))
    .returning()
  if (!sponsorship) throw new Error('Locked sponsorship disappeared')
  return { sponsorship, operationId }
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
  sponsorship: SubscriptionSponsorship,
  operationId: string
): SponsorshipChangeResult {
  return {
    organizationId: row.referenceId,
    subscriptionId: row.id,
    endsAt: sponsorship.endsAt.toISOString(),
    continuation: toContinuationView(sponsorship.continuation),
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
  const endsAtDate = parseEnd(input.endsAt)
  const endsAt = endsAtDate.toISOString()
  const { row, previousEndsAt, sponsorship, operationId } = await db.transaction(async (tx) => {
    const locked = await lockLiveSponsorship(tx, input.organizationId)
    try {
      assertSponsorshipLength(endsAtDate, locked.sponsorship.createdAt)
    } catch (error) {
      if (error instanceof IssuedSubscriptionError) {
        throw new SponsorshipLifecycleError('validation', error.message)
      }
      throw error
    }
    const committed = await commitSponsorshipLifecycle(tx, locked, { endsAt: endsAtDate })
    return {
      row: locked.subscription,
      previousEndsAt: locked.sponsorship.endsAt.toISOString(),
      ...committed,
    }
  })
  recordLifecycleAudit(
    input.actor,
    AuditAction.SPONSORSHIP_EXTENDED,
    row,
    `Admin moved the sponsorship of organization ${row.referenceId} to end at ${endsAt}`,
    { previousEndsAt, endsAt, operationId }
  )
  return changeResult(row, sponsorship, operationId)
}

/**
 * Ends a sponsorship now: records the end request and, in the same transaction, the outbox event
 * that cancels the Stripe subscription (and any continuation schedule), which retries until
 * Stripe has it. Stripe's `subscription.deleted` webhook then moves the workspaces to the owner as
 * it does for any ended organization plan. Safe to repeat: the cancel event is coalesced.
 */
export async function endSponsorship(input: {
  organizationId: string
  actor: SponsorshipAdminActor
}): Promise<{
  organizationId: string
  subscriptionId: string
  status: 'ending'
  operationId: string
}> {
  const { row, operationId } = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, input.organizationId)
    const locked = await selectLiveSponsorship(tx, input.organizationId, { forUpdate: true })
    if (!locked) {
      throw new SponsorshipLifecycleError('not_found', 'Organization has no live sponsorship')
    }
    if (!locked.subscription.stripeSubscriptionId) {
      throw new SponsorshipLifecycleError('conflict', 'The sponsorship is still being issued')
    }
    if (!locked.sponsorship.endRequestedAt) {
      const now = new Date()
      await tx
        .update(subscriptionSponsorship)
        .set({ endRequestedAt: now, updatedAt: now })
        .where(eq(subscriptionSponsorship.subscriptionId, locked.subscription.id))
    }
    const scheduled = await scheduleSponsorshipEnd(tx, locked.subscription.id)
    return { row: locked.subscription, operationId: scheduled }
  })
  recordLifecycleAudit(
    input.actor,
    AuditAction.SPONSORSHIP_ENDED,
    row,
    `Admin ended the sponsorship of organization ${row.referenceId}`,
    { stripeSubscriptionId: row.stripeSubscriptionId, operationId }
  )
  return {
    organizationId: row.referenceId,
    subscriptionId: row.id,
    status: 'ending',
    operationId,
  }
}

/**
 * Schedules the outbox event that cancels an ended sponsorship's Stripe subscription, coalesced
 * with one still pending, so repeating an end or re-ensuring it enqueues one cancel.
 */
async function scheduleSponsorshipEnd(tx: DbTransaction, subscriptionId: string): Promise<string> {
  return enqueueOrReschedulePendingOutboxEvent(
    tx,
    SPONSORSHIP_END_EVENT_TYPE,
    { subscriptionId },
    { coalesceOn: { payloadKey: 'subscriptionId', payloadValue: subscriptionId } }
  )
}

const endPayloadSchema = z.object({ subscriptionId: z.string().min(1) })

/**
 * Cancels the Stripe subscription of a sponsorship an admin ended, and voids what Stripe invoiced
 * for a paid phase that started anyway, under the sponsorship lease: the only writer of both.
 * Retries through the outbox until Stripe has them; defers while another write of the
 * sponsorship's terms holds the lease. A subscription already ended is only checked for invoices.
 */
export const cancelEndedSponsorshipInStripe: OutboxHandler<unknown> = async (
  rawPayload,
  context
) => {
  const payload = endPayloadSchema.safeParse(rawPayload)
  if (!payload.success) throw new Error('Invalid sponsorship end payload')
  const { subscriptionId } = payload.data
  const read = await readSyncState(subscriptionId)
  const stripeSubscriptionId = read?.row.stripeSubscriptionId
  if (!read?.sponsorship.endRequestedAt || !stripeSubscriptionId) {
    logger.info('Sponsorship end has nothing to cancel', { subscriptionId })
    return
  }
  try {
    await withSponsorshipStripeLease(stripeSubscriptionId, async () => {
      const stripe = requireStripeClient()
      const live = await stripe.subscriptions.retrieve(stripeSubscriptionId, {
        expand: ['discounts'],
      })
      await cancelSponsoredStripeSubscription(stripe, stripeSubscriptionId)
      await voidPaidPhaseInvoices(stripe, {
        subscriptionId,
        stripeSubscriptionId,
        sponsoredUntil: sponsoredPhaseEndInStripe(live, read.sponsorship.endsAt),
      })
    })
  } catch (error) {
    if (!(error instanceof SponsorshipStripeBusyError)) throw error
    return deferOutboxHandler(error.message, SYNC_BUSY_BACKOFF_MS)
  }
  logger.info('Cancelled an ended sponsorship in Stripe', {
    subscriptionId,
    stripeSubscriptionId,
    eventId: context.eventId,
  })
}

/**
 * Where Stripe ended the sponsored phase: the recorded end date, or the paid phase's start when
 * Stripe already started it earlier (an extension that never reached Stripe).
 */
function sponsoredPhaseEndInStripe(live: Stripe.Subscription, endsAt: Date): Date {
  if (carriesSponsorshipCoupon(live) || live.metadata?.sponsored === 'true') return endsAt
  const start = paidPhaseStart(live)
  return start && start.getTime() < endsAt.getTime() ? start : endsAt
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
  const live = await selectLiveSponsorship(db, input.organizationId)
  if (!live) {
    throw new SponsorshipLifecycleError('not_found', 'Organization has no live sponsorship')
  }
  const current = live.subscription
  const kind = sponsorshipKind(live.sponsorship)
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

  const { row, sponsorship, operationId } = await db.transaction(async (tx) => {
    const locked = await lockLiveSponsorship(tx, input.organizationId)
    if (locked.subscription.id !== current.id) {
      throw new SponsorshipLifecycleError('conflict', 'The sponsorship changed; try again')
    }
    const existing = locked.sponsorship.continuation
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
    return { row: locked.subscription, ...committed }
  })
  const endsAt = sponsorship.endsAt.toISOString()
  recordLifecycleAudit(
    input.actor,
    AuditAction.SPONSORSHIP_CONVERTED,
    row,
    `Admin converted the sponsorship of organization ${row.referenceId} to paid from ${endsAt}`,
    {
      endsAt,
      operationId,
      ...(contract
        ? {
            invoiceAmountCents: contract.invoiceAmountCents,
            billingInterval: contract.billingInterval,
          }
        : {}),
    }
  )
  return changeResult(row, sponsorship, operationId)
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
function paidPhaseMetadata(sponsorship: SubscriptionSponsorship): Record<string, string> {
  return {
    sponsored: '',
    sponsorshipEndsAt: '',
    continuedFromSponsorshipAt: sponsorship.endsAt.toISOString(),
  }
}

function buildPaidPhase(
  row: SubscriptionRow,
  sponsorship: SubscriptionSponsorship
): SponsorshipPaidPhase | null {
  const continuation = sponsorship.continuation
  if (!continuation) return null
  if (sponsorshipKind(sponsorship) === 'enterprise') {
    const contract = continuation.contract
    if (!contract) throw new Error('An Enterprise continuation must carry its contract')
    const metadata = toRecord(row.metadata)
    return {
      priceId: contract.priceId,
      quantity: 1,
      collection: { kind: 'invoice' },
      interval: contract.billingInterval,
      metadata: {
        ...paidPhaseMetadata(sponsorship),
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
    // The seats the owner saw and agreed to pay for: the sponsorship's, which the row follows.
    quantity: sponsorship.seats,
    collection: { kind: 'card', paymentMethodId: card.paymentMethodId },
    interval: 'month',
    metadata: paidPhaseMetadata(sponsorship),
  }
}

function buildStripeTarget(
  row: SubscriptionRow,
  sponsorship: SubscriptionSponsorship
): SponsorshipStripeTarget {
  return {
    endsAt: sponsorship.endsAt,
    // An Enterprise pilot is billed one contract unit; its seats live in its metadata.
    seats: sponsorshipKind(sponsorship) === 'enterprise' ? 1 : sponsorship.seats,
    paid: buildPaidPhase(row, sponsorship),
    metadata: { sponsorshipEndsAt: sponsorship.endsAt.toISOString() },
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

  const first = await readSyncState(subscriptionId)
  const stripeSubscriptionId = first?.row.stripeSubscriptionId
  if (!stripeSubscriptionId) {
    logger.info('Sponsorship sync has nothing to apply', { subscriptionId })
    return
  }

  for (let pass = 0; pass < MAX_SYNC_PASSES; pass++) {
    // Every write of a sponsorship's Stripe terms holds this lease, so the paid phase starting or
    // an end now cannot land between the checks below and the write. While another writer holds
    // it, the event is deferred: that writer re-reads the latest revision before it finishes.
    let result: 'skipped' | 'recorded' | 'changed'
    try {
      result = await withSponsorshipStripeLease(stripeSubscriptionId, async (lease) => {
        const read = await readSyncState(subscriptionId)
        if (
          !read ||
          read.row.stripeSubscriptionId !== stripeSubscriptionId ||
          !isNonterminalSubscriptionStatus(read.row.status) ||
          read.sponsorship.endRequestedAt ||
          read.sponsorship.continuedAt
        ) {
          logger.info('Sponsorship sync has nothing to apply', { subscriptionId })
          return 'skipped' as const
        }
        const { row, sponsorship } = read
        // Once the end date passed, or the coupon is gone, the paid phase owns the subscription: a
        // rewritten schedule would put it back on the sponsorship coupon. A change that never
        // reached Stripe by then is lost, which is reported, never treated as done.
        const tooLate =
          sponsorship.endsAt.getTime() <= Date.now() ||
          !carriesSponsorshipCoupon(
            await stripe.subscriptions.retrieve(stripeSubscriptionId, { expand: ['discounts'] })
          )
        if (tooLate) {
          if (sponsorship.revision > sponsorship.appliedRevision) {
            logger.error('Sponsorship change never reached Stripe before the sponsorship ended', {
              subscriptionId,
              revision: sponsorship.revision,
              appliedRevision: sponsorship.appliedRevision,
            })
            throw new OutboxPermanentError(
              `Sponsorship change ${sponsorship.revision} of ${subscriptionId} reached Stripe too late`
            )
          }
          logger.info('Sponsorship sync has nothing left to apply', { subscriptionId })
          return 'skipped' as const
        }
        const target = buildStripeTarget(row, sponsorship)
        const outcome = await applySponsorshipStripeTarget(stripe, stripeSubscriptionId, target)
        // Recorded only once Stripe shows the terms, whatever the writes above returned.
        if (!(await stripeHoldsSponsorshipTarget(stripe, stripeSubscriptionId, target))) {
          throw new Error(`Stripe does not yet hold the sponsorship terms of ${subscriptionId}`)
        }

        const recorded = await db.transaction(async (tx) => {
          await acquireOrganizationMutationLock(tx, row.referenceId)
          await assertSponsorshipStripeLeaseHeld(tx, lease)
          const current = await selectSponsorship(tx, subscriptionId, { forUpdate: true })
          if (current?.revision !== sponsorship.revision) return false
          await tx
            .update(subscriptionSponsorship)
            .set({ appliedRevision: sponsorship.revision, updatedAt: new Date() })
            .where(eq(subscriptionSponsorship.subscriptionId, subscriptionId))
          return true
        })
        logger.info('Applied sponsorship lifecycle to Stripe', {
          subscriptionId,
          eventId: context.eventId,
          revision: sponsorship.revision,
          outcome,
          recorded,
        })
        return recorded ? ('recorded' as const) : ('changed' as const)
      })
    } catch (error) {
      if (!(error instanceof SponsorshipStripeBusyError)) throw error
      logger.info('Sponsorship sync deferred behind another Stripe write', { subscriptionId })
      return deferOutboxHandler(error.message, SYNC_BUSY_BACKOFF_MS)
    }
    if (result !== 'changed') return
  }
  throw new Error('Sponsorship lifecycle kept changing during sync; retrying')
}

async function readSyncState(subscriptionId: string) {
  const [read] = await db
    .select({ row: subscription, sponsorship: subscriptionSponsorship })
    .from(subscription)
    .innerJoin(subscriptionSponsorship, eq(subscriptionSponsorship.subscriptionId, subscription.id))
    .where(eq(subscription.id, subscriptionId))
    .limit(1)
  return read ?? null
}

export const sponsorshipLifecycleOutboxHandlers = {
  [SPONSORSHIP_SYNC_EVENT_TYPE]: syncSponsorshipInStripe,
  [SPONSORSHIP_END_EVENT_TYPE]: cancelEndedSponsorshipInStripe,
}

/**
 * The sponsored phase's actual end once Stripe started the paid phase: the start of the
 * subscription's current period, which the paid phase opened. It can be earlier than the recorded
 * end date when an extension never reached Stripe.
 */
function paidPhaseStart(live: Stripe.Subscription): Date | null {
  const start = live.items.data[0]?.current_period_start
  return start ? new Date(start * 1000) : null
}

/** Whether the paid phase began on an earlier second than the recorded end date. */
function endedEarlier(actualEnd: Date | null, endsAt: Date): actualEnd is Date {
  return (
    actualEnd !== null &&
    Math.floor(actualEnd.getTime() / 1000) < Math.floor(endsAt.getTime() / 1000)
  )
}

/**
 * Voids what Stripe invoiced for the paid phase of a sponsorship that is ending: an invoice
 * for a period starting at or after the sponsored phase's end. Stripe deletes only one-off
 * drafts and voids only finalized invoices, so a subscription's draft is finalized without
 * automatic collection, then voided; an open one is voided; a paid one is logged for a manual
 * refund review, never refunded here. Reads Stripe first, so repeating it changes nothing.
 */
async function voidPaidPhaseInvoices(
  stripe: Stripe,
  params: { subscriptionId: string; stripeSubscriptionId: string; sponsoredUntil: Date }
): Promise<void> {
  const until = Math.floor(params.sponsoredUntil.getTime() / 1000)
  const invoices = await stripe.invoices.list({
    subscription: params.stripeSubscriptionId,
    limit: 20,
  })
  for (const invoice of invoices.data) {
    const paidPeriod = invoice.lines.data.some((line) => line.period.start >= until)
    if (!paidPeriod || !invoice.id) continue
    const settled = await voidPaidPhaseInvoice(stripe, invoice.id, invoice)
    if (settled.status === 'paid' && settled.total > 0) {
      logger.error('Paid phase charged after the sponsorship was ended; review for a refund', {
        subscriptionId: params.subscriptionId,
        stripeSubscriptionId: params.stripeSubscriptionId,
        invoiceId: invoice.id,
      })
    }
  }
}

/**
 * Takes one invoice to void from whatever state it is in: a draft is finalized with
 * `auto_advance: false` (so Stripe neither charges nor sends it), then voided. A finalize or void
 * that fails because another writer moved the invoice first converges on its state as read
 * again. Returns the invoice as it ended up; a paid one is left as it is.
 */
async function voidPaidPhaseInvoice(
  stripe: Stripe,
  invoiceId: string,
  invoice: Stripe.Invoice
): Promise<Stripe.Invoice> {
  let current = invoice
  if (current.status === 'draft') {
    try {
      current = await stripe.invoices.finalizeInvoice(invoiceId, { auto_advance: false })
    } catch (error) {
      current = await stripe.invoices.retrieve(invoiceId)
      if (current.status === 'draft') throw error
    }
  }
  if (current.status === 'open' || current.status === 'uncollectible') {
    try {
      current = await stripe.invoices.voidInvoice(invoiceId)
    } catch (error) {
      current = await stripe.invoices.retrieve(invoiceId)
      if (current.status === 'open' || current.status === 'uncollectible') throw error
    }
  }
  return current
}

/**
 * A paid phase Stripe started for a sponsorship that is not continuing (an admin ended it, or a
 * withdraw never reached Stripe) is not a continuation: the end is recorded if it was not, and its
 * end event ensured, which cancels the subscription and voids what Stripe invoiced for the paid
 * phase ({@link cancelEndedSponsorshipInStripe}).
 */
async function endInsteadOfContinuing(
  row: { id: string; referenceId: string },
  stripeSubscriptionId: string
): Promise<void> {
  const operationId = await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, row.referenceId)
    const current = await selectSponsorship(tx, row.id, { forUpdate: true })
    if (!current?.endRequestedAt) {
      const now = new Date()
      await tx
        .update(subscriptionSponsorship)
        .set({ endRequestedAt: now, updatedAt: now })
        .where(eq(subscriptionSponsorship.subscriptionId, row.id))
    }
    return scheduleSponsorshipEnd(tx, row.id)
  })
  logger.info('Kept a sponsorship that is not continuing from going on paid', {
    subscriptionId: row.id,
    stripeSubscriptionId,
    endOperationId: operationId,
  })
}

/**
 * The webhook branch for a sponsorship whose paid phase started: Stripe dropped the coupon and
 * cleared `sponsored` from its metadata. The sponsorship records when it continued, so the
 * subscription stops being sponsored and overage billing, seat changes and the usual dunning apply
 * from then on. This is the only writer that ends a sponsorship's hold on its subscription.
 */
export async function handleSponsorshipContinuationStarted(event: Stripe.Event): Promise<void> {
  if (event.type !== 'customer.subscription.updated') return
  const eventSubscription = event.data.object as Stripe.Subscription
  // Still sponsored in Stripe: the paid phase has not started, so there is nothing to record and
  // no reason to contend for the lease (the sync's own writes send these events).
  if (eventSubscription.metadata?.sponsored === 'true') return
  const stripeSubscriptionId = eventSubscription.id
  const [row] = await db
    .select({
      id: subscription.id,
      referenceId: subscription.referenceId,
      sponsorship: subscriptionSponsorship,
    })
    .from(subscription)
    .innerJoin(subscriptionSponsorship, eq(subscriptionSponsorship.subscriptionId, subscription.id))
    .where(eq(subscription.stripeSubscriptionId, stripeSubscriptionId))
    .limit(1)
  if (!row || row.sponsorship.continuedAt) return

  const stripe = requireStripeClient()
  const outcome = await withSponsorshipStripeLease(stripeSubscriptionId, async (lease) => {
    const live = await stripe.subscriptions.retrieve(stripeSubscriptionId, {
      expand: ['discounts'],
    })
    if (carriesSponsorshipCoupon(live) || live.metadata?.sponsored === 'true') return null
    // A paid phase the sponsorship did not accept (ended, or never continuing) takes the end path.
    if (!row.sponsorship.continuation || row.sponsorship.endRequestedAt) {
      return { kind: 'end' as const }
    }
    // Before the row changes, so a retry after a failed release still releases.
    const releasedSchedule = await releaseContinuedSponsorshipSchedule(stripe, live)
    const actualEnd = paidPhaseStart(live)

    const changed = await db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, row.referenceId)
      await assertSponsorshipStripeLeaseHeld(tx, lease)
      const current = await selectSponsorship(tx, row.id, { forUpdate: true })
      if (!current || current.continuedAt) return false
      // An admin ended it, or the owner withdrew, while Stripe was being read: the end path wins.
      if (current.endRequestedAt || !current.continuation) return 'ended' as const
      // A Team's limit needs no change: its sponsorship already held it at the allowance plus
      // prepaid credit, which is where a fresh paid Team starts. The sponsored phase ended when
      // the paid phase actually began, which an extension that never reached Stripe can postdate;
      // cycle close keys the last sponsored period on that end. The revision moves too, so a sync
      // that read the sponsorship before records nothing.
      const continuedAt = new Date()
      await tx
        .update(subscriptionSponsorship)
        .set({
          continuedAt,
          ...(endedEarlier(actualEnd, current.endsAt) ? { endsAt: actualEnd } : {}),
          revision: current.revision + 1,
          updatedAt: continuedAt,
        })
        .where(eq(subscriptionSponsorship.subscriptionId, row.id))
      return true
    })
    if (changed === 'ended') return { kind: 'end' as const }
    return { kind: 'continued' as const, changed, releasedSchedule }
  })
  if (!outcome) return
  if (outcome.kind === 'end') {
    await endInsteadOfContinuing(row, stripeSubscriptionId)
    return
  }
  if (outcome.changed) {
    logger.info('Sponsorship continued on paid', {
      subscriptionId: row.id,
      organizationId: row.referenceId,
      stripeSubscriptionId,
      releasedSchedule: outcome.releasedSchedule,
    })
  }
}
