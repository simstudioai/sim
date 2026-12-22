import { db } from '@sim/db'
import { document, knowledgeConnector } from '@sim/db/schema'
import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, type SQL, sql } from 'drizzle-orm'
import type { BillingAttributionSnapshot } from '@/lib/billing/core/attribution'
import type { DbOrTx } from '@/lib/db/types'
import {
  type ConnectorAccessMode,
  effectiveConnectorSyncIntervalMinutes,
} from '@/lib/knowledge/connectors/access-modes'
import {
  createGoogleCompanyScheduler,
  GOOGLE_COMPANY_PERMISSION_REFRESH_MS,
  isGoogleCompanySource,
} from '@/lib/knowledge/connectors/google-company-scheduler'
import {
  type ImageAdmissionState,
  imageExtractionPolicyFor,
} from '@/lib/knowledge/connectors/image-admission'
import {
  beginListingCheckpoint,
  type ListingCheckpoint,
  readListingCheckpoint,
  runResumableListing,
} from '@/lib/knowledge/connectors/listing-checkpoint'
import {
  commitConnectorPartitionWork,
  connectorPartitionWorkStore,
} from '@/lib/knowledge/connectors/partition-store'
import {
  type ReconciliationMatches,
  type ReconciliationWalk,
  tallyReconciliationWindows,
  visitReconciliationMatches,
} from '@/lib/knowledge/connectors/reconciliation-window'
import { SIM_SEARCH_SYNC_INTERVAL_MINUTES } from '@/lib/knowledge/connectors/search-sync-interval'
import {
  IMAGES_DEFERRED_NOTICE,
  SOURCE_CONTENT_ERROR,
  SOURCE_PERMISSION_ERROR,
} from '@/lib/knowledge/connectors/sync-limits'
import {
  assertSyncLeaseHeldInTx,
  type LeaseTransaction,
  leaseTransaction,
  type SyncRunLease,
} from '@/lib/knowledge/connectors/sync-lock'
import {
  type KnowledgeBaseOwner,
  persistSourceDocumentFailures,
  revokeDocumentAcls,
} from '@/lib/knowledge/connectors/sync-persistence'
import {
  buildReconciliationHoldNotice,
  classifyListing,
  classifySuspectListing,
  createSyncRunState,
  type DocOpHydration,
  evaluateListingSafety,
  loadPageCorpus,
  loadPreviousListingObservation,
  processDocOps,
  resolvePreviousOwnedCount,
  resolveReconciliationDeleteCap,
  staleSeen,
  storedHashIsCurrent,
} from '@/lib/knowledge/connectors/sync-primitives'
import { hasVisibleUserDocuments } from '@/lib/knowledge/connectors/user-document-visibility'
import { SEMANTIC_IMAGE_MIME_TYPES } from '@/lib/knowledge/documents/image-extraction-policy'
import { hardDeleteDocuments } from '@/lib/knowledge/documents/service'
import { googleCompanyUserContextSchema } from '@/connectors/google-workspace/company-work'
import type { ConnectorConfig, ExternalDocument, SyncResult } from '@/connectors/types'

interface ContentPassInput {
  connectorId: string
  connector: {
    knowledgeBaseId: string
    connectorType: string
    listingCheckpoint?: unknown
    lastSyncDocCount?: number | null
    syncIntervalMinutes?: number
    imageRemovalPending?: boolean
  }
  connectorConfig: ConnectorConfig
  sourceConfig: Record<string, unknown>
  syncContext: Record<string, unknown>
  kbOwner: KnowledgeBaseOwner
  billingAttribution: BillingAttributionSnapshot
  result: SyncResult
  lease: SyncRunLease
  leaseKind: 'content' | 'member'
  runId: string
  fingerprint: string
  documentAccess: ConnectorAccessMode
  getAccessToken: (pageNum: number) => Promise<string>
  hydration: DocOpHydration
  lastSyncAt?: Date
  forceRehydrate: boolean
  fullSync?: boolean
  deadlineAt: number
  onPage?: (
    documents: ExternalDocument[],
    generationStartedAt: Date
  ) => Promise<{ permissionsIncomplete: boolean } | undefined>
}

