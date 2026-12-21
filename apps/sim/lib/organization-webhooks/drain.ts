import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { db } from '@sim/db'
import {
  organizationWebhookDelivery,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { backoffWithJitter } from '@sim/utils/retry'
import { truncate } from '@sim/utils/string'
import { and, asc, eq, inArray, isNotNull, isNull, lt, lte, or, sql } from 'drizzle-orm'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { enqueueOutboxEvent, hasOtherPendingOutboxEvent } from '@/lib/core/outbox/service'
import { decryptSecret } from '@/lib/core/security/encryption'
import {
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import type { DbTransaction } from '@/lib/db/types'
import { cancelPendingDeliveriesTx } from '@/lib/organization-webhooks/deliveries'
import {
  ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
  ORGANIZATION_WEBHOOK_DRAIN_EVENT,
} from '@/lib/organization-webhooks/events'
import {
  ORGANIZATION_WEBHOOK_SIGNATURE_VERSION,
  signOrganizationWebhookBody,
} from '@/lib/organization-webhooks/signing'

const logger = createLogger('OrganizationWebhookDrain')

/** How long an endpoint may keep failing before Sim turns it off. */
const DISABLE_AFTER_FAILING_MS = 72 * 60 * 60_000
/** Wait before a delivery's next attempt after each failure; the last repeats until it expires. */
const RETRY_DELAYS_MS = [
  60_000,
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
  60 * 60_000,
  2 * 60 * 60_000,
  4 * 60 * 60_000,
]
/** The most a retry's jitter stretches its delay. */
const RETRY_JITTER = 1.2
/**
 * How long after the previous failure the next one still continues the failure streak: past the
 * longest jittered retry wait, plus an hour for a late wake. A longer gap means the endpoint had
 * nothing to retry, so the next failure starts a new streak. organization-webhooks.mdx states it
 * (5 hours 48 minutes): update it with this.
 */
const FAILURE_STREAK_GAP_MS = Math.max(...RETRY_DELAYS_MS) * RETRY_JITTER + 60 * 60_000
/**
 * How long before its window ends a delivery whose backoff would outlast the window gets its last
 * attempt, so a failure late in the window still leaves it one more try.
 */
const FINAL_ATTEMPT_LEAD_MS = 60_000
/** Kept short: drains run in the shared outbox worker, one attempt at a time. */
const ATTEMPT_TIMEOUT_MS = 5_000
const TIMEOUT_ERROR = `The endpoint did not respond within ${ATTEMPT_TIMEOUT_MS / 1000} seconds`
/** How long one drain run sends before yielding the worker; the next run picks up the backlog. */
const DRAIN_BUDGET_MS = 45_000
/** Longer than a run can take, so a live drain never loses it; a dead one's lapses on its own. */
const DRAIN_LEASE_MS = 120_000
const DRAIN_BATCH_SIZE = 50
/** How soon a run that found the endpoint leased looks again once the lease is gone. */
const LEASE_RETRY_MS = 1_000
/** The longest a run that lost the lease waits: the holder releases it as soon as it finishes. */
const LEASE_WAIT_MAX_MS = 5_000
const MAX_RESPONSE_BYTES = 64 * 1024
const MAX_ERROR_LENGTH = 500
const USER_AGENT = 'Sim-Webhooks/1.0'
/** How stale `last_success_at` may get before a success rewrites it. */
const LAST_SUCCESS_RESOLUTION_MS = 60_000

type Endpoint = typeof organizationWebhookEndpoint.$inferSelect

/** Queue order, served by the pending-queue index: event time, then the delivery's own. */
const QUEUE_ORDER = [
  asc(organizationWebhookDelivery.eventCreatedAt),
  asc(organizationWebhookDelivery.eventId),
  asc(organizationWebhookDelivery.createdAt),
  asc(organizationWebhookDelivery.id),
]

/** What the drain's outbox row does next. */
export type DrainOutcome =
  { kind: 'done' } | { kind: 'continue' } | { kind: 'wait'; ms: number; reason: string }

type AttemptOutcome =
  { ok: true; status: number } | { ok: false; status: number | null; error: string }

interface QueuedDelivery {
  id: string
  attempts: number
  nextAttemptAt: Date | null
  expiresAt: Date
  eventId: string
  eventType: string
  payload: unknown
}

/**
 * Takes the endpoint's drain lease, so a second drain of the same endpoint, from a second outbox
 * row or worker, never sends alongside this one. Returns the endpoint as leased, or null when it
 * is gone, turned off, or leased by a drain still running.
 */
async function acquireLease(endpointId: string, now: Date, until: Date): Promise<Endpoint | null> {
  const [endpoint] = await db
    .update(organizationWebhookEndpoint)
    .set({ drainLockedUntil: until })
    .where(
      and(
        eq(organizationWebhookEndpoint.id, endpointId),
        eq(organizationWebhookEndpoint.status, 'active'),
        or(
          isNull(organizationWebhookEndpoint.drainLockedUntil),
          lt(organizationWebhookEndpoint.drainLockedUntil, now)
        )
      )
    )
    .returning()
  return endpoint ?? null
}

/** The current secret, then the rotated-out one while it is still valid. */
async function signingSecrets(endpoint: Endpoint, now: Date): Promise<string[]> {
  const { decrypted: current } = await decryptSecret(endpoint.encryptedSecret)
  if (
    !endpoint.previousEncryptedSecret ||
    !endpoint.previousSecretExpiresAt ||
    endpoint.previousSecretExpiresAt <= now
  ) {
    return [current]
  }
  const { decrypted: previous } = await decryptSecret(endpoint.previousEncryptedSecret)
  return [current, previous]
}

/**
 * One signed POST. The address is resolved and checked against the egress policy on every
 * attempt, redirects are refused, and only the status is kept from the response. The whole
 * attempt, DNS included, ends at {@link ATTEMPT_TIMEOUT_MS}: the request's own `timeout` only
 * bounds inactivity, so a receiver trickling bytes would otherwise hold the shared worker. When
 * the outbox aborts the handler instead, that rethrows, so the outbox decides what happens next
 * and the endpoint is not counted as failing.
 */
async function sendAttempt(
  endpoint: Endpoint,
  delivery: QueuedDelivery,
  secrets: readonly string[],
  handlerSignal: AbortSignal
): Promise<AttemptOutcome> {
  const signal = AbortSignal.any([handlerSignal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)])
  const body = JSON.stringify(delivery.payload)
  try {
    const resolved = await validateUrlWithDNS(endpoint.url, 'url', 'configuredEndpoint', {
      signal,
    })
    handlerSignal.throwIfAborted()
    if (!resolved.isValid) {
      return { ok: false, status: null, error: signal.aborted ? TIMEOUT_ERROR : resolved.error }
    }
    const timestamp = Math.floor(Date.now() / 1000)
    const response = await secureFetchWithPinnedIP(endpoint.url, resolved.resolvedIP, {
      profile: 'configuredEndpoint',
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        'X-Sim-Timestamp': timestamp.toString(),
        'X-Sim-Signature-Version': ORGANIZATION_WEBHOOK_SIGNATURE_VERSION,
        'X-Sim-Signature': signOrganizationWebhookBody(body, secrets, timestamp),
        'X-Sim-Event-Id': delivery.eventId,
        'X-Sim-Event-Type': delivery.eventType,
        'X-Sim-Delivery-Id': delivery.id,
        'Idempotency-Key': delivery.eventId,
      },
      signal,
      timeout: ATTEMPT_TIMEOUT_MS,
      maxRedirects: 0,
      maxResponseBytes: MAX_RESPONSE_BYTES,
    })
    await response.body?.cancel().catch(() => undefined)
    if (response.status >= 200 && response.status < 300) {
      return { ok: true, status: response.status }
    }
    return {
      ok: false,
      status: response.status,
      error: `The endpoint responded with HTTP ${response.status}`,
    }
  } catch (error) {
    handlerSignal.throwIfAborted()
    if (signal.aborted) return { ok: false, status: null, error: TIMEOUT_ERROR }
    return { ok: false, status: null, error: toError(error).message }
  }
}

