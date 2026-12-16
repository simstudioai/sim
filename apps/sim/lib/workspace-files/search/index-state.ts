import { db } from '@sim/db'
import {
  fileSearchDependency,
  workspaceFileSearchBuild,
  workspaceFileSearchChunk,
  workspaceFileSearchRevision,
  workspaceFiles,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import {
  FILE_SEARCH_BUILD_ABANDONED_REASON,
  FILE_SEARCH_BUILD_LEASE_MS,
  FILE_SEARCH_CHUNK_BYTES,
  FILE_SEARCH_CLEANUP_BATCH_BUILDS,
  FILE_SEARCH_CLEANUP_BATCH_ROWS,
  FILE_SEARCH_CLEANUP_BUDGET_MS,
  FILE_SEARCH_CLEANUP_MAX_BATCHES,
  FILE_SEARCH_CLEANUP_MIN_BATCH_MS,
  FILE_SEARCH_INDEX_MAX_ABANDONED_BUILDS,
  FILE_SEARCH_INDEX_TRANSACTION_LIMITS,
  FILE_SEARCH_MAX_DEPENDENCIES,
} from '@/lib/workspace-files/search/constants'
import { exceedsFileSearchBatchBudget } from '@/lib/workspace-files/search/index-batches'
import { estimateTrigramKeys, type FileSearchChunk } from '@/lib/workspace-files/search/index-plan'
import { lockFileSearchOwners } from '@/lib/workspace-files/search/owner-policy'
import {
  type FileSearchOwnerScope,
  fileSearchInputCondition,
  fileSearchOwnerCondition,
  fileSearchOwnerFields,
  resolveFileSearchOwner,
  searchableFileCondition,
} from '@/lib/workspace-files/search/scope'
import type { FileSearchDependencyIdentity } from '@/lib/workspace-files/search/source'
import { configureFileSearchTransaction } from '@/lib/workspace-files/search/transaction'

export type FileSearchRevision = FileSearchOwnerScope & {
  fileId: string
  sourceContentUpdatedAt: Date
}

export type FileSearchBuild = FileSearchRevision & { id: string }

const logger = createLogger('WorkspaceFileSearchIndexState')

function revisionFilter(revision: FileSearchRevision) {
  return and(
    eq(workspaceFileSearchRevision.fileId, revision.fileId),
    fileSearchOwnerCondition(workspaceFileSearchRevision, resolveFileSearchOwner(revision)),
    eq(workspaceFileSearchRevision.sourceContentUpdatedAt, revision.sourceContentUpdatedAt)
  )
}

/**
 * Locks owner authority before sorted file rows; callers then lock build and revision rows.
 * Every dependency must retain its owner, key and content revision. Returns false for missing,
 * deleted or changed inputs so a stale build cannot publish; malformed manifests throw.
 */
export async function lockFileSearchInputs(
  tx: DbTransaction,
  revision: FileSearchRevision,
  dependencies: readonly FileSearchDependencyIdentity[] = [],
  sourceKey?: string
): Promise<boolean> {
  const owner = resolveFileSearchOwner(revision)
  if (
    dependencies.length > FILE_SEARCH_MAX_DEPENDENCIES ||
    new Set(dependencies.map((entry) => entry.fileId)).size !== dependencies.length
  )
    throw new Error('Invalid file search dependency manifest')
  await lockFileSearchOwners(tx, [owner])
  const files = await tx
    .select({
      id: workspaceFiles.id,
      key: workspaceFiles.key,
      deletedAt: workspaceFiles.deletedAt,
      context: workspaceFiles.context,
      contentUpdatedAt: workspaceFiles.contentUpdatedAt,
    })
    .from(workspaceFiles)
    .where(
      and(
        or(
          and(eq(workspaceFiles.id, revision.fileId), searchableFileCondition(owner)),
          and(
            inArray(
              workspaceFiles.id,
              dependencies.map((entry) => entry.fileId)
            ),
            fileSearchInputCondition(owner)
          )
        ),
        inArray(workspaceFiles.id, [
          ...new Set([revision.fileId, ...dependencies.map((entry) => entry.fileId)]),
        ])
      )
    )
    .orderBy(asc(workspaceFiles.id))
    .for('update')
  const byId = new Map(files.map((file) => [file.id, file]))
  const file = byId.get(revision.fileId)
  return Boolean(
    file &&
      file.context === owner.entityType &&
      file.deletedAt === null &&
      (sourceKey === undefined || file.key === sourceKey) &&
      file.contentUpdatedAt.getTime() === revision.sourceContentUpdatedAt.getTime() &&
      dependencies.every((entry) => {
        const current = byId.get(entry.fileId)
        return (
          current &&
          current.deletedAt === null &&
          current.key === entry.key &&
          current.contentUpdatedAt.getTime() === entry.sourceContentUpdatedAt.getTime()
        )
      })
  )
}

/** Lock order is file, build, revision. Chunk batches need only the latter two locks. */
async function lockBuild(tx: DbTransaction, build: FileSearchBuild): Promise<boolean> {
  const [lease] = await tx
    .select({ live: sql<boolean>`${workspaceFileSearchBuild.expiresAt} > clock_timestamp()` })
    .from(workspaceFileSearchBuild)
    .where(eq(workspaceFileSearchBuild.id, build.id))
    .for('update')
    .limit(1)
  if (!lease?.live) return false
  const [state] = await tx
    .select({ fileId: workspaceFileSearchRevision.fileId })
    .from(workspaceFileSearchRevision)
    .where(
      and(
        revisionFilter(build),
        eq(workspaceFileSearchRevision.status, 'pending'),
        eq(workspaceFileSearchRevision.buildId, build.id)
      )
    )
    .for('update')
    .limit(1)
  return Boolean(state)
}

/**
 * A new attempt replaces the build token, never another attempt's chunks. Beginning also completes
 * the claim's handoff: the run the claim was waiting for evidently exists, even if the dispatcher
 * never recorded enqueueing it.
 *
 * The run stamps `build_started_at` while it is inside the build and clears it however it leaves,
 * except when killed (out of memory, past its maximum duration), which skips every hook. So a stamp
 * found here is a killed predecessor, whether Trigger.dev retried it or the stale-claim reaper
 * released its claim; at {@link FILE_SEARCH_INDEX_MAX_ABANDONED_BUILDS} of them the revision is
 * marked failed instead of handed another run.
 */
export async function beginFileSearchBuild(
  revision: FileSearchRevision,
  dispatchToken?: string
): Promise<FileSearchBuild | null> {
  return db.transaction(async (tx) => {
    await configureFileSearchTransaction(tx, FILE_SEARCH_INDEX_TRANSACTION_LIMITS)
    if (!(await lockFileSearchInputs(tx, revision))) return null
    const [observed] = await tx
      .select({
        buildId: workspaceFileSearchRevision.buildId,
        dispatchedAt: workspaceFileSearchRevision.dispatchedAt,
      })
      .from(workspaceFileSearchRevision)
      .where(and(revisionFilter(revision), eq(workspaceFileSearchRevision.status, 'pending')))
      .limit(1)
    if (!observed || (dispatchToken && observed.dispatchedAt?.toISOString() !== dispatchToken))
      return null
    if (observed?.buildId) {
      await tx
        .update(workspaceFileSearchBuild)
        .set({ expiresAt: sql`clock_timestamp()` })
        .where(eq(workspaceFileSearchBuild.id, observed.buildId))
    }
    const [state] = await tx
      .select()
      .from(workspaceFileSearchRevision)
      .where(revisionFilter(revision))
      .for('update')
      .limit(1)
    if (!state || state.status !== 'pending') return null
    if (dispatchToken && state.dispatchedAt?.toISOString() !== dispatchToken) return null
    const now = new Date()
    const abandonedBuilds = state.abandonedBuilds + (state.buildStartedAt ? 1 : 0)
    if (abandonedBuilds >= FILE_SEARCH_INDEX_MAX_ABANDONED_BUILDS) {
      await tx
        .update(workspaceFileSearchRevision)
        .set({
          status: 'failed',
          buildId: null,
          failureReason: FILE_SEARCH_BUILD_ABANDONED_REASON,
          abandonedBuilds,
          buildStartedAt: null,
          handoffExpiresAt: null,
          updatedAt: now,
        })
        .where(revisionFilter(revision))
      logger.warn('Workspace file search revision failed after repeated killed builds', {
        owner: resolveFileSearchOwner(revision),
        fileId: revision.fileId,
        abandonedBuilds,
      })
      return null
    }
    const build = { ...revision, id: generateId() }
    const claim = state.dispatchedAt ?? now
    await tx.insert(workspaceFileSearchBuild).values({
      id: build.id,
      fileId: build.fileId,
      sourceContentUpdatedAt: build.sourceContentUpdatedAt,
      ...fileSearchOwnerFields(resolveFileSearchOwner(build)),
      expiresAt: sql`clock_timestamp() + ${FILE_SEARCH_BUILD_LEASE_MS} * interval '1 millisecond'`,
    })
    await tx
      .update(workspaceFileSearchRevision)
      .set({
        buildId: build.id,
        failureReason: null,
        chunkCount: 0,
        indexedBytes: 0,
        lineCount: 0,
        dispatchedAt: claim,
        buildStartedAt: now,
        abandonedBuilds,
        handoffExpiresAt: null,
        updatedAt: now,
      })
      .where(revisionFilter(revision))
    return build
  })
}

/**
 * Clears the build stamp when a run leaves its build without publishing it (fenced, excluded early,
 * or throwing for a retry), so the next run does not count it as killed. Publishing clears it
 * itself. Locks only the revision row.
 */
export async function endFileSearchBuildClaim(build: FileSearchBuild): Promise<void> {
  await db
    .update(workspaceFileSearchRevision)
    .set({ buildStartedAt: null })
    .where(
      and(
        revisionFilter(build),
        eq(workspaceFileSearchRevision.status, 'pending'),
        eq(workspaceFileSearchRevision.buildId, build.id)
      )
    )
}

/** Records the selected artifact before extraction so repeated render receipts preserve this build. */
export async function bindFileSearchBuildArtifact(
  build: FileSearchBuild,
  artifactKey: string,
  dependencies: readonly FileSearchDependencyIdentity[]
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await configureFileSearchTransaction(tx, FILE_SEARCH_INDEX_TRANSACTION_LIMITS)
    if (!(await lockFileSearchInputs(tx, build, dependencies)) || !(await lockBuild(tx, build)))
      return false
    await tx
      .update(workspaceFileSearchBuild)
      .set({ artifactKey })
      .where(eq(workspaceFileSearchBuild.id, build.id))
    await tx
      .update(workspaceFileSearchRevision)
      .set({ lastBuildArtifactKey: artifactKey })
      .where(and(revisionFilter(build), eq(workspaceFileSearchRevision.buildId, build.id)))
    return true
  })
}

