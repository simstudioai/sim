import { db } from '@sim/db'
import { idempotencyKey } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq, gt, lt, sql } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Durable leases that serialize writes to one Stripe subscription, kept as rows in the
 * idempotency-key table so no transaction or pooled connection is held while Stripe is called.
 * Each use has the same mechanism under its own key prefix: the Enterprise reconciler waits for
 * its lease, and a sponsorship's term writes never wait.
 */

/** Leases that serialize the Enterprise reconciler's Stripe read and fenced local apply. */
const ENTERPRISE_LEASE_PREFIX = 'stripe-enterprise-reconciliation'
const LEASE_TTL_MS = 10 * 60 * 1000
const LEASE_WAIT_TIMEOUT_MS = 30 * 1000
const LEASE_POLL_INTERVAL_MS = 100

interface StoredLease {
  kind: 'enterprise-reconciliation-lease'
  token: string
}

/** A held lease: its row key and the token that proves this holder still owns it. */
export interface StripeLease {
  key: string
  token: string
}

/** Where leases live; a test substitutes its own. */
export interface StripeLeaseStore {
  tryAcquire(subscriptionId: string): Promise<StripeLease | null>
  assertHeld(tx: DbOrTx, lease: StripeLease): Promise<void>
  release(lease: StripeLease): Promise<void>
}

/** The lease expired and may have been taken over, so the holder must not record its write. */
export class StripeLeaseLostError extends Error {
  constructor(label: string, subscriptionId: string) {
    super(`${label} lease was lost for ${subscriptionId}`)
    this.name = 'StripeLeaseLostError'
  }
}

/** Leases that serialize a sponsorship's Stripe writes (its sync, paid-phase start and end). */
const SPONSORSHIP_LEASE_PREFIX = 'stripe-sponsorship-terms'

function databaseLeaseStore(prefix: string, label: string): StripeLeaseStore {
  return {
    async tryAcquire(subscriptionId) {
      const key = `${prefix}:${subscriptionId}`
      const token = generateId()
      const now = new Date()
      const staleBefore = new Date(now.getTime() - LEASE_TTL_MS)
      const storedLease: StoredLease = {
        kind: 'enterprise-reconciliation-lease',
        token,
      }

      const acquired = await db
        .insert(idempotencyKey)
        .values({ key, result: storedLease, createdAt: now })
        .onConflictDoUpdate({
          target: [idempotencyKey.key],
          set: { result: storedLease, createdAt: now },
          // A crashed holder can be reclaimed, but a live holder cannot be
          // displaced while it is between the Stripe read and the fenced write.
          setWhere: lt(idempotencyKey.createdAt, staleBefore),
        })
        .returning({ key: idempotencyKey.key })

      return acquired.length > 0 ? { key, token } : null
    },

    async assertHeld(tx, lease) {
      const freshAfter = new Date(Date.now() - LEASE_TTL_MS)
      const [held] = await tx
        .select({ key: idempotencyKey.key })
        .from(idempotencyKey)
        .where(
          and(
            eq(idempotencyKey.key, lease.key),
            sql`${idempotencyKey.result} ->> 'token' = ${lease.token}`,
            gt(idempotencyKey.createdAt, freshAfter)
          )
        )
        .for('update')
        .limit(1)

      if (!held) {
        const subscriptionId = lease.key.slice(`${prefix}:`.length)
        throw new StripeLeaseLostError(label, subscriptionId)
      }
    },

    async release(lease) {
      await db
        .delete(idempotencyKey)
        .where(
          and(
            eq(idempotencyKey.key, lease.key),
            sql`${idempotencyKey.result} ->> 'token' = ${lease.token}`
          )
        )
    },
  }
}

const enterpriseLeaseStore = databaseLeaseStore(
  ENTERPRISE_LEASE_PREFIX,
  'Enterprise reconciliation'
)
const sponsorshipLeaseStore = databaseLeaseStore(
  SPONSORSHIP_LEASE_PREFIX,
  'Sponsorship Stripe terms'
)

interface WithLeaseOptions {
  store?: StripeLeaseStore
  now?: () => number
  wait?: (milliseconds: number) => Promise<void>
  waitTimeoutMs?: number
  pollIntervalMs?: number
}

/**
 * Serializes the authoritative Stripe read and the fenced local apply for a
 * subscription. This is a durable lease rather than a database lock, so no
 * transaction or pooled connection is held while Stripe is called.
 */
export async function withEnterpriseReconciliationLease<T>(
  subscriptionId: string,
  operation: (lease: StripeLease) => Promise<T>,
  options: WithLeaseOptions = {}
): Promise<T> {
  const store = options.store ?? enterpriseLeaseStore
  const now = options.now ?? Date.now
  const wait =
    options.wait ??
    ((milliseconds: number) => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)))
  const waitTimeoutMs = options.waitTimeoutMs ?? LEASE_WAIT_TIMEOUT_MS
  const pollIntervalMs = options.pollIntervalMs ?? LEASE_POLL_INTERVAL_MS
  const deadline = now() + waitTimeoutMs

  let lease: StripeLease | null = null
  while (!lease) {
    lease = await store.tryAcquire(subscriptionId)
    if (lease) break
    if (now() >= deadline) {
      throw new Error(`Timed out waiting for the lease on Stripe subscription ${subscriptionId}`)
    }
    await wait(pollIntervalMs)
  }

  try {
    return await operation(lease)
  } finally {
    await store.release(lease)
  }
}

export async function assertEnterpriseReconciliationLeaseHeld(
  tx: DbOrTx,
  lease: StripeLease
): Promise<void> {
  await enterpriseLeaseStore.assertHeld(tx, lease)
}

/** Another write of a sponsorship's Stripe terms holds the lease; the caller retries later. */
export class SponsorshipStripeBusyError extends Error {
  constructor(stripeSubscriptionId: string) {
    super(`Another write of the sponsorship terms of ${stripeSubscriptionId} is in progress`)
    this.name = 'SponsorshipStripeBusyError'
  }
}

/**
 * Serializes every write of a sponsorship's terms to one Stripe subscription: the lifecycle sync,
 * the paid-phase start and an end now. Same mechanism as the Enterprise reconciler's, own key. It
 * never waits: a caller that finds the lease held
 * throws {@link SponsorshipStripeBusyError} and retries later (the outbox defers, Stripe redelivers
 * the webhook), so no worker or webhook request sits blocked behind a slow Stripe write.
 */
export async function withSponsorshipStripeLease<T>(
  stripeSubscriptionId: string,
  operation: (lease: StripeLease) => Promise<T>
): Promise<T> {
  const lease = await sponsorshipLeaseStore.tryAcquire(stripeSubscriptionId)
  if (!lease) throw new SponsorshipStripeBusyError(stripeSubscriptionId)
  try {
    return await operation(lease)
  } finally {
    await sponsorshipLeaseStore.release(lease)
  }
}

/**
 * Fences a recording transaction to the sponsorship lease it ran under, so a holder that outlived
 * the lease's TTL, and may have been overtaken, cannot record what it applied.
 */
export async function assertSponsorshipStripeLeaseHeld(
  tx: DbOrTx,
  lease: StripeLease
): Promise<void> {
  await sponsorshipLeaseStore.assertHeld(tx, lease)
}