/**
 * The endpoint's pending deliveries in the order it receives them: by when their events happened,
 * which is usually, though not always, the order they were fanned out.
 */
async function nextBatch(endpointId: string): Promise<QueuedDelivery[]> {
  return db
    .select({
      id: organizationWebhookDelivery.id,
      attempts: organizationWebhookDelivery.attempts,
      nextAttemptAt: organizationWebhookDelivery.nextAttemptAt,
      expiresAt: organizationWebhookDelivery.expiresAt,
      eventId: organizationWebhookDelivery.eventId,
      eventType: organizationWebhookEvent.type,
      payload: organizationWebhookEvent.payload,
    })
    .from(organizationWebhookDelivery)
    .innerJoin(
      organizationWebhookEvent,
      eq(organizationWebhookEvent.id, organizationWebhookDelivery.eventId)
    )
    .where(
      and(
        eq(organizationWebhookDelivery.endpointId, endpointId),
        eq(organizationWebhookDelivery.status, 'pending')
      )
    )
    .orderBy(...QUEUE_ORDER)
    .limit(DRAIN_BATCH_SIZE)
}

/**
 * Whether the delivery may still be sent as this run leased the endpoint: the endpoint is still
 * active with the same URL and signing secrets, and the delivery is still pending. One read by
 * primary key, before every send, so a change made while the run is going (turning the endpoint
 * off, deleting it, changing its URL, rotating its secret) holds from the next send on.
 */
