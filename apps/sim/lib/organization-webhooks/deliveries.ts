import { db } from '@sim/db'
import {
  organizationWebhookDelivery,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { backoffWithJitter } from '@sim/utils/retry'
import { truncate } from '@sim/utils/string'
import { and, asc, eq, inArray, isNotNull, isNull, lt, notExists, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { runWithOutboundOrganization } from '@/lib/core/network/context.server'
import { enqueueOutboxEvent } from '@/lib/core/outbox/service'
import { decryptSecret } from '@/lib/core/security/encryption'
import {
  secureFetchWithPinnedIP,
  validateUrlWithDNS,
} from '@/lib/core/security/input-validation.server'
import type { DbOrTx } from '@/lib/db/types'
import { isOrganizationWebhooksEntitled } from '@/lib/organization-webhooks/entitlement'
import {
  ORGANIZATION_WEBHOOK_DELIVER_EVENT,
  ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
} from '@/lib/organization-webhooks/events'
import {
  bringPendingDeliveriesForwardTx,
  FAILING_ENDPOINT_PROBE_INTERVAL_MS,
  scheduleNextProbeTx,
} from '@/lib/organization-webhooks/schedule'
import { signOrganizationWebhookBody } from '@/lib/organization-webhooks/signing'

const logger = createLogger('OrganizationWebhookDelivery')

const olderDelivery = alias(organizationWebhookDelivery, 'older_delivery')

/** How long a delivery keeps retrying after it is created. */
const DELIVERY_WINDOW_MS = 24 * 60 * 60_000
/** How long an endpoint may keep failing before Sim turns it off. */
const DISABLE_AFTER_FAILING_MS = 72 * 60 * 60_000
/** Wait before each retry; the last repeats until the delivery window ends. */
const RETRY_DELAYS_MS = [
  60_000,
  5 * 60_000,
  15 * 60_000,
  30 * 60_000,
  60 * 60_000,
  2 * 60 * 60_000,
  4 * 60 * 60_000,
]
/**
 * A failure this long after the endpoint's previous one starts a new failing run rather than
 * extending the current one: longer than the widest retry gap (4 hours plus jitter), so one
 * delivery's retries keep a run going but an endpoint that failed days ago and then went quiet
 * is not counted as failing ever since.
 */
const FAILING_RUN_GAP_MS = 5 * 60 * 60_000
/** A backstop only: the delivery window ends every delivery long before this many attempts. */
const DELIVER_MAX_ATTEMPTS = 50
/** Kept short: attempts run in the shared outbox worker, one at a time. */
const ATTEMPT_TIMEOUT_MS = 5_000
const MAX_RESPONSE_BYTES = 64 * 1024
const MAX_ERROR_LENGTH = 500
const USER_AGENT = 'Sim-Webhooks/1.0'
/** How stale `last_success_at` may get before a success rewrites it. */
const LAST_SUCCESS_RESOLUTION_MS = 60_000

type DeliveryExecutor = Pick<typeof db, 'insert' | 'update'>

/** When a delivery created at `from` stops retrying. */
export function deliveryWindowEnd(from: Date): Date {
  return new Date(from.getTime() + DELIVERY_WINDOW_MS)
}

/** Queues the first attempt of a delivery, in the transaction that created it. */
export async function enqueueDeliveryAttemptTx(
  executor: DeliveryExecutor,
  deliveryId: string
): Promise<void> {
  await enqueueOutboxEvent(
    executor,
    ORGANIZATION_WEBHOOK_DELIVER_EVENT,
    { deliveryId },
    { id: `${ORGANIZATION_WEBHOOK_DELIVER_EVENT}:${deliveryId}`, maxAttempts: DELIVER_MAX_ATTEMPTS }
  )
}

/**
 * Cancels every pending delivery to an endpoint that is no longer active. Callers hold the
 * endpoint row lock first, the same order the delivery handler takes them in.
 */
export async function cancelPendingDeliveriesTx(
  executor: DeliveryExecutor,
  endpointId: string,
  now: Date
): Promise<void> {
  await executor
    .update(organizationWebhookDelivery)
    .set({ status: 'cancelled', nextAttemptAt: null, completedAt: now })
    .where(
      and(
        eq(organizationWebhookDelivery.endpointId, endpointId),
        eq(organizationWebhookDelivery.status, 'pending')
      )
    )
}

/**
 * Creates one delivery per active endpoint subscribed to the event, each with its first attempt
 * queued, unless the organization's plan no longer includes webhooks. A replay inserts nothing,
 * because each event has at most one fan-out delivery per endpoint. Returns how many deliveries
 * it created.
 */
export async function fanOutOrganizationWebhookEvent(eventId: string): Promise<number> {
  const rows = await db
    .select({
      organizationId: organizationWebhookEvent.organizationId,
      endpointId: organizationWebhookEndpoint.id,
    })
    .from(organizationWebhookEvent)
    .leftJoin(
      organizationWebhookEndpoint,
      and(
        eq(organizationWebhookEndpoint.organizationId, organizationWebhookEvent.organizationId),
        eq(organizationWebhookEndpoint.status, 'active'),
        sql`${organizationWebhookEvent.type} = any(${organizationWebhookEndpoint.eventTypes})`
      )
    )
    .where(eq(organizationWebhookEvent.id, eventId))
  const organizationId = rows[0]?.organizationId
  const endpointIds = rows.flatMap(({ endpointId }) => (endpointId ? [endpointId] : []))
  if (!organizationId || endpointIds.length === 0) return 0
  if (!(await isOrganizationWebhooksEntitled(organizationId))) {
    logger.info('Skipped organization webhook fan-out for an organization without the plan', {
      eventId,
      organizationId,
    })
    return 0
  }

  const now = new Date()
  return db.transaction(async (tx) => {
    const created = await tx
      .insert(organizationWebhookDelivery)
      .values(
        endpointIds.map((endpointId) => ({
          id: generateId(),
          eventId,
          endpointId,
          organizationId,
          nextAttemptAt: now,
          expiresAt: deliveryWindowEnd(now),
        }))
      )
      .onConflictDoNothing()
      .returning({ id: organizationWebhookDelivery.id })
    for (const delivery of created) await enqueueDeliveryAttemptTx(tx, delivery.id)
    return created.length
  })
}

async function loadDeliveryTarget(deliveryId: string) {
  const [target] = await db
    .select({
      id: organizationWebhookDelivery.id,
      status: organizationWebhookDelivery.status,
      attempts: organizationWebhookDelivery.attempts,
      expiresAt: organizationWebhookDelivery.expiresAt,
      eventId: organizationWebhookDelivery.eventId,
      endpointId: organizationWebhookDelivery.endpointId,
      organizationId: organizationWebhookDelivery.organizationId,
      eventType: organizationWebhookEvent.type,
      payload: organizationWebhookEvent.payload,
      url: organizationWebhookEndpoint.url,
      endpointStatus: organizationWebhookEndpoint.status,
      failingSince: organizationWebhookEndpoint.failingSince,
      encryptedSecret: organizationWebhookEndpoint.encryptedSecret,
      previousEncryptedSecret: organizationWebhookEndpoint.previousEncryptedSecret,
      previousSecretExpiresAt: organizationWebhookEndpoint.previousSecretExpiresAt,
    })
    .from(organizationWebhookDelivery)
    .innerJoin(
      organizationWebhookEvent,
      eq(organizationWebhookEvent.id, organizationWebhookDelivery.eventId)
    )
    .innerJoin(
      organizationWebhookEndpoint,
      eq(organizationWebhookEndpoint.id, organizationWebhookDelivery.endpointId)
    )
    .where(eq(organizationWebhookDelivery.id, deliveryId))
    .limit(1)
  return target ?? null
}

type DeliveryTarget = NonNullable<Awaited<ReturnType<typeof loadDeliveryTarget>>>

type AttemptOutcome =
  | { ok: true; status: number }
  | { ok: false; status: number | null; error: string }

/** The current secret, then the rotated-out one while it is still valid. */
async function signingSecrets(target: DeliveryTarget, now: Date): Promise<string[]> {
  const { decrypted: current } = await decryptSecret(target.encryptedSecret)
  if (
    !target.previousEncryptedSecret ||
    !target.previousSecretExpiresAt ||
    target.previousSecretExpiresAt <= now
  ) {
    return [current]
  }
  const { decrypted: previous } = await decryptSecret(target.previousEncryptedSecret)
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
  target: DeliveryTarget,
  handlerSignal: AbortSignal
): Promise<AttemptOutcome> {
  const signal = AbortSignal.any([handlerSignal, AbortSignal.timeout(ATTEMPT_TIMEOUT_MS)])
  const body = JSON.stringify(target.payload)
  const secrets = await signingSecrets(target, new Date())
  try {
    const resolved = await validateUrlWithDNS(target.url, 'url', 'configuredEndpoint', { signal })
    handlerSignal.throwIfAborted()
    if (!resolved.isValid) {
      if (signal.aborted) throw signal.reason
      return { ok: false, status: null, error: resolved.error }
    }
    const timestamp = Math.floor(Date.now() / 1000)
    const response = await secureFetchWithPinnedIP(target.url, resolved.resolvedIP, {
      profile: 'configuredEndpoint',
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': USER_AGENT,
        'Sim-Event-Id': target.eventId,
        'Sim-Event-Type': target.eventType,
        'Sim-Delivery-Id': target.id,
        'Sim-Signature': signOrganizationWebhookBody(body, secrets, timestamp),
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
    if (signal.aborted) {
      return {
        ok: false,
        status: null,
        error: `The endpoint did not respond within ${ATTEMPT_TIMEOUT_MS / 1000} seconds`,
      }
    }
    return { ok: false, status: null, error: toError(error).message }
  }
}

async function closeDelivery(
  executor: DbOrTx,
  deliveryId: string,
  status: 'failed' | 'cancelled',
  now: Date
): Promise<void> {
  await executor
    .update(organizationWebhookDelivery)
    .set({ status, nextAttemptAt: null, completedAt: now })
    .where(
      and(
        eq(organizationWebhookDelivery.id, deliveryId),
        eq(organizationWebhookDelivery.status, 'pending')
      )
    )
}

async function recordSuccessfulAttempt(
  target: DeliveryTarget,
  status: number,
  attemptedAt: Date
): Promise<void> {
  await db.transaction(async (tx) => {
    // Locks the endpoint first, like every writer of both, and only while it has state to change.
    // A result from a URL the endpoint no longer has says nothing about the endpoint. Whether the
    // endpoint was failing is read from the row as this update finds it under the lock, not from
    // before the request, so a failure another attempt recorded meanwhile is cleared too.
    const sameEndpoint = and(
      eq(organizationWebhookEndpoint.id, target.endpointId),
      eq(organizationWebhookEndpoint.url, target.url)
    )
    const [recovered] = await tx
      .update(organizationWebhookEndpoint)
      .set({ lastSuccessAt: attemptedAt, failingSince: null, lastFailureAt: null })
      .where(and(sameEndpoint, isNotNull(organizationWebhookEndpoint.failingSince)))
      .returning({ id: organizationWebhookEndpoint.id })
    if (!recovered) {
      await tx
        .update(organizationWebhookEndpoint)
        .set({ lastSuccessAt: attemptedAt })
        .where(
          and(
            sameEndpoint,
            or(
              isNull(organizationWebhookEndpoint.lastSuccessAt),
              lt(
                organizationWebhookEndpoint.lastSuccessAt,
                new Date(attemptedAt.getTime() - LAST_SUCCESS_RESOLUTION_MS)
              )
            )
          )
        )
    }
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
          eq(organizationWebhookDelivery.id, target.id),
          // Delivered while the endpoint was being turned off, which cancelled it mid-request.
          inArray(organizationWebhookDelivery.status, ['pending', 'cancelled'])
        )
      )
    // The endpoint recovered: the deliveries held behind it go out now rather than on their holds.
    if (recovered) {
      await bringPendingDeliveriesForwardTx(tx, target.endpointId, attemptedAt, 'all')
    }
  })
}

function jittered(delay: number): number {
  return backoffWithJitter(1, null, { baseMs: delay, maxMs: delay * 1.2 })
}

/**
 * When to come back to a delivery, and whether that wait spends one of its outbox attempts. The
 * probe's minute-by-minute retries and every hold spend none: the delivery's 24-hour window bounds
 * them, where the outbox attempt budget would dead-letter the probe within the hour.
 */
interface DeliveryRetry {
  retryInMs: number
  consumeAttempt: boolean
}

/** A delivery's wait before its next attempt, and whether it is its endpoint's probe. */
interface NextAttempt {
  delayMs: number
  probe: boolean
}

/**
 * The wait before a pending delivery's next attempt, jittered by ±20%. Ordinarily the schedule
 * after `attempts` attempts. While its endpoint is failing, the endpoint's oldest pending delivery
 * is the probe and comes back every minute, so recovery is noticed quickly; every other delivery
 * waits at least as long as the endpoint has been failing, up to the schedule's longest step, so
 * many deliveries to a dead endpoint do not each wake every minute in the shared worker.
 */
async function nextAttemptDelay(
  executor: DbOrTx,
  target: DeliveryTarget,
  attempts: number,
  failingSince: Date | null,
  now: Date
): Promise<NextAttempt> {
  const scheduled = RETRY_DELAYS_MS[Math.min(Math.max(attempts, 1), RETRY_DELAYS_MS.length) - 1]
  if (!failingSince) return { delayMs: jittered(scheduled), probe: false }

  const [oldest] = await executor
    .select({ id: organizationWebhookDelivery.id })
    .from(organizationWebhookDelivery)
    .where(
      and(
        eq(organizationWebhookDelivery.endpointId, target.endpointId),
        eq(organizationWebhookDelivery.status, 'pending')
      )
    )
    .orderBy(asc(organizationWebhookDelivery.createdAt), asc(organizationWebhookDelivery.id))
    .limit(1)
  if (oldest?.id === target.id) {
    return { delayMs: jittered(FAILING_ENDPOINT_PROBE_INTERVAL_MS), probe: true }
  }
  const failingFor = now.getTime() - failingSince.getTime()
  const sinceFailing = RETRY_DELAYS_MS.filter((delay) => delay <= failingFor).at(-1) ?? 0
  return { delayMs: jittered(Math.max(scheduled, sinceFailing)), probe: false }
}

/**
 * Records a failed attempt and returns how long to wait before the next, or null when the
 * delivery is over: its window has ended, the endpoint is no longer active, or this failure
 * turned the endpoint off. The endpoint row is locked before the delivery rows, the order every
 * writer of both takes, so concurrent failures cannot deadlock and exactly one of them turns a
 * failing endpoint off and queues the notice.
 */
async function recordFailedAttempt(
  target: DeliveryTarget,
  outcome: Extract<AttemptOutcome, { ok: false }>,
  attemptedAt: Date
): Promise<DeliveryRetry | null> {
  return db.transaction(async (tx) => {
    const [current] = await tx
      .select({ status: organizationWebhookEndpoint.status, url: organizationWebhookEndpoint.url })
      .from(organizationWebhookEndpoint)
      .where(eq(organizationWebhookEndpoint.id, target.endpointId))
      .for('update')
    const active = current?.status === 'active'
    // A failure at a URL the endpoint no longer has is the delivery's alone.
    const [endpoint] =
      !active || current.url !== target.url
        ? []
        : await tx
            .update(organizationWebhookEndpoint)
            .set({
              failingSince: sql`case
          when ${organizationWebhookEndpoint.failingSince} is null
            or ${organizationWebhookEndpoint.lastFailureAt} is null
            or ${organizationWebhookEndpoint.lastFailureAt} < ${new Date(attemptedAt.getTime() - FAILING_RUN_GAP_MS).toISOString()}::timestamp
          then ${attemptedAt.toISOString()}::timestamp
          else ${organizationWebhookEndpoint.failingSince}
        end`,
              lastFailureAt: attemptedAt,
            })
            .where(eq(organizationWebhookEndpoint.id, target.endpointId))
            .returning({ failingSince: organizationWebhookEndpoint.failingSince })

    const attempts = target.attempts + 1
    const next = await nextAttemptDelay(
      tx,
      target,
      attempts,
      endpoint?.failingSince ?? null,
      attemptedAt
    )
    const retryAt = new Date(attemptedAt.getTime() + next.delayMs)
    const retrying = active && retryAt < target.expiresAt
    const [recorded] = await tx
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
          eq(organizationWebhookDelivery.id, target.id),
          eq(organizationWebhookDelivery.status, 'pending')
        )
      )
      .returning({ id: organizationWebhookDelivery.id })
    if (!recorded) return null
    if (!retrying && endpoint?.failingSince) {
      await scheduleNextProbeTx(tx, target.endpointId, attemptedAt)
    }
    if (!endpoint?.failingSince) {
      return retrying ? { retryInMs: retryAt.getTime() - Date.now(), consumeAttempt: true } : null
    }

    if (attemptedAt.getTime() - endpoint.failingSince.getTime() >= DISABLE_AFTER_FAILING_MS) {
      await disableFailingEndpointTx(tx, target, attemptedAt)
      return null
    }
    return retrying
      ? { retryInMs: retryAt.getTime() - Date.now(), consumeAttempt: !next.probe }
      : null
  })
}

