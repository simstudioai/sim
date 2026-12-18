import { db } from '@sim/db'
import {
  fileSearchDispatchQueue,
  workspaceFileSearchBackfill,
  workspaceFileSearchBuild,
  workspaceFileSearchRevision,
  workspaceFiles,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import {
  getErrorMessage,
  getPostgresCancellationReason,
  getPostgresErrorCode,
} from '@sim/utils/errors'
import { truncate } from '@sim/utils/string'
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  notExists,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { isTriggerDevEnabled } from '@/lib/core/config/env-flags'
import { isInsideTriggerRun } from '@/lib/core/config/trigger-runtime'
import { runDetached } from '@/lib/core/utils/background'
import { tryAcquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbTransaction } from '@/lib/db/types'
import type { EditableFileOwner } from '@/lib/workspace-files/ownership'
import {
  FILE_SEARCH_BACKFILL_PAGE_SIZE,
  FILE_SEARCH_CLEANUP_BACKLOG_ROWS,
  FILE_SEARCH_DISPATCH_HANDOFF_MS,
  FILE_SEARCH_DISPATCH_LOCK_TIMEOUT_MS,
  FILE_SEARCH_DISPATCH_STATEMENT_TIMEOUT_MS,
  FILE_SEARCH_DISPATCH_TRANSACTION_TIMEOUT_MS,
  FILE_SEARCH_INDEX_DISPATCH_WORKSPACES,
  FILE_SEARCH_INDEX_GLOBAL_CONCURRENCY,
  FILE_SEARCH_INDEX_MAX_DURATION_SECONDS,
  FILE_SEARCH_INDEX_MAX_OUTSTANDING,
  FILE_SEARCH_INDEX_STALE_DISPATCH_MS,
  FILE_SEARCH_INDEX_STALE_REAP_LIMIT,
  FILE_SEARCH_INDEX_WORKSPACE_OUTSTANDING,
  FILE_SEARCH_RECONCILE_INTERVAL_MS,
} from '@/lib/workspace-files/search/constants'
import {
  cleanupFileSearchBuilds,
  fileSearchBuildExpired,
} from '@/lib/workspace-files/search/index-state'
import {
  indexWorkspaceFileForSearch,
  markWorkspaceFileSearchIndexFailed,
  type WorkspaceFileSearchIndexPayload,
} from '@/lib/workspace-files/search/indexing'
import { lockFileSearchOwners } from '@/lib/workspace-files/search/owner-policy'
import {
  fileSearchOwnerFields,
  fileSearchOwnerScope,
  resolveFileSearchOwner,
  staleFileSearchDependencyBuilds,
} from '@/lib/workspace-files/search/scope'
import { configureFileSearchTransaction } from '@/lib/workspace-files/search/transaction'
import type { workspaceFileSearchIndexTask } from '@/background/workspace-file-search-index'

const logger = createLogger('WorkspaceFileSearchDispatcher')
const DISPATCH_LOCK_NAME = 'workspace-file-search-dispatch'
const BACKFILL_CURSOR_ID = 'file-search-owners-v3'

async function runDispatchPhase<T>(phase: string, operation: () => Promise<T>): Promise<T> {
  const startedAt = Date.now()
  logger.info('Workspace file search dispatch phase started', { phase })
  try {
    const result = await operation()
    logger.info('Workspace file search dispatch phase completed', {
      phase,
      durationMs: Date.now() - startedAt,
    })
    return result
  } catch (error) {
    const databaseReason = getPostgresCancellationReason(error)
    logger.error('Workspace file search dispatch phase failed', {
      phase,
      durationMs: Date.now() - startedAt,
      code: getPostgresErrorCode(error),
      ...(databaseReason ? { databaseReason } : {}),
      error: truncate(getErrorMessage(error).split('\nparams: ')[0], 500),
    })
    throw error
  }
}

interface RevisionIdentity {
  fileId: string
  sourceContentUpdatedAt: Date
  dispatchToken?: string
}

interface PreparedDispatch {
  payloads: WorkspaceFileSearchIndexPayload[]
  backfilledFiles: number
  reapedClaims: number
  /** Of the reaped claims, those released because their handoff deadline passed. */
  abandonedClaims: number
  lockAcquired: boolean
}

export interface WorkspaceFileSearchDispatchResult {
  dispatchedFiles: number
  backfilledFiles: number
  reapedClaims: number
  /** Of the reaped claims, those released because their handoff deadline passed. */
  abandonedClaims: number
  lockAcquired: boolean
}

function shouldUseWorkspaceFileSearchTrigger(
  triggerDevEnabled: boolean,
  insideTriggerRun: boolean
): boolean {
  return triggerDevEnabled || insideTriggerRun
}

export function buildWorkspaceFileSearchTriggerItems(
  payloads: readonly WorkspaceFileSearchIndexPayload[],
  region: string
) {
  return payloads.map((payload) => ({
    payload,
    options: {
      idempotencyKey: `workspace-file-search-v2:${payload.fileId}:${payload.sourceContentUpdatedAt}:${payload.dispatchToken ?? 'initial'}`,
      idempotencyKeyTTL: '1h' as const,
      tags: [
        `fileOwner:${resolveFileSearchOwner(payload).entityType}:${resolveFileSearchOwner(payload).entityId}`,
        `fileId:${payload.fileId}`,
      ],
      region,
    },
  }))
}

function revisionFilter(rows: readonly RevisionIdentity[]): SQL | undefined {
  return or(
    ...rows.map((row) =>
      and(
        eq(workspaceFileSearchRevision.fileId, row.fileId),
        eq(workspaceFileSearchRevision.sourceContentUpdatedAt, row.sourceContentUpdatedAt),
        row.dispatchToken
          ? eq(workspaceFileSearchRevision.dispatchedAt, new Date(row.dispatchToken))
          : undefined
      )
    )
  )
}

function rowOwner(row: { entityType: string; entityId: string }): EditableFileOwner {
  return resolveFileSearchOwner({ owner: row })
}

function ownerKey(owner: EditableFileOwner): string {
  return JSON.stringify([owner.entityType, owner.entityId])
}

function queuedOwner(owner: EditableFileOwner): SQL {
  return sql`(${fileSearchDispatchQueue.entityType} = ${owner.entityType} AND ${fileSearchDispatchQueue.entityId} = ${owner.entityId})`
}

function queuedOwnerFilter(owners: readonly EditableFileOwner[]): SQL | undefined {
  return or(...owners.map(queuedOwner))
}

/**
 * The transaction's start time. Queue rows compare `updated_at` with `last_dispatched_at`, and
 * the `workspace_file_search_mark_pending` trigger writes `updated_at` the same way, so both sides
 * share one clock.
 */
const transactionNow = sql`now()`

/**
 * Whether an owner was woken after its last dispatch: never dispatched, or touched since. A file
 * write, a released or reaped claim, and an artifact-ready requeue advance `updated_at`; a claim
 * stamps both columns with one time, and a reconciliation wake-up enters with them equal. A write
 * whose transaction began before the claim that stamped its owner reads as earlier, so the owner
 * keeps the dispatch-age rotation instead.
 */
const wokenSinceDispatch = sql`(${fileSearchDispatchQueue.lastDispatchedAt} IS NULL OR ${fileSearchDispatchQueue.updatedAt} > ${fileSearchDispatchQueue.lastDispatchedAt})`

/**
 * Whether the queued owner already holds every claim it may have outstanding. Such an owner can
 * claim nothing this pass, so being woken must not put it ahead of owners that can: it keeps
 * rotating by dispatch age, or a busy owner written to between passes would take every turn while
 * the free global capacity goes unused.
 */
const ownerSlotsFull = sql`(SELECT count(*) FROM (
  SELECT 1 FROM workspace_file_search_revision active
  WHERE coalesce(active.entity_type, 'workspace') = ${fileSearchDispatchQueue.entityType}
    AND coalesce(active.entity_id, active.workspace_id) = ${fileSearchDispatchQueue.entityId}
    AND active.status = 'pending' AND active.dispatched_at IS NOT NULL
  LIMIT ${FILE_SEARCH_INDEX_WORKSPACE_OUTSTANDING}
) active_claims) >= ${FILE_SEARCH_INDEX_WORKSPACE_OUTSTANDING}`

/**
 * Queues owners for the claim pass. A `reconciliation` wake-up, from the backfill walk, enters as
 * if just dispatched and never touches an owner already queued, so a page of owners with nothing
 * new rotates in behind the owners woken for work.
 */
async function enqueueOwners(
  tx: DbTransaction,
  owners: readonly EditableFileOwner[],
  now: Date,
  { reconciliation = false }: { reconciliation?: boolean } = {}
): Promise<void> {
  const unique = [...new Map(owners.map((owner) => [ownerKey(owner), owner])).values()]
  if (unique.length === 0) return
  const target = [fileSearchDispatchQueue.entityType, fileSearchDispatchQueue.entityId]
  const insert = tx.insert(fileSearchDispatchQueue).values(
    unique.map((owner) => ({
      ...owner,
      enqueuedAt: now,
      updatedAt: transactionNow,
      lastDispatchedAt: reconciliation ? transactionNow : null,
    }))
  )
  await (reconciliation
    ? insert.onConflictDoNothing({ target })
    : insert.onConflictDoUpdate({
        target,
        set: {
          updatedAt: transactionNow,
          // A row this pass's backfill just queued as a reconciliation is woken as if the wake had
          // queued it first; a stamp from an earlier transaction is always older than `now()`.
          lastDispatchedAt: sql`CASE WHEN ${fileSearchDispatchQueue.lastDispatchedAt} = ${transactionNow} THEN NULL ELSE ${fileSearchDispatchQueue.lastDispatchedAt} END`,
        },
      }))
}

/**
 * Whether the backfill walk owes a page: the cursor has never completed a pass, or its last
 * complete pass is at least {@link FILE_SEARCH_RECONCILE_INTERVAL_MS} old.
 */
function isBackfillPageDue(completedAt: Date | null, now: Date): boolean {
  return !completedAt || now.getTime() - completedAt.getTime() >= FILE_SEARCH_RECONCILE_INTERVAL_MS
}

/**
 * A claim {@link reapStaleClaims} releases: its handoff deadline has passed (in PostgreSQL time), or
 * it has outlasted the stale-dispatch window. Served by `workspace_file_search_revision_active_idx`.
 */
function staleClaim(now: Date): SQL | undefined {
  return and(
    eq(workspaceFileSearchRevision.status, 'pending'),
    isNotNull(workspaceFileSearchRevision.dispatchedAt),
    or(
      lt(
        workspaceFileSearchRevision.dispatchedAt,
        new Date(now.getTime() - FILE_SEARCH_INDEX_STALE_DISPATCH_MS)
      ),
      lte(workspaceFileSearchRevision.handoffExpiresAt, sql`clock_timestamp()`)
    )
  )
}

/**
 * Seeds one page of the backfill that walks every live workspace and project file into the
 * revision table.
 *
 * Three things keep this page cheap, and losing any one reintroduces a dispatch that times out.
 *
 * `workspace_files_search_owner_cover_idx` supplies the `(owner type, owner id, id)` order under
 * this exact filter, spelled with the same owner expressions. Without it nothing does, so the page
 * sorts every remaining row instead of reading only the thousand it returns. It also holds every
 * file column the page reads, so the page is an index-only scan.
 *
 * The cursor is then compared row-wise so that order becomes a seek. The equivalent
 * `owner > :owner OR (owner = :owner AND id > :id)` spelling is not something the planner
 * can turn into an index condition; it stays a filter, so each page restarts at the low end of the
 * index and re-reads every page before it, making the walk quadratic in the file count.
 *
 * Each file's revision is then found by a join on the revision's primary key, which the page's
 * limit turns into one index probe per file returned. A correlated `EXISTS` in the select list is
 * planned against the rows the scan could return before that limit, so it hashes the whole
 * revision table on every page instead. The key is the file id, so the join never repeats a file.
 *
 * The walk itself reads without locks, because nearly every file it passes already has its
 * revision. Locking the whole page would write a row lock into every heap tuple of it each
 * pass, and so would inserting rows that only conflict: the revision's owner trigger takes
 * `FOR SHARE` on the file before the insert finds its conflict. Only the files still missing
 * a revision are locked and reread, so a content change cannot commit between the read and the
 * insert and leave a revision for content the file no longer has, and a file deleted since the
 * walk is skipped instead of failing the insert.
 */
async function seedBackfillPage(tx: DbTransaction, now: Date): Promise<number> {
  await tx
    .insert(workspaceFileSearchBackfill)
    .values({ id: BACKFILL_CURSOR_ID, updatedAt: now })
    .onConflictDoNothing()

  const [cursor] = await tx
    .select()
    .from(workspaceFileSearchBackfill)
    .where(eq(workspaceFileSearchBackfill.id, BACKFILL_CURSOR_ID))
    .for('update')
    .limit(1)
  if (!cursor || !isBackfillPageDue(cursor.completedAt, now)) return 0
  const afterEntityType = cursor.completedAt ? null : cursor.afterEntityType
  const afterEntityId = cursor.completedAt ? null : cursor.afterEntityId
  const afterFileId = cursor.completedAt ? null : cursor.afterFileId

  const owner = {
    entityType: sql<string>`CASE WHEN ${workspaceFiles.projectId} IS NOT NULL THEN 'project' ELSE 'workspace' END`,
    entityId: sql<string>`coalesce(${workspaceFiles.projectId}, ${workspaceFiles.workspaceId})`,
  }
  const liveSearchableFile = and(
    sql`((${workspaceFiles.context} = 'workspace' AND ${workspaceFiles.workspaceId} IS NOT NULL) OR (${workspaceFiles.context} = 'project' AND ${workspaceFiles.projectId} IS NOT NULL))`,
    isNull(workspaceFiles.deletedAt)
  )
  const rows = await tx
    .select({
      ...owner,
      fileId: workspaceFiles.id,
      hasRevision: sql<boolean>`${workspaceFileSearchRevision.fileId} IS NOT NULL`,
    })
    .from(workspaceFiles)
    .leftJoin(
      workspaceFileSearchRevision,
      eq(workspaceFileSearchRevision.fileId, workspaceFiles.id)
    )
    .where(
      and(
        liveSearchableFile,
        afterEntityType && afterEntityId && afterFileId
          ? sql`(CASE WHEN ${workspaceFiles.projectId} IS NOT NULL THEN 'project' ELSE 'workspace' END, coalesce(${workspaceFiles.projectId}, ${workspaceFiles.workspaceId}), ${workspaceFiles.id}) > (${afterEntityType}, ${afterEntityId}, ${afterFileId})`
          : undefined
      )
    )
    .orderBy(owner.entityType, owner.entityId, asc(workspaceFiles.id))
    .limit(FILE_SEARCH_BACKFILL_PAGE_SIZE)

  const unindexedIds = rows.filter((row) => !row.hasRevision).map((row) => row.fileId)
  const unindexed =
    unindexedIds.length === 0
      ? []
      : await tx
          .select({
            ...owner,
            fileId: workspaceFiles.id,
            sourceContentUpdatedAt: workspaceFiles.contentUpdatedAt,
          })
          .from(workspaceFiles)
          .where(and(inArray(workspaceFiles.id, unindexedIds), liveSearchableFile))
          .for('share', { of: workspaceFiles })
  if (unindexed.length > 0) {
    await tx
      .insert(workspaceFileSearchRevision)
      .values(
        unindexed.map((file) => ({
          ...fileSearchOwnerFields(rowOwner(file)),
          fileId: file.fileId,
          sourceContentUpdatedAt: file.sourceContentUpdatedAt,
          status: 'pending' as const,
          updatedAt: now,
        }))
      )
      .onConflictDoNothing()
  }
  // Every owner the page passed is queued, indexed or not, so a pass reconciles its builds.
  await enqueueOwners(tx, rows.map(rowOwner), now, { reconciliation: true })

  const last = rows.at(-1)
  await tx
    .update(workspaceFileSearchBackfill)
    .set({
      afterEntityType: last?.entityType ?? afterEntityType,
      afterEntityId: last?.entityId ?? afterEntityId,
      afterFileId: last?.fileId ?? afterFileId,
      completedAt: rows.length < FILE_SEARCH_BACKFILL_PAGE_SIZE ? now : null,
      updatedAt: now,
    })
    .where(eq(workspaceFileSearchBackfill.id, BACKFILL_CURSOR_ID))
  return rows.length
}

/**
 * Releases claims that are not expected to finish, returning their files and slots to the queue. A
 * claim whose handoff deadline has passed has no run known to exist, normally because its dispatcher
 * stopped between the claim's commit and its enqueue. A claim past the stale-dispatch window has
 * outlasted the retries its run is expected to make.
 *
 * A released claim is claimed again under a new token rather than re-sent, so recovery never has to
 * deduplicate against a run the original claim did get: that run is fenced out by the old token.
 */
async function reapStaleClaims(
  tx: DbTransaction,
  now: Date
): Promise<{ reaped: number; abandoned: number }> {
  const rows = await tx
    .select({
      entityType: sql<string>`coalesce(${workspaceFileSearchRevision.entityType}, 'workspace')`,
      entityId: sql<string>`coalesce(${workspaceFileSearchRevision.entityId}, ${workspaceFileSearchRevision.workspaceId})`,
      fileId: workspaceFileSearchRevision.fileId,
      sourceContentUpdatedAt: workspaceFileSearchRevision.sourceContentUpdatedAt,
      currentFileId: workspaceFiles.id,
      handoffExpired: sql<boolean>`coalesce(${workspaceFileSearchRevision.handoffExpiresAt} <= clock_timestamp(), false)`,
    })
    .from(workspaceFileSearchRevision)
    .leftJoin(
      workspaceFiles,
      and(
        eq(workspaceFiles.id, workspaceFileSearchRevision.fileId),
        sql`CASE WHEN ${workspaceFiles.projectId} IS NOT NULL THEN 'project' ELSE 'workspace' END = coalesce(${workspaceFileSearchRevision.entityType}, 'workspace')`,
        sql`coalesce(${workspaceFiles.projectId}, ${workspaceFiles.workspaceId}) = coalesce(${workspaceFileSearchRevision.entityId}, ${workspaceFileSearchRevision.workspaceId})`,
        sql`${workspaceFiles.context} = coalesce(${workspaceFileSearchRevision.entityType}, 'workspace')`,
        isNull(workspaceFiles.deletedAt),
        eq(workspaceFiles.contentUpdatedAt, workspaceFileSearchRevision.sourceContentUpdatedAt)
      )
    )
    .where(staleClaim(now))
    .orderBy(asc(workspaceFileSearchRevision.dispatchedAt), asc(workspaceFileSearchRevision.fileId))
    .limit(FILE_SEARCH_INDEX_STALE_REAP_LIMIT)
    .for('update', { of: workspaceFileSearchRevision, skipLocked: true })

  const current = rows.filter((row) => row.currentFileId !== null)
  const obsolete = rows.filter((row) => row.currentFileId === null)
  const currentFilter = revisionFilter(current)
  if (currentFilter) {
    await tx
      .update(workspaceFileSearchRevision)
      .set({ dispatchedAt: null, handoffExpiresAt: null, updatedAt: now })
      .where(currentFilter)
    await enqueueOwners(tx, current.map(rowOwner), now)
  }
  const obsoleteFilter = revisionFilter(obsolete)
  if (obsoleteFilter) {
    await tx.delete(workspaceFileSearchRevision).where(obsoleteFilter)
  }
  return { reaped: rows.length, abandoned: current.filter((row) => row.handoffExpired).length }
}

/**
 * A ready revision of `owner` whose build compiled an input that has since changed. Driven from the
 * owner's dependency rows, so its cost follows the owner's compiled documents rather than every
 * ready file it has: a revision whose build has no dependency rows can never be stale.
 */
function staleReadyRevision(owner: EditableFileOwner): SQL | undefined {
  return and(
    sql`coalesce(${workspaceFileSearchRevision.entityType}, 'workspace') = ${owner.entityType}`,
    sql`coalesce(${workspaceFileSearchRevision.entityId}, ${workspaceFileSearchRevision.workspaceId}) = ${owner.entityId}`,
    eq(workspaceFileSearchRevision.status, 'ready'),
    sql`${workspaceFileSearchRevision.buildId} IN (${staleFileSearchDependencyBuilds(owner)})`
  )
}

/**
 * Probe each workspace's available slots and lock candidates before the update, skipping busy rows.
 *
 * The live-file check is a correlated LATERAL with `LIMIT 1` rather than a join. `FOR UPDATE`
 * forbids parallel plans and the planner estimates the timestamp equi-join at about one row, so
 * a join becomes a hash join over every file and every pending revision of the workspace before
 * the top-N sort, which exceeds the statement timeout on a large backlog. A LATERAL with LIMIT
 * cannot be flattened into that join, so the claim stays an ordered walk of the pending index
 * that stops after the batch size.
 */
async function reconcileOwnerDependencies(
  tx: DbTransaction,
  owners: readonly EditableFileOwner[],
  now: Date
) {
  for (const owner of owners) {
    const stale = await tx
      .select({ fileId: workspaceFiles.id, buildId: workspaceFileSearchRevision.buildId })
      .from(workspaceFileSearchRevision)
      .innerJoin(workspaceFiles, eq(workspaceFiles.id, workspaceFileSearchRevision.fileId))
      .where(staleReadyRevision(owner))
      .orderBy(asc(workspaceFiles.id))
      .limit(FILE_SEARCH_BACKFILL_PAGE_SIZE)
      .for('update', { of: workspaceFiles, skipLocked: true })
    for (const row of stale) {
      if (!row.buildId) continue
      await tx
        .update(workspaceFileSearchBuild)
        .set({ expiresAt: now })
        .where(eq(workspaceFileSearchBuild.id, row.buildId))
      await tx
        .update(workspaceFileSearchRevision)
        .set({
          status: 'pending',
          buildId: null,
          dispatchedAt: null,
          handoffExpiresAt: null,
          buildStartedAt: null,
          abandonedBuilds: 0,
          failureReason: null,
          lineCount: 0,
          chunkCount: 0,
          indexedBytes: 0,
          updatedAt: now,
        })
        .where(
          and(
            eq(workspaceFileSearchRevision.fileId, row.fileId),
            eq(workspaceFileSearchRevision.buildId, row.buildId)
          )
        )
    }
  }
}

/**
 * Claims up to each owner's free slots, filling `remainingGlobalCapacity` owner by owner in the
 * order of `owners` (the pass's selection order), so a woken owner is never outbid by an older
 * backlog selected after it.
 */
async function claimQueuedOwnerJobs(
  tx: DbTransaction,
  owners: readonly EditableFileOwner[],
  remainingGlobalCapacity: number,
  now: Date
): Promise<WorkspaceFileSearchIndexPayload[]> {
  if (owners.length === 0 || remainingGlobalCapacity <= 0) return []
  const ownerValues = sql.join(
    owners.map((owner, rank) => sql`(${owner.entityType}, ${owner.entityId}, ${rank}::int)`),
    sql`, `
  )
  const rows = await tx.execute<{
    entityType: string
    entityId: string
    fileId: string
    sourceContentUpdatedAt: string
  }>(sql`
    WITH selected_owner(entity_type, entity_id, claim_rank) AS (VALUES ${ownerValues}), candidates AS MATERIALIZED (
      SELECT queued.*, selected.claim_rank FROM selected_owner selected
      CROSS JOIN LATERAL (
        SELECT count(*)::int AS active_count FROM (
          SELECT 1 FROM workspace_file_search_revision active
          WHERE coalesce(active.entity_type, 'workspace') = selected.entity_type
            AND coalesce(active.entity_id, active.workspace_id) = selected.entity_id
            AND active.status = 'pending' AND active.dispatched_at IS NOT NULL
          LIMIT ${FILE_SEARCH_INDEX_WORKSPACE_OUTSTANDING}
        ) active_claims
      ) owner_active
      CROSS JOIN LATERAL (
        SELECT search_index.file_id, search_index.source_content_updated_at, search_index.updated_at,
          coalesce(search_index.entity_type, 'workspace') entity_type, coalesce(search_index.entity_id, search_index.workspace_id) entity_id
        FROM workspace_file_search_revision search_index
        CROSS JOIN LATERAL (
          SELECT 1 FROM workspace_files file WHERE file.id = search_index.file_id
            AND file.context = selected.entity_type
            AND CASE WHEN file.project_id IS NOT NULL THEN 'project' ELSE 'workspace' END = selected.entity_type
            AND coalesce(file.project_id, file.workspace_id) = selected.entity_id
            AND file.deleted_at IS NULL AND file.content_updated_at = search_index.source_content_updated_at
          LIMIT 1
        ) live_file
        WHERE coalesce(search_index.entity_type, 'workspace') = selected.entity_type
          AND coalesce(search_index.entity_id, search_index.workspace_id) = selected.entity_id
          AND search_index.status = 'pending' AND search_index.dispatched_at IS NULL
        ORDER BY search_index.updated_at, search_index.file_id, search_index.source_content_updated_at
        LIMIT greatest(0, ${FILE_SEARCH_INDEX_WORKSPACE_OUTSTANDING} - owner_active.active_count)
        FOR UPDATE OF search_index SKIP LOCKED
      ) queued
      ORDER BY selected.claim_rank, queued.updated_at, queued.file_id, queued.source_content_updated_at
      LIMIT ${remainingGlobalCapacity}
    ) UPDATE workspace_file_search_revision search_index
      SET dispatched_at = ${now.toISOString()}::timestamp,
        handoff_expires_at = clock_timestamp() + ${FILE_SEARCH_DISPATCH_HANDOFF_MS} * interval '1 millisecond'
      FROM candidates WHERE search_index.file_id = candidates.file_id
        AND search_index.source_content_updated_at = candidates.source_content_updated_at
        AND search_index.status = 'pending' AND search_index.dispatched_at IS NULL
      RETURNING coalesce(search_index.entity_type, 'workspace') AS "entityType",
        coalesce(search_index.entity_id, search_index.workspace_id) AS "entityId",
        search_index.file_id AS "fileId", search_index.source_content_updated_at AT TIME ZONE 'UTC' AS "sourceContentUpdatedAt"
  `)
  const pendingRevision = tx
    .select({ fileId: workspaceFileSearchRevision.fileId })
    .from(workspaceFileSearchRevision)
    .where(
      and(
        sql`coalesce(${workspaceFileSearchRevision.entityType}, 'workspace') = ${fileSearchDispatchQueue.entityType}`,
        sql`coalesce(${workspaceFileSearchRevision.entityId}, ${workspaceFileSearchRevision.workspaceId}) = ${fileSearchDispatchQueue.entityId}`,
        eq(workspaceFileSearchRevision.status, 'pending'),
        isNull(workspaceFileSearchRevision.dispatchedAt)
      )
    )
  const keepsStaleRevision = owners.map(
    (owner) =>
      sql`NOT (${queuedOwner(owner)} AND ${exists(
        tx
          .select({ fileId: workspaceFileSearchRevision.fileId })
          .from(workspaceFileSearchRevision)
          .where(staleReadyRevision(owner))
      )})`
  )
  await tx
    .delete(fileSearchDispatchQueue)
    .where(and(queuedOwnerFilter(owners), notExists(pendingRevision), ...keepsStaleRevision))
  return rows.map((row) => ({
    ...fileSearchOwnerScope(rowOwner(row)),
    fileId: row.fileId,
    sourceContentUpdatedAt: new Date(row.sourceContentUpdatedAt).toISOString(),
    dispatchToken: now.toISOString(),
  }))
}

/**
 * Whether a dispatch pass at `now` has anything to do, so the per-minute cron can skip starting one
 * on an idle deployment. Mirrors each phase of {@link dispatchWorkspaceFileSearchIndexJobs} with the
 * same predicates: a backfill page is due, a build has expired for cleanup, a claim is stale for the
 * reaper, or an owner is queued for claiming. File writes, file deletes, and released claims
 * all land in one of these through the `workspace_file_search_mark_pending` trigger or the
 * dispatcher's own writes.
 */
export async function hasWorkspaceFileSearchDispatchWork(now: Date): Promise<boolean> {
  const [cursor] = await db
    .select({ completedAt: workspaceFileSearchBackfill.completedAt })
    .from(workspaceFileSearchBackfill)
    .where(eq(workspaceFileSearchBackfill.id, BACKFILL_CURSOR_ID))
    .limit(1)
  if (!cursor || isBackfillPageDue(cursor.completedAt, now)) return true

  const queuedOwner = db
    .select({ entityId: fileSearchDispatchQueue.entityId })
    .from(fileSearchDispatchQueue)
    .limit(1)
  const expiredBuild = db
    .select({ id: workspaceFileSearchBuild.id })
    .from(workspaceFileSearchBuild)
    .where(fileSearchBuildExpired)
    .limit(1)
  const staleClaimRow = db
    .select({ fileId: workspaceFileSearchRevision.fileId })
    .from(workspaceFileSearchRevision)
    .where(staleClaim(now))
    .limit(1)
  const [probe] = await db.execute<{ hasWork: boolean }>(
    sql`SELECT ${or(exists(queuedOwner), exists(expiredBuild), exists(staleClaimRow))} AS "hasWork"`
  )
  return probe?.hasWork === true
}

export async function prepareWorkspaceFileSearchDispatch(
  maxOutstanding = FILE_SEARCH_INDEX_MAX_OUTSTANDING
): Promise<PreparedDispatch> {
  return runDispatchPhase('prepare-transaction', () =>
    db.transaction(async (tx) => {
      await runDispatchPhase('configure-timeouts', () =>
        configureFileSearchTransaction(tx, {
          statementTimeout: FILE_SEARCH_DISPATCH_STATEMENT_TIMEOUT_MS,
          lockTimeout: FILE_SEARCH_DISPATCH_LOCK_TIMEOUT_MS,
          transactionTimeout: FILE_SEARCH_DISPATCH_TRANSACTION_TIMEOUT_MS,
        })
      )
      return runDispatchPhase('prepare', async () => {
        const acquired = await tryAcquireAdvisoryXactLock(
          tx,
          'workspace_file_search_dispatch',
          DISPATCH_LOCK_NAME
        )
        if (!acquired) {
          return {
            payloads: [],
            backfilledFiles: 0,
            reapedClaims: 0,
            abandonedClaims: 0,
            lockAcquired: false,
          }
        }

        const now = new Date()
        // The backfill locks files before the reap locks queue rows: a file save holds its file
        // while its trigger waits on the owner's queue row, so the other order can deadlock.
        const backfilledFiles = await runDispatchPhase('backfill', () => seedBackfillPage(tx, now))
        const { reaped: reapedClaims, abandoned: abandonedClaims } = await runDispatchPhase(
          'reap',
          () => reapStaleClaims(tx, now)
        )
        const [{ active, cleanupBacklogged }] = await tx.execute<{
          active: number
          cleanupBacklogged: boolean
        }>(sql`
          SELECT count(*)::int AS active,
            (SELECT count(*) >= ${FILE_SEARCH_CLEANUP_BACKLOG_ROWS} FROM (
              SELECT 1 FROM workspace_file_search_build build
              CROSS JOIN LATERAL (
                SELECT 1 FROM workspace_file_search_chunk chunk WHERE chunk.build_id = build.id
                LIMIT ${FILE_SEARCH_CLEANUP_BACKLOG_ROWS}
              ) retired_chunk
              WHERE build.expires_at <= now() LIMIT ${FILE_SEARCH_CLEANUP_BACKLOG_ROWS}
            ) retired) AS "cleanupBacklogged"
          FROM (
            SELECT 1 FROM workspace_file_search_revision
            WHERE status = 'pending' AND dispatched_at IS NOT NULL
            LIMIT ${FILE_SEARCH_INDEX_MAX_OUTSTANDING}
          ) AS active_claims`)
        if (cleanupBacklogged) {
          logger.info('Workspace file search dispatch paused for cleanup')
          return {
            payloads: [],
            backfilledFiles,
            reapedClaims,
            abandonedClaims,
            lockAcquired: true,
          }
        }
        const remainingGlobalCapacity = Math.max(0, maxOutstanding - Number(active))
        if (remainingGlobalCapacity === 0) {
          return {
            payloads: [],
            backfilledFiles,
            reapedClaims,
            abandonedClaims,
            lockAcquired: true,
          }
        }

        const queued = await tx
          .select({
            entityType: fileSearchDispatchQueue.entityType,
            entityId: fileSearchDispatchQueue.entityId,
          })
          .from(fileSearchDispatchQueue)
          .orderBy(
            sql`(${wokenSinceDispatch} AND NOT ${ownerSlotsFull}) DESC`,
            sql`${fileSearchDispatchQueue.lastDispatchedAt} ASC NULLS FIRST`,
            asc(fileSearchDispatchQueue.enqueuedAt),
            asc(fileSearchDispatchQueue.entityType),
            asc(fileSearchDispatchQueue.entityId)
          )
          .limit(Math.min(FILE_SEARCH_INDEX_DISPATCH_WORKSPACES, remainingGlobalCapacity))
          .for('update', { skipLocked: true })
        const candidates = queued.map(rowOwner)
        if (candidates.length > 0) {
          // Rotate busy owners too; otherwise a full locked page starves every later owner.
          await tx
            .update(fileSearchDispatchQueue)
            .set({ lastDispatchedAt: transactionNow, updatedAt: transactionNow })
            .where(queuedOwnerFilter(candidates))
        }
        const locked = new Set(
          (await lockFileSearchOwners(tx, candidates, { skipBusy: true })).map(ownerKey)
        )
        // Locking sorts owners by key; claims keep the selection order.
        const owners = candidates.filter((owner) => locked.has(ownerKey(owner)))
        await reconcileOwnerDependencies(tx, owners, now)
        const payloads = await runDispatchPhase('claim', () =>
          claimQueuedOwnerJobs(tx, owners, remainingGlobalCapacity, now)
        )
        return { payloads, backfilledFiles, reapedClaims, abandonedClaims, lockAcquired: true }
      })
    })
  )
}

function dispatchedRevisions(payloads: readonly WorkspaceFileSearchIndexPayload[]) {
  return payloads.map((payload) => ({
    owner: resolveFileSearchOwner(payload),
    fileId: payload.fileId,
    sourceContentUpdatedAt: new Date(payload.sourceContentUpdatedAt),
    dispatchToken: payload.dispatchToken,
  }))
}

async function releaseDispatchClaims(payloads: readonly WorkspaceFileSearchIndexPayload[]) {
  if (payloads.length === 0) return
  const rows = dispatchedRevisions(payloads)
  await runDispatchPhase('release-claims', () =>
    db.transaction(async (tx) => {
      const filter = revisionFilter(rows)
      if (filter) {
        await tx
          .update(workspaceFileSearchRevision)
          .set({ dispatchedAt: null, handoffExpiresAt: null, updatedAt: new Date() })
          .where(and(filter, eq(workspaceFileSearchRevision.status, 'pending')))
      }
      await enqueueOwners(
        tx,
        rows.map((row) => row.owner),
        new Date()
      )
    })
  )
}

/**
 * Records that each claim now has a run, so a later dispatch leaves it to that run. The token in the
 * filter keeps a late write from completing a claim that was released and claimed again.
 *
 * A row another transaction holds is skipped, not waited on: its run is beginning the build, which
 * completes the handoff itself, or a file change or a release is replacing the claim. Waiting would
 * keep the rows already written locked against runs beginning on them, and would deadlock with a
 * bulk file change that reaches the same rows in another order.
 */
async function completeDispatchHandoff(payloads: readonly WorkspaceFileSearchIndexPayload[]) {
  const filter = revisionFilter(dispatchedRevisions(payloads))
  if (!filter) return
  await db.transaction(async (tx) => {
    await configureFileSearchTransaction(tx, {
      statementTimeout: FILE_SEARCH_DISPATCH_STATEMENT_TIMEOUT_MS,
      lockTimeout: FILE_SEARCH_DISPATCH_LOCK_TIMEOUT_MS,
      transactionTimeout: FILE_SEARCH_DISPATCH_TRANSACTION_TIMEOUT_MS,
    })
    const unclaimedByRun = tx
      .select({ fileId: workspaceFileSearchRevision.fileId })
      .from(workspaceFileSearchRevision)
      .where(
        and(
          filter,
          eq(workspaceFileSearchRevision.status, 'pending'),
          isNotNull(workspaceFileSearchRevision.handoffExpiresAt)
        )
      )
      .for('update', { skipLocked: true })
    await tx
      .update(workspaceFileSearchRevision)
      .set({ handoffExpiresAt: null })
      .where(inArray(workspaceFileSearchRevision.fileId, unclaimedByRun))
  })
}

async function dispatchPreparedJobs(
  payloads: readonly WorkspaceFileSearchIndexPayload[]
): Promise<number> {
  if (payloads.length === 0) return 0
  if (!shouldUseWorkspaceFileSearchTrigger(isTriggerDevEnabled, isInsideTriggerRun())) {
    runDetached('workspace-file-search-index', async () => {
      for (const payload of payloads) {
        try {
          await indexWorkspaceFileForSearch(
            payload,
            AbortSignal.timeout(FILE_SEARCH_INDEX_MAX_DURATION_SECONDS * 1000)
          )
        } catch {
          await markWorkspaceFileSearchIndexFailed(payload)
        }
      }
    })
    return payloads.length
  }

  const [{ tasks }, { resolveTriggerRegion }] = await Promise.all([
    import('@trigger.dev/sdk'),
    import('@/lib/core/async-jobs/region'),
  ])
  const region = await resolveTriggerRegion()
  const result = await tasks.batchTrigger<typeof workspaceFileSearchIndexTask>(
    'workspace-file-search-index',
    buildWorkspaceFileSearchTriggerItems(payloads, region)
  )
  logger.info('Dispatched workspace file search indexing batch', {
    batchId: result.batchId,
    files: payloads.length,
  })
  return payloads.length
}

export async function dispatchWorkspaceFileSearchIndexJobs(): Promise<WorkspaceFileSearchDispatchResult> {
  await cleanupFileSearchBuilds().catch((error: unknown) => {
    logger.warn('Workspace file search cleanup deferred', { code: getPostgresErrorCode(error) })
  })
  const prepared = await prepareWorkspaceFileSearchDispatch(
    shouldUseWorkspaceFileSearchTrigger(isTriggerDevEnabled, isInsideTriggerRun())
      ? FILE_SEARCH_INDEX_MAX_OUTSTANDING
      : FILE_SEARCH_INDEX_GLOBAL_CONCURRENCY
  )
  if (prepared.abandonedClaims > 0) {
    logger.warn('Released workspace file search claims with no run known to exist', {
      claims: prepared.abandonedClaims,
    })
  }
  if (!prepared.lockAcquired || prepared.payloads.length === 0) {
    return {
      dispatchedFiles: 0,
      backfilledFiles: prepared.backfilledFiles,
      reapedClaims: prepared.reapedClaims,
      abandonedClaims: prepared.abandonedClaims,
      lockAcquired: prepared.lockAcquired,
    }
  }
  let dispatchedFiles: number
  try {
    dispatchedFiles = await runDispatchPhase('enqueue', () =>
      dispatchPreparedJobs(prepared.payloads)
    )
  } catch (error) {
    logger.error('Failed to dispatch workspace file search indexing batch', {
      files: prepared.payloads.length,
      error: truncate(getErrorMessage(error).split('\nparams: ')[0], 500),
    })
    try {
      await releaseDispatchClaims(prepared.payloads)
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        'File search enqueue and claim release failed',
        {
          cause: error,
        }
      )
    }
    throw error
  }
  /**
   * The runs exist whether or not this write lands, so its failure is only logged. A claim whose run
   * has not begun by the deadline is then released, and its token fences out the run it already has.
   */
  await runDispatchPhase('handoff', () => completeDispatchHandoff(prepared.payloads)).catch(
    () => undefined
  )
  return {
    dispatchedFiles,
    backfilledFiles: prepared.backfilledFiles,
    reapedClaims: prepared.reapedClaims,
    abandonedClaims: prepared.abandonedClaims,
    lockAcquired: prepared.lockAcquired,
  }
}