/** The image fields of a listing checkpoint that a page persists alongside its seen stamps. */
function imageCountOf(state: ImageAdmissionState): ImageAdmissionState {
  return {
    imageExtractionsAdmitted: state.imageExtractionsAdmitted,
    imagesDeferred: state.imagesDeferred,
  }
}

/** One durable content cycle shared by content-owned and member-visibility connectors. */
export async function runConnectorContentPass(input: ContentPassInput) {
  const { matchContentHash } = input.connectorConfig
  /** The lease is proved last, so no write waits on document rows while holding the connector row. */
  const withLease: LeaseTransaction = (fn) =>
    db.transaction(async (tx) => {
      const written = await fn(tx)
      await assertSyncLeaseHeldInTx(tx, input.connectorId, input.lease)
      return written
    })
  /** ACL revocations fire the projection fan-out, so each of their pages is also bounded. */
  const withAclPage = leaseTransaction(input.connectorId, input.lease)
  const readGenerationStartedAt = async (tx: DbOrTx): Promise<Date> => {
    const [clock] = await tx.execute<{ startedAt: string }>(
      sql`SELECT statement_timestamp()::text AS "startedAt"`
    )
    const startedAt = new Date(clock?.startedAt ?? '')
    if (!Number.isFinite(startedAt.getTime()))
      throw new Error('Could not read the sync database clock')
    return startedAt
  }
  let checkpoint = readListingCheckpoint(input.connector.listingCheckpoint, input.fingerprint)
  /** A Full resync must revisit documents before an ordinary listing's saved cursor. */
  if (
    !checkpoint ||
    (input.forceRehydrate && !checkpoint.forceRehydrate) ||
    (input.fullSync && !checkpoint.fullSync)
  ) {
    checkpoint = await withLease(async (tx) => {
      const next = beginListingCheckpoint({
        fingerprint: input.fingerprint,
        generationId: input.runId,
        startedAt: await readGenerationStartedAt(tx),
        incrementalSince: input.lastSyncAt,
        forceRehydrate: input.forceRehydrate,
        fullSync: input.fullSync,
      })
      await tx
        .update(knowledgeConnector)
        .set({ listingCheckpoint: next })
        .where(input.lease.stillHeld())
      return next
    })
  }
  let hydratedCount = 0
  let storedImageCount = imageCountOf(checkpoint)
  const syncIntervalMinutes = effectiveConnectorSyncIntervalMinutes(
    input.documentAccess,
    input.connector.syncIntervalMinutes ?? SIM_SEARCH_SYNC_INTERVAL_MINUTES
  )
  const companyStore = () =>
    connectorPartitionWorkStore(
      input.connectorId,
      String(input.syncContext.syncRunId),
      googleCompanyUserContextSchema.parse,
      syncIntervalMinutes > 0
    )
  const company = isGoogleCompanySource(input.connector.connectorType, input.syncContext)
    ? createGoogleCompanyScheduler({
        provider: input.connector.connectorType,
        listDocuments: input.connectorConfig.listDocuments,
        isListingCursorInvalidError: input.connectorConfig.isListingCursorInvalidError,
        hasVisibleDocuments: (user) => hasVisibleUserDocuments(input.connectorId, user.email),
        syncIntervalMinutes,
        store: {
          get: (...args) => companyStore().get(...args),
          next: (...args) => companyStore().next(...args),
          remaining: () => companyStore().remaining(),
        },
      })
    : undefined
  checkpoint = await runResumableListing({
    connectorConfig: company
      ? { ...input.connectorConfig, listDocuments: company.listDocuments }
      : input.connectorConfig,
    sourceConfig: input.sourceConfig,
    syncContext: input.syncContext,
    checkpoint,
    deadlineAt: input.deadlineAt,
    beforePage: input.lease.beatIfDue,
    getGenerationStartedAt: () => withLease(readGenerationStartedAt),
    getAccessToken: input.getAccessToken,
    processPage: async (documents, cycle, page) => {
      const corpus = await loadPageCorpus(
        input.connectorId,
        documents.map((item) => item.externalId)
      )
      if (page.permissionsOnly)
        documents = documents.filter((item) => corpus.priorByExternalId.has(item.externalId))
      const externalIds = documents.map((item) => item.externalId)
      if (page.permissionsOnly) {
        const changed = documents.filter((item) => {
          const prior = corpus.priorByExternalId.get(item.externalId)
          return (
            prior &&
            (!storedHashIsCurrent(prior.contentHash, item.contentHash, matchContentHash) ||
              prior.storageKey === null)
          )
        })
        /** Revoke grants without matching stored content, retaining the content crawl's observation for EOF reconciliation. */
        if (changed.length)
          await revokeDocumentAcls(
            withAclPage,
            changed.map((item) => item.externalId),
            (batch) =>
              and(
                eq(document.connectorId, input.connectorId),
                inArray(document.externalId, batch),
                isNull(document.archivedAt)
              ),
            { beforePage: input.lease.beatIfDue }
          )
      }
      const state = createSyncRunState(input.result)
      const startedAt = new Date(cycle.startedAt)
      const remaining = documents.filter((item) => {
        const prior = corpus.priorByExternalId.get(item.externalId)
        if (page.permissionsOnly)
          return !storedHashIsCurrent(prior?.contentHash, item.contentHash, matchContentHash)
        if (
          !prior?.sourceSeenAt ||
          prior.sourceSeenAt < startedAt ||
          (company &&
            prior.contentHash !== null &&
            !storedHashIsCurrent(prior.contentHash, item.contentHash, matchContentHash))
        )
          return true
        /** A crash after persisting a failed batch must not erase its failure evidence. */
        if (prior.contentHash === null && !corpus.excludedExternalIds.has(item.externalId)) {
          cycle.contentFailures = true
        }
        return false
      })
      const persistAttempted = async (attempted: ExternalDocument[]) => {
        if (attempted.length === 0) return
        if (attempted.some((item) => state.failedExternalIds.has(item.externalId))) {
          await persistSourceDocumentFailures({
            knowledgeBaseId: input.connector.knowledgeBaseId,
            connectorId: input.connectorId,
            connectorType: input.connector.connectorType,
            documents: attempted,
            failedExternalIds: state.failedExternalIds,
            sourceFailures: state.sourceFailures,
            priorByExternalId: corpus.priorByExternalId,
            sourceConfig: input.sourceConfig,
            access: input.documentAccess,
            lease: input.lease,
          })
          cycle.contentFailures = true
        }
        if (page.permissionsOnly) return
        const attemptedIds = attempted.map((item) => item.externalId)
        await withLease(async (tx) => {
          for (let offset = 0; offset < attemptedIds.length; offset += 500) {
            await tx
              .update(document)
              .set({ sourceSeenAt: startedAt })
              .where(
                and(
                  eq(document.connectorId, input.connectorId),
                  inArray(document.externalId, attemptedIds.slice(offset, offset + 500)),
                  isNull(document.archivedAt),
                  staleSeen(startedAt)
                )
              )
          }
          const imageCount = imageCountOf(cycle)
          if (
            imageCount.imageExtractionsAdmitted !== storedImageCount.imageExtractionsAdmitted ||
            imageCount.imagesDeferred !== storedImageCount.imagesDeferred
          ) {
            /**
             * Merged into the stored checkpoint with the batch's seen stamps, so a restart in the
             * middle of this page still counts the images it already read.
             */
            await tx
              .update(knowledgeConnector)
              .set({
                listingCheckpoint: sql`${knowledgeConnector.listingCheckpoint} || ${JSON.stringify(imageCount)}::jsonb`,
              })
              .where(input.lease.stillHeld())
            storedImageCount = imageCount
          }
        })
      }
      const pendingOps = classifyListing({
        externalDocs: remaining,
        corpus,
        forceRehydrate: !page.permissionsOnly && cycle.forceRehydrate,
        state,
        matchContentHash,
        imagePolicy: imageExtractionPolicyFor(input.connector.connectorType),
      })
      const pendingIds = new Set(pendingOps.map((op) => op.extDoc.externalId))
      await persistAttempted(remaining.filter((item) => !pendingIds.has(item.externalId)))
      const finished = await processDocOps({
        ...input,
        corpus,
        state,
        pendingOps,
        forceRehydrate: !page.permissionsOnly && cycle.forceRehydrate,
        matchContentHash,
        imageAdmission: cycle,
        onBatchComplete: async (attempted, heldBackExisting) => {
          hydratedCount += attempted.filter((item) => item.contentDeferred).length
          await persistAttempted([...attempted, ...heldBackExisting])
        },
      })
      if (!finished) return false
      const permissionCorpus = page.permissionsOnly
        ? await loadPageCorpus(input.connectorId, externalIds)
        : undefined
      const verifiedDocuments = documents.filter((item) => {
        if (!permissionCorpus) return true
        if (state.failedExternalIds.has(item.externalId)) return false
        const stored = permissionCorpus.priorByExternalId.get(item.externalId)
        return Boolean(
          stored &&
          storedHashIsCurrent(stored.contentHash, item.contentHash, matchContentHash) &&
          stored.storageKey !== null
        )
      })
      const pageOutcome = await input.onPage?.(
        verifiedDocuments,
        page.permissionsOnly ? (company?.permissionStartedAt() ?? startedAt) : startedAt
      )
      if (pageOutcome?.permissionsIncomplete) cycle.permissionFailures = true
      if (page.permissionsOnly) return
      await withLease(async (tx) => {
        const verified = externalIds.filter((id) => !state.failedExternalIds.has(id))
        for (let offset = 0; offset < verified.length; offset += 500) {
          await tx
            .update(document)
            .set({ deletedAt: null })
            .where(
              and(
                eq(document.connectorId, input.connectorId),
                inArray(document.externalId, verified.slice(offset, offset + 500)),
                isNotNull(document.deletedAt),
                isNotNull(document.contentHash),
                isNull(document.archivedAt)
              )
            )
        }
      })
    },
    saveCheckpoint: async (next) => {
      await withLease(async (tx) => {
        const changes = company?.changesFor(next.cursor)
        if (changes)
          await commitConnectorPartitionWork(
            tx,
            input.connectorId,
            next.generationId,
            changes,
            new Date(new Date(next.startedAt).getTime() + GOOGLE_COMPANY_PERMISSION_REFRESH_MS)
          )
        await tx
          .update(knowledgeConnector)
          .set({ listingCheckpoint: next })
          .where(input.lease.stillHeld())
      })
      company?.didCommit(next.cursor)
    },
  })
  const imagesRemoved = await removeDisabledImages(input)
  /** Images the removal has not reached yet are unlisted, so reconciling now would count them as absent. */
  const reconciliation =
    checkpoint.complete && imagesRemoved
      ? await reconcileCompletedListing(input, checkpoint, withLease, withAclPage)
      : { finished: false, notice: null }
  /** Unverified permissions, an incomplete listing and unrefreshed content are independent holds; an admin needs each, one per line. */
  const holdNotice =
    [
      checkpoint.permissionFailures ? SOURCE_PERMISSION_ERROR : null,
      reconciliation.notice,
      checkpoint.contentFailures ? SOURCE_CONTENT_ERROR : null,
      checkpoint.imagesDeferred ? IMAGES_DEFERRED_NOTICE : null,
    ]
      .filter(Boolean)
      .join('\n') || null
  return {
    checkpoint,
    complete: checkpoint.complete && reconciliation.finished && imagesRemoved,
    holdNotice,
    hydratedCount,
  }
}