async function disableFailingEndpointTx(
  tx: DbOrTx,
  target: DeliveryTarget,
  disabledAt: Date
): Promise<void> {
  await tx
    .update(organizationWebhookEndpoint)
    .set({ status: 'disabled', disabledReason: 'failing', disabledAt, updatedAt: disabledAt })
    .where(eq(organizationWebhookEndpoint.id, target.endpointId))
  await cancelPendingDeliveriesTx(tx, target.endpointId, disabledAt)
  await enqueueOutboxEvent(
    tx,
    ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT,
    { endpointId: target.endpointId, disabledAt: disabledAt.toISOString() },
    {
      id: `${ORGANIZATION_WEBHOOK_DISABLED_NOTICE_EVENT}:${target.endpointId}:${disabledAt.getTime()}`,
    }
  )
  logger.warn('Disabled a failing organization webhook endpoint', {
    endpointId: target.endpointId,
    organizationId: target.organizationId,
  })
}

/**
 * Holds a delivery back without an attempt while another one probes its failing endpoint. The
 * delivery's own attempts and 24-hour window are untouched; only its next attempt moves.
 */
async function holdForFailingEndpoint(
  target: DeliveryTarget,
  failingSince: Date,
  now: Date
): Promise<DeliveryRetry> {
  const { delayMs: retryInMs } = await nextAttemptDelay(
    db,
    target,
    target.attempts,
    failingSince,
    now
  )
  await db
    .update(organizationWebhookDelivery)
    .set({ nextAttemptAt: new Date(now.getTime() + retryInMs) })
    .where(
      and(
        eq(organizationWebhookDelivery.id, target.id),
        eq(organizationWebhookDelivery.status, 'pending')
      )
    )
  return { retryInMs, consumeAttempt: false }
}

