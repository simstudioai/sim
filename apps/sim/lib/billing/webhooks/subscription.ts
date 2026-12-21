import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { db } from '@sim/db'
import { member, organization, subscription, userStats } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq, inArray, ne, sql } from 'drizzle-orm'
import { INVOICE_DAYS_UNTIL_DUE } from '@/lib/billing/constants'
import { calculateSubscriptionOverage, isSubscriptionOrgScoped } from '@/lib/billing/core/billing'
import { syncUsageLimitsFromSubscription } from '@/lib/billing/core/usage'
import {
  claimTerminalPeriod,
  closeElapsedPeriodBeforeDeletion,
  writeFinalPeriodBookkeeping,
} from '@/lib/billing/cycle-close'
import { restoreUserProSubscription } from '@/lib/billing/organizations/membership'
import { isEnterprise, isPaid, isPro, isTeam } from '@/lib/billing/plan-helpers'
import { selectSponsorship, sponsoredTeamPeriod } from '@/lib/billing/sponsorships/records'
import { requireStripeClient } from '@/lib/billing/stripe-client'
import { getPaymentMethodId } from '@/lib/billing/stripe-payment-method'
import { billingPolicy } from '@/lib/billing/subscriptions/policy'
import { ENTITLED_SUBSCRIPTION_STATUSES } from '@/lib/billing/subscriptions/utils'
import { isCanceledPrepaidTrial } from '@/lib/billing/trial'
import { finishUsagePeriodRestatement } from '@/lib/billing/usage-period-restatement'
import { toDecimal, toNumber } from '@/lib/billing/utils/decimal'
import { stripeWebhookIdempotency } from '@/lib/billing/webhooks/idempotency'
import { getBilledOverageForSubscription } from '@/lib/billing/webhooks/invoices'
import { sendPlanEndedEmail } from '@/lib/billing/webhooks/plan-notices'
import { executeTransactionallyIdempotent } from '@/lib/core/idempotency/transaction'
import { captureServerEvent } from '@/lib/posthog/server'
import { detachOrganizationWorkspaces } from '@/lib/workspaces/organization-workspaces'

const logger = createLogger('StripeSubscriptionWebhooks')

/**
 * Resolve a real `user.id` to use as the audit actor for a subscription
 * event. Org-scoped subscriptions resolve to the org owner; personally
 * scoped subscriptions already reference a user.
 */
async function resolveSubscriptionActorId(referenceId: string): Promise<string> {
  try {
    const rows = await db
      .select({ userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, referenceId), eq(member.role, 'owner')))
      .limit(1)
    return rows[0]?.userId ?? referenceId
  } catch (error) {
    logger.warn('Failed to resolve subscription actor; falling back to reference id', {
      referenceId,
      error,
    })
    return referenceId
  }
}

/**
 * Restore personal Pro subscriptions for every member of an organization
 * when the team/enterprise subscription ends. Errors propagate so the
 * enclosing webhook handler fails and Stripe retries the delivery.
 *
 * `restoreUserProSubscription` is idempotent: already-restored members
 * are no-ops on retry, so a partial first attempt is safe to re-run.
 */
async function restoreMemberProSubscriptions(organizationId: string): Promise<number> {
  const members = await db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, organizationId))

  let restoredCount = 0

  for (const m of members) {
    const result = await restoreUserProSubscription(m.userId)
    if (result.restored) {
      restoredCount++
    }
  }

  if (restoredCount > 0) {
    logger.info('Restored Pro subscriptions for team members', {
      organizationId,
      restoredCount,
      totalMembers: members.length,
    })
  }

  return restoredCount
}

export interface OrganizationDormantTransitionResult {
  restoredProCount: number
  membersSynced: number
  workspacesDetached: number
  organizationRetainsTeamOrEnterprise: boolean
}

/**
 * Returns true when the organization is still covered by an **active
 * Team or Enterprise** subscription other than `excludeSubscriptionId`.
 * The org keeps its team-owned workspaces only while such a sub exists;
 * a Pro sub on the org does not count.
 */
