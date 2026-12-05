import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { toPrincipalActor } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  sponsorshipPaidContinuation as continuation,
  member,
  outboxEvent,
  teamSponsorship,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import type { z } from 'zod'
import { requireAdminAccess } from '@/lib/admin/credentials/authorization'
import {
  consentPaidInput,
  extendPaidInput,
  paidMutationInput,
  paidStatusInput,
  quotePaidInput,
} from '@/lib/api/contracts/paid-continuation'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { PAID_CONTINUATION_EVENT } from '@/lib/billing/paid-continuation/events'
import { paidContinuationOperations as operations } from '@/lib/billing/paid-continuation/operations'
import {
  assertOwned,
  inspectPaidStart,
  readMonthlyPrice,
  verifySetup,
} from '@/lib/billing/paid-continuation/provider'
import { isTeam } from '@/lib/billing/plan-helpers'
import { getPlanByName } from '@/lib/billing/plans'
import { sponsorshipOperations } from '@/lib/billing/sponsorships/operations'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import type { ApplicationOperation, OperationUseCase } from '@/lib/core/application/operation'
import { executeTransactionallyIdempotent } from '@/lib/core/idempotency/transaction'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import type { DbTransaction } from '@/lib/db/types'

function conflict(message: string): never {
  throw new OrchestrationError('conflict', message)
}
async function load(tx: DbTransaction, principal: Principal, sponsorshipId: string, admin = false) {
  if (!admin && principal.kind !== 'session')
    throw new OrchestrationError('forbidden', 'Owner session required')
  const [snapshot] = await tx
    .select()
    .from(teamSponsorship)
    .where(eq(teamSponsorship.id, sponsorshipId))
    .limit(1)
  if (!snapshot?.organizationId)
    throw new OrchestrationError('not_found', 'Live sponsorship not found')
  await acquireOrganizationMutationLock(tx, snapshot.organizationId)
  const [award] = await tx
    .select()
    .from(teamSponsorship)
    .where(eq(teamSponsorship.id, sponsorshipId))
    .for('update')
    .limit(1)
  if (!award || award.organizationId !== snapshot.organizationId || !award.endsAt)
    conflict('Sponsorship changed')
  if (!admin) {
    const [owner] = await tx
      .select({ id: member.id })
      .from(member)
      .where(
        and(
          eq(member.organizationId, snapshot.organizationId),
          eq(member.userId, principal.kind === 'session' ? principal.userId : ''),
          eq(member.role, 'owner')
        )
      )
      .limit(1)
    if (!owner) throw new OrchestrationError('forbidden', 'Current organization OWNER required')
  }
  const [row] = await tx
    .select()
    .from(continuation)
    .where(eq(continuation.sponsorshipId, sponsorshipId))
    .for('update')
    .limit(1)
  return { award: { ...award, organizationId: snapshot.organizationId, endsAt: award.endsAt }, row }
}
function receipt(row: typeof continuation.$inferSelect) {
  return {
    id: row.id,
    sponsorshipId: row.sponsorshipId,
    revision: row.revision,
    state: row.state,
    plan: row.plan,
    seats: row.seats,
    unitAmount: row.unitAmount,
    totalAmount: row.unitAmount * row.seats,
    currency: row.currency,
    interval: 'month' as const,
    startsAt: row.startsAt.toISOString(),
    quoteExpiresAt: row.quoteExpiresAt.toISOString(),
    pendingOperationId: row.pendingOperationId,
  }
}

export const quotePaidContinuation: OperationUseCase<
  typeof operations.quote,
  z.input<typeof quotePaidInput>,
  ReturnType<typeof receipt>