/**
 * Claims the one attempt a failing endpoint gets per minute. A conditional UPDATE on the endpoint
 * row, so of several workers reaching the endpoint at once exactly one wins and the rest hold.
 * Nothing is claimed while the last failure or the last claim is under a minute old, and only
 * the endpoint's oldest pending delivery may claim, so newer deliveries cannot starve it.
 */
async function claimProbe(target: DeliveryTarget, now: Date): Promise<boolean> {
  const windowStart = new Date(now.getTime() - FAILING_ENDPOINT_PROBE_INTERVAL_MS)
  const [claimed] = await db
    .update(organizationWebhookEndpoint)
    .set({ probeClaimedAt: now })
    .where(
      and(
        eq(organizationWebhookEndpoint.id, target.endpointId),
        isNotNull(organizationWebhookEndpoint.failingSince),
        or(
          isNull(organizationWebhookEndpoint.lastFailureAt),
          lt(organizationWebhookEndpoint.lastFailureAt, windowStart)
        ),
        or(
          isNull(organizationWebhookEndpoint.probeClaimedAt),
          lt(organizationWebhookEndpoint.probeClaimedAt, windowStart)
        ),
        notExists(
          db
            .select({ id: olderDelivery.id })
            .from(olderDelivery)
            .where(
              and(
                eq(olderDelivery.endpointId, target.endpointId),
                eq(olderDelivery.status, 'pending'),
                sql`(${olderDelivery.createdAt}, ${olderDelivery.id}) < (select ${organizationWebhookDelivery.createdAt}, ${organizationWebhookDelivery.id} from ${organizationWebhookDelivery} where ${organizationWebhookDelivery.id} = ${target.id})`
              )
            )
        )
      )
    )
    .returning({ id: organizationWebhookEndpoint.id })
  return Boolean(claimed)
}