/** Each batch is fenced and work-bounded; no file or parser work runs inside this transaction. */
export async function appendFileSearchChunks(
  build: FileSearchBuild,
  chunks: readonly FileSearchChunk[],
  signal: AbortSignal
): Promise<boolean> {
  signal.throwIfAborted()
  if (!chunks.length) return true
  if (
    chunks.some((chunk) => Buffer.byteLength(chunk.content) > FILE_SEARCH_CHUNK_BYTES) ||
    exceedsFileSearchBatchBudget(
      chunks.length,
      chunks.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.content), 0),
      chunks.reduce((sum, chunk) => sum + estimateTrigramKeys(chunk.content), 0)
    )
  ) {
    throw new Error('File search insert batch exceeds its budget')
  }
  return db.transaction(async (tx) => {
    await configureFileSearchTransaction(tx, FILE_SEARCH_INDEX_TRANSACTION_LIMITS)
    if (!(await lockBuild(tx, build))) return false
    signal.throwIfAborted()
    await tx.insert(workspaceFileSearchChunk).values(
      chunks.map((chunk) => ({
        ...chunk,
        buildId: build.id,
        ...fileSearchOwnerFields(resolveFileSearchOwner(build)),
      }))
    )
    return true
  })
}

export type FileSearchPublication =
  | {
      status: 'ready'
      lineCount: number
      indexedBytes: number
      chunkCount: number
      dependencies?: readonly FileSearchDependencyIdentity[]
      artifactKey?: string
    }
  | { status: 'skipped'; failureReason: string }