async function hasOtherActiveTeamOrEnterpriseSubscription(
  organizationId: string,
  excludeSubscriptionId: string | null
): Promise<boolean> {
  const filters = [
    eq(subscription.referenceId, organizationId),
    inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES),
  ]
  if (excludeSubscriptionId) {
    filters.push(ne(subscription.id, excludeSubscriptionId))
  }

  const rows = await db
    .select({ plan: subscription.plan })
    .from(subscription)
    .where(and(...filters))

  return rows.some((row) => isTeam(row.plan) || isEnterprise(row.plan))
}

async function transitionOrganizationToDormantState(
  organizationId: string,
  triggeringSubscriptionId: string | null
): Promise<OrganizationDormantTransitionResult> {
  const memberUserIds = await db
    .select({ userId: member.userId })
    .from(member)
    .where(eq(member.organizationId, organizationId))

  if (await hasOtherActiveTeamOrEnterpriseSubscription(organizationId, triggeringSubscriptionId)) {
    logger.info(
      'Skipping dormant transition - another Team/Enterprise subscription still covers this organization',
      { organizationId, triggeringSubscriptionId }
    )

    for (const m of memberUserIds) {
      await syncUsageLimitsFromSubscription(m.userId)
    }

    return {
      restoredProCount: 0,
      membersSynced: memberUserIds.length,
      workspacesDetached: 0,
      organizationRetainsTeamOrEnterprise: true,
    }
  }

  const { detachedWorkspaceIds } = await detachOrganizationWorkspaces(organizationId)
  const restoredProCount = await restoreMemberProSubscriptions(organizationId)

  for (const m of memberUserIds) {
    await syncUsageLimitsFromSubscription(m.userId)
  }

  return {
    restoredProCount,
    membersSynced: memberUserIds.length,
    workspacesDetached: detachedWorkspaceIds.length,
    organizationRetainsTeamOrEnterprise: false,
  }
}

/**
 * Handle new subscription creation - reset usage if transitioning from free to paid
 */
export async function handleSubscriptionCreated(
  subscriptionData: {
    id: string
    referenceId: string
    plan: string | null
    status: string
    periodStart?: Date | null
    periodEnd?: Date | null
  },
  stripeEventId?: string
) {
  const idempotencyIdentifier = stripeEventId ?? `sub-created:${subscriptionData.id}`

  try {
    await stripeWebhookIdempotency.executeWithIdempotency(
      'subscription-created',
      idempotencyIdentifier,
      async () => {
        const otherActiveSubscriptions = await db
          .select()
          .from(subscription)
          .where(
            and(
              eq(subscription.referenceId, subscriptionData.referenceId),
              inArray(subscription.status, ENTITLED_SUBSCRIPTION_STATUSES),
              ne(subscription.id, subscriptionData.id) // Exclude current subscription
            )
          )

        const wasFreePreviously = otherActiveSubscriptions.length === 0
        const isPaidPlan = isPaid(subscriptionData.plan)

        // No usage reset on free -> paid: usage is the attributed ledger, and
        // the new subscription's period window starts empty by construction
        // (rows are stamped with the paid period at write time).
        logger.info('Processed subscription creation', {
          subscriptionId: subscriptionData.id,
          referenceId: subscriptionData.referenceId,
          plan: subscriptionData.plan,
          wasFreePreviously,
          isPaidPlan,
          otherActiveSubscriptionsCount: otherActiveSubscriptions.length,
        })

        if (wasFreePreviously && isPaidPlan) {
          // Best-effort instrumentation; a transient DB error here must never abort
          // the (already-committed) free -> paid usage reset above, so it's guarded.
          try {
            const actorId = await resolveSubscriptionActorId(subscriptionData.referenceId)
            const isOrgScoped = await isSubscriptionOrgScoped({
              referenceId: subscriptionData.referenceId,
            })
            recordAudit({
              actorId,
              action: AuditAction.SUBSCRIPTION_CREATED,
              resourceType: AuditResourceType.SUBSCRIPTION,
              resourceId: subscriptionData.id,
              description: `Subscription created on ${subscriptionData.plan ?? 'unknown'} plan for ${subscriptionData.referenceId}`,
              metadata: {
                plan: subscriptionData.plan,
                status: subscriptionData.status,
                referenceId: subscriptionData.referenceId,
                ...(isOrgScoped ? { organizationId: subscriptionData.referenceId } : {}),
              },
            })
            captureServerEvent(subscriptionData.referenceId, 'subscription_created', {
              plan: subscriptionData.plan ?? 'unknown',
              status: subscriptionData.status,
              reference_id: subscriptionData.referenceId,
            })
          } catch (instrumentationError) {
            logger.warn('Failed to record subscription-created instrumentation', {
              subscriptionId: subscriptionData.id,
              referenceId: subscriptionData.referenceId,
              error: instrumentationError,
            })
          }
        }
      }
    )
  } catch (error) {
    logger.error('Failed to handle subscription creation usage reset', {
      subscriptionId: subscriptionData.id,
      referenceId: subscriptionData.referenceId,
      error,
    })
    throw error
  }
}

