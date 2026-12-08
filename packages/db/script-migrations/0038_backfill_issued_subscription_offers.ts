import type { ScriptMigration } from '@sim/db/script-migrations/types'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import type { Sql } from 'postgres'

const logger = createLogger('IssuedSubscriptionOfferBackfill', { enabled: true, logLevel: 'INFO' })

/** The Enterprise owner claim's outbox event type, as the app registers it. Never changes. */
export const ENTERPRISE_OWNER_CLAIM_EVENT_TYPE = 'enterprise.invite-owner'

export const OWNER_CLAIM_BACKFILL_BATCH_SIZE = 100
const HEARTBEAT_MS = 10_000

type OfferStatus = 'open' | 'claimed' | 'revoked' | 'expired'

interface OwnerClaimEvent {
  id: string
  payload: unknown
  /**
   * The stored `timestamp` as text, bound back as text: postgres.js would serialize a `timestamp`
   * parameter through `Date`, shifting it by the process time zone and dropping microseconds.
   */
  created_at: string
}

interface OfferRow {
  id: string
  recipientEmail: string
  seats: number
  organizationName: string
  usageLimitCredits: number
  concurrencyLimit: number | null
  workflowExecutionTimeoutSeconds: number | null
  invoiceAmountCents: number
  billingInterval: 'month' | 'year'
  pausePaymentCollection: boolean
  invitations: string
  tokenHash: string
  claimExpiresAt: string
  status: OfferStatus
  organizationId: string | null
  claimantUserId: string | null
  issueOperationId: string | null
  /** The activation the claim queued at accept, which the offer points at until provisioning starts. */
  activationEventId: string | null
  claimedAt: string | null
  createdByActor: string
  createdAt: string
  revokedAt: string | null
}

export interface OwnerClaimBackfillResult {
  scanned: number
  inserted: number
  updated: number
  byStatus: Record<OfferStatus, number>
}