/** Publication changes one pointer only after every chunk is durable and the file is still current. */
export async function publishFileSearchBuild(
  build: FileSearchBuild,
  publication: FileSearchPublication,
  signal: AbortSignal
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await configureFileSearchTransaction(tx, FILE_SEARCH_INDEX_TRANSACTION_LIMITS)
    signal.throwIfAborted()
    if (
      !(await lockFileSearchInputs(
        tx,
        build,
        publication.status === 'ready' ? publication.dependencies : []
      )) ||
      !(await lockBuild(tx, build))
    )
      return false
    if (publication.status === 'ready') {
      const [stored] = await tx.execute<{ count: number; bytes: number }>(sql`
        SELECT count(*)::int AS count,
          coalesce(sum(octet_length(substring(content FROM overlap + 1))), 0)::int AS bytes
        FROM workspace_file_search_chunk WHERE build_id = ${build.id}`)
      /** Fragment delimiters are represented by line metadata, so stored bytes can be smaller. */
      if (stored.count !== publication.chunkCount || stored.bytes > publication.indexedBytes) {
        throw new Error('File search build is incomplete')
      }
    }
    if (publication.status === 'ready' && publication.dependencies?.length) {
      await tx
        .insert(fileSearchDependency)
        .values(
          publication.dependencies.map((dependency) => ({ ...dependency, buildId: build.id }))
        )
    }
    /**
     * A skipped build stays published, with its bound artifact key, so a rendered read of the same
     * artifact sees it as current instead of requeueing it. It keeps no text.
     */
    if (publication.status === 'skipped')
      await tx
        .delete(workspaceFileSearchChunk)
        .where(eq(workspaceFileSearchChunk.buildId, build.id))
    await tx
      .update(workspaceFileSearchBuild)
      .set({
        expiresAt: null,
        ...(publication.status === 'ready' ? { artifactKey: publication.artifactKey ?? null } : {}),
      })
      .where(eq(workspaceFileSearchBuild.id, build.id))
    await tx
      .update(workspaceFileSearchRevision)
      .set({
        status: publication.status,
        buildId: build.id,
        buildStartedAt: null,
        failureReason: publication.status === 'skipped' ? publication.failureReason : null,
        lineCount: publication.status === 'ready' ? publication.lineCount : 0,
        indexedBytes: publication.status === 'ready' ? publication.indexedBytes : 0,
        chunkCount: publication.status === 'ready' ? publication.chunkCount : 0,
        updatedAt: new Date(),
      })
      .where(revisionFilter(build))
    return true
  })
}