/**
 * Spends an organization's prepaid credit on its final-period overage and returns the overage now
 * covered: what threshold billing already collected this period plus the credit spent. The result
 * is stored as a receipt for the subscription's terminal period in the same transaction as the
 * spend, so processing the deletion again (a retried webhook, whose bookkeeping already reset the
 * tracker) returns the first answer and spends nothing twice. When the tracker belongs to an
 * elapsed, forgiven period (`trackerIsCurrent` false) its collections count for nothing here and
 * are replaced, but the credit still covers the final period.
 */
async function spendFinalPrepaidCredit(params: {
  organizationId: string
  subscriptionId: string
  periodStart: Date | null
  totalOverage: number
  trackerIsCurrent: boolean
}): Promise<number> {
  const { organizationId, totalOverage, trackerIsCurrent } = params
  return db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ userId: member.userId })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.role, 'owner')))
      .limit(1)
    if (!owner) {
      logger.warn('Organization has no owner when settling final overage', { organizationId })
      return 0
    }
    const [tracker] = await tx
      .select({ billedOverageThisPeriod: userStats.billedOverageThisPeriod })
      .from(userStats)
      .where(eq(userStats.userId, owner.userId))
      .for('update')
      .limit(1)
    const [org] = await tx
      .select({ creditBalance: organization.creditBalance })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for('update')
      .limit(1)
    const settlement = `${params.subscriptionId}:${params.periodStart?.toISOString() ?? 'unbounded'}`
    const { result } = await executeTransactionallyIdempotent(tx, {
      namespace: 'final-period-prepaid-credit',
      operationId: settlement,
      requestFingerprint: settlement,
      operation: async () => {
        const collected = trackerIsCurrent
          ? toNumber(toDecimal(tracker?.billedOverageThisPeriod))
          : 0
        const credit = Math.min(
          Math.max(0, totalOverage - collected),
          toNumber(toDecimal(org?.creditBalance))
        )
        if (credit <= 0 || !tracker) return collected
        await tx
          .update(organization)
          .set({ creditBalance: sql`GREATEST(0, ${organization.creditBalance} - ${credit})` })
          .where(eq(organization.id, organizationId))
        await tx
          .update(userStats)
          .set({ billedOverageThisPeriod: String(collected + credit) })
          .where(eq(userStats.userId, owner.userId))
        logger.info('Spent prepaid credit on final overage', { organizationId, credit })
        return collected + credit
      },
    })
    return result
  })
}

/**
 * Invoices a cancelled subscription's final-period overage, net of what threshold billing already
 * collected, and returns the amount invoiced. The invoice is collected the way the subscription
 * was: charged to the method on file, or emailed when the customer pays by invoice.
 */
