import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { db } from '@sim/db'
import {
  sponsorshipPaidContinuation as continuation,
  subscription,
  teamSponsorship,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq, or } from 'drizzle-orm'
import { z } from 'zod'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { syncEstablishedPaidContinuation } from '@/lib/billing/paid-continuation/established'
import { PAID_CONTINUATION_EVENT } from '@/lib/billing/paid-continuation/events'
import {
  assertOwned,
  createPaidStart,
  inspectPaidStart,
  metadata,
  recoverPaidInvoice,
  stopUnpaidStart,
} from '@/lib/billing/paid-continuation/provider'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { deferOutboxHandler, type OutboxHandler } from '@/lib/core/outbox/service'

const logger = createLogger('SponsoredPaidContinuation')
const payloadSchema = z.object({
  continuationId: z.string(),
  action: z.enum(['setup', 'start', 'cancel', 'recover', 'observe', 'extend']),
  endsAt: z.iso.datetime().optional(),
  sponsorshipRevision: z.number().optional(),
  attemptedAt: z.iso.datetime().optional(),
  customerId: z.string().optional(),
  setupIntentId: z.string().optional(),
  scheduleId: z.string().nullable().optional(),
  stripeSubscriptionId: z.string().nullable().optional(),
  voidInvoiceId: z.string().nullable().optional(),
  oldStopped: z.boolean().optional(),
  oldStripeSubscriptionId: z.string().optional(),
  refusal: z.string().optional(),
})