> = {
  operation: operations.quote,
  async execute({ principal, input: raw }) {
    const input = quotePaidInput.parse(raw)
    await db.transaction((tx) => load(tx, principal, input.sponsorshipId))
    const plan = getPlanByName(input.plan)
    if (!plan || !isTeam(plan.name) || !plan.priceId) conflict('Choose a configured Team plan')
    const price = await readMonthlyPrice(requireStripeClient(), plan.priceId)
    return db.transaction(async (tx) => {
      const { award, row } = await load(tx, principal, input.sponsorshipId)
      if (award.status !== 'active') conflict('Active claimed sponsorship required')
      if (row?.pendingOperationId || (row?.consentedAt && row.state !== 'cancelled'))
        conflict('Resolve existing paid continuation first')
      const members = await tx
        .select({ id: member.id })
        .from(member)
        .where(eq(member.organizationId, award.organizationId))
        .limit(input.seats + 1)
      if (members.length > input.seats) conflict('Seats cannot be fewer than current members')
      const values = {
        ...price,
        plan: plan.name,
        seats: input.seats,
        sponsorshipRevision: award.revision,
        startsAt: award.endsAt,
        quoteExpiresAt: new Date(Date.now() + 30 * 60_000),
        state: 'quoted' as const,
        consentedAt: null,
        consentedBy: null,
        scheduleId: null,
        stripeSubscriptionId: null,
        invoiceId: null,
        paidPeriodStart: null,
        paidPeriodEnd: null,
        updatedAt: new Date(),
      }
      const [quoted] = row
        ? await tx
            .update(continuation)
            .set({ ...values, revision: row.revision + 1 })
            .where(eq(continuation.id, row.id))
            .returning()
        : await tx
            .insert(continuation)
            .values({
              ...values,
              id: generateId(),
              sponsorshipId: award.id,
              organizationId: award.organizationId,
            })
            .returning()
      return receipt(quoted)
    })
  },
}

type Action = 'setup' | 'start' | 'cancel' | 'recover' | 'observe' | 'extend'
async function enqueue(
  tx: DbTransaction,
  principal: Principal,
  row: typeof continuation.$inferSelect,
  operationId: string,
  action: Action,
  extra: Record<string, unknown> = {}
) {
  const eventId = generateId()
  await enqueueOutboxEvent(
    tx,
    PAID_CONTINUATION_EVENT,
    { continuationId: row.id, action, ...extra },
    { id: eventId }
  )
  const [updated] = await tx
    .update(continuation)
    .set({ pendingOperationId: eventId, revision: row.revision + 1, updatedAt: new Date() })
    .where(eq(continuation.id, row.id))
    .returning()
  await recordAuditOnce(
    `paid-continuation:${operationId}`,
    {
      action: AuditAction.SPONSORSHIP_PAID_INTENT,
      resourceType: AuditResourceType.TEAM_SPONSORSHIP,
      resourceId: row.sponsorshipId,
      actorId: principal.kind === 'session' ? principal.userId : null,
      metadata: {
        actor: toPrincipalActor(principal),
        action,
        revision: updated.revision,
        plan: row.plan,
        priceId: row.priceId,
        seats: row.seats,
        unitAmount: row.unitAmount,
        currency: row.currency,
        startsAt: row.startsAt.toISOString(),
      },
    },
    tx
  )
  return receipt(updated)
}

function mutation<O extends ApplicationOperation>(
  operation: O,
  action: Exclude<Action, 'extend'>
): OperationUseCase<
  O,
  z.input<typeof paidMutationInput> & { consent?: true },
  ReturnType<typeof receipt>