/** A legacy claim this pass cannot read; names the claim so an operator can repair it. */
export class OwnerClaimPayloadError extends Error {
  constructor(claimId: string, reason: string) {
    super(`Enterprise owner claim ${claimId} has an unreadable payload: ${reason}`)
    this.name = 'OwnerClaimPayloadError'
  }
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function isoDate(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const time = Date.parse(value)
  return Number.isFinite(time) ? new Date(time).toISOString() : null
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null
}

/**
 * Maps one owner claim onto its offer row: a revoked claim is `revoked`, an accepted one `claimed`
 * with the organization, owner and issue operation it recorded, an unaccepted one past its expiry
 * `expired`, and anything else `open`. The plaintext token is stored only as its hash, so the link
 * already emailed verifies against the new row.
 */
export function mapOwnerClaim(event: OwnerClaimEvent, now: Date): OfferRow {
  const fail = (reason: string): never => {
    throw new OwnerClaimPayloadError(event.id, reason)
  }
  const payload = record(event.payload) ?? fail('not an object')
  if (payload.version !== 1) fail('unknown version')
  const request = record(payload.request) ?? fail('missing request')
  const token = typeof payload.token === 'string' && payload.token ? payload.token : fail('token')
  const expiresAt = isoDate(payload.expiresAt) ?? fail('expiresAt')
  const ownerEmail =
    typeof request.ownerEmail === 'string' && request.ownerEmail.includes('@')
      ? request.ownerEmail.trim().toLowerCase()
      : fail('ownerEmail')
  const organizationName =
    typeof request.organizationName === 'string' && request.organizationName.trim()
      ? request.organizationName.trim()
      : fail('organizationName')
  const invoiceAmountCents =
    positiveInteger(request.invoiceAmountCents) ?? fail('invoiceAmountCents')
  const billingInterval =
    request.billingInterval === 'month' || request.billingInterval === 'year'
      ? request.billingInterval
      : fail('billingInterval')
  const seats = positiveInteger(request.seats) ?? fail('seats')
  const usageLimitCredits =
    typeof request.usageLimitCredits === 'number' &&
    Number.isSafeInteger(request.usageLimitCredits) &&
    request.usageLimitCredits >= 0
      ? request.usageLimitCredits
      : fail('usageLimitCredits')
  const optionalPositive = (key: string) =>
    request[key] === undefined ? null : (positiveInteger(request[key]) ?? fail(key))
  const invitations = Array.isArray(request.invitations) ? request.invitations : fail('invitations')
  const pausePaymentCollection =
    typeof request.pausePaymentCollection === 'boolean'
      ? request.pausePaymentCollection
      : fail('pausePaymentCollection')

  const revokedAt =
    payload.revokedAt === undefined ? null : (isoDate(payload.revokedAt) ?? fail('revokedAt'))
  const acceptance =
    payload.acceptance === undefined ? null : (record(payload.acceptance) ?? fail('acceptance'))
  let status: OfferStatus = 'open'
  let claim: Pick<
    OfferRow,
    'organizationId' | 'claimantUserId' | 'issueOperationId' | 'activationEventId' | 'claimedAt'
  > = {
    organizationId: null,
    claimantUserId: null,
    issueOperationId: null,
    activationEventId: null,
    claimedAt: null,
  }
  if (revokedAt) {
    status = 'revoked'
  } else if (acceptance) {
    status = 'claimed'
    const text = (value: unknown, key: string) =>
      typeof value === 'string' && value ? value : fail(`acceptance.${key}`)
    const activationEventId = text(acceptance.activationEventId, 'activationEventId')
    claim = {
      organizationId: text(acceptance.organizationId, 'organizationId'),
      claimantUserId: text(acceptance.ownerUserId, 'ownerUserId'),
      // Before activation records the Enterprise operation, the activation event is the one in
      // flight; its handler replaces it with the operation once it runs.
      issueOperationId:
        typeof payload.provisioningOperationId === 'string' && payload.provisioningOperationId
          ? payload.provisioningOperationId
          : activationEventId,
      activationEventId,
      claimedAt: isoDate(acceptance.acceptedAt) ?? fail('acceptance.acceptedAt'),
    }
  } else if (Date.parse(expiresAt) <= now.getTime()) {
    status = 'expired'
  }

  return {
    id: event.id,
    recipientEmail: ownerEmail,
    seats,
    organizationName,
    usageLimitCredits,
    concurrencyLimit: optionalPositive('concurrencyLimit'),
    workflowExecutionTimeoutSeconds: optionalPositive('workflowExecutionTimeoutSeconds'),
    invoiceAmountCents,
    billingInterval,
    pausePaymentCollection,
    invitations: JSON.stringify(invitations),
    tokenHash: sha256Hex(token),
    claimExpiresAt: expiresAt,
    status,
    ...claim,
    createdByActor: JSON.stringify({
      id: typeof request.requestedByUserId === 'string' ? request.requestedByUserId : null,
      name: typeof request.requestedByName === 'string' ? request.requestedByName : 'Admin Panel',
      email:
        typeof request.requestedByEmail === 'string' && request.requestedByEmail !== 'admin-api'
          ? request.requestedByEmail
          : null,
    }),
    createdAt: event.created_at,
    revokedAt,
  }
}

/**
 * Copies every Enterprise owner claim from its outbox event into `issued_subscription_offer` as a
 * paid Enterprise offer with the claim id as its id. Reads through the (event type, created) index
 * in bounded batches, each committed on its own with the keyset cursor logged, so a rerun or a
 * resumed run only repeats cheap no-op inserts. A row the table still holds `open` is updated from
 * its source, so a rerun picks up a revoke, accept or expiry that landed after the first pass; a row
 * already claimed, revoked or resent through the offer path is never touched. An organization or
 * owner deleted since the claim was accepted is stored as null, as its foreign key would leave it.
 */
export async function backfillIssuedSubscriptionOffers(
  sql: Sql,
  { batchSize = OWNER_CLAIM_BACKFILL_BATCH_SIZE, now = new Date() } = {}
): Promise<OwnerClaimBackfillResult> {
  const result: OwnerClaimBackfillResult = {
    scanned: 0,
    inserted: 0,
    updated: 0,
    byStatus: { open: 0, claimed: 0, revoked: 0, expired: 0 },
  }
  const startedAt = Date.now()
  logger.info('Owner claim backfill phase started', { phase: 'backfill', batchSize })
  const heartbeat = setInterval(() => {
    logger.info('Owner claim backfill still running', {
      phase: 'backfill',
      elapsedMs: Date.now() - startedAt,
      ...result,
    })
  }, HEARTBEAT_MS)
  try {
    let cursor: { createdAt: string; id: string } | null = null
    for (;;) {
      const batchStartedAt = Date.now()
      const events: OwnerClaimEvent[] = cursor
        ? await sql<OwnerClaimEvent[]>`
            SELECT id, payload, created_at::text AS created_at FROM outbox_event
            WHERE event_type = ${ENTERPRISE_OWNER_CLAIM_EVENT_TYPE}
              AND (created_at, id) > (${cursor.createdAt}::text::timestamp, ${cursor.id})
            ORDER BY created_at, id LIMIT ${batchSize}
          `
        : await sql<OwnerClaimEvent[]>`
            SELECT id, payload, created_at::text AS created_at FROM outbox_event
            WHERE event_type = ${ENTERPRISE_OWNER_CLAIM_EVENT_TYPE}
            ORDER BY created_at, id LIMIT ${batchSize}
          `
      if (events.length === 0) break
      const rows = events.map((event) => mapOwnerClaim(event, now))
      const written = await sql.begin(async (tx) => {
        await tx`SELECT set_config('lock_timeout', '5s', true),
          set_config('statement_timeout', '30s', true)`
        const inserted = await tx<{ id: string; inserted: boolean }[]>`
          INSERT INTO issued_subscription_offer (
            id, recipient_email, kind, plan, seats, organization_name, usage_limit_credits,
            concurrency_limit, workflow_execution_timeout_seconds, invoice_amount_cents,
            billing_interval, pause_payment_collection, invitations, token_hash, claim_expires_at,
            status, organization_id, claimant_user_id, issue_operation_id, claimed_at,
            created_by_actor, created_at, updated_at, revoked_at
          )
          SELECT
            r.id, r.recipient_email, 'paid', 'enterprise', r.seats, r.organization_name,
            r.usage_limit_credits, r.concurrency_limit, r.workflow_execution_timeout_seconds,
            r.invoice_amount_cents, r.billing_interval, r.pause_payment_collection,
            r.invitations::jsonb, r.token_hash, r.claim_expires_at, r.status,
            (SELECT o.id FROM organization o WHERE o.id = r.organization_id),
            (SELECT u.id FROM "user" u WHERE u.id = r.claimant_user_id),
            r.issue_operation_id, r.claimed_at, r.created_by_actor::jsonb, r.created_at, now(),
            r.revoked_at
          FROM unnest(
            ${rows.map((row) => row.id)}::text[],
            ${rows.map((row) => row.recipientEmail)}::text[],
            ${rows.map((row) => row.seats)}::integer[],
            ${rows.map((row) => row.organizationName)}::text[],
            ${rows.map((row) => row.usageLimitCredits)}::bigint[],
            ${rows.map((row) => row.concurrencyLimit)}::integer[],
            ${rows.map((row) => row.workflowExecutionTimeoutSeconds)}::integer[],
            ${rows.map((row) => row.invoiceAmountCents)}::bigint[],
            ${rows.map((row) => row.billingInterval)}::text[],
            ${rows.map((row) => String(row.pausePaymentCollection))}::text[]::boolean[],
            ${rows.map((row) => row.invitations)}::text[],
            ${rows.map((row) => row.tokenHash)}::text[],
            ${rows.map((row) => row.claimExpiresAt)}::text[]::timestamp[],
            ${rows.map((row) => row.status)}::text[],
            ${rows.map((row) => row.organizationId)}::text[],
            ${rows.map((row) => row.claimantUserId)}::text[],
            ${rows.map((row) => row.issueOperationId)}::text[],
            ${rows.map((row) => row.claimedAt)}::text[]::timestamp[],
            ${rows.map((row) => row.createdByActor)}::text[],
            ${rows.map((row) => row.createdAt)}::text[]::timestamp[],
            ${rows.map((row) => row.revokedAt)}::text[]::timestamp[]
          ) AS r(
            id, recipient_email, seats, organization_name, usage_limit_credits, concurrency_limit,
            workflow_execution_timeout_seconds, invoice_amount_cents, billing_interval,
            pause_payment_collection, invitations, token_hash, claim_expires_at, status,
            organization_id, claimant_user_id, issue_operation_id, claimed_at, created_by_actor,
            created_at, revoked_at
          )
          ON CONFLICT (id) DO UPDATE SET
            status = excluded.status,
            organization_id = excluded.organization_id,
            claimant_user_id = excluded.claimant_user_id,
            issue_operation_id = excluded.issue_operation_id,
            claimed_at = excluded.claimed_at,
            revoked_at = excluded.revoked_at,
            updated_at = now()
          WHERE issued_subscription_offer.status = 'open'
            AND excluded.status <> 'open'
            AND issued_subscription_offer.token_hash = excluded.token_hash
          RETURNING id, (xmax = 0) AS inserted
        `
        // An activation the old release ran after the first pass started provisioning, which only
        // its own claim payload records; move the offer's pointer from the activation to it.
        const repointed = await tx<{ id: string }[]>`
          UPDATE issued_subscription_offer o
          SET issue_operation_id = r.provisioning_operation_id, updated_at = now()
          FROM unnest(
            ${rows.map((row) => row.id)}::text[],
            ${rows.map((row) => row.issueOperationId)}::text[],
            ${rows.map((row) => row.activationEventId)}::text[]
          ) AS r(id, provisioning_operation_id, activation_event_id)
          WHERE o.id = r.id
            AND o.status = 'claimed'
            AND r.activation_event_id IS NOT NULL
            AND o.issue_operation_id = r.activation_event_id
            AND r.provisioning_operation_id <> r.activation_event_id
          RETURNING o.id
        `
        return [...inserted, ...repointed.map((row) => ({ id: row.id, inserted: false }))]
      })
      const last = events[events.length - 1]
      cursor = { createdAt: last.created_at, id: last.id }
      result.scanned += events.length
      for (const row of rows) result.byStatus[row.status] += 1
      const inserted = written.filter((row) => row.inserted).length
      result.inserted += inserted
      result.updated += written.length - inserted
      logger.info('Owner claim backfill batch committed', {
        phase: 'backfill',
        batchMs: Date.now() - batchStartedAt,
        cursor,
        batchRows: events.length,
        batchInserted: inserted,
        batchUpdated: written.length - inserted,
        ...result,
      })
    }
  } catch (error) {
    logger.error('Owner claim backfill phase failed', {
      phase: 'backfill',
      elapsedMs: Date.now() - startedAt,
      ...result,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  } finally {
    clearInterval(heartbeat)
  }
  logger.info('Owner claim backfill phase completed', {
    phase: 'backfill',
    elapsedMs: Date.now() - startedAt,
    ...result,
  })
  await verifyIssuedSubscriptionOffers(sql)
  return result
}

/**
 * Fails when any owner claim has no offer row with its id. Reads the claims through the (event
 * type, created) index and probes the offer primary key for each, so it costs one index scan of
 * the owner claims; statuses are not compared, since an offer may have moved on through the offer
 * path since its claim was copied.
 */
export async function verifyIssuedSubscriptionOffers(sql: Sql): Promise<void> {
  const startedAt = Date.now()
  logger.info('Owner claim backfill phase started', { phase: 'validation' })
  const heartbeat = setInterval(() => {
    logger.info('Owner claim backfill still running', {
      phase: 'validation',
      elapsedMs: Date.now() - startedAt,
    })
  }, HEARTBEAT_MS)
  try {
    const missing = await sql<{ id: string }[]>`
      SELECT e.id FROM outbox_event e
      WHERE e.event_type = ${ENTERPRISE_OWNER_CLAIM_EVENT_TYPE}
        AND NOT EXISTS (SELECT 1 FROM issued_subscription_offer o WHERE o.id = e.id)
      LIMIT 10
    `
    if (missing.length > 0) {
      throw new Error(
        `Owner claims without an offer row after the backfill: ${missing.map((row) => row.id).join(', ')}`
      )
    }
  } catch (error) {
    logger.error('Owner claim backfill phase failed', {
      phase: 'validation',
      elapsedMs: Date.now() - startedAt,
      error: error instanceof Error ? error.message : String(error),
    })
    throw error
  } finally {
    clearInterval(heartbeat)
  }
  logger.info('Owner claim backfill phase completed', {
    phase: 'validation',
    elapsedMs: Date.now() - startedAt,
  })
}

/**
 * Copies the Enterprise owner claims into `issued_subscription_offer` when this release migrates.
 * The old release can still create or accept a claim until its containers drain, so the same pass
 * runs once more after that with `bun run db:backfill-issued-subscription-offers`.
 */
export const backfillIssuedSubscriptionOffersMigration: ScriptMigration = {
  name: '0038_backfill_issued_subscription_offers',
  async up(sql) {
    await backfillIssuedSubscriptionOffers(sql)
  },
}
