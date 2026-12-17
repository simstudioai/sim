import { db } from '@sim/db'
import {
  contentUseTracking,
  document,
  documentLastUsed,
  documentReview,
  documentReviewDigest,
  knowledgeBase,
  organization,
  settings,
  workspace,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { formatDate } from '@sim/utils/formatting'
import { chunkArray } from '@sim/utils/helpers'
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  not,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { z } from 'zod'
import { getEmailSubject, renderUnusedDocumentsEmail } from '@/components/emails'
import { getActivelyBannedUserIds } from '@/lib/auth/ban'
import { isOrganizationOnEnterprisePlan } from '@/lib/billing/core/subscription'
import { resolveEffectiveRetentionHours } from '@/lib/billing/retention'
import { readContentUseTrackingStart } from '@/lib/content-use/record'
import { isBillingEnabled, isDataRetentionEnabled } from '@/lib/core/config/env-flags'
import {
  enqueueOutboxEvents,
  MAX_BULK_ENQUEUE_EVENTS,
  type OutboxEventContext,
  type OutboxHandlerRegistry,
} from '@/lib/core/outbox/service'
import { getBaseUrl } from '@/lib/core/utils/urls'
import type { DbTransaction } from '@/lib/db/types'
import { UNUSED_DOCUMENT_DIGEST_EVENT } from '@/lib/knowledge/documents/unused-review-event'
import { hasEmailService, sendEmail } from '@/lib/messaging/email/mailer'
import { wasEmailDelivered } from '@/lib/messaging/email/results'
import { type EmailPreferences, isUnsubscribedFrom } from '@/lib/messaging/email/unsubscribe'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import { getUsersWithPermissions } from '@/lib/workspaces/permissions/utils'
import { workspaceNotRetired } from '@/lib/workspaces/retirement/state'

const logger = createLogger('UnusedDocumentReview')

const DAY_MS = 24 * 60 * 60 * 1000

/** Days a document awaits a keep-or-remove answer before it is archived. */
const UNUSED_DOCUMENT_ANSWER_DAYS = 30

/** Documents one digest lists by name; the rest are on the review page it links to. */
const UNUSED_DOCUMENT_DIGEST_LIMIT = 25

/** Documents one recipient's digest reads, new candidates and awaiting ones each. */
const RECIPIENT_DOCUMENT_LIMIT = 1_000

/** Awaiting documents archived per transaction by the sweep. */
const ARCHIVE_BATCH_SIZE = 200

/** How long a digest claim is kept; only the current week's is ever read. */
const DIGEST_CLAIM_RETENTION_DAYS = 56

/** When a document asked about at `requestedAt` is archived without an answer. */
export function archiveDateFor(requestedAt: Date): Date {
  return new Date(requestedAt.getTime() + UNUSED_DOCUMENT_ANSWER_DAYS * DAY_MS)
}

/**
 * The unused document review period in hours for each workspace that has it on. A workspace
 * override wins over the organization's value, and `null` at either level turns it off. Like every
 * data-retention setting, it applies on billing-enabled deployments to Enterprise organizations,
 * and elsewhere only with data retention turned on.
 */
async function listUnusedDocumentReviewPolicies(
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
  const eligible = isBillingEnabled
    ? (
        await Promise.all(
          organizations.map(async (org) =>
            (await isOrganizationOnEnterprisePlan(org.id)) ? org : null
          )
        )
      ).filter((org) => org !== null)
    : organizations
  if (eligible.length === 0) return policies
  const settingsByOrganization = new Map(eligible.map((org) => [org.id, org.settings]))
  const workspaces = await db
    .select({ id: workspace.id, organizationId: workspace.organizationId })
    .from(workspace)
    .where(
      and(
        inArray(workspace.organizationId, [...settingsByOrganization.keys()]),
        isNull(workspace.archivedAt),
        // A retired workspace is read-only, so nobody could answer.
        isNull(workspace.retiredAt),
        workspaceId ? eq(workspace.id, workspaceId) : undefined
      )
    )
  for (const { id, organizationId } of workspaces) {
    const hours = resolveEffectiveRetentionHours({
      orgSettings: organizationId ? settingsByOrganization.get(organizationId) : null,
      workspaceId: id,
      key: 'unusedDocumentReviewHours',
    })
    if (hours !== null) policies.set(id, hours)
  }
  return policies
}

/** The document's knowledge base is not deleted, for statements that do not join it. */
export function knowledgeBaseIsLive() {
  return sql`EXISTS (SELECT 1 FROM ${knowledgeBase} WHERE ${knowledgeBase.id} = ${document.knowledgeBaseId} AND ${knowledgeBase.deletedAt} IS NULL)`
}

/** The document's workspace is not retired, read now rather than from the run's policies. */
function documentWorkspaceNotRetired() {
  return workspaceNotRetired(
    sql`(SELECT ${knowledgeBase.workspaceId} FROM ${knowledgeBase} WHERE ${knowledgeBase.id} = ${document.knowledgeBaseId})`
  )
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
 * from when use tracking began, since an older use was never recorded. The separate `uploaded_at`
 * bound is implied by the `GREATEST` one; it is there so `doc_upload_review_idx` serves the scan as
 * a range.
 */
function unusedForCondition(hours: number, trackingStartedAt: Date) {
  return and(
    sql`${document.uploadedAt} < (now() - make_interval(hours => ${hours})) AT TIME ZONE 'UTC'`,
    sql`GREATEST(
      COALESCE(${documentLastUsed.lastUsedAt}, ${sql.param(trackingStartedAt, contentUseTracking.trackingStartedAt)}),
      ${document.uploadedAt} AT TIME ZONE 'UTC',
      COALESCE(${documentReview.keptAt}, '-infinity'::timestamptz)
    ) < now() - make_interval(hours => ${hours})`
  )
}

interface ReviewDocument {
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

export const reviewDocumentColumns = {
  id: document.id,
  filename: document.filename,
  knowledgeBaseId: knowledgeBase.id,
  knowledgeBaseName: knowledgeBase.name,
  uploadedBy: document.uploadedBy,
  uploadedAt: document.uploadedAt,
  requestedAt: documentReview.requestedAt,
}

/** Uploaded documents of a workspace unused for `hours` and not yet asked about. */
function newCandidateConditions(workspaceId: string, hours: number, trackingStartedAt: Date) {
  return [
    eq(knowledgeBase.workspaceId, workspaceId),
    ...reviewableDocumentConditions(),
    inArray(document.processingStatus, ['completed', 'failed']),
    isNull(documentReview.requestedAt),
    unusedForCondition(hours, trackingStartedAt),
  ]
}

/** A workspace's documents awaiting an answer. */
export function awaitingConditions(workspaceId: string) {
  return [
    isNull(documentReview.archivedAt),
    isNotNull(documentReview.requestedAt),
    eq(knowledgeBase.workspaceId, workspaceId),
    ...reviewableDocumentConditions(),
  ]
}

/** New candidates within `scope`, oldest first. */
function listNewCandidates(
  workspaceId: string,
  hours: number,
  trackingStartedAt: Date,
  scope: SQL | undefined,
  limit: number
) {
  return db
    .select(reviewDocumentColumns)
    .from(document)
    .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
    .leftJoin(documentLastUsed, eq(documentLastUsed.documentId, document.id))
    .leftJoin(documentReview, eq(documentReview.documentId, document.id))
    .where(and(...newCandidateConditions(workspaceId, hours, trackingStartedAt), scope))
    .orderBy(asc(document.uploadedAt), asc(document.id))
    .limit(limit)
}

/** A workspace's documents awaiting an answer within `scope`, oldest request first. */
function listAwaitingDocuments(workspaceId: string, scope?: SQL) {
  return db
    .select(reviewDocumentColumns)
    .from(documentReview)
    .innerJoin(document, eq(document.id, documentReview.documentId))
    .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
    .where(and(...awaitingConditions(workspaceId), scope))
    .orderBy(asc(documentReview.requestedAt), asc(document.id))
    .limit(RECIPIENT_DOCUMENT_LIMIT)
}

interface DigestRecipient {
  userId: string
  email: string
  name: string | null
  isAdmin: boolean
}

/** A digest's recipient and what it lists. */
interface RecipientDigest {
  recipient: DigestRecipient
  documents: ReviewDocument[]
}

/** Of `userIds`, those whose permission group withholds the Knowledge Base in the workspace. */
async function knowledgeWithheldUserIds(workspaceId: string, userIds: string[]) {
  const withheld = await Promise.all(
    userIds.map((userId) => isWorkspaceCapabilityWithheld(userId, workspaceId, 'knowledge.use'))
  )
  return userIds.filter((_, index) => withheld[index])
}

/**
 * Who in the workspace can be sent a digest and act on it: members whose effective role is write
 * or admin (an inherited organization admin included), whose permission group leaves them the
 * Knowledge Base, who have an email address, are not suspended, banned, or on the access-control
 * block list, and take notification emails.
 */
async function loadReachableMembers(workspaceId: string): Promise<Map<string, DigestRecipient>> {
  const members = (await getUsersWithPermissions(workspaceId)).filter(
    (member) =>
      Boolean(member.email) &&
      (member.permissionType === 'admin' || member.permissionType === 'write')
  )
  const reachable = new Map<string, DigestRecipient>()
  if (members.length === 0) return reachable
  const memberIds = members.map((member) => member.userId)
  const [blockedIds, withheldIds, preferenceRows] = await Promise.all([
    getActivelyBannedUserIds(memberIds),
    knowledgeWithheldUserIds(workspaceId, memberIds),
    db
      .select({ userId: settings.userId, emailPreferences: settings.emailPreferences })
      .from(settings)
      .where(inArray(settings.userId, memberIds)),
  ])
  const blocked = new Set([...blockedIds, ...withheldIds])
  const preferencesById = new Map(
    preferenceRows.map((row) => [row.userId, row.emailPreferences as EmailPreferences | null])
  )
  for (const member of members) {
    if (blocked.has(member.userId)) continue
    if (isUnsubscribedFrom(preferencesById.get(member.userId), 'notifications')) continue
    reachable.set(member.userId, {
      userId: member.userId,
      email: member.email,
      name: member.name,
      isAdmin: member.permissionType === 'admin',
    })
  }
  return reachable
}

/**
 * The documents a recipient is asked about: those they uploaded and, as an admin, those no
 * reachable member uploaded. A document nobody can be reached about is in no one's scope, so it is
 * never asked about, and so never archived without notice.
 */
function recipientScope(recipient: DigestRecipient, reachable: Map<string, DigestRecipient>) {
  if (!recipient.isAdmin) return eq(document.uploadedBy, recipient.userId)
  return or(
    eq(document.uploadedBy, recipient.userId),
    isNull(document.uploadedBy),
    notInArray(document.uploadedBy, [...reachable.keys()])
  )
}

/**
 * Everyone in the workspace with documents due: each reachable uploader of a candidate or awaiting
 * document, and every reachable admin when some such document's uploader cannot be reached.
 */
async function listDueRecipients(
  workspaceId: string,
  hours: number,
  trackingStartedAt: Date
): Promise<string[]> {
  const reachable = await loadReachableMembers(workspaceId)
  if (reachable.size === 0) return []
  const [candidateUploaders, awaitingUploaders] = await Promise.all([
    db
      .selectDistinct({ uploadedBy: document.uploadedBy })
      .from(document)
      .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
      .leftJoin(documentLastUsed, eq(documentLastUsed.documentId, document.id))
      .leftJoin(documentReview, eq(documentReview.documentId, document.id))
      .where(and(...newCandidateConditions(workspaceId, hours, trackingStartedAt))),
    db
      .selectDistinct({ uploadedBy: document.uploadedBy })
      .from(documentReview)
      .innerJoin(document, eq(document.id, documentReview.documentId))
      .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
      .where(and(...awaitingConditions(workspaceId))),
  ])
  const recipients = new Set<string>()
  for (const { uploadedBy } of [...candidateUploaders, ...awaitingUploaders]) {
    if (uploadedBy && reachable.has(uploadedBy)) recipients.add(uploadedBy)
    else for (const member of reachable.values()) if (member.isAdmin) recipients.add(member.userId)
  }
  return [...recipients]
}

/** One recipient's digest: their awaiting documents first, then new candidates, each capped. */
async function planRecipientDigest(
  workspaceId: string,
  userId: string,
  hours: number,
  trackingStartedAt: Date
): Promise<RecipientDigest | null> {
  const reachable = await loadReachableMembers(workspaceId)
  const recipient = reachable.get(userId)
  if (!recipient) return null
  const scope = recipientScope(recipient, reachable)
  const awaiting = await listAwaitingDocuments(workspaceId, scope)
  /**
   * New requests only fill the room the awaiting ones leave, so a recipient is never asked about
   * more documents than one digest can list and the review page can answer before they archive.
   */
  const room = RECIPIENT_DOCUMENT_LIMIT - awaiting.length
  const candidates =
    room > 0 ? await listNewCandidates(workspaceId, hours, trackingStartedAt, scope, room) : []
  const documents = [...awaiting, ...candidates]
  return documents.length > 0 ? { recipient, documents } : null
}

/** Monday 00:00 UTC of the week `now` falls in. */
function digestWeekStart(now: Date): Date {
  const day = (now.getUTCDay() + 6) % 7
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - day))
}

/** The review's knowledge base is in one of `workspaceIds`, wherever it was when the review began. */
function reviewInWorkspaces(workspaceIds: string[]) {
  if (workspaceIds.length === 0) return sql`false`
  return sql`EXISTS (SELECT 1 FROM ${knowledgeBase} WHERE ${knowledgeBase.id} = ${documentReview.knowledgeBaseId} AND ${inArray(knowledgeBase.workspaceId, workspaceIds)})`
}

/** The database's current time, to the millisecond. */
async function readDatabaseTime(): Promise<Date> {
  const [row] = await db.execute<{ ms: string }>(
    sql`SELECT floor(extract(epoch FROM statement_timestamp()) * 1000)::text AS ms`
  )
  return new Date(Number(row?.ms))
}

/**
 * Clears the review's archive marker on documents that are no longer archived, which a restore
 * outside the review (an older release restoring their knowledge base) can leave behind. Without
 * this the document would be listed nowhere and never asked about again.
 */
async function releaseStaleArchives(): Promise<number> {
  const released = await db
    .update(documentReview)
    .set({ archivedAt: null, requestedAt: null, keptAt: sql`now()` })
    .where(
      and(
        isNotNull(documentReview.archivedAt),
        sql`EXISTS (SELECT 1 FROM ${document} WHERE ${document.id} = ${documentReview.documentId} AND ${document.archivedAt} IS NULL AND ${document.deletedAt} IS NULL)`
      )
    )
    .returning({ documentId: documentReview.documentId })
  return released.length
}

/**
 * Stops awaiting an answer for documents used since they were asked about, so a later digest
 * no longer lists them. The archive sweep would release them anyway, but only on day 30.
 */
async function releaseUsedRequests(): Promise<number> {
  const released = await db
    .update(documentReview)
    .set({ requestedAt: null })
    .where(
      and(
        isNotNull(documentReview.requestedAt),
        sql`EXISTS (SELECT 1 FROM ${documentLastUsed} WHERE ${documentLastUsed.documentId} = ${documentReview.documentId} AND ${documentLastUsed.lastUsedAt} >= ${documentReview.requestedAt})`
      )
    )
    .returning({ documentId: documentReview.documentId })
  return released.length
}

/**
 * Stops awaiting an answer for documents in workspaces where the review is now off, so turning
 * it off never archives anything.
 */
async function dropRequestsOutside(enabledWorkspaceIds: string[]): Promise<number> {
  const dropped = await db
    .update(documentReview)
    .set({ requestedAt: null })
    .where(and(isNotNull(documentReview.requestedAt), not(reviewInWorkspaces(enabledWorkspaceIds))))
    .returning({ documentId: documentReview.documentId })
  return dropped.length
}

/**
 * Archives awaiting documents in one transaction. `expired` archives only those asked about over
 * {@link UNUSED_DOCUMENT_ANSWER_DAYS} days ago and not used since; `removed` archives any awaiting
 * document. Locks the review rows before the documents, the order every review write takes, so a
 * concurrent Keep either lands first and wins or waits and finds nothing awaiting. A locked
 * document that is not archived (used since, gone, in a deleted base, or expired in a workspace
 * retired meanwhile) stops awaiting an answer.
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
        knowledgeBaseIsLive(),
        mode === 'expired' ? documentWorkspaceNotRetired() : undefined,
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
  const archivedSet = new Set(archivedIds)
  if (archivedIds.length > 0) {
    await tx
      .update(documentReview)
      .set({ archivedAt: sql`now()`, requestedAt: null })
      .where(inArray(documentReview.documentId, archivedIds))
  }
  const releasedIds = lockedIds.filter((id) => !archivedSet.has(id))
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
          reviewInWorkspaces(enabledWorkspaceIds),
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
    const recipients = await listDueRecipients(workspaceId, hours, trackingStartedAt)
    if (recipients.length === 0) continue
    claimed += await db.transaction(async (tx) => {
      const claims = await tx
        .insert(documentReviewDigest)
        .values(recipients.map((userId) => ({ workspaceId, userId, weekStart })))
        .onConflictDoNothing()
        .returning({ userId: documentReviewDigest.userId })
      for (const page of chunkArray(claims, MAX_BULK_ENQUEUE_EVENTS)) {
        await enqueueOutboxEvents<UnusedDocumentDigestPayload>(
          tx,
          UNUSED_DOCUMENT_DIGEST_EVENT,
          page.map(({ userId }) => ({ workspaceId, userId }))
        )
      }
      return claims.length
    })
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
  const dropped =
    (await dropRequestsOutside(enabledWorkspaceIds)) +
    (await releaseUsedRequests()) +
    (await releaseStaleArchives())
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
  const [policies, trackingStartedAt, [ws]] = await Promise.all([
    listUnusedDocumentReviewPolicies(workspaceId),
    readContentUseTrackingStart(),
    db.select({ name: workspace.name }).from(workspace).where(eq(workspace.id, workspaceId)),
  ])
  const hours = policies.get(workspaceId)
  if (hours === undefined || !trackingStartedAt || !ws) return
  /**
   * A review counts from the plan, so a use while the email is sent still keeps the document.
   * Read from the database clock, which use stamps and Keep are written with.
   */
  const plannedAt = await readDatabaseTime()
  const digest = await planRecipientDigest(workspaceId, userId, hours, trackingStartedAt)
  if (!digest) return

  const defaultArchiveOn = archiveDateFor(plannedAt)
  const listed = digest.documents.slice(0, UNUSED_DOCUMENT_DIGEST_LIMIT)
  const html = await renderUnusedDocumentsEmail({
    workspaceName: ws.name,
    unusedDays: Math.round(hours / 24),
    total: digest.documents.length,
    documents: listed.map((doc) => ({
      filename: doc.filename,
      knowledgeBaseName: doc.knowledgeBaseName,
      archiveOn: formatDate(doc.requestedAt ? archiveDateFor(doc.requestedAt) : defaultArchiveOn),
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
    delivered = wasEmailDelivered(result)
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

  const newDocuments = digest.documents.filter((doc) => doc.requestedAt === null)
  if (newDocuments.length === 0) return
  try {
    await db
      .insert(documentReview)
      .values(
        newDocuments.map((doc) => ({
          documentId: doc.id,
          knowledgeBaseId: doc.knowledgeBaseId,
          requestedAt: plannedAt,
        }))
      )
      .onConflictDoUpdate({
        target: documentReview.documentId,
        set: { requestedAt: plannedAt },
        // Another digest may have asked, or someone answered, since this one was planned.
        setWhere: and(
          isNull(documentReview.requestedAt),
          isNull(documentReview.archivedAt),
          or(isNull(documentReview.keptAt), lt(documentReview.keptAt, plannedAt))
        ),
      })
  } catch (error) {
    // Not retried: the email is out, and a retry would send it again. The next digest asks again.
    logger.error('Failed to open reviews after an unused document digest', {
      workspaceId,
      userId,
      error: toError(error),
    })
  }
}

const payloadSchema = z.object({
  workspaceId: z.string().min(1),
  userId: z.string().min(1),
})

export const unusedDocumentReviewOutboxHandlers = {
  [UNUSED_DOCUMENT_DIGEST_EVENT]: (rawPayload, context) =>
    sendUnusedDocumentDigest(payloadSchema.parse(rawPayload), context),
} satisfies OutboxHandlerRegistry