async function stillCurrent(
  endpoint: Endpoint,
  deliveryId: string
): Promise<'current' | 'endpoint_gone' | 'endpoint_changed' | 'delivery_settled'> {
  const [row] = await db
    .select({
      deliveryStatus: organizationWebhookDelivery.status,
      status: organizationWebhookEndpoint.status,
      url: organizationWebhookEndpoint.url,
      encryptedSecret: organizationWebhookEndpoint.encryptedSecret,
      previousEncryptedSecret: organizationWebhookEndpoint.previousEncryptedSecret,
      previousSecretExpiresAt: organizationWebhookEndpoint.previousSecretExpiresAt,
    })
    .from(organizationWebhookDelivery)
    .innerJoin(
      organizationWebhookEndpoint,
      eq(organizationWebhookEndpoint.id, organizationWebhookDelivery.endpointId)
    )
    .where(eq(organizationWebhookDelivery.id, deliveryId))
    .limit(1)
  if (!row || row.status !== 'active') return 'endpoint_gone'
  if (
    row.url !== endpoint.url ||
    row.encryptedSecret !== endpoint.encryptedSecret ||
    row.previousEncryptedSecret !== endpoint.previousEncryptedSecret ||
    row.previousSecretExpiresAt?.getTime() !== endpoint.previousSecretExpiresAt?.getTime()
  ) {
    return 'endpoint_changed'
  }
  return row.deliveryStatus === 'pending' ? 'current' : 'delivery_settled'
}

/** Fails the endpoint's pending deliveries whose 24 hours have passed. */
async function failExpiredDeliveries(endpointId: string, now: Date): Promise<void> {
  await db
    .update(organizationWebhookDelivery)
    .set({ status: 'failed', nextAttemptAt: null, completedAt: now })
    .where(
      and(
        eq(organizationWebhookDelivery.endpointId, endpointId),
        eq(organizationWebhookDelivery.status, 'pending'),
        lte(organizationWebhookDelivery.expiresAt, now)
      )
    )
}

/** Endpoint state a result may change: only while the endpoint still has the URL attempted. */
function sameEndpoint(endpoint: Endpoint) {
  return and(
    eq(organizationWebhookEndpoint.id, endpoint.id),
    eq(organizationWebhookEndpoint.url, endpoint.url)
  )
}