> {
  return {
    operation,
    async execute({ principal, input: raw }) {
      const input = action === 'start' ? consentPaidInput.parse(raw) : paidMutationInput.parse(raw)
      let verifiedSetup: { setupIntentId: string; paymentMethodId: string } | null = null
      if (action === 'start') {
        const { row } = await db.transaction((tx) => load(tx, principal, input.sponsorshipId))
        if (row && !row.consentedAt && row.setupIntentId && row.customerId) {
          const price = await readMonthlyPrice(requireStripeClient(), row.priceId)
          if (
            getPlanByName(row.plan)?.priceId !== row.priceId ||
            price.unitAmount !== row.unitAmount ||
            price.currency !== row.currency
          )
            conflict('Price changed; obtain a new quote and consent')
          verifiedSetup = {
            setupIntentId: row.setupIntentId,
            paymentMethodId: await verifySetup(
              requireStripeClient(),
              { ...row, customerId: row.customerId },
              row.setupIntentId
            ),
          }
        }
      }
      return db.transaction(async (tx) => {
        const { award, row } = await load(tx, principal, input.sponsorshipId)
        if (!row) conflict('Obtain a quote first')
        const result = await executeTransactionallyIdempotent(tx, {
          namespace: `sponsorship-paid:${action}`,
          operationId: input.operationId,
          requestFingerprint: JSON.stringify({ ...input, actor: toPrincipalActor(principal) }),
          operation: async () => {
            if (row.pendingOperationId || row.revision !== input.expectedRevision)
              conflict('A transition is pending or quote changed; refresh')
            if (action === 'setup') {
              if (row.state === 'active' || row.state === 'cancelled')
                conflict('Payment setup is unavailable for this transition')
            } else if (action === 'start') {
              if (
                award.status !== 'active' ||
                row.consentedAt ||
                row.quoteExpiresAt <= new Date() ||
                row.sponsorshipRevision !== award.revision ||
                row.startsAt.getTime() !== award.endsAt.getTime()
              )
                conflict('Quote changed or expired; obtain a new quote and consent')
              if (!row.setupIntentId || !row.customerId) conflict('Complete payment setup first')
              if (!verifiedSetup || verifiedSetup.setupIntentId !== row.setupIntentId)
                conflict('Payment setup changed; refresh and retry')
              const paymentMethodId = verifiedSetup.paymentMethodId
              const members = await tx
                .select({ id: member.id })
                .from(member)
                .where(eq(member.organizationId, award.organizationId))
                .limit(row.seats + 1)
              if (members.length > row.seats) conflict('Membership changed; obtain a new quote')
              await tx
                .update(continuation)
                .set({
                  consentedAt: new Date(),
                  consentedBy: principal.kind === 'session' ? principal.userId : null,
                  paymentMethodId,
                })
                .where(eq(continuation.id, row.id))
            } else if (action === 'cancel') {
              if (row.state === 'active')
                conflict('Paid billing has started; this is not a refund operation')
            } else if (!row.consentedAt) conflict('No consented paid continuation')
            else if (action === 'recover' && row.state === 'active')
              conflict('Use ordinary organization billing for an established paid subscription')
            return enqueue(tx, principal, row, input.operationId, action)
          },
        })
        return result.result
      })
    },
  }
}
export const setupPaidContinuation = mutation(operations.setup, 'setup')
export const consentPaidContinuation = mutation(operations.consent, 'start')
export const cancelPaidContinuation = mutation(operations.cancel, 'cancel')
export const recoverPaidContinuation = mutation(operations.recover, 'recover')

/** S3 composes this intent under its org lock; the outbox commits endsAt only after provider proof. */
export async function preparePaidSponsorshipExtension(
  tx: DbTransaction,
  principal: Principal,
  raw: z.input<typeof extendPaidInput>
) {
  await requireAdminAccess(principal, 'write')
  const input = extendPaidInput.parse(raw)
  const { award, row } = await load(tx, principal, input.sponsorshipId, true)
  if (!row) conflict('No paid continuation; use ordinary sponsorship extension')
  return (
    await executeTransactionallyIdempotent(tx, {
      namespace: 'sponsorship-paid:extend',
      operationId: input.operationId,
      requestFingerprint: JSON.stringify(input),
      operation: async () => {
        if (
          row.pendingOperationId ||
          row.revision !== input.expectedRevision ||
          award.revision !== input.expectedSponsorshipRevision ||
          award.status !== 'active' ||
          row.state === 'active' ||
          new Date(input.endsAt) <= award.endsAt ||
          new Date(input.endsAt) <= new Date()
        )
          conflict(
            'Extension requires current revisions and a later future end before paid activation'
          )
        return enqueue(tx, principal, row, input.operationId, 'extend', {
          endsAt: input.endsAt,
          sponsorshipRevision: award.revision,
        })
      },
    })
  ).result
}
export const requestSponsorshipExtension: OperationUseCase<
  typeof sponsorshipOperations.extend,
  z.input<typeof extendPaidInput>,
  ReturnType<typeof receipt>
