import { db } from '@sim/db'
import {
  contentUseTracking,
  document,
  documentLastUsed,
  documentReview,
  documentReviewDigest,
  knowledgeBase,
  organization,
  permissions,
  settings,
  user,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import { and, asc, eq, inArray, isNotNull, isNull, lt, notInArray, or, sql } from 'drizzle-orm'
import { z } from 'zod'
import { getEmailSubject, renderUnusedDocumentsEmail } from '@/components/emails'
import { isAccountBlocked } from '@/lib/auth/ban'
import { isOrganizationOnEnterprisePlan } from '@/lib/billing/core/subscription'
import { resolveEffectiveRetentionHours } from '@/lib/billing/retention'
import { readContentUseTrackingStart } from '@/lib/content-use/record'
import { isBillingEnabled, isDataRetentionEnabled } from '@/lib/core/config/env-flags'
import {
  enqueueOutboxEvent,
  type OutboxEventContext,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { getBaseUrl } from '@/lib/core/utils/urls'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { UNUSED_DOCUMENT_DIGEST_EVENT } from '@/lib/knowledge/documents/unused-review-event'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'
import type { EmailPreferences } from '@/lib/messaging/email/unsubscribe'

const logger = createLogger('UnusedDocumentReview')

const DAY_MS = 24 * 60 * 60 * 1000

/** Days a document awaits a keep-or-remove answer before it is archived. */
export const UNUSED_DOCUMENT_ANSWER_DAYS = 30

/** Documents one digest lists by name; the rest are on the review page it links to. */
export const UNUSED_DOCUMENT_DIGEST_LIMIT = 25

/** Documents one workspace's review reads per run, new candidates and awaiting ones each. */
const WORKSPACE_DOCUMENT_LIMIT = 1_000

/** Awaiting documents archived per transaction by the sweep. */
const ARCHIVE_BATCH_SIZE = 200

/** How long a digest claim is kept; only the current week's is ever read. */
const DIGEST_CLAIM_RETENTION_DAYS = 56

/**
 * `sendEmail` reports these as successes, but nobody received the digest, so no review opens.
 * They mean the recipient unsubscribed, is on the access-control ban list, or there is no email
 * service.
 */
const UNDELIVERED_EMAIL_IDS = new Set(['skipped-unsubscribed', 'skipped-banned', 'mock-email-id'])

/**
 * The unused document review period in hours for each workspace that has it on. A workspace
 * override wins over the organization's value, and `null` at either level turns it off. Like every
 * data-retention setting, it applies on billing-enabled deployments to Enterprise organizations,
 * and elsewhere only with data retention turned on.
 */
export async function listUnusedDocumentReviewPolicies(
  workspaceId?: string
): Promise<Map<string, number>> {
  const policies = new Map<string, number>()
  if (!isBillingEnabled && !isDataRetentionEnabled) return policies
  const organizations = await db
    .select({ id: organization.id, settings: organization.dataRetentionSettings })
    .from(organization)
    .where(
      and(
        sql`${organization.dataRetentionSettings}::text LIKE '%"unusedDocumentReviewHours"%'`,
        workspaceId
          ? sql`EXISTS (SELECT 1 FROM ${workspace} WHERE ${workspace.id} = ${workspaceId} AND ${workspace.organizationId} = ${organization.id})`
          : undefined
      )
    )
  for (const org of organizations) {
    if (isBillingEnabled && !(await isOrganizationOnEnterprisePlan(org.id))) continue
    const workspaces = await db
      .select({ id: workspace.id })
      .from(workspace)
      .where(
        and(
          eq(workspace.organizationId, org.id),
          isNull(workspace.archivedAt),
          workspaceId ? eq(workspace.id, workspaceId) : undefined
        )
      )
    for (const { id } of workspaces) {
      const hours = resolveEffectiveRetentionHours({
        orgSettings: org.settings,
        workspaceId: id,
        key: 'unusedDocumentReviewHours',
      })
      if (hours !== null) policies.set(id, hours)
    }
  }
  return policies
}

/** A live, uploaded document of a live base: what the review may ask about. */
function reviewableDocumentConditions() {
  return [
    isNull(document.connectorId),
    isNull(document.archivedAt),
    isNull(document.deletedAt),
    eq(document.userExcluded, false),
    isNull(knowledgeBase.deletedAt),
    eq(knowledgeBase.isSearchIndex, false),
  ]
}

/**
 * Unused for `hours`: no use, keep, or upload within them. A document with no use row is measured
 * from when use tracking began, since an older use was never recorded.
 */
function unusedForCondition(hours: number, trackingStartedAt: Date) {
  return sql`GREATEST(
    COALESCE(${documentLastUsed.lastUsedAt}, ${sql.param(trackingStartedAt, contentUseTracking.trackingStartedAt)}),
    ${document.uploadedAt} AT TIME ZONE 'UTC',
    COALESCE(${documentReview.keptAt}, '-infinity'::timestamptz)
  ) < now() - make_interval(hours => ${hours})`
}

export interface ReviewDocument {
  id: string
  filename: string
  knowledgeBaseId: string
  knowledgeBaseName: string
  /**
   * `document.uploaded_by`. It records whom the upload is billed to: the person for a signed-in
   * upload, but the workspace's billed account for one made with a workspace API key or by a
   * workflow run, so that account is asked about such documents.
   */
  uploadedBy: string | null
  uploadedAt: Date
  /** When the review asked about it; null for a document not yet asked about. */
  requestedAt: Date | null
}

const reviewDocumentColumns = {
  id: document.id,
  filename: document.filename,
  knowledgeBaseId: knowledgeBase.id,
  knowledgeBaseName: knowledgeBase.name,
  uploadedBy: document.uploadedBy,
  uploadedAt: document.uploadedAt,
  requestedAt: documentReview.requestedAt,
}

/** Uploaded documents of a workspace unused for `hours` and not yet asked about, oldest first. */
function listNewCandidates(workspaceId: string, hours: number, trackingStartedAt: Date) {
  return db
    .select(reviewDocumentColumns)
    .from(document)
    .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
    .leftJoin(documentLastUsed, eq(documentLastUsed.documentId, document.id))
    .leftJoin(documentReview, eq(documentReview.documentId, document.id))
    .where(
      and(
        eq(knowledgeBase.workspaceId, workspaceId),
        ...reviewableDocumentConditions(),
        inArray(document.processingStatus, ['completed', 'failed']),
        isNull(documentReview.requestedAt),
        unusedForCondition(hours, trackingStartedAt)
      )
    )
    .orderBy(asc(document.uploadedAt), asc(document.id))
    .limit(WORKSPACE_DOCUMENT_LIMIT)
}

/** A workspace's documents awaiting an answer, oldest request first. */
export function listAwaitingDocuments(workspaceId: string, executor: DbOrTx = db) {
  return executor
    .select(reviewDocumentColumns)
    .from(documentReview)
    .innerJoin(document, eq(document.id, documentReview.documentId))
    .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
    .where(
      and(
        eq(documentReview.workspaceId, workspaceId),
        isNull(documentReview.archivedAt),
        isNotNull(documentReview.requestedAt),
        eq(knowledgeBase.workspaceId, workspaceId),
        ...reviewableDocumentConditions()
      )
    )
    .orderBy(asc(documentReview.requestedAt), asc(document.id))
    .limit(WORKSPACE_DOCUMENT_LIMIT)
}

interface DigestRecipient {
  userId: string
  email: string
  name: string | null
}

/** A digest's recipient and what it lists: their own documents, and as an admin, the unowned. */
interface RecipientDigest {
  recipient: DigestRecipient
  documents: ReviewDocument[]
}

function receivesNotifications(preferences: unknown): boolean {
  const parsed = (preferences ?? {}) as EmailPreferences
  return !parsed.unsubscribeAll && !parsed.unsubscribeNotifications
}

/**
 * Who in the workspace can be sent a digest and act on it: members with write access who have an
 * email address, are not suspended or banned, and take notification emails. Admins among them
 * receive the documents whose uploader is not one of these.
 */
async function loadReachableMembers(workspaceId: string, uploaderIds: string[]) {
  const rows = await db
    .select({
      userId: user.id,
      email: user.email,
      name: user.name,
      banned: user.banned,
      banExpires: user.banExpires,
      suspendedAt: user.suspendedAt,
      permissionType: permissions.permissionType,
      emailPreferences: settings.emailPreferences,
    })
    .from(permissions)
    .innerJoin(user, eq(user.id, permissions.userId))
    .leftJoin(settings, eq(settings.userId, user.id))
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId),
        or(
          eq(permissions.permissionType, 'admin'),
          uploaderIds.length > 0
            ? and(eq(permissions.permissionType, 'write'), inArray(permissions.userId, uploaderIds))
            : undefined
        )
      )
    )
    .orderBy(asc(user.id))
  const reachable = new Map<string, DigestRecipient & { isAdmin: boolean }>()
  for (const row of rows) {
    if (!row.email || isAccountBlocked(row) || !receivesNotifications(row.emailPreferences))
      continue
    const isAdmin = row.permissionType === 'admin' || reachable.get(row.userId)?.isAdmin === true
    reachable.set(row.userId, { userId: row.userId, email: row.email, name: row.name, isAdmin })
  }
  return reachable
}