/**
 * Removes the indexed vision images a settings change queued for removal
 * (`imageRemovalPending`), then clears the flag. Turning images off is a setting
 * change, not a source deletion, so it skips the soft-delete and the
 * mass-deletion hold that guard a listing which suddenly lost documents;
 * switching back reads the images again.
 */
export async function removeDisabledImages(
  input: Pick<
    ContentPassInput,
    'connectorId' | 'connector' | 'lease' | 'leaseKind' | 'runId' | 'deadlineAt' | 'result'
  >
): Promise<boolean> {
  if (!input.connector.imageRemovalPending) return true
  /** Walks by id through `doc_connector_reconciliation_v2_idx`, so each page resumes where the last ended. */
  let afterId: string | undefined
  while (true) {
    if (Date.now() >= input.deadlineAt) return false
    await input.lease.beatIfDue()
    const rows = await db
      .select({ id: document.id })
      .from(document)
      .where(
        and(
          eq(document.connectorId, input.connectorId),
          inArray(document.mimeType, [...SEMANTIC_IMAGE_MIME_TYPES]),
          eq(document.userExcluded, false),
          isNull(document.archivedAt),
          afterId ? gt(document.id, afterId) : undefined
        )
      )
      .orderBy(document.id)
      .limit(25)
    if (rows.length === 0) break
    afterId = rows.at(-1)?.id
    const removed = await hardDeleteDocuments(
      rows.map((row) => row.id),
      input.runId,
      input.connectorId,
      input.connector.knowledgeBaseId,
      {
        connectorId: input.connectorId,
        knowledgeBaseId: input.connector.knowledgeBaseId,
        syncLockToken: input.runId,
        lease: input.leaseKind,
      }
    )
    input.result.docsDeleted += removed
  }
  await db
    .update(knowledgeConnector)
    .set({ imageRemovalPending: false })
    .where(input.lease.stillHeld())
  return true
}

