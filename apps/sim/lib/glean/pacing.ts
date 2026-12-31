import { interruptibleSleep } from '@sim/utils/helpers'
import type {
  TokenBucketConfig,
  TokenBucketReservation,
} from '@/lib/core/rate-limiter/storage/adapter'
import { createStorageAdapter } from '@/lib/core/rate-limiter/storage/factory'
import { createGleanTransientError } from '@/lib/glean/errors'

/** Whose limits a request counts against: one person's, and their whole tenant's. */
export interface GleanRequester {
  /** The tenant's backend host. */
  tenant: string
  userId: string
}

/**
 * Glean allows a person 30 requests a second and 5 searches, and a tenant 8,000 requests a minute
 * and 100 a second from one address. A bucket can give out its whole burst and its refill within
 * one second, so burst plus refill is what stays under each limit: 25, 4, and 100 a second
 * (about 5,400 a minute, which leaves Glean's own users room).
 */
const PERSON: TokenBucketConfig = { maxTokens: 5, refillRate: 1, refillIntervalMs: 50 }
const PERSON_SEARCH: TokenBucketConfig = { maxTokens: 1, refillRate: 1, refillIntervalMs: 334 }
const TENANT: TokenBucketConfig = { maxTokens: 10, refillRate: 9, refillIntervalMs: 100 }

/** A longer pause than this is more likely a bad header than a real limit. */
const MAX_PAUSE_MS = 15 * 60 * 1000

const personKey = ({ tenant, userId }: GleanRequester) => `glean:person:${tenant}:${userId}`
const pauseKey = (requester: GleanRequester) => `${personKey(requester)}:pause`

/**
 * Waits until one request may be sent. Every worker shares the limits through Redis, so two runs
 * never add up to more than Glean allows.
 *
 * @throws A `rate_limit` error when the wait would pass `deadlineAt`.
 */
export async function waitForGleanCapacity(
  requester: GleanRequester,
  options: { search: boolean; deadlineAt: number; signal: AbortSignal }
): Promise<void> {
  const reservations: TokenBucketReservation[] = [
    { key: personKey(requester), cost: 1, config: PERSON },
    { key: `glean:tenant:${requester.tenant}`, cost: 1, config: TENANT },
  ]
  if (options.search) {
    reservations.push({ key: `${personKey(requester)}:search`, cost: 1, config: PERSON_SEARCH })
  }
  for (;;) {
    options.signal.throwIfAborted()
    const admission = await createStorageAdapter().consumeTokensAtomically(reservations, {
      cooldownKeys: [pauseKey(requester)],
      deadlineAt: options.deadlineAt,
      signal: options.signal,
    })
    if (admission.allowed) return
    const waitMs = Math.max(1, admission.retryAfterMs)
    if (Date.now() + waitMs >= options.deadlineAt) {
      throw createGleanTransientError('rate_limit', { retryAfterMs: waitMs })
    }
    await interruptibleSleep(waitMs, options.signal)
  }
}

/** Holds back all of a person's requests, in every worker, after Glean said how long to wait. */
export async function pauseGleanRequests(requester: GleanRequester, waitMs: number): Promise<void> {
  await createStorageAdapter().setCooldownUntil(
    pauseKey(requester),
    new Date(Date.now() + Math.min(waitMs, MAX_PAUSE_MS))
  )
}