/**
 * Who each document's digest goes to: its uploader if they can be reached and act on it,
 * otherwise every admin who can. A document nobody can be reached about is left out, so it is
 * never asked about, and so never archived without notice.
 */
async function assignDigests(
  workspaceId: string,
  documents: ReviewDocument[]
): Promise<Map<string, RecipientDigest>> {
  const uploaderIds = [
    ...new Set(documents.map((doc) => doc.uploadedBy).filter((id): id is string => id !== null)),
  ]
  const reachable = await loadReachableMembers(workspaceId, uploaderIds)
  const admins = [...reachable.values()].filter((member) => member.isAdmin)
  const digests = new Map<string, RecipientDigest>()
  const add = (recipient: DigestRecipient, doc: ReviewDocument) => {
    const digest = digests.get(recipient.userId) ?? { recipient, documents: [] }
    digest.documents.push(doc)
    digests.set(recipient.userId, digest)
  }
  for (const doc of documents) {
    const uploader = doc.uploadedBy ? reachable.get(doc.uploadedBy) : undefined
    if (uploader) add(uploader, doc)
    else for (const admin of admins) add(admin, doc)
  }
  return digests
}

/** Every digest due in the workspace now: awaiting documents first, then new candidates. */
async function planWorkspaceDigests(
  workspaceId: string,
  hours: number,
  trackingStartedAt: Date
): Promise<Map<string, RecipientDigest>> {
  const [awaiting, candidates] = await Promise.all([
    listAwaitingDocuments(workspaceId),
    listNewCandidates(workspaceId, hours, trackingStartedAt),
  ])
  return assignDigests(workspaceId, [...awaiting, ...candidates])
}

