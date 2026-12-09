import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { db } from '@sim/db'
import { foldedEmail, issuedSubscriptionOffer, member, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { generateSecureToken } from '@sim/security/tokens'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { generateId } from '@sim/utils/id'
import { compareStrings, normalizeEmail } from '@sim/utils/string'
import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  lte,
  or,
  type SQL,
} from 'drizzle-orm'
import { z } from 'zod'
import { getEmailSubject, renderSubscriptionOfferEmail } from '@/components/emails'
import { SUBSCRIPTION_OFFER_PLAN_NAMES } from '@/lib/api/contracts/subscription-offers'
import type {
  AdminSubscriptionOffer,
  AdminSubscriptionOfferReview,
  AdminSubscriptionOfferTerms,
} from '@/lib/api/contracts/v1/admin/subscription-offers'
import {
  type CursorKey,
  type KeysetKey,
  keysetAfter,
  keysetOrderBy,
  keysetPage,
  preciseTimestampKey,
  preciseTimestampText,
  textKey,
} from '@/lib/api/list-query'
import { parseBillingConcurrencyLimit } from '@/lib/billing/concurrency-defaults'
import { parseWorkflowExecutionTimeoutSeconds } from '@/lib/billing/execution-timeout-defaults'
import {
  assertInvitationEligibility,
  InvitationEligibilityError,
  type IssuanceInvitationSpec,
  IssuedSubscriptionError,
  issuanceInvitationSchema,
} from '@/lib/billing/issued-subscriptions'
import { SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE } from '@/lib/billing/issued-subscriptions/offers/events'
import {
  retireLegacyOwnerClaimToken,
  revokeLegacyOwnerClaimState,
} from '@/lib/billing/issued-subscriptions/offers/legacy-claim-state'
import { formatSponsorshipDate } from '@/lib/billing/sponsorships/dates'
import {
  assertSponsorshipIssueEnabled,
  parseSponsorshipEnd,
} from '@/lib/billing/sponsorships/stripe-terms'
import {
  enqueueOutboxEvent,
  enqueueOutboxEvents,
  type OutboxHandler,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { decryptSecret, encryptSecret } from '@/lib/core/security/encryption'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { acquireAdvisoryXactLocks } from '@/lib/db/advisory-locks'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { INVITATION_EXPIRY_DAYS } from '@/lib/invitations/expiry'
import { MAX_INVITE_EMAILS } from '@/lib/invitations/limits'
import { sendEmail } from '@/lib/messaging/email/mailer'

const logger = createLogger('SubscriptionOffers')

const DAY_MS = 24 * 60 * 60 * 1000
/** How many offers' invitees are checked against the database at once. */
const ELIGIBILITY_CHECK_CONCURRENCY = 8
/** A sponsored offer must leave at least this long to claim before its window closes. */
const MIN_CLAIM_WINDOW_MS = 60 * 60 * 1000

export type SubscriptionOfferRow = typeof issuedSubscriptionOffer.$inferSelect
export type SubscriptionOfferStatus = 'open' | 'claimed' | 'revoked' | 'expired'

/** The admin who issued, resent or revoked an offer, as recorded by the admin audit actor. */
export interface SubscriptionOfferActor {
  id: string | null
  name: string
  email: string | null
}

/** An offer id the caller named that does not exist. Admin routes present it as a 404. */
export class SubscriptionOfferNotFoundError extends IssuedSubscriptionError {
  constructor() {
    super('Subscription offer not found')
    this.name = 'SubscriptionOfferNotFoundError'
  }
}

const storedInvitationsSchema = z.array(issuanceInvitationSchema)

const storedActorSchema = z.object({
  id: z.string().nullable(),
  name: z.string(),
  email: z.string().nullable(),
})

/** The invitations an offer sends after claim, read back from the row. */
export function readOfferInvitations(row: SubscriptionOfferRow): IssuanceInvitationSpec[] {
  const parsed = storedInvitationsSchema.safeParse(row.invitations)
  if (!parsed.success) throw new Error(`Subscription offer ${row.id} has invalid invitations`)
  return parsed.data
}

/** The admin who issued the offer, read back from the row. */
export function readOfferActor(row: SubscriptionOfferRow): SubscriptionOfferActor {
  const parsed = storedActorSchema.safeParse(row.createdByActor)
  if (!parsed.success) throw new Error(`Subscription offer ${row.id} has an invalid actor`)
  return parsed.data
}

/** An open offer whose claim window has passed reads as expired, whether or not it was swept. */
export function effectiveOfferStatus(
  row: Pick<SubscriptionOfferRow, 'status' | 'claimExpiresAt'>,
  now: Date = new Date()
): SubscriptionOfferStatus {
  if (row.status === 'open' && row.claimExpiresAt.getTime() <= now.getTime()) return 'expired'
  return row.status
}

function offerPlanName(plan: string): string {
  return plan === 'pro_for_teams' || plan === 'max_for_teams'
    ? SUBSCRIPTION_OFFER_PLAN_NAMES[plan]
    : SUBSCRIPTION_OFFER_PLAN_NAMES.enterprise
}

export function toSubscriptionOfferView(
  row: SubscriptionOfferRow,
  now: Date = new Date()
): AdminSubscriptionOffer {
  return {
    id: row.id,
    kind: row.kind,
    plan: row.plan,
    recipientEmail: row.recipientEmail,
    seats: row.seats,
    organizationName: row.organizationName,
    endsAt: row.endsAt?.toISOString() ?? null,
    usageLimitCredits: row.usageLimitCredits,
    concurrencyLimit: row.concurrencyLimit,
    workflowExecutionTimeoutSeconds: row.workflowExecutionTimeoutSeconds,
    invoiceAmountUsd: row.invoiceAmountCents === null ? null : row.invoiceAmountCents / 100,
    billingInterval: row.billingInterval,
    pausePaymentCollection: row.pausePaymentCollection,
    invitationCount: readOfferInvitations(row).length,
    status: effectiveOfferStatus(row, now),
    claimExpiresAt: row.claimExpiresAt.toISOString(),
    issuanceKey: row.issuanceKey,
    organizationId: row.organizationId,
    claimantUserId: row.claimantUserId,
    issueOperationId: row.issueOperationId,
    claimedAt: row.claimedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/**
 * When the claim window of an offer issued or resent at `now` closes: seven days, as for an
 * invitation, but for a sponsorship no later than a day before it ends, so a late claim still
 * issues a sponsorship of at least a day.
 */
function computeClaimExpiry(endsAt: Date | null, now: Date = new Date()): Date {
  const standard = new Date(now.getTime() + INVITATION_EXPIRY_DAYS * DAY_MS)
  if (!endsAt) return standard
  const latest = new Date(endsAt.getTime() - DAY_MS)
  const expiry = latest < standard ? latest : standard
  if (expiry.getTime() - now.getTime() < MIN_CLAIM_WINDOW_MS) {
    throw new IssuedSubscriptionError(
      'The sponsorship ends too soon to leave time to claim it; choose a later end date'
    )
  }
  return expiry
}

type NormalizedOfferTerms = Omit<
  typeof issuedSubscriptionOffer.$inferInsert,
  'id' | 'tokenHash' | 'createdByActor' | 'status' | 'createdAt' | 'updatedAt'
> & {
  recipientEmail: string
  claimExpiresAt: Date
  invitations: IssuanceInvitationSpec[]
}

function normalizeOfferTerms(
  terms: AdminSubscriptionOfferTerms,
  now: Date = new Date()
): NormalizedOfferTerms {
  const recipientEmail = normalizeEmail(terms.email)
  if (!recipientEmail.includes('@')) throw new IssuedSubscriptionError('Recipient email is invalid')
  const invitations = terms.invitations.map((invitation) => ({
    ...invitation,
    email: normalizeEmail(invitation.email),
  }))
  const invitationEmails = new Set(invitations.map((invitation) => invitation.email))
  if (invitations.length > MAX_INVITE_EMAILS || invitationEmails.size !== invitations.length) {
    throw new IssuedSubscriptionError(
      `Invite at most ${MAX_INVITE_EMAILS} people using valid, unique emails`
    )
  }
  if (invitationEmails.has(recipientEmail)) {
    throw new IssuedSubscriptionError(
      'The recipient must not also appear in the teammate invitation list'
    )
  }
  if (terms.seats < 1 + invitations.length) {
    throw new IssuedSubscriptionError(
      `Seats must be at least ${1 + invitations.length} for the owner and requested invitations`
    )
  }

  const endsAt = terms.kind === 'sponsored' ? parseSponsorshipEnd(terms.endsAt, now) : null
  const claimExpiresAt = computeClaimExpiry(endsAt, now)
  const base = {
    recipientEmail,
    kind: terms.kind,
    plan: terms.plan,
    seats: terms.seats,
    organizationName: terms.organizationName?.trim() || null,
    endsAt,
    invitations,
    claimExpiresAt,
    issuanceKey: terms.issuanceKey ?? null,
    usageLimitCredits: null,
    concurrencyLimit: null,
    workflowExecutionTimeoutSeconds: null,
    invoiceAmountCents: null,
    billingInterval: null,
    pausePaymentCollection: null,
  }
  if (terms.plan !== 'enterprise') return base

  if (
    terms.concurrencyLimit !== undefined &&
    parseBillingConcurrencyLimit(terms.concurrencyLimit) !== terms.concurrencyLimit
  ) {
    throw new IssuedSubscriptionError('Concurrency limit is invalid')
  }
  if (
    terms.workflowExecutionTimeoutSeconds !== undefined &&
    parseWorkflowExecutionTimeoutSeconds(terms.workflowExecutionTimeoutSeconds) !==
      terms.workflowExecutionTimeoutSeconds
  ) {
    throw new IssuedSubscriptionError('Workflow execution timeout is invalid')
  }
  const enterprise = {
    ...base,
    usageLimitCredits: terms.usageLimitCredits ?? null,
    concurrencyLimit: terms.concurrencyLimit ?? null,
    workflowExecutionTimeoutSeconds: terms.workflowExecutionTimeoutSeconds ?? null,
  }
  if (terms.kind === 'sponsored') return enterprise

  const invoiceAmountCents = Math.round(terms.invoiceAmountUsd * 100)
  if (
    invoiceAmountCents <= 0 ||
    !Number.isSafeInteger(invoiceAmountCents) ||
    Math.abs(terms.invoiceAmountUsd * 100 - invoiceAmountCents) > 1e-8
  ) {
    throw new IssuedSubscriptionError('Invoice amount must be at least $0.01 and use whole cents')
  }
  return {
    ...enterprise,
    invoiceAmountCents,
    billingInterval: terms.billingInterval,
    pausePaymentCollection: terms.pausePaymentCollection,
  }
}

interface OfferEmailPayload {
  offerId: string
  /** The hash the offer must still hold; a resend replaces it and retires this event. */
  tokenHash: string
  /** The claim token, encrypted; cleared once the email is sent. */
  encryptedToken: string | null
}

const offerEmailPayloadSchema = z.object({
  offerId: z.string().min(1),
  tokenHash: z.string().length(64),
  encryptedToken: z.string().min(1).nullable(),
})

/** A new claim token: the plaintext for the email and the hash the row keeps. */
async function mintClaimToken(offerId: string): Promise<{
  tokenHash: string
  emailPayload: OfferEmailPayload
}> {
  const token = generateSecureToken()
  const tokenHash = sha256Hex(token)
  const { encrypted } = await encryptSecret(token)
  return { tokenHash, emailPayload: { offerId, tokenHash, encryptedToken: encrypted } }
}

export interface IssuedSubscriptionOffer extends AdminSubscriptionOffer {
  created: boolean
}

/** Refuses an issuance key already used for a different recipient, kind or plan. */
function assertSameOffer(existing: SubscriptionOfferRow, terms: AdminSubscriptionOfferTerms): void {
  if (
    existing.recipientEmail !== normalizeEmail(terms.email) ||
    existing.kind !== terms.kind ||
    existing.plan !== terms.plan
  ) {
    throw new IssuedSubscriptionError(
      `Issuance key ${terms.issuanceKey} was already used for a different offer`
    )
  }
}

async function readOffersByKey(
  executor: Pick<typeof db, 'select'>,
  keys: string[]
): Promise<Map<string, SubscriptionOfferRow>> {
  if (keys.length === 0) return new Map()
  const rows = await executor
    .select()
    .from(issuedSubscriptionOffer)
    .where(inArray(issuedSubscriptionOffer.issuanceKey, keys))
  return new Map(rows.flatMap((row) => (row.issuanceKey ? [[row.issuanceKey, row]] : [])))
}

/** A recipient already has an open offer, and the call asked for at most one. */
export class SubscriptionOfferRecipientBusyError extends IssuedSubscriptionError {
  constructor() {
    super('This email already has a pending offer. Reuse or revoke it before changing the terms.')
    this.name = 'SubscriptionOfferRecipientBusyError'
  }
}

async function assertRecipientsHaveNoOpenOffer(
  tx: DbTransaction,
  recipientEmails: string[],
  now: Date
): Promise<void> {
  const emails = [...new Set(recipientEmails)].sort(compareStrings)
  if (emails.length === 0) return
  await acquireAdvisoryXactLocks(
    tx,
    'subscription_offer_recipient',
    emails.map((email) => ({ key: `subscription-offer-recipient:${email}`, shared: false }))
  )
  const [open] = await tx
    .select({ id: issuedSubscriptionOffer.id })
    .from(issuedSubscriptionOffer)
    .where(
      and(
        inArray(issuedSubscriptionOffer.recipientEmail, emails),
        eq(issuedSubscriptionOffer.status, 'open'),
        gt(issuedSubscriptionOffer.claimExpiresAt, now)
      )
    )
    .limit(1)
  if (open) throw new SubscriptionOfferRecipientBusyError()
}

/**
 * Issues offers, up to 500 at once, each emailed to its recipient by the outbox once the call
 * commits. An offer with an issuance key an earlier call already used is returned as it is,
 * without re-checking terms that only a new offer needs, so a retried bulk call creates nothing
 * twice. A key reused for a different recipient or plan refuses the whole call, and nothing in it
 * is issued.
 */
export async function issueSubscriptionOffers(params: {
  offers: AdminSubscriptionOfferTerms[]
  actor: SubscriptionOfferActor
  /**
   * Refuses with {@link SubscriptionOfferRecipientBusyError} when a recipient already has an open
   * offer, checked under a per-recipient lock so overlapping calls cannot both issue one.
   */
  exclusiveRecipients?: boolean
}): Promise<IssuedSubscriptionOffer[]> {
  const now = new Date()
  const keys = params.offers.flatMap((terms) => (terms.issuanceKey ? [terms.issuanceKey] : []))
  if (new Set(keys).size !== keys.length) {
    throw new IssuedSubscriptionError('Each offer in one call needs its own issuance key')
  }
  const existingByKey = await readOffersByKey(db, keys)
  const toCreate: Array<{ index: number; terms: AdminSubscriptionOfferTerms }> = []
  params.offers.forEach((terms, index) => {
    const existing = terms.issuanceKey ? existingByKey.get(terms.issuanceKey) : undefined
    if (existing) assertSameOffer(existing, terms)
    else toCreate.push({ index, terms })
  })
  if (toCreate.some(({ terms }) => terms.kind === 'sponsored')) {
    await assertSponsorshipIssueEnabled()
  }

  const normalized = toCreate.map(({ index, terms }) => {
    try {
      return normalizeOfferTerms(terms, now)
    } catch (error) {
      if (error instanceof IssuedSubscriptionError && params.offers.length > 1) {
        throw new IssuedSubscriptionError(`Offer ${index + 1}: ${error.message}`)
      }
      throw error
    }
  })
  // Every offer is checked, a few at a time, so the refusal names the lowest-numbered offer.
  const refusals = await mapWithConcurrency(
    normalized,
    ELIGIBILITY_CHECK_CONCURRENCY,
    async (terms) => {
      try {
        await assertInvitationEligibility({
          executor: db,
          organizationId: null,
          invitationEmails: terms.invitations.map((invitation) => invitation.email),
        })
        return null
      } catch (error) {
        if (error instanceof InvitationEligibilityError) return error
        throw error
      }
    }
  )
  const refused = refusals.findIndex((refusal) => refusal !== null)
  const refusal = refusals[refused]
  if (refusal) {
    throw params.offers.length > 1
      ? new InvitationEligibilityError(`Offer ${toCreate[refused].index + 1}: ${refusal.message}`)
      : refusal
  }

  const prepared = await Promise.all(
    normalized.map(async (terms, position) => {
      const id = generateId()
      return { id, terms, index: toCreate[position].index, ...(await mintClaimToken(id)) }
    })
  )
  const { createdIds, racedByKey } = await db.transaction(async (tx) => {
    if (params.exclusiveRecipients) {
      await assertRecipientsHaveNoOpenOffer(
        tx,
        prepared.map(({ terms }) => terms.recipientEmail),
        now
      )
    }
    const inserted =
      prepared.length === 0
        ? []
        : await tx
            .insert(issuedSubscriptionOffer)
            .values(
              prepared.map(({ id, terms, tokenHash }) => ({
                ...terms,
                id,
                tokenHash,
                status: 'open' as const,
                createdByActor: params.actor,
                createdAt: now,
                updatedAt: now,
              }))
            )
            .onConflictDoNothing({
              target: issuedSubscriptionOffer.issuanceKey,
              where: isNotNull(issuedSubscriptionOffer.issuanceKey),
            })
            .returning({ id: issuedSubscriptionOffer.id })
    const created = new Set(inserted.map((row) => row.id))
    // A key another call claimed since the read above: checked here, so a mismatch rolls back.
    const raced = prepared.filter(({ id }) => !created.has(id))
    const racedRows = await readOffersByKey(
      tx,
      raced.flatMap(({ terms }) => (terms.issuanceKey ? [terms.issuanceKey] : []))
    )
    for (const { index } of raced) {
      const terms = params.offers[index]
      const existing = terms.issuanceKey ? racedRows.get(terms.issuanceKey) : undefined
      if (!existing) throw new Error('Subscription offer with issuance key was not persisted')
      assertSameOffer(existing, terms)
    }
    await enqueueOutboxEvents(
      tx,
      SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE,
      prepared.filter(({ id }) => created.has(id)).map(({ emailPayload }) => emailPayload)
    )
    return { createdIds: created, racedByKey: racedRows }
  })

  const createdRows =
    createdIds.size === 0
      ? []
      : await db
          .select()
          .from(issuedSubscriptionOffer)
          .where(inArray(issuedSubscriptionOffer.id, [...createdIds]))
  const createdById = new Map(createdRows.map((row) => [row.id, row]))
  const preparedByIndex = new Map(prepared.map((entry) => [entry.index, entry]))

  const results = params.offers.map((terms, index) => {
    const createdRow = createdById.get(preparedByIndex.get(index)?.id ?? '')
    if (createdRow) return { ...toSubscriptionOfferView(createdRow, now), created: true }
    const key = terms.issuanceKey
    const existing = key ? (existingByKey.get(key) ?? racedByKey.get(key)) : undefined
    if (!existing) throw new Error('Subscription offer with issuance key was not persisted')
    return { ...toSubscriptionOfferView(existing, now), created: false }
  })

  await Promise.all(
    results
      .filter((offer) => offer.created)
      .map((offer) =>
        recordAuditOnce(`${offer.id}:offered`, {
          actorId: params.actor.id,
          actorName: params.actor.name,
          actorEmail: params.actor.email,
          action: AuditAction.SUBSCRIPTION_OFFERED,
          resourceType: AuditResourceType.SUBSCRIPTION,
          resourceId: offer.id,
          description: `Admin offered ${offerPlanName(offer.plan)} to ${offer.recipientEmail}`,
          metadata: {
            offerId: offer.id,
            recipientEmail: offer.recipientEmail,
            kind: offer.kind,
            plan: offer.plan,
            seats: offer.seats,
            endsAt: offer.endsAt,
            invoiceAmountUsd: offer.invoiceAmountUsd,
            billingInterval: offer.billingInterval,
            invitationCount: offer.invitationCount,
          },
        })
      )
  )
  logger.info('Issued subscription offers', {
    requested: results.length,
    created: results.filter((offer) => offer.created).length,
  })
  return results
}

/** Validates an offer's terms and reports what claiming it would do, without issuing it. */
export async function reviewSubscriptionOffer(
  terms: AdminSubscriptionOfferTerms
): Promise<AdminSubscriptionOfferReview> {
  const normalized = normalizeOfferTerms(terms)
  await assertInvitationEligibility({
    executor: db,
    organizationId: null,
    invitationEmails: normalized.invitations.map((invitation) => invitation.email),
  })
  const [recipient] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(foldedEmail(user.email), normalized.recipientEmail))
    .limit(1)
  const [membership] = recipient
    ? await db
        .select({ organizationId: member.organizationId })
        .from(member)
        .where(eq(member.userId, recipient.id))
        .limit(1)
    : []
  const requiredSeats = 1 + normalized.invitations.length
  return {
    recipientEmail: normalized.recipientEmail,
    kind: terms.kind,
    plan: terms.plan,
    recipientHasAccount: Boolean(recipient),
    recipientInOrganization: Boolean(membership),
    claimExpiresAt: normalized.claimExpiresAt.toISOString(),
    seats: {
      ownerSeats: 1,
      newInvitationSeats: normalized.invitations.length,
      requiredSeats,
      capacity: terms.seats,
      sufficient: terms.seats >= requiredSeats,
    },
    workspaces: { chosenAtClaim: true },
  }
}

type ListedOfferRow = SubscriptionOfferRow & { createdAtCursor: string }

/** Newest first; ties within a microsecond fall to the id. */
const OFFER_LIST_KEYS: readonly KeysetKey<ListedOfferRow>[] = [
  preciseTimestampKey(issuedSubscriptionOffer.createdAt, (row) => row.createdAtCursor),
  textKey(issuedSubscriptionOffer.id, (row) => row.id),
]

function encodeOfferCursor(keys: CursorKey[]): string {
  return Buffer.from(JSON.stringify(keys)).toString('base64url')
}

/** The keyset that resumes the list after the cursor's row, or a refusal for a cursor it cannot read. */
function resumeOfferList(cursor: string): SQL {
  let keys: unknown
  try {
    keys = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    keys = null
  }
  const after = Array.isArray(keys) ? keysetAfter(OFFER_LIST_KEYS, keys, 'desc') : null
  if (!after) throw new IssuedSubscriptionError('Cursor is invalid')
  return after
}

/** Offers newest first, filtered by kind and by status as {@link effectiveOfferStatus} reads it. */
export async function listSubscriptionOffers(params: {
  kind?: 'sponsored' | 'paid'
  status?: SubscriptionOfferStatus
  limit: number
  cursor?: string
}): Promise<{ data: AdminSubscriptionOffer[]; hasMore: boolean; nextCursor?: string }> {
  const now = new Date()
  const conditions: SQL[] = []
  if (params.kind) conditions.push(eq(issuedSubscriptionOffer.kind, params.kind))
  if (params.status === 'open') {
    conditions.push(eq(issuedSubscriptionOffer.status, 'open'))
    conditions.push(gt(issuedSubscriptionOffer.claimExpiresAt, now))
  } else if (params.status === 'expired') {
    const expired = or(
      eq(issuedSubscriptionOffer.status, 'expired'),
      and(
        eq(issuedSubscriptionOffer.status, 'open'),
        lte(issuedSubscriptionOffer.claimExpiresAt, now)
      )
    )
    if (expired) conditions.push(expired)
  } else if (params.status) {
    conditions.push(eq(issuedSubscriptionOffer.status, params.status))
  }
  if (params.cursor) conditions.push(resumeOfferList(params.cursor))
  const rows = await db
    .select({
      ...getTableColumns(issuedSubscriptionOffer),
      createdAtCursor: preciseTimestampText(issuedSubscriptionOffer.createdAt),
    })
    .from(issuedSubscriptionOffer)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(...keysetOrderBy(OFFER_LIST_KEYS, 'desc'))
    .limit(params.limit + 1)
  const page = keysetPage(OFFER_LIST_KEYS, rows, params.limit)
  return {
    data: page.data.map((row) => toSubscriptionOfferView(row, now)),
    hasMore: page.nextCursorKeys !== null,
    ...(page.nextCursorKeys ? { nextCursor: encodeOfferCursor(page.nextCursorKeys) } : {}),
  }
}

async function lockOffer(tx: DbOrTx, offerId: string): Promise<SubscriptionOfferRow> {
  const [row] = await tx
    .select()
    .from(issuedSubscriptionOffer)
    .where(eq(issuedSubscriptionOffer.id, offerId))
    .for('update')
    .limit(1)
  if (!row) throw new SubscriptionOfferNotFoundError()
  return row
}

/**
 * Revokes an offer that has not been claimed; its link stops working. Revoking a revoked offer
 * returns it unchanged. A claim that committed first wins, and the revoke is refused.
 */
export async function revokeSubscriptionOffer(
  offerId: string,
  actor: SubscriptionOfferActor
): Promise<AdminSubscriptionOffer> {
  const { row, changed } = await db.transaction(async (tx) => {
    const current = await lockOffer(tx, offerId)
    if (current.status === 'revoked') return { row: current, changed: false }
    if (current.status === 'claimed') {
      throw new IssuedSubscriptionError(
        'The offer has already been claimed; manage the organization instead'
      )
    }
    const now = new Date()
    // The old release still reads the owner claim this paid offer was copied from.
    // Remove in SIM-941.
    if (current.kind === 'paid') await revokeLegacyOwnerClaimState(tx, offerId, now)
    const [updated] = await tx
      .update(issuedSubscriptionOffer)
      .set({ status: 'revoked', revokedAt: now, updatedAt: now })
      .where(eq(issuedSubscriptionOffer.id, offerId))
      .returning()
    if (!updated) throw new SubscriptionOfferNotFoundError()
    return { row: updated, changed: true }
  })
  if (changed) {
    await recordAuditOnce(`${offerId}:revoked`, {
      actorId: actor.id,
      actorName: actor.name,
      actorEmail: actor.email,
      action: AuditAction.INVITATION_REVOKED,
      resourceType: AuditResourceType.SUBSCRIPTION,
      resourceId: offerId,
      description: `Revoked the ${offerPlanName(row.plan)} offer to ${row.recipientEmail}`,
      metadata: { offerId, recipientEmail: row.recipientEmail, kind: row.kind, plan: row.plan },
    })
  }
  return toSubscriptionOfferView(row)
}

/**
 * Sends an open or expired offer again with a new token and a new claim window, on the same
 * terms. The old link stops working. A claimed or revoked offer cannot be resent.
 */
export async function resendSubscriptionOffer(
  offerId: string,
  actor: SubscriptionOfferActor
): Promise<AdminSubscriptionOffer> {
  const { tokenHash, emailPayload } = await mintClaimToken(offerId)
  const row = await db.transaction(async (tx) => {
    const current = await lockOffer(tx, offerId)
    if (current.status === 'claimed' || current.status === 'revoked') {
      throw new IssuedSubscriptionError(`A ${current.status} offer cannot be resent`)
    }
    // The old release still accepts the owner claim's own token. Remove in SIM-941.
    if (current.kind === 'paid') await retireLegacyOwnerClaimToken(tx, offerId)
    const now = new Date()
    const [updated] = await tx
      .update(issuedSubscriptionOffer)
      .set({
        status: 'open',
        tokenHash,
        claimExpiresAt: computeClaimExpiry(current.endsAt, now),
        updatedAt: now,
      })
      .where(eq(issuedSubscriptionOffer.id, offerId))
      .returning()
    if (!updated) throw new SubscriptionOfferNotFoundError()
    await enqueueOutboxEvent(tx, SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE, emailPayload)
    return updated
  })
  await recordAuditOnce(`${offerId}:resent:${tokenHash}`, {
    actorId: actor.id,
    actorName: actor.name,
    actorEmail: actor.email,
    action: AuditAction.INVITATION_RESENT,
    resourceType: AuditResourceType.SUBSCRIPTION,
    resourceId: offerId,
    description: `Resent the ${offerPlanName(row.plan)} offer to ${row.recipientEmail}`,
    metadata: { offerId, recipientEmail: row.recipientEmail, kind: row.kind, plan: row.plan },
  })
  return toSubscriptionOfferView(row)
}

function subscriptionOfferClaimLink(offerId: string, token: string): string {
  return `${getBaseUrl()}/offers/claim/${offerId}?token=${encodeURIComponent(token)}`
}

export async function sendSubscriptionOfferEmail(
  row: Pick<
    SubscriptionOfferRow,
    'id' | 'plan' | 'organizationName' | 'endsAt' | 'claimExpiresAt' | 'recipientEmail'
  >,
  token: string
): Promise<void> {
  const html = await renderSubscriptionOfferEmail({
    planName: offerPlanName(row.plan),
    organizationName: row.organizationName,
    sponsoredUntil: row.endsAt ? formatSponsorshipDate(row.endsAt) : null,
    inviteLink: subscriptionOfferClaimLink(row.id, token),
    expiresInDays: Math.max(1, Math.round((row.claimExpiresAt.getTime() - Date.now()) / DAY_MS)),
  })
  const result = await sendEmail({
    to: row.recipientEmail,
    subject: getEmailSubject('subscription-offer'),
    html,
    emailType: 'transactional',
  })
  if (!result.success) throw new Error(result.message || 'Failed to send subscription offer')
}

const sendSubscriptionOfferEmailHandler: OutboxHandler<unknown> = async (rawPayload, context) => {
  const parsed = offerEmailPayloadSchema.safeParse(rawPayload)
  if (!parsed.success) throw new Error('Invalid subscription offer email payload')
  const payload = parsed.data
  if (!payload.encryptedToken) return
  const [row] = await db
    .select()
    .from(issuedSubscriptionOffer)
    .where(eq(issuedSubscriptionOffer.id, payload.offerId))
    .limit(1)
  if (!row || effectiveOfferStatus(row) !== 'open' || row.tokenHash !== payload.tokenHash) {
    logger.info('Skipping email for an offer that is no longer open on this token', {
      offerId: payload.offerId,
    })
    await context.checkpointPayload({ encryptedToken: null })
    return
  }
  const { decrypted } = await decryptSecret(payload.encryptedToken)
  if (sha256Hex(decrypted) !== row.tokenHash) {
    throw new Error('Subscription offer email token does not match its hash')
  }
  await sendSubscriptionOfferEmail(row, decrypted)
  await context.checkpointPayload({ encryptedToken: null })
}

export const subscriptionOfferOutboxHandlers = {
  [SUBSCRIPTION_OFFER_EMAIL_EVENT_TYPE]: sendSubscriptionOfferEmailHandler,
} as const satisfies OutboxHandlerRegistry

/** Open offers for an email, newest first, for the "an offer is waiting for you" banner. */
export async function findOpenSubscriptionOffersForEmail(
  email: string
): Promise<
  Array<{ id: string; plan: AdminSubscriptionOffer['plan']; organizationName: string | null }>
> {
  const rows = await db
    .select({
      id: issuedSubscriptionOffer.id,
      plan: issuedSubscriptionOffer.plan,
      organizationName: issuedSubscriptionOffer.organizationName,
      claimExpiresAt: issuedSubscriptionOffer.claimExpiresAt,
    })
    .from(issuedSubscriptionOffer)
    .where(
      and(
        eq(issuedSubscriptionOffer.recipientEmail, normalizeEmail(email)),
        eq(issuedSubscriptionOffer.status, 'open'),
        gt(issuedSubscriptionOffer.claimExpiresAt, new Date())
      )
    )
    .orderBy(desc(issuedSubscriptionOffer.claimExpiresAt))
    .limit(5)
  return rows.map(({ id, plan, organizationName }) => ({
    id,
    plan,
    organizationName,
  }))
}