async function invoiceFinalOverage(params: {
  subscription: { id: string; plan: string | null; referenceId: string }
  periodStart: Date | null
  stripeSubscriptionId: string
  totalOverage: number
  /**
   * The tracker only ever holds collections for the period that began at the close marker — the
   * threshold gate blocks settlement while the marker lags. If the marker was still lagging at
   * claim time (the elapsed close deferred), the tracked amount belongs to that forgiven elapsed
   * period, not the terminal window: subtracting it would under-bill the final invoice.
   */
  markerWasCurrent: boolean
}): Promise<number> {
  const { subscription, stripeSubscriptionId, totalOverage } = params
  if (totalOverage <= 0) return 0

  // An Enterprise contract's prepaid credit is part of what it already paid for, so it covers the
  // final period's usage before anything is invoiced.
  const billedOverage = isEnterprise(subscription.plan)
    ? await spendFinalPrepaidCredit({
        organizationId: subscription.referenceId,
        subscriptionId: subscription.id,
        periodStart: params.periodStart,
        totalOverage,
        trackerIsCurrent: params.markerWasCurrent,
      })
    : params.markerWasCurrent
      ? await getBilledOverageForSubscription(subscription)
      : 0
  const remainingOverage = Math.max(0, totalOverage - billedOverage)

  logger.info('Subscription deleted overage calculation', {
    subscriptionId: subscription.id,
    totalOverage,
    billedOverage,
    remainingOverage,
  })

  if (remainingOverage <= 0 || !stripeSubscriptionId) return 0

  const stripe = requireStripeClient()
  const stripeSubscription = await stripe.subscriptions.retrieve(stripeSubscriptionId)
  const customerId = stripeSubscription.customer as string
  const cents = Math.round(remainingOverage * 100)
  const endedAt = stripeSubscription.ended_at || Math.floor(Date.now() / 1000)
  const billingPeriod = new Date(endedAt * 1000).toISOString().slice(0, 7)
  const sendInvoice = stripeSubscription.collection_method === 'send_invoice'
  const subscriptionPaymentMethod = getPaymentMethodId(stripeSubscription.default_payment_method)

  const itemIdemKey = `final-overage-item:${customerId}:${stripeSubscriptionId}:${billingPeriod}`
  const invoiceIdemKey = `final-overage-invoice:${customerId}:${stripeSubscriptionId}:${billingPeriod}`
  const finalizeIdemKey = `final-overage-finalize:${customerId}:${stripeSubscriptionId}:${billingPeriod}`
  const sendIdemKey = `final-overage-send:${customerId}:${stripeSubscriptionId}:${billingPeriod}`

  const overageInvoice = await stripe.invoices.create(
    {
      customer: customerId,
      ...(sendInvoice
        ? { collection_method: 'send_invoice', days_until_due: INVOICE_DAYS_UNTIL_DUE }
        : {
            collection_method: 'charge_automatically',
            // An unlinked invoice otherwise falls back to the customer's default method only.
            ...(subscriptionPaymentMethod
              ? { default_payment_method: subscriptionPaymentMethod }
              : {}),
          }),
      auto_advance: true,
      description: `Final overage charges for ${subscription.plan} subscription (${billingPeriod})`,
      metadata: {
        type: 'final_overage_billing',
        billingPeriod,
        subscriptionId: stripeSubscriptionId,
        cancelledAt: stripeSubscription.canceled_at?.toString() || '',
      },
    },
    { idempotencyKey: invoiceIdemKey }
  )

  await stripe.invoiceItems.create(
    {
      customer: customerId,
      invoice: overageInvoice.id,
      amount: cents,
      currency: 'usd',
      description: `Usage overage for ${subscription.plan} plan (Final billing period)`,
      metadata: {
        type: 'final_usage_overage',
        usage: remainingOverage.toFixed(2),
        totalOverage: totalOverage.toFixed(2),
        billedOverage: billedOverage.toFixed(2),
        billingPeriod,
      },
    },
    { idempotencyKey: itemIdemKey }
  )

  if (overageInvoice.id) {
    const finalized = await stripe.invoices.finalizeInvoice(
      overageInvoice.id,
      {},
      { idempotencyKey: finalizeIdemKey }
    )
    if (sendInvoice && finalized.status === 'open') {
      await stripe.invoices.sendInvoice(overageInvoice.id, {}, { idempotencyKey: sendIdemKey })
    }
  }

  logger.info('Created final overage invoice for cancelled subscription', {
    subscriptionId: subscription.id,
    stripeSubscriptionId,
    invoiceId: overageInvoice.id,
    totalOverage,
    billedOverage,
    remainingOverage,
    cents,
    billingPeriod,
    collectionMethod: stripeSubscription.collection_method,
  })
  return remainingOverage
}