/** Monday 00:00 UTC of the week `now` falls in. */
export function digestWeekStart(now: Date): Date {
  const day = (now.getUTCDay() + 6) % 7
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - day))
}

/**
 * Stops awaiting an answer for documents in workspaces where the review is now off, so turning
 * it off never archives anything.
 */
async function dropRequestsOutside(enabledWorkspaceIds: string[]): Promise<number> {
  const dropped = await db
    .update(documentReview)
    .set({ requestedAt: null })
    .where(
      and(
        isNotNull(documentReview.requestedAt),
        enabledWorkspaceIds.length > 0
          ? notInArray(documentReview.workspaceId, enabledWorkspaceIds)
          : undefined
      )
    )
    .returning({ documentId: documentReview.documentId })
  return dropped.length
}

/**
 * Archives awaiting documents in one transaction. `expired` archives only those asked about over
 * {@link UNUSED_DOCUMENT_ANSWER_DAYS} days ago and not used since; `removed` archives any awaiting
 * document. Locks the review rows before the documents, the order every review write takes, so a
 * concurrent Keep either lands first and wins or waits and finds nothing awaiting. A locked
 * document that is not archived (used since, gone, or in a deleted base) stops awaiting an answer.
 * Returns the ids archived.
 */
export async function archiveAwaitingDocumentsTx(
  tx: DbTransaction,
  documentIds: string[],
  mode: 'expired' | 'removed'
): Promise<string[]> {
  if (documentIds.length === 0) return []
  const locked = await tx
    .select({ documentId: documentReview.documentId })
    .from(documentReview)
    .where(
      and(
        inArray(documentReview.documentId, documentIds),
        isNotNull(documentReview.requestedAt),
        isNull(documentReview.archivedAt),
        mode === 'expired'
          ? sql`${documentReview.requestedAt} < now() - make_interval(days => ${UNUSED_DOCUMENT_ANSWER_DAYS})`
          : undefined
      )
    )
    .orderBy(asc(documentReview.documentId))
    .for('update')
  if (locked.length === 0) return []
  const lockedIds = locked.map((row) => row.documentId)
  const archived = await tx
    .update(document)
    .set({ archivedAt: sql`now()` })
    .where(
      and(
        inArray(document.id, lockedIds),
        isNull(document.archivedAt),
        isNull(document.deletedAt),
        sql`EXISTS (SELECT 1 FROM ${knowledgeBase} WHERE ${knowledgeBase.id} = ${document.knowledgeBaseId} AND ${knowledgeBase.deletedAt} IS NULL)`,
        mode === 'expired'
          ? sql`NOT EXISTS (
              SELECT 1 FROM ${documentLastUsed}
              JOIN ${documentReview} ON ${documentReview.documentId} = ${documentLastUsed.documentId}
              WHERE ${documentLastUsed.documentId} = ${document.id}
                AND ${documentLastUsed.lastUsedAt} >= ${documentReview.requestedAt}
            )`
          : undefined
      )
    )
    .returning({ id: document.id })
  const archivedIds = archived.map((row) => row.id)
  if (archivedIds.length > 0) {
    await tx
      .update(documentReview)
      .set({ archivedAt: sql`now()`, requestedAt: null })
      .where(inArray(documentReview.documentId, archivedIds))
  }
  const releasedIds = lockedIds.filter((id) => !archivedIds.includes(id))
  if (releasedIds.length > 0) {
    await tx
      .update(documentReview)
      .set({ requestedAt: null })
      .where(inArray(documentReview.documentId, releasedIds))
  }
  return archivedIds
}