async function recordSuccess(
  endpoint: Endpoint,
  delivery: QueuedDelivery,
  status: number,
  attemptedAt: Date
): Promise<void> {
  await db.transaction(async (tx) => {
    // Locks the endpoint first, like every writer of both, and only while it has state to change.
    await tx
      .update(organizationWebhookEndpoint)
      .set({ lastSuccessAt: attemptedAt, failingSince: null, lastFailureAt: null })
      .where(
        and(
          sameEndpoint(endpoint),
          or(
            isNotNull(organizationWebhookEndpoint.failingSince),
            isNull(organizationWebhookEndpoint.lastSuccessAt),
            lt(
              organizationWebhookEndpoint.lastSuccessAt,
              new Date(attemptedAt.getTime() - LAST_SUCCESS_RESOLUTION_MS)
            )
          )
        )
      )
    await tx
      .update(organizationWebhookDelivery)
      .set({
        status: 'succeeded',
        attempts: sql`${organizationWebhookDelivery.attempts} + 1`,
        lastAttemptAt: attemptedAt,
        lastResponseStatus: status,
        lastError: null,
        nextAttemptAt: null,
        completedAt: attemptedAt,
      })
      .where(
        and(
          eq(organizationWebhookDelivery.id, delivery.id),
          // Delivered while the endpoint was being turned off, which cancelled it mid-request; the
          // check before each send keeps a delivery cancelled earlier from getting here.
          inArray(organizationWebhookDelivery.status, ['pending', 'cancelled'])
        )
      )
  })
}

/** The wait after a delivery's `attempts`th failed attempt, jittered by ±20%. */
function retryDelayMs(attempts: number): number {
  const delay = RETRY_DELAYS_MS[Math.min(attempts, RETRY_DELAYS_MS.length) - 1]
  return backoffWithJitter(1, null, { baseMs: delay, maxMs: delay * RETRY_JITTER })
}

async function disableFailingEndpointTx(
  tx: DbTransaction,
  endpoint: Endpoint,
  disabledAt: Date
): Promise<void> {
  await tx
    .update(organizationWebhookEndpoint)
    .set({ status: 'disabled', disabledReason: 'failing', disabledAt, updatedAt: disabledAt })
    .where(eq(organizationWebhookEndpoint.id, endpoint.id))
  await cancelPendingDeliveriesTx(tx, endpoint.id, disabledAt)
  await enqueueOutboxEvent(
    tx,
    ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
    { endpointId: endpoint.id, disabledAt: disabledAt.toISOString() },
    { id: `${ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT}:${endpoint.id}:${disabledAt.getTime()}` }
  )
  await recordAuditOnce(
    `${ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT}:${endpoint.id}:${disabledAt.getTime()}:audit`,
    {
      actorId: null,
      actorName: 'System',
      action: AuditAction.ORGANIZATION_WEBHOOK_DISABLED,
      resourceType: AuditResourceType.ORGANIZATION_WEBHOOK,
      resourceId: endpoint.id,
      description: 'Sim turned off an organization webhook that kept failing',
      metadata: { organizationId: endpoint.organizationId, reason: 'failing' },
    },
    tx
  )
  logger.warn('Disabled a failing organization webhook endpoint', {
    endpointId: endpoint.id,
    organizationId: endpoint.organizationId,
  })
}

/**
 * Records a failed attempt on the delivery, and on the endpoint unless its URL has changed since:
 * `failing_since` marks the first failure of the streak, and 72 hours of it turn the endpoint off.
 * A streak runs from failure to failure; a success, or a gap after the previous failure longer
 * than {@link FAILURE_STREAK_GAP_MS}, ends it. The delivery's next attempt is the endpoint's
 * backoff, since it heads the queue, except after a URL change, when it stays due so the new URL
 * gets it right away. A backoff that would outlast the delivery's window is cut short to a last
 * attempt just before the window ends; the delivery fails only once its window has passed.
 */
