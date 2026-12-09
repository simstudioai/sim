import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import type Stripe from 'stripe'
import type { IssuedSubscriptionKind } from '@/lib/billing/issued-subscriptions/metadata'

async function findOperationCustomer(params: {
  stripe: Stripe
  kind: IssuedSubscriptionKind
  email: string
  operationId: string
}): Promise<Stripe.Customer | null> {
  let match: Stripe.Customer | null = null
  let startingAfter: string | undefined
  for (;;) {
    const page = await params.stripe.customers.list({
      email: params.email,
      limit: 100,
      ...(startingAfter ? { starting_after: startingAfter } : {}),
    })
    for (const candidate of page.data) {
      if (candidate.metadata?.[params.kind.metadataKey] !== params.operationId) continue
      if (match && match.id !== candidate.id) {
        throw new Error(`Multiple Stripe customers exist for this ${params.kind.label} operation`)
      }
      match = candidate
    }
    if (!page.has_more) break
    startingAfter = page.data.at(-1)?.id
    if (!startingAfter) break
  }
  return match
}

/**
 * Returns the owner's canonical Stripe customer, which is `user.stripeCustomerId`: card, billing
 * portal and every subscription the owner pays for share it. When the owner has none yet, this
 * recovers the operation's customer (from the caller's checkpoint, else by operation metadata)
 * or creates one under an operation-stable idempotency key, then attaches it with a
 * compare-and-set so a concurrent checkout that attached first wins. The caller checkpoints the
 * returned id.
 */
export async function resolveOwnerStripeCustomer(params: {
  stripe: Stripe
  kind: IssuedSubscriptionKind
  operationId: string
  checkpointedCustomerId: string | null
  owner: { id: string; name: string; email: string; stripeCustomerId: string | null }
}): Promise<string> {
  if (params.owner.stripeCustomerId) return params.owner.stripeCustomerId

  let candidateId = params.checkpointedCustomerId
  if (!candidateId) {
    candidateId =
      (
        await findOperationCustomer({
          stripe: params.stripe,
          kind: params.kind,
          email: params.owner.email,
          operationId: params.operationId,
        })
      )?.id ?? null
  }
  if (!candidateId) {
    const customer = await params.stripe.customers.create(
      {
        email: params.owner.email,
        name: params.owner.name,
        metadata: {
          [params.kind.metadataKey]: params.operationId,
          ownerUserId: params.owner.id,
        },
      },
      { idempotencyKey: `${params.kind.idempotencyPrefix}:${params.operationId}:customer` }
    )
    candidateId = customer.id
  }

  const attached = await db
    .update(user)
    .set({ stripeCustomerId: candidateId, updatedAt: new Date() })
    .where(and(eq(user.id, params.owner.id), isNull(user.stripeCustomerId)))
    .returning({ stripeCustomerId: user.stripeCustomerId })
  if (attached[0]?.stripeCustomerId) return attached[0].stripeCustomerId

  const [current] = await db
    .select({ stripeCustomerId: user.stripeCustomerId })
    .from(user)
    .where(eq(user.id, params.owner.id))
    .limit(1)
  if (!current?.stripeCustomerId) throw new Error('Unable to establish canonical Stripe customer')
  return current.stripeCustomerId
}