/** Archives every document whose answer window has passed, in batches. */
async function archiveExpiredDocuments(
  enabledWorkspaceIds: string[],
  signal?: AbortSignal
): Promise<number> {
  if (enabledWorkspaceIds.length === 0) return 0
  let archived = 0
  for (;;) {
    signal?.throwIfAborted()
    const due = await db
      .select({ documentId: documentReview.documentId })
      .from(documentReview)
      .where(
        and(
          isNotNull(documentReview.requestedAt),
          isNull(documentReview.archivedAt),
          inArray(documentReview.workspaceId, enabledWorkspaceIds),
          sql`${documentReview.requestedAt} < now() - make_interval(days => ${UNUSED_DOCUMENT_ANSWER_DAYS})`
        )
      )
      .orderBy(asc(documentReview.requestedAt))
      .limit(ARCHIVE_BATCH_SIZE)
    if (due.length === 0) return archived
    const ids = await db.transaction((tx) =>
      archiveAwaitingDocumentsTx(
        tx,
        due.map((row) => row.documentId),
        'expired'
      )
    )
    archived += ids.length
    if (due.length < ARCHIVE_BATCH_SIZE) return archived
  }
}

interface UnusedDocumentDigestPayload {
  workspaceId: string
  userId: string
}

/**
 * Claims this week's digest for every reachable recipient with documents due in a workspace that
 * has the review on, and queues one email job per claim in the same transaction. Running again in
 * the same week claims nothing for them. Nothing is claimed without an email service.
 */
async function claimDigests(
  policies: Map<string, number>,
  trackingStartedAt: Date,
  now: Date,
  signal?: AbortSignal
): Promise<number> {
  if (!hasEmailService()) return 0
  const weekStart = digestWeekStart(now)
  let claimed = 0
  for (const [workspaceId, hours] of policies) {
    signal?.throwIfAborted()
    const digests = await planWorkspaceDigests(workspaceId, hours, trackingStartedAt)
    for (const userId of digests.keys()) {
      const inserted = await db.transaction(async (tx) => {
        const [claim] = await tx
          .insert(documentReviewDigest)
          .values({ workspaceId, userId, weekStart })
          .onConflictDoNothing()
          .returning({ userId: documentReviewDigest.userId })
        if (!claim) return false
        await enqueueOutboxEvent<UnusedDocumentDigestPayload>(tx, UNUSED_DOCUMENT_DIGEST_EVENT, {
          workspaceId,
          userId,
        })
        return true
      })
      if (inserted) claimed++
    }
  }
  await db
    .delete(documentReviewDigest)
    .where(
      lt(
        documentReviewDigest.weekStart,
        new Date(now.getTime() - DIGEST_CLAIM_RETENTION_DAYS * DAY_MS)
      )
    )
  return claimed
}