async function recordFailure(
  endpoint: Endpoint,
  delivery: QueuedDelivery,
  outcome: Extract<AttemptOutcome, { ok: false }>,
  attemptedAt: Date
): Promise<DrainOutcome> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ status: organizationWebhookEndpoint.status, url: organizationWebhookEndpoint.url })
      .from(organizationWebhookEndpoint)
      .where(eq(organizationWebhookEndpoint.id, endpoint.id))
      .for('update')
    const active = current?.status === 'active'
    // A failure at a URL the endpoint no longer has says nothing about the new one: the delivery
    // stays due, so the queue goes to the new URL at once.
    const urlReplaced = active && current.url !== endpoint.url
    const attempts = delivery.attempts + 1
    const backoffUntil = urlReplaced
      ? attemptedAt
      : new Date(attemptedAt.getTime() + retryDelayMs(attempts))
    const expiresAt = delivery.expiresAt.getTime()
    const lastAttemptAt = expiresAt - FINAL_ATTEMPT_LEAD_MS
    // Inside the last minute the backoff stands, up to the window's end, when the expiry sweep
    // settles the delivery.
    const retryAt = new Date(
      backoffUntil.getTime() <= lastAttemptAt
        ? backoffUntil.getTime()
        : attemptedAt.getTime() < lastAttemptAt
          ? lastAttemptAt
          : Math.min(backoffUntil.getTime(), expiresAt)
    )
    const retrying = active && attemptedAt.getTime() < expiresAt
    await tx
      .update(organizationWebhookDelivery)
      .set({
        status: retrying ? 'pending' : active ? 'failed' : 'cancelled',
        attempts,
        lastAttemptAt: attemptedAt,
        lastResponseStatus: outcome.status,
        lastError: truncate(outcome.error, MAX_ERROR_LENGTH, ''),
        nextAttemptAt: retrying ? retryAt : null,
        completedAt: retrying ? null : attemptedAt,
      })
      .where(
        and(
          eq(organizationWebhookDelivery.id, delivery.id),
          eq(organizationWebhookDelivery.status, 'pending')
        )
      )
    if (!active) return { kind: 'done' }
    if (urlReplaced) return { kind: 'continue' }

    const attemptedAtSql = sql`${attemptedAt.toISOString()}::timestamp`
    const streakGapStart = new Date(attemptedAt.getTime() - FAILURE_STREAK_GAP_MS).toISOString()
    // The endpoint row is locked above, so failures are recorded one at a time, in order.
    const [failing] = await tx
      .update(organizationWebhookEndpoint)
      .set({
        // A streak recorded before `last_failure_at` existed has none, and continues.
        failingSince: sql`CASE WHEN ${organizationWebhookEndpoint.lastFailureAt} < ${streakGapStart}::timestamp THEN ${attemptedAtSql} ELSE coalesce(${organizationWebhookEndpoint.failingSince}, ${attemptedAtSql}) END`,
        lastFailureAt: attemptedAt,
      })
      .where(sameEndpoint(endpoint))
      .returning({ failingSince: organizationWebhookEndpoint.failingSince })
    const since = failing?.failingSince
    if (since && attemptedAt.getTime() - since.getTime() >= DISABLE_AFTER_FAILING_MS) {
      await disableFailingEndpointTx(tx, endpoint, attemptedAt)
      return { kind: 'done' }
    }
    return {
      kind: 'wait',
      ms: retryAt.getTime() - Date.now(),
      reason: 'Organization webhook endpoint is failing; waiting to retry',
    }
  })
}