/** Reconciles absence only after EOF, with bounded queries and the existing deletion guards. */
async function reconcileCompletedListing(
  input: ContentPassInput,
  checkpoint: ListingCheckpoint,
  withLease: LeaseTransaction,
  withAclPage: LeaseTransaction
): Promise<{ finished: boolean; notice: string | null }> {
  if (checkpoint.unsafe || (checkpoint.listingFailures?.count ?? 0) > 0)
    return {
      finished: true,
      notice:
        'Source listing is incomplete; unlisted documents were kept. Check the configured source scope.',
    }
  if (checkpoint.incrementalSince) return { finished: true, notice: null }
  const startedAt = new Date(checkpoint.startedAt)
  const owned = and(
    eq(document.connectorId, input.connectorId),
    eq(document.userExcluded, false),
    isNull(document.archivedAt)
  )
  const absent = and(owned, staleSeen(startedAt))
  const aclAbsent = and(absent, sql`cardinality(${document.acl}) > 0`)
  const soft = and(absent, isNull(document.deletedAt))
  const hard = checkpoint.fullSync ? absent : and(absent, lt(document.deletedAt, startedAt))
  /**
   * Reads by id through `doc_connector_reconciliation_v2_idx`, filtering absence per row, so no
   * read depends on `source_seen_at` order and the listing's seen stamps stay HOT. One tally
   * counts every decision's inputs and keeps the rows each removal may act on, paged like a walk
   * because one statement over a large connector outlasts its timeout.
   */
  const tally = await tallyReconciliationWindows({
    connectorId: input.connectorId,
    conditions: [
      { where: gte(document.sourceSeenAt, startedAt), retain: false },
      { where: aclAbsent, retain: input.documentAccess === 'admin' },
      { where: soft, retain: !checkpoint.fullSync },
      { where: hard, retain: true },
    ].map(({ where, retain }) => ({ where: where ?? sql`true`, retain })),
    deadlineAt: input.deadlineAt,
    beforePage: input.lease.beatIfDue,
  })
  if (!tally.finished) return { finished: false, notice: null }
  const ownedCount = tally.owned
  const [listed, aclMatches, softMatches, hardMatches] = tally.matching
  const listedCount = listed.count
  const aclCount = aclMatches.count
  const softCount = softMatches.count
  const hardCount = hardMatches.count
  const visit = (
    condition: SQL | undefined,
    matches: ReconciliationMatches,
    pageSize: number,
    onPage: ReconciliationWalk['onPage']
  ) =>
    visitReconciliationMatches({
      connectorId: input.connectorId,
      condition: condition ?? sql`true`,
      matches,
      pageSize,
      deadlineAt: input.deadlineAt,
      beforePage: input.lease.beatIfDue,
      onPage,
    })
  let notice: string | null = null
  let allowDeletion = true
  if (classifySuspectListing(listedCount, ownedCount)) {
    const previous = await loadPreviousListingObservation(
      input.connectorId,
      input.runId,
      resolvePreviousOwnedCount(input.connector.lastSyncDocCount, ownedCount)
    )
    allowDeletion = !evaluateListingSafety(listedCount, ownedCount, previous, checkpoint.fullSync)
      .blocked
  }
  const cap = resolveReconciliationDeleteCap(ownedCount)
  const softHeld = !checkpoint.fullSync && softCount > cap
  const hardHeld = !checkpoint.fullSync && hardCount > cap
  if (softHeld || hardHeld)
    notice = buildReconciliationHoldNotice(
      (softHeld ? softCount : 0) + (hardHeld ? hardCount : 0),
      cap,
      ownedCount,
      softHeld,
      hardHeld
    )
  if (input.documentAccess === 'admin' && aclCount > 0) {
    const finished = await visit(aclAbsent, aclMatches, 500, async (rows) => {
      await revokeDocumentAcls(
        withAclPage,
        rows.map((row) => row.id),
        (batch) => and(absent, inArray(document.id, batch)),
        { beforePage: input.lease.beatIfDue }
      )
    })
    if (!finished) return { finished: false, notice }
  }
  if (!allowDeletion) return { finished: true, notice }
  if (!checkpoint.fullSync && !softHeld && softCount > 0) {
    const finished = await visit(soft, softMatches, 500, async (rows) => {
      const removed = await withLease((tx) =>
        tx
          .update(document)
          .set({ deletedAt: new Date() })
          .where(
            and(
              soft,
              inArray(
                document.id,
                rows.map((row) => row.id)
              )
            )
          )
          .returning({ id: document.id })
      )
      input.result.docsDeleted += removed.length
    })
    if (!finished) return { finished: false, notice }
  }
  if (!hardHeld && hardCount > 0) {
    const finished = await visit(hard, hardMatches, 25, async (rows) => {
      /** Report newly removed documents once; purging existing tombstones is storage cleanup. */
      for (const tombstoned of [false, true]) {
        const ids = rows.filter((row) => row.tombstoned === tombstoned).map((row) => row.id)
        if (ids.length === 0) continue
        const removed = await hardDeleteDocuments(
          ids,
          input.runId,
          input.connectorId,
          input.connector.knowledgeBaseId,
          {
            connectorId: input.connectorId,
            knowledgeBaseId: input.connector.knowledgeBaseId,
            syncLockToken: input.runId,
            lease: input.leaseKind,
          }
        )
        if (!tombstoned) input.result.docsDeleted += removed
      }
    })
    if (!finished) return { finished: false, notice }
  }
  return { finished: true, notice }
}