/**
 * One pass of the unused document review: stops awaiting answers where the review was turned off,
 * archives documents whose answer window passed, and queues this week's digests. Does nothing
 * until content-use tracking has started, since unused time is measured from it.
 */
export async function runUnusedDocumentReview(signal?: AbortSignal, now: Date = new Date()) {
  const policies = await listUnusedDocumentReviewPolicies()
  const enabledWorkspaceIds = [...policies.keys()]
  const dropped = await dropRequestsOutside(enabledWorkspaceIds)
  const archived = await archiveExpiredDocuments(enabledWorkspaceIds, signal)
  const trackingStartedAt = await readContentUseTrackingStart()
  const claimed = trackingStartedAt
    ? await claimDigests(policies, trackingStartedAt, now, signal)
    : 0
  return { workspaces: policies.size, dropped, archived, claimed }
}

/**
 * Sends one recipient their digest for a workspace, then opens a review for each new document it
 * listed. A review opens only once the email is accepted for delivery, so nothing is archived
 * without notice; an undelivered email (unsubscribed, banned, no email service) opens none. A send
 * failure is retried with the outbox's backoff; one that fails every attempt is logged.
 */
async function sendUnusedDocumentDigest(
  { workspaceId, userId }: UnusedDocumentDigestPayload,
  context: OutboxEventContext
): Promise<void> {
  if (!hasEmailService()) return
  const hours = (await listUnusedDocumentReviewPolicies(workspaceId)).get(workspaceId)
  const trackingStartedAt = await readContentUseTrackingStart()
  if (hours === undefined || !trackingStartedAt) return
  const digest = (await planWorkspaceDigests(workspaceId, hours, trackingStartedAt)).get(userId)
  if (!digest) return
  const [ws] = await db
    .select({ name: workspace.name })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  if (!ws) return

  const now = new Date()
  const defaultArchiveOn = new Date(now.getTime() + UNUSED_DOCUMENT_ANSWER_DAYS * DAY_MS)
  const listed = digest.documents.slice(0, UNUSED_DOCUMENT_DIGEST_LIMIT)
  const html = await renderUnusedDocumentsEmail({
    workspaceName: ws.name,
    unusedDays: Math.round(hours / 24),
    total: digest.documents.length,
    documents: listed.map((doc) => ({
      filename: doc.filename,
      knowledgeBaseName: doc.knowledgeBaseName,
      archiveOn: formatDate(
        doc.requestedAt
          ? new Date(doc.requestedAt.getTime() + UNUSED_DOCUMENT_ANSWER_DAYS * DAY_MS)
          : defaultArchiveOn
      ),
    })),
    reviewLink: `${getBaseUrl()}/workspace/${workspaceId}/knowledge/review`,
  })
  context.signal.throwIfAborted()
  let delivered: boolean
  try {
    const result = await sendEmail({
      to: digest.recipient.email,
      subject: getEmailSubject('unused-documents'),
      html,
      emailType: 'notifications',
    })
    if (!result.success) throw new Error(result.message)
    delivered = !UNDELIVERED_EMAIL_IDS.has(toDeliveryId(result.data))
  } catch (error) {
    if (context.attempts + 1 < context.maxAttempts) throw toError(error)
    logger.error('Gave up on an unused document digest', {
      workspaceId,
      userId,
      attempts: context.attempts + 1,
      error: toError(error),
    })
    return
  }
  if (!delivered) return

  const newIds = digest.documents.filter((doc) => doc.requestedAt === null).map((doc) => doc.id)
  if (newIds.length === 0) return
  await db
    .insert(documentReview)
    .values(newIds.map((documentId) => ({ documentId, workspaceId, requestedAt: sql`now()` })))
    .onConflictDoUpdate({
      target: documentReview.documentId,
      set: { requestedAt: sql`now()`, workspaceId },
      setWhere: and(isNull(documentReview.requestedAt), isNull(documentReview.archivedAt)),
    })
}

function toDeliveryId(data: unknown): string {
  return typeof data === 'object' && data !== null && 'id' in data && typeof data.id === 'string'
    ? data.id
    : ''
}

const payloadSchema = z.object({
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
})

export const unusedDocumentReviewOutboxHandlers = {
  [UNUSED_DOCUMENT_DIGEST_EVENT]: (rawPayload, context) =>
    sendUnusedDocumentDigest(payloadSchema.parse(rawPayload), context),
} satisfies OutboxHandlerRegistry