/**
 * Handles a subscription deletion (cancel) event. Bills any final-period
 * overages, resets usage, and transitions the organization to a dormant
 * state via `transitionOrganizationToDormantState` — the sole trigger for
 * detaching an organization's workspaces. Wrapped in
 * `stripeWebhookIdempotency` so duplicate event deliveries collapse to one
 * execution; if any step throws, the webhook retries from scratch.
 */
export async function handleSubscriptionDeleted(
  subscription: {
    id: string
    plan: string | null
    referenceId: string
    stripeSubscriptionId: string | null
    seats?: number | null
    billingInterval?: string | null
    periodStart?: Date | null
    periodEnd?: Date | null
    trialEnd?: Date | null
    metadata?: unknown
  },
  stripeEventId?: string
) {
  const stripeSubscriptionId = subscription.stripeSubscriptionId || ''

  logger.info('Processing subscription deletion', {
    stripeEventId,
    stripeSubscriptionId,
    subscriptionId: subscription.id,
  })

  // Fall back to the subscription DB id when we don't have an event id
  // (e.g. called outside the Stripe webhook context). Still dedupes a
  // single subscription's deletion, just not event-granular.
  const idempotencyIdentifier = stripeEventId ?? `sub:${subscription.id}`

  try {
    await stripeWebhookIdempotency.executeWithIdempotency(
      'subscription-deleted',
      idempotencyIdentifier,
      async () => {
        await finishUsagePeriodRestatement(subscription.id)

        // Settle any elapsed period the sweep has not closed yet — a deleted
        // subscription leaves the sweep's candidate set, so this is the last
        // chance to bill it (and to reset the threshold tracker so the
        // terminal settlement below is not offset by the elapsed period's
        // collections).
        await closeElapsedPeriodBeforeDeletion(subscription.id)

        // Then claim the terminal period BEFORE computing or charging: this
        // reads the row's fresh period (webhook payloads can be stale across
        // a rollover), serializes with the cycle-close sweep, and marks the
        // terminal period settled so a still-running request's later charge
        // is refused instead of landing after the final invoice. A lagging
        // marker here means the close above deferred OR a rollover committed
        // in between — run the close once more (it settles a freshly elapsed
        // period; a deferred close defers again, loudly), then seal so the
        // marker cannot be raced indefinitely and an in-flight sweep aborts
        // its conflicting close.
        let terminal = await claimTerminalPeriod(subscription.id)
        if (!terminal.markerWasCurrent) {
          await closeElapsedPeriodBeforeDeletion(subscription.id)
          terminal = await claimTerminalPeriod(subscription.id, { sealLagging: true })
        }
        const settlementPeriod = {
          periodStart: terminal.periodStart ?? subscription.periodStart ?? null,
          periodEnd: terminal.periodEnd ?? subscription.periodEnd ?? null,
        }
        // Better Auth hands over only its own subscription fields; the contract terms that decide
        // whether a self-serve Enterprise bills overage live in the row's metadata.
        const metadata = terminal.metadata ?? subscription.metadata

        // A sponsored Team invoices nothing, but its final period's usage past the allowance
        // spends prepaid credit exactly as a closed period's does; otherwise the credit outlives
        // the sponsorship and buys the same usage again.
        const sponsorship = await selectSponsorship(db, subscription.id)
        // The same rule as cycle close decides whether the final period was sponsored.
        const creditFunded = settlementPeriod.periodEnd
          ? sponsoredTeamPeriod(sponsorship, settlementPeriod.periodEnd)
          : billingPolicy({ plan: subscription.plan, metadata }, sponsorship).overage === 'credit'
        const totalOverage = await calculateSubscriptionOverage(
          { ...subscription, ...settlementPeriod, metadata, sponsorship },
          { measureCreditFunded: creditFunded }
        )
        if (creditFunded) {
          await spendFinalPrepaidCredit({
            organizationId: subscription.referenceId,
            subscriptionId: subscription.id,
            periodStart: settlementPeriod.periodStart,
            totalOverage,
            trackerIsCurrent: terminal.markerWasCurrent,
          })
        }
        const remainingOverage = creditFunded
          ? 0
          : await invoiceFinalOverage({
              subscription,
              periodStart: settlementPeriod.periodStart,
              stripeSubscriptionId,
              totalOverage,
              markerWasCurrent: terminal.markerWasCurrent,
            })

        if (isEnterprise(subscription.plan)) {
          await writeFinalPeriodBookkeeping({
            id: subscription.id,
            plan: subscription.plan,
            referenceId: subscription.referenceId,
            billingInterval: subscription.billingInterval ?? null,
            ...settlementPeriod,
            metadata,
          })

          const dormantResult = await transitionOrganizationToDormantState(
            subscription.referenceId,
            subscription.id
          )

          logger.info('Successfully processed enterprise subscription cancellation', {
            subscriptionId: subscription.id,
            stripeSubscriptionId,
            ...dormantResult,
          })

          const enterpriseActorId = await resolveSubscriptionActorId(subscription.referenceId)
          recordAudit({
            actorId: enterpriseActorId,
            action: AuditAction.SUBSCRIPTION_CANCELLED,
            resourceType: AuditResourceType.SUBSCRIPTION,
            resourceId: subscription.id,
            description: `Enterprise subscription cancelled for ${subscription.referenceId}`,
            metadata: {
              plan: subscription.plan,
              referenceId: subscription.referenceId,
              organizationId: subscription.referenceId,
              kind: 'enterprise',
            },
          })
          captureServerEvent(subscription.referenceId, 'subscription_cancelled', {
            plan: subscription.plan ?? 'unknown',
            reference_id: subscription.referenceId,
          })

          return { totalOverage, remainingOverage, kind: 'enterprise' as const }
        }

        await writeFinalPeriodBookkeeping({
          id: subscription.id,
          plan: subscription.plan,
          referenceId: subscription.referenceId,
          billingInterval: subscription.billingInterval ?? null,
          ...settlementPeriod,
          metadata,
        })

        let restoredProCount = 0
        let membersSynced = 0
        let workspacesDetached = 0

        const isOrgScoped = await isSubscriptionOrgScoped(subscription)
        if (isOrgScoped) {
          const dormantResult = await transitionOrganizationToDormantState(
            subscription.referenceId,
            subscription.id
          )
          restoredProCount = dormantResult.restoredProCount
          membersSynced = dormantResult.membersSynced
          workspacesDetached = dormantResult.workspacesDetached
        } else if (isPro(subscription.plan)) {
          await syncUsageLimitsFromSubscription(subscription.referenceId)
          membersSynced = 1
        }

        logger.info('Successfully processed subscription cancellation', {
          subscriptionId: subscription.id,
          stripeSubscriptionId,
          plan: subscription.plan,
          totalOverage,
          restoredProCount,
          membersSynced,
          workspacesDetached,
        })

        const cancelActorId = await resolveSubscriptionActorId(subscription.referenceId)
        recordAudit({
          actorId: cancelActorId,
          action: AuditAction.SUBSCRIPTION_CANCELLED,
          resourceType: AuditResourceType.SUBSCRIPTION,
          resourceId: subscription.id,
          description: `Subscription cancelled on ${subscription.plan ?? 'unknown'} plan for ${subscription.referenceId}`,
          metadata: {
            plan: subscription.plan,
            referenceId: subscription.referenceId,
            totalOverage,
            ...(isOrgScoped ? { organizationId: subscription.referenceId } : {}),
          },
        })
        // A trial canceled for a prepaid card never became a plan: no churn event, and its own
        // notice already went out in place of a plan-ended email.
        if (!isCanceledPrepaidTrial(metadata)) {
          captureServerEvent(subscription.referenceId, 'subscription_cancelled', {
            plan: subscription.plan ?? 'unknown',
            reference_id: subscription.referenceId,
          })
          await sendPlanEndedEmail(subscription, cancelActorId)
        }

        return { totalOverage, remainingOverage, restoredProCount, workspacesDetached }
      }
    )
  } catch (error) {
    logger.error('Failed to handle subscription deletion', {
      subscriptionId: subscription.id,
      stripeSubscriptionId,
      error,
    })
    throw error
  }
}