/** Sends the leased endpoint's due deliveries in order until one fails or the run is used up. */
async function drainLeased(
  endpoint: Endpoint,
  startedAt: number,
  signal: AbortSignal
): Promise<DrainOutcome> {
  const secrets = await signingSecrets(endpoint, new Date(startedAt))
  batches: for (;;) {
    await failExpiredDeliveries(endpoint.id, new Date())
    const batch = await nextBatch(endpoint.id)
    if (batch.length === 0) return { kind: 'done' }
    for (const delivery of batch) {
      const now = new Date()
      // One sweep settles every delivery of the batch that has expired since it was read.
      if (delivery.expiresAt <= now) continue batches
      if (delivery.nextAttemptAt && delivery.nextAttemptAt > now) {
        return {
          kind: 'wait',
          ms: delivery.nextAttemptAt.getTime() - now.getTime(),
          reason: 'Organization webhook delivery is waiting to retry',
        }
      }
      if (Date.now() - startedAt >= DRAIN_BUDGET_MS) return { kind: 'continue' }

      const state = await stillCurrent(endpoint, delivery.id)
      if (state === 'endpoint_gone') return { kind: 'done' }
      // A fresh run leases the endpoint as it is now.
      if (state !== 'current') return { kind: 'continue' }

      signal.throwIfAborted()
      const outcome = await sendAttempt(endpoint, delivery, secrets, signal)
      const attemptedAt = new Date()
      if (outcome.ok) {
        await recordSuccess(endpoint, delivery, outcome.status, attemptedAt)
        continue
      }
      logger.info('Organization webhook delivery attempt failed', {
        deliveryId: delivery.id,
        endpointId: endpoint.id,
        status: outcome.status,
      })
      return recordFailure(endpoint, delivery, outcome, attemptedAt)
    }
  }
}

/**
 * Sends one endpoint's pending deliveries in event order, one at a time, until one fails, none is
 * due, or the run's budget is spent. A failure stops the run: that delivery records the attempt
 * and its next one, and the deliveries behind it wait untried, so a dead endpoint costs one
 * attempt per wake however long its queue is. Before each send the endpoint and delivery are read
 * again, so a change made during the run applies from the next send.
 */
export async function drainOrganizationWebhookEndpoint(
  endpointId: string,
  signal: AbortSignal,
  drainEventId?: string
): Promise<DrainOutcome> {
  const startedAt = Date.now()
  const now = new Date(startedAt)
  const leaseUntil = new Date(startedAt + DRAIN_LEASE_MS)
  const endpoint = await acquireLease(endpointId, now, leaseUntil)
  if (!endpoint) {
    const [current] = await db
      .select({
        status: organizationWebhookEndpoint.status,
        drainLockedUntil: organizationWebhookEndpoint.drainLockedUntil,
      })
      .from(organizationWebhookEndpoint)
      .where(eq(organizationWebhookEndpoint.id, endpointId))
      .limit(1)
    if (!current || current.status !== 'active') return { kind: 'done' }
    // Another pending drain of the endpoint will run anyway, so this one merges into it.
    if (
      drainEventId &&
      (await hasOtherPendingOutboxEvent(
        db,
        ORGANIZATION_WEBHOOK_DRAIN_EVENT,
        { payloadKey: 'endpointId', payloadValue: endpointId },
        drainEventId
      ))
    ) {
      return { kind: 'done' }
    }
    // The holder may finish before work queued behind its last read is visible to it, so this
    // run comes back shortly to drain it, even if the lease was released in between.
    const heldFor = (current.drainLockedUntil?.getTime() ?? 0) - Date.now()
    return {
      kind: 'wait',
      ms: Math.max(Math.min(heldFor, LEASE_WAIT_MAX_MS), LEASE_RETRY_MS),
      reason: 'Another drain of this organization webhook endpoint is running',
    }
  }
  try {
    return await runWithOutboundOrganization(endpoint.organizationId, () =>
      drainLeased(endpoint, startedAt, signal)
    )
  } finally {
    await db
      .update(organizationWebhookEndpoint)
      .set({ drainLockedUntil: null })
      .where(
        and(
          eq(organizationWebhookEndpoint.id, endpoint.id),
          eq(organizationWebhookEndpoint.drainLockedUntil, leaseUntil)
        )
      )
  }
}
