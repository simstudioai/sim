import { db } from '@sim/db'
import { subscription } from '@sim/db/schema'
import { toRecord } from '@sim/utils/object'
import { eq } from 'drizzle-orm'
import type Stripe from 'stripe'
import {
  type IssuedSubscriptionKind,
  isNonterminalSubscriptionStatus,
  metadataString,
} from '@/lib/billing/issued-subscriptions/metadata'

/**
 * Finds the organization's local subscription row that belongs to this operation, by operation
 * metadata or by the Stripe id the caller already expects, and returns its Stripe subscription
 * id. Throws when two rows claim the operation, or when any other nonterminal subscription exists:
 * an organization holds one live subscription, so issuing a second must fail before Stripe.
 */
export async function findLocalIssuedSubscription(params: {
  kind: IssuedSubscriptionKind
  organizationId: string
  operationId: string
  expectedStripeSubscriptionId: string | null
}): Promise<string | null> {
  const rows = await db
    .select({
      status: subscription.status,
      stripeSubscriptionId: subscription.stripeSubscriptionId,
      metadata: subscription.metadata,
    })
    .from(subscription)
    .where(eq(subscription.referenceId, params.organizationId))

  let recoveredStripeSubscriptionId: string | null = null
  for (const row of rows) {
    const belongsToOperation =
      metadataString(row.metadata, params.kind.metadataKey) === params.operationId
    const isExpected =
      Boolean(params.expectedStripeSubscriptionId) &&
      row.stripeSubscriptionId === params.expectedStripeSubscriptionId

    if (belongsToOperation || isExpected) {
      if (
        row.stripeSubscriptionId &&
        recoveredStripeSubscriptionId &&
        recoveredStripeSubscriptionId !== row.stripeSubscriptionId
      ) {
        throw new Error(
          `Multiple Stripe subscriptions exist for this ${params.kind.label} operation`
        )
      }
      recoveredStripeSubscriptionId = row.stripeSubscriptionId ?? recoveredStripeSubscriptionId
      continue
    }

    if (isNonterminalSubscriptionStatus(row.status)) {
      throw new Error('Organization already has a different nonterminal subscription')
    }
  }
  return recoveredStripeSubscriptionId
}

/**
 * Finds this operation's subscription among the customer's Stripe subscriptions, so a create whose
 * checkpoint was lost is recovered instead of repeated. Throws when two subscriptions claim the
 * operation, when another nonterminal subscription is tagged to the same organization, or when the
 * caller expected a specific subscription that Stripe no longer has.
 */
export async function findStripeIssuedSubscription(params: {
  stripe: Stripe
  kind: IssuedSubscriptionKind
  customerId: string
  organizationId: string
  operationId: string
  expectedStripeSubscriptionId: string | null
}): Promise<Stripe.Subscription | null> {
  let matching: Stripe.Subscription | null = null
  let startingAfter: string | undefined

  for (;;) {
    const page = await params.stripe.subscriptions.list({
      customer: params.customerId,
      status: 'all',
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    })
    for (const candidate of page.data) {
      const belongsToOperation =
        candidate.metadata?.[params.kind.metadataKey] === params.operationId
      const isExpected = candidate.id === params.expectedStripeSubscriptionId
      if (belongsToOperation || isExpected) {
        if (matching && matching.id !== candidate.id) {
          throw new Error(
            `Multiple Stripe subscriptions exist for this ${params.kind.label} operation`
          )
        }
        matching = candidate
        continue
      }
      if (
        subscriptionOrganizationId(candidate.metadata) === params.organizationId &&
        isNonterminalSubscriptionStatus(candidate.status)
      ) {
        throw new Error('Organization already has a different nonterminal Stripe subscription')
      }
    }
    if (!page.has_more) break
    startingAfter = page.data.at(-1)?.id
    if (!startingAfter) break
  }

  if (params.expectedStripeSubscriptionId && !matching) {
    throw new Error('Recorded Stripe subscription could not be recovered')
  }
  return matching
}

/**
 * The organization a Stripe subscription's metadata names: its `referenceId` when set, otherwise
 * its `organizationId`. Null when the one it reads is not a non-empty string.
 */
function subscriptionOrganizationId(metadata: unknown): string | null {
  const record = toRecord(metadata)
  const value = record.referenceId ?? record.organizationId
  return typeof value === 'string' && value.length > 0 ? value : null
}