/**
 * Makes one attempt of a pending delivery and records it. Returns when to come back, or null when
 * the delivery is settled or no longer pending.
 */
export async function attemptOrganizationWebhookDelivery(
  deliveryId: string,
  signal: AbortSignal
): Promise<DeliveryRetry | null> {
  const target = await loadDeliveryTarget(deliveryId)
  if (!target || target.status !== 'pending') return null

  const now = new Date()
  if (target.endpointStatus !== 'active') {
    await closeDelivery(db, target.id, 'cancelled', now)
    return null
  }
  if (now >= target.expiresAt) {
    await db.transaction(async (tx) => {
      await closeDelivery(tx, target.id, 'failed', now)
      if (target.failingSince) await scheduleNextProbeTx(tx, target.endpointId, now)
    })
    return null
  }
  if (target.failingSince && !(await claimProbe(target, now))) {
    return holdForFailingEndpoint(target, target.failingSince, now)
  }

  signal.throwIfAborted()
  const outcome = await runWithOutboundOrganization(target.organizationId, () =>
    sendAttempt(target, signal)
  )
  const attemptedAt = new Date()
  if (outcome.ok) {
    await recordSuccessfulAttempt(target, outcome.status, attemptedAt)
    return null
  }
  logger.info('Organization webhook delivery attempt failed', {
    deliveryId: target.id,
    endpointId: target.endpointId,
    status: outcome.status,
  })
  return recordFailedAttempt(target, outcome, attemptedAt)
}
