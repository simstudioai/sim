import { sha256Hex } from '@sim/security/hash'
import type { Sql, TransactionSql } from 'postgres'

/**
 * Copies an Enterprise owner claim, the outbox event the release before subscription offers
 * stored, into its `issued_subscription_offer` row. Script migration 0038 runs it over every claim,
 * and the app runs it for one claim whose link is opened before that migration's catch-up pass.
 */

/** The Enterprise owner claim's outbox event type, as the app registers it. Never changes. */
export const ENTERPRISE_OWNER_CLAIM_EVENT_TYPE = 'enterprise.invite-owner'

export type OfferStatus = 'open' | 'claimed' | 'revoked' | 'expired'

export interface OwnerClaimEvent {
  id: string
  payload: unknown
  /**
   * The stored `timestamp` as text, bound back as text: postgres.js would serialize a `timestamp`
   * parameter through `Date`, shifting it by the process time zone and dropping microseconds.
   */
  created_at: string
}

export interface OfferRow {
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
 * The batch as one JSON parameter, unpacked with `jsonb_to_recordset` into typed columns. The app's
 * client runs with `fetch_types: false`, which cannot serialize array parameters, and timestamps
 * travel as text so postgres.js never shifts them through `Date`.
 */
function batchJson(rows: OfferRow[]): string {
  return JSON.stringify(
    rows.map((row) => ({
      id: row.id,
      recipient_email: row.recipientEmail,
      seats: row.seats,
      organization_name: row.organizationName,
      usage_limit_credits: row.usageLimitCredits,
      concurrency_limit: row.concurrencyLimit,
      workflow_execution_timeout_seconds: row.workflowExecutionTimeoutSeconds,
      invoice_amount_cents: row.invoiceAmountCents,
      billing_interval: row.billingInterval,
      pause_payment_collection: row.pausePaymentCollection,
      invitations: row.invitations,
      token_hash: row.tokenHash,
      claim_expires_at: row.claimExpiresAt,
      status: row.status,
      organization_id: row.organizationId,
      claimant_user_id: row.claimantUserId,
      issue_operation_id: row.issueOperationId,
      activation_event_id: row.activationEventId,
      claimed_at: row.claimedAt,
      created_by_actor: row.createdByActor,
      created_at: row.createdAt,
      revoked_at: row.revokedAt,
    }))
  )
}

const BATCH_COLUMNS = `id text, recipient_email text, seats integer, organization_name text,
  usage_limit_credits bigint, concurrency_limit integer, workflow_execution_timeout_seconds integer,
  invoice_amount_cents bigint, billing_interval text, pause_payment_collection boolean,
  invitations text, token_hash text, claim_expires_at timestamp, status text, organization_id text,
  claimant_user_id text, issue_operation_id text, activation_event_id text, claimed_at timestamp,
  created_by_actor text, created_at timestamp, revoked_at timestamp`

/**
 * Writes mapped claims to their offer rows in `tx`: inserts a claim not yet copied, and brings a
 * copied row up to date with what the previous release did to its claim since. A row the offer
 * path already moved on is kept, except that an accept or revoke the previous release recorded is
 * always applied, since that release acted on the claim itself. Returns the rows written, with
 * `inserted` false for an update.
 */
export async function writeOwnerClaimOffers(
  tx: TransactionSql,
  rows: OfferRow[]
): Promise<{ id: string; inserted: boolean }[]> {
  const batch = batchJson(rows)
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
      FROM jsonb_to_recordset(${batch}::text::jsonb) AS r(${tx.unsafe(BATCH_COLUMNS)})
      ON CONFLICT (id) DO UPDATE SET
        status = excluded.status,
        organization_id = excluded.organization_id,
        claimant_user_id = excluded.claimant_user_id,
        issue_operation_id = excluded.issue_operation_id,
        claimed_at = excluded.claimed_at,
        revoked_at = excluded.revoked_at,
        updated_at = now()
      WHERE excluded.status <> issued_subscription_offer.status
        AND (
          -- An untouched copy follows its claim; an offer resent since (a new token hash) keeps
          -- its renewed window, but still takes an accept or revoke the previous release made.
          (
            issued_subscription_offer.status = 'open'
            AND excluded.status <> 'open'
            AND (
              issued_subscription_offer.token_hash = excluded.token_hash
              OR excluded.status IN ('claimed', 'revoked')
            )
          )
          -- An accept that checked the window before it closed can commit after a pass copied
          -- the claim as expired; the organization it created is real, so it always applies.
          OR (
            issued_subscription_offer.status = 'expired'
            AND excluded.status = 'claimed'
          )
          -- The previous release can still revoke a claim past its window.
          OR (
            issued_subscription_offer.status = 'expired'
            AND excluded.status = 'revoked'
            AND issued_subscription_offer.token_hash = excluded.token_hash
          )
        )
      RETURNING id, (xmax = 0) AS inserted
    `
  // An activation the old release ran after the first pass started provisioning, which only
  // its own claim payload records; move the offer's pointer from the activation to it.
  const repointed = await tx<{ id: string }[]>`
      UPDATE issued_subscription_offer o
      SET issue_operation_id = r.issue_operation_id, updated_at = now()
      FROM jsonb_to_recordset(${batch}::text::jsonb) AS r(${tx.unsafe(BATCH_COLUMNS)})
      WHERE o.id = r.id
        AND o.status = 'claimed'
        AND r.activation_event_id IS NOT NULL
        AND o.issue_operation_id = r.activation_event_id
        AND r.issue_operation_id <> r.activation_event_id
      RETURNING o.id
    `
  return [...inserted, ...repointed.map((row) => ({ id: row.id, inserted: false }))]
}

/** Reads owner claims in (created, id) order after `cursor`, through the (event type, created) index. */
export function readOwnerClaims(
  tx: TransactionSql,
  cursor: { createdAt: string; id: string } | null,
  limit: number
) {
  // Order by the table's own column: the bare name would resolve to the text alias, which no
  // index can supply, and sort every remaining claim on each page.
  return cursor
    ? tx<OwnerClaimEvent[]>`
        SELECT e.id, e.payload, e.created_at::text AS created_at FROM outbox_event e
        WHERE e.event_type = ${ENTERPRISE_OWNER_CLAIM_EVENT_TYPE}
          AND e.created_at >= ${cursor.createdAt}::text::timestamp
          AND (e.created_at, e.id) > (${cursor.createdAt}::text::timestamp, ${cursor.id})
        ORDER BY e.created_at, e.id LIMIT ${limit}
      `
    : tx<OwnerClaimEvent[]>`
        SELECT e.id, e.payload, e.created_at::text AS created_at FROM outbox_event e
        WHERE e.event_type = ${ENTERPRISE_OWNER_CLAIM_EVENT_TYPE}
        ORDER BY e.created_at, e.id LIMIT ${limit}
      `
}

/** Runs `run` in its own transaction with statement and lock budgets, so nothing waits unbounded. */
export function withBudget<T>(
  sql: Sql,
  budget: { statementTimeoutMs: number; lockTimeoutMs: number },
  run: (tx: TransactionSql) => Promise<T>
): Promise<T> {
  return sql.begin(async (tx) => {
    await tx`SELECT set_config('statement_timeout', ${String(budget.statementTimeoutMs)}, true),
      set_config('lock_timeout', ${String(budget.lockTimeoutMs)}, true)`
    return run(tx)
  }) as Promise<T>
}

/**
 * Copies one owner claim to its offer row, or brings that row up to date. Returns false when no
 * owner claim has this id.
 */
export async function copyOwnerClaimOffer(
  sql: Sql,
  claimId: string,
  now: Date = new Date()
): Promise<boolean> {
  return withBudget(sql, { statementTimeoutMs: 5_000, lockTimeoutMs: 5_000 }, async (tx) => {
    const [event] = await tx<OwnerClaimEvent[]>`
      SELECT id, payload, created_at::text AS created_at FROM outbox_event
      WHERE id = ${claimId} AND event_type = ${ENTERPRISE_OWNER_CLAIM_EVENT_TYPE}
    `
    if (!event) return false
    await writeOwnerClaimOffers(tx, [mapOwnerClaim(event, now)])
    return true
  })
}