/** Final failure callbacks cannot overwrite a later dispatch or a successful publication. */
export async function failFileSearchRevision(
  revision: FileSearchRevision,
  dispatchToken?: string
): Promise<void> {
  await db.transaction(async (tx) => {
    await configureFileSearchTransaction(tx, FILE_SEARCH_INDEX_TRANSACTION_LIMITS)
    if (!(await lockFileSearchInputs(tx, revision))) return
    const [state] = await tx
      .select()
      .from(workspaceFileSearchRevision)
      .where(revisionFilter(revision))
      .limit(1)
    if (
      !state ||
      state.status !== 'pending' ||
      (dispatchToken && state.dispatchedAt?.toISOString() !== dispatchToken)
    )
      return
    if (state.buildId)
      await tx
        .update(workspaceFileSearchBuild)
        .set({ expiresAt: sql`clock_timestamp()` })
        .where(eq(workspaceFileSearchBuild.id, state.buildId))
    await tx
      .update(workspaceFileSearchRevision)
      .set({
        status: 'failed',
        buildId: null,
        failureReason: 'indexing_error',
        updatedAt: new Date(),
      })
      .where(
        and(
          revisionFilter(revision),
          eq(workspaceFileSearchRevision.status, 'pending'),
          dispatchToken
            ? eq(workspaceFileSearchRevision.dispatchedAt, new Date(dispatchToken))
            : undefined
        )
      )
  })
}

/**
 * A build {@link cleanupFileSearchBuilds} reclaims: retired, or abandoned past its lease. Implies
 * `expires_at IS NOT NULL`, so `workspace_file_search_build_cleanup_idx` serves it.
 */
export const fileSearchBuildExpired = sql`${workspaceFileSearchBuild.expiresAt} <= now()`

/** Expired and invalidated builds drain without cascading a large delete through file mutations. */
export async function cleanupFileSearchBuilds(): Promise<number> {
  const deadline = Date.now() + FILE_SEARCH_CLEANUP_BUDGET_MS
  let deleted = 0
  for (let batch = 0; batch < FILE_SEARCH_CLEANUP_MAX_BATCHES; batch++) {
    if (deadline - Date.now() < FILE_SEARCH_CLEANUP_MIN_BATCH_MS) break
    const result = await db.transaction(async (tx) => {
      /** Re-read: acquiring the connection can itself have spent the rest of the budget. */
      const remainingBudget = deadline - Date.now()
      if (remainingBudget < FILE_SEARCH_CLEANUP_MIN_BATCH_MS) return null
      await configureFileSearchTransaction(tx, { statementTimeout: remainingBudget })
      const builds = await tx.execute<{
        id: string
      }>(sql`SELECT id FROM workspace_file_search_build
        WHERE ${fileSearchBuildExpired} ORDER BY expires_at, id LIMIT ${FILE_SEARCH_CLEANUP_BATCH_BUILDS} FOR UPDATE SKIP LOCKED`)
      if (!builds.length) return null
      const buildIds = sql.join(
        builds.map((build) => sql`${build.id}`),
        sql`, `
      )
      const [rows] = await tx.execute<{ count: number }>(sql`WITH batch AS (
        SELECT build_id, ordinal FROM workspace_file_search_chunk WHERE build_id IN (${buildIds})
        ORDER BY build_id, ordinal LIMIT ${FILE_SEARCH_CLEANUP_BATCH_ROWS}
      ), deleted AS (
        DELETE FROM workspace_file_search_chunk c USING batch
        WHERE c.build_id = batch.build_id AND c.ordinal = batch.ordinal RETURNING 1
      ) SELECT count(*)::int AS count FROM deleted`)
      await tx.execute(sql`DELETE FROM workspace_file_search_build build WHERE id IN (${buildIds})
        AND NOT EXISTS (SELECT 1 FROM workspace_file_search_chunk chunk WHERE chunk.build_id = build.id)`)
      return rows.count
    })
    if (result === null) break
    deleted += result
  }
  return deleted
}