> = {
  operation: sponsorshipOperations.extend,
  async execute({ principal, input }) {
    await requireAdminAccess(principal, 'write')
    return db.transaction((tx) => preparePaidSponsorshipExtension(tx, principal, input))
  },
}
export const getPaidContinuationStatus: OperationUseCase<
  typeof operations.status,
  z.input<typeof paidStatusInput>,
  ReturnType<typeof receipt> & {
    setupClientSecret: string | null
    paymentClientSecret: string | null
    invoiceStatus: string | null
    paymentStatus: string | null
  }
> = {
  operation: operations.status,
  async execute({ principal, input: raw }) {
    const input = paidStatusInput.parse(raw)
    const row = await db.transaction(async (tx) => {
      const result = await load(tx, principal, input.sponsorshipId)
      if (!result.row) conflict('No paid continuation quote')
      return result.row
    })
    const setup = row.setupIntentId
      ? await requireStripeClient().setupIntents.retrieve(row.setupIntentId)
      : null
    if (setup && row.customerId) assertOwned(setup, { ...row, customerId: row.customerId })
    const view =
      row.state !== 'active' &&
      row.consentedAt &&
      row.customerId &&
      (row.scheduleId || row.stripeSubscriptionId)
        ? await inspectPaidStart(requireStripeClient(), { ...row, customerId: row.customerId }, row)
        : null
    return {
      ...receipt(row),
      setupClientSecret: setup?.client_secret ?? null,
      paymentClientSecret:
        view?.payment?.status === 'requires_action' ? view.payment.client_secret : null,
      invoiceStatus: view?.invoice?.status ?? null,
      paymentStatus: view?.payment?.status ?? null,
    }
  },
}

/** Retry the same durable provider operation and checkpoint IDs after a bounded delivery failure. */
export const retryPaidContinuation: OperationUseCase<
  typeof operations.retry,
  z.input<typeof paidMutationInput>,
  ReturnType<typeof receipt>
> = {
  operation: operations.retry,
  async execute({ principal, input: raw }) {
    const input = paidMutationInput.parse(raw)
    return db.transaction(async (tx) => {
      const { row } = await load(tx, principal, input.sponsorshipId)
      if (!row) conflict('No paid continuation')
      return (
        await executeTransactionallyIdempotent(tx, {
          namespace: 'sponsorship-paid:retry',
          operationId: input.operationId,
          requestFingerprint: JSON.stringify({ ...input, actor: toPrincipalActor(principal) }),
          operation: async () => {
            if (!row.pendingOperationId || row.revision !== input.expectedRevision)
              conflict('No matching pending transition')
            const [event] = await tx
              .select()
              .from(outboxEvent)
              .where(eq(outboxEvent.id, row.pendingOperationId))
              .for('update')
              .limit(1)
            if (event?.status !== 'dead_letter' || event.eventType !== PAID_CONTINUATION_EVENT)
              conflict('Operation is still running or not retryable')
            await tx
              .update(outboxEvent)
              .set({
                status: 'pending',
                attempts: 0,
                availableAt: new Date(),
                lockedAt: null,
                lastError: null,
              })
              .where(eq(outboxEvent.id, event.id))
            await recordAuditOnce(
              `paid-continuation:retry:${input.operationId}`,
              {
                action: AuditAction.SPONSORSHIP_PAID_INTENT,
                resourceType: AuditResourceType.TEAM_SPONSORSHIP,
                resourceId: row.sponsorshipId,
                actorId: principal.kind === 'session' ? principal.userId : null,
                metadata: {
                  actor: toPrincipalActor(principal),
                  action: 'retry',
                  operationId: event.id,
                },
              },
              tx
            )
            return receipt(row)
          },
        })
      ).result
    })
  },
}