/** Durable provider IDs and fixed operation keys survive worker restart and response loss. */
const reconcile: OutboxHandler = async (raw, ctx) => {
  const payload = payloadSchema.parse(raw)
  const [row] = await db
    .select()
    .from(continuation)
    .where(eq(continuation.id, payload.continuationId))
    .limit(1)
  if (!row) throw new Error('Paid continuation disappeared; provider reconciliation required')
  if (payload.action === 'observe') {
    if (row.state === 'cancelled' || !row.consentedAt) return
    if (row.pendingOperationId)
      return deferOutboxHandler('Waiting for paid transition operation', 5000)
    if (row.state === 'active') {
      await syncEstablishedPaidContinuation(row)
      return
    }
  } else if (row.pendingOperationId !== ctx.eventId) return
  const [award] = await db
    .select()
    .from(teamSponsorship)
    .where(eq(teamSponsorship.id, row.sponsorshipId))
    .limit(1)
  if (!award?.organizationId || award.organizationId !== row.organizationId)
    throw new Error('Organization deleted or changed; provider reconciliation required')
  const stripe = requireStripeClient()
  const started = Date.now()
  logger.info('Starting sponsored paid reconciliation', {
    operationId: ctx.eventId,
    phase: payload.action,
  })
  const checkpoint = async (patch: Partial<z.infer<typeof payloadSchema>>) => {
    ctx.signal.throwIfAborted()
    await ctx.checkpointPayload(patch)
    Object.assign(payload, patch)
  }
  const createGuard = async () => {
    ctx.signal.throwIfAborted()
    if (!payload.attemptedAt) await checkpoint({ attemptedAt: new Date().toISOString() })
    if (Date.now() - new Date(payload.attemptedAt!).getTime() > 23 * 60 * 60_000)
      throw new Error(
        'Provider idempotency window elapsed without complete receipt; reconcile exact objects before retry'
      )
  }
  const update: Partial<typeof continuation.$inferInsert> = { updatedAt: new Date() }
  let extension: Date | null = null
  let customerId = payload.customerId ?? row.customerId
  if (payload.action === 'setup') {
    if (!customerId) {
      await createGuard()
      const customer = await stripe.customers.create(
        { metadata: metadata(row) },
        { idempotencyKey: `sponsored-paid:${row.id}:customer` }
      )
      customerId = customer.id
      await checkpoint({ customerId })
    }
    const customer = await stripe.customers.retrieve(customerId)
    if (
      customer.deleted ||
      customer.metadata.simPaidContinuationId !== row.id ||
      customer.metadata.simOrganizationId !== row.organizationId
    )
      throw new Error('Dedicated customer ownership mismatch')
    if (!payload.setupIntentId) {
      await createGuard()
      const setup = await stripe.setupIntents.create(
        {
          customer: customerId,
          usage: 'off_session',
          payment_method_types: ['card'],
          metadata: metadata(row),
        },
        { idempotencyKey: `sponsored-paid:${ctx.eventId}:setup` }
      )
      await checkpoint({ setupIntentId: setup.id })
    }
    Object.assign(update, {
      customerId,
      setupIntentId: payload.setupIntentId,
      state: row.consentedAt ? row.state : 'setup_ready',
    })
  } else if (payload.action === 'cancel' && !row.consentedAt) {
    Object.assign(update, { state: 'cancelled' })
  } else if (payload.action === 'extend' && !row.consentedAt) {
    extension = new Date(payload.endsAt!)
    Object.assign(update, {
      startsAt: extension,
      sponsorshipRevision: award.revision + 1,
      quoteExpiresAt: new Date(0),
    })
  } else {
    if (!customerId || !row.consentedAt || !row.paymentMethodId)
      throw new Error('Paid continuation has no complete owner consent')
    const terms = { ...row, customerId }
    const ids = {
      scheduleId: row.scheduleId,
      stripeSubscriptionId: payload.oldStripeSubscriptionId ?? row.stripeSubscriptionId,
    }
    if (payload.action === 'start') {
      if (award.revision !== row.sponsorshipRevision || award.status !== 'active')
        throw new Error('Sponsorship changed after consent')
      if (payload.scheduleId === undefined && payload.stripeSubscriptionId === undefined) {
        await createGuard()
        const created = await createPaidStart(
          stripe,
          terms,
          row.paymentMethodId,
          row.startsAt,
          ctx.eventId,
          new Date(payload.attemptedAt!),
          ctx.signal
        )
        await checkpoint(created)
      }
      ids.scheduleId = payload.scheduleId ?? null
      ids.stripeSubscriptionId = payload.stripeSubscriptionId ?? null
      Object.assign(update, ids)
    } else if (payload.action === 'extend' || payload.action === 'cancel') {
      ctx.signal.throwIfAborted()
      const view = await inspectPaidStart(stripe, terms, ids)
      if (view.subscription && !ids.stripeSubscriptionId) {
        ids.stripeSubscriptionId = view.subscription.id
        await checkpoint({ oldStripeSubscriptionId: view.subscription.id })
      }
      if (
        view.invoice?.status === 'paid' ||
        view.payment?.status === 'processing' ||
        view.payment?.status === 'succeeded' ||
        (view.invoice?.amount_paid ?? 0) > 0
      ) {
        await checkpoint({
          refusal: 'Payment is paid or processing; automatic postponement refused',
        })
      } else if (payload.action === 'extend' && view.schedule?.status === 'not_started') {
        extension = new Date(payload.endsAt!)
        ctx.signal.throwIfAborted()
        const schedule = await stripe.subscriptionSchedules.update(
          view.schedule.id,
          {
            phases: [
              {
                start_date: Math.ceil(extension.getTime() / 1000),
                items: [{ price: row.priceId, quantity: row.seats }],
                iterations: 1,
                metadata: metadata(row),
              },
            ],
            proration_behavior: 'none',
          },
          { idempotencyKey: `sponsored-paid:${ctx.eventId}:extend` }
        )
        assertOwned(schedule, terms)
        const confirmed = await inspectPaidStart(stripe, terms, ids)
        if (
          confirmed.schedule?.status !== 'not_started' ||
          confirmed.subscription ||
          confirmed.schedule.phases[0]?.start_date !== Math.ceil(extension.getTime() / 1000)
        )
          throw new Error('Future schedule extension not confirmed')
      } else {
        if (!payload.oldStopped) {
          const stopped = await stopUnpaidStart(stripe, terms, ids, ctx.eventId, ctx.signal)
          await checkpoint({ ...stopped, oldStopped: true })
        }
        if (payload.action === 'extend') {
          extension = new Date(payload.endsAt!)
          if (extension <= new Date())
            throw new Error('Requested extension elapsed during recovery; operator must reconcile')
          if (payload.scheduleId === undefined) {
            await createGuard()
            await checkpoint(
              await createPaidStart(
                stripe,
                terms,
                row.paymentMethodId,
                extension,
                `${ctx.eventId}:replacement`,
                new Date(payload.attemptedAt!),
                ctx.signal
              )
            )
          }
          Object.assign(update, {
            scheduleId: payload.scheduleId,
            stripeSubscriptionId: payload.stripeSubscriptionId,
            invoiceId: null,
            state: 'scheduled',
          })
        } else
          Object.assign(update, { state: 'cancelled', paidPeriodStart: null, paidPeriodEnd: null })
      }
      if (extension)
        Object.assign(update, { startsAt: extension, sponsorshipRevision: award.revision + 1 })
    } else if (payload.action === 'recover') {
      if (!row.setupIntentId) throw new Error('Complete replacement payment method setup')
      const paymentMethodId = await recoverPaidInvoice(
        stripe,
        terms,
        ids,
        row.setupIntentId,
        ctx.eventId,
        ctx.signal
      )
      update.paymentMethodId = paymentMethodId
    }
    if (['start', 'observe', 'recover'].includes(payload.action) || payload.refusal) {
      const view = await inspectPaidStart(stripe, terms, ids)
      Object.assign(update, {
        stripeSubscriptionId: view.subscription?.id ?? ids.stripeSubscriptionId,
        invoiceId: view.invoice?.id ?? null,
        state: view.paid ? 'active' : view.subscription ? 'awaiting_payment' : 'scheduled',
        paidPeriodStart: view.paid
          ? new Date(view.subscription!.items.data[0].current_period_start * 1000)
          : null,
        paidPeriodEnd: view.paid
          ? new Date(view.subscription!.items.data[0].current_period_end * 1000)
          : null,
      })
    }
  }
  ctx.signal.throwIfAborted()
  await db.transaction(async (tx) => {
    await acquireOrganizationMutationLock(tx, row.organizationId)
    const [current] = await tx
      .select()
      .from(continuation)
      .where(eq(continuation.id, row.id))
      .for('update')
      .limit(1)
    if (
      !current ||
      (payload.action === 'observe'
        ? current.pendingOperationId !== null || current.revision !== row.revision
        : current.pendingOperationId !== ctx.eventId)
    )
      throw new Error('Paid transition changed during provider reconciliation')
    if (extension) {
      const [sponsor] = await tx
        .select()
        .from(teamSponsorship)
        .where(eq(teamSponsorship.id, row.sponsorshipId))
        .for('update')
        .limit(1)
      if (
        !sponsor ||
        sponsor.revision !== payload.sponsorshipRevision ||
        sponsor.organizationId !== row.organizationId
      )
        throw new Error('Sponsorship revision changed during extension')
      await tx
        .update(teamSponsorship)
        .set({ endsAt: extension, revision: sponsor.revision + 1, updatedAt: new Date() })
        .where(eq(teamSponsorship.id, sponsor.id))
    }
    await tx
      .update(continuation)
      .set({ ...update, pendingOperationId: null, revision: current.revision + 1 })
      .where(eq(continuation.id, row.id))
    if (update.stripeSubscriptionId) {
      const values = {
        plan: row.plan,
        referenceId: row.organizationId,
        stripeCustomerId: customerId,
        stripeSubscriptionId: update.stripeSubscriptionId,
        stripeScheduleId: update.scheduleId ?? row.scheduleId,
        seats: row.seats,
        status: update.state === 'active' ? 'active' : 'incomplete',
        billingInterval: 'month',
        periodStart: update.paidPeriodStart,
        periodEnd: update.paidPeriodEnd,
        metadata: metadata(row),
      }
      const [existing] = await tx
        .select({ id: subscription.id })
        .from(subscription)
        .where(
          or(
            eq(subscription.id, `sponsored-paid:${row.id}`),
            eq(subscription.stripeSubscriptionId, update.stripeSubscriptionId)
          )
        )
        .limit(1)
      if (existing)
        await tx.update(subscription).set(values).where(eq(subscription.id, existing.id))
      else await tx.insert(subscription).values({ ...values, id: `sponsored-paid:${row.id}` })
    }
    await recordAuditOnce(
      `paid-continuation:reconciled:${ctx.eventId}`,
      {
        action: AuditAction.SPONSORSHIP_PAID_RECONCILED,
        resourceType: AuditResourceType.TEAM_SPONSORSHIP,
        resourceId: row.sponsorshipId,
        actorId: null,
        metadata: {
          operationId: ctx.eventId,
          phase: payload.action,
          state: update.state ?? row.state,
          voidInvoiceId: payload.voidInvoiceId ?? null,
          refusal: payload.refusal ?? null,
          invoiceId: update.invoiceId ?? row.invoiceId,
          stripeSubscriptionId: update.stripeSubscriptionId ?? row.stripeSubscriptionId,
          paidPeriodStart: update.paidPeriodStart?.toISOString() ?? null,
          paidPeriodEnd: update.paidPeriodEnd?.toISOString() ?? null,
        },
      },
      tx
    )
  })
  logger.info('Completed sponsored paid reconciliation', {
    operationId: ctx.eventId,
    phase: payload.action,
    elapsedMs: Date.now() - started,
  })
}
export const paidContinuationOutboxHandlers = { [PAID_CONTINUATION_EVENT]: reconcile }
