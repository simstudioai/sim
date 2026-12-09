import { Buffer } from 'node:buffer'
import { createLogger } from '@sim/logger'
import { describeError } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import {
  type BackgroundRetryDecision,
  type BackgroundRetryPolicy,
  getBackgroundRetryDecision,
} from '@/lib/core/errors/background-retry'
import { redactDatabaseQueryError } from '@/lib/core/errors/database-query-error'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  FILE_SEARCH_INDEX_CAPACITY_MAX_ATTEMPTS,
  FILE_SEARCH_INDEX_CAPACITY_RETRY_BASE_MS,
  FILE_SEARCH_INDEX_CAPACITY_RETRY_MAX_MS,
  FILE_SEARCH_INDEX_MAX_ATTEMPTS,
  FILE_SEARCH_SLOW_INSERT_BATCH_MS,
} from '@/lib/workspace-files/search/constants'
import { extractIndexText } from '@/lib/workspace-files/search/extract'
import { iterateFileSearchBatches } from '@/lib/workspace-files/search/index-batches'
import {
  estimateTrigramKeys,
  type FileSearchChunk,
  FileSearchExclusionError,
  iterateFileSearchChunks,
  planFileSearchIndex,
} from '@/lib/workspace-files/search/index-plan'
import {
  appendFileSearchChunks,
  beginFileSearchBuild,
  bindFileSearchBuildArtifact,
  endFileSearchBuildClaim,
  type FileSearchBuild,
  type FileSearchRevision,
  failFileSearchRevision,
  publishFileSearchBuild,
} from '@/lib/workspace-files/search/index-state'
import {
  type FileSearchOwnerScope,
  resolveFileSearchOwner,
} from '@/lib/workspace-files/search/scope'
import { loadFileSearchSource } from '@/lib/workspace-files/search/source'

const logger = createLogger('WorkspaceFileSearchIndexer')

export type WorkspaceFileSearchIndexPayload = FileSearchOwnerScope & {
  fileId: string
  sourceContentUpdatedAt: string
  /** Identifies the dispatch claim so stale callbacks cannot change a newer run. */
  dispatchToken?: string
}

function parseRevision(payload: WorkspaceFileSearchIndexPayload): FileSearchRevision {
  const sourceContentUpdatedAt = new Date(payload.sourceContentUpdatedAt)
  if (Number.isNaN(sourceContentUpdatedAt.getTime()))
    throw new Error('Invalid workspace file search revision')
  return { owner: resolveFileSearchOwner(payload), fileId: payload.fileId, sourceContentUpdatedAt }
}

/**
 * Appends one batch and records slow ones, including a batch a statement timeout cancels, with the
 * trigram key load that drives direct GIN insert cost. Logging never includes the indexed text.
 */
async function appendTimedBatch(
  build: FileSearchBuild,
  batch: FileSearchChunk[],
  batchBytes: number,
  signal: AbortSignal
): Promise<boolean> {
  const startedAt = Date.now()
  try {
    return await appendFileSearchChunks(build, batch, signal)
  } finally {
    const durationMs = Date.now() - startedAt
    if (durationMs >= FILE_SEARCH_SLOW_INSERT_BATCH_MS) {
      logger.warn('Workspace file search insert batch was slow', {
        owner: resolveFileSearchOwner(build),
        fileId: build.fileId,
        buildId: build.id,
        firstOrdinal: batch[0]?.ordinal,
        rows: batch.length,
        bytes: batchBytes,
        estimatedTrigramKeys: batch.reduce((sum, c) => sum + estimateTrigramKeys(c.content), 0),
        durationMs,
      })
    }
  }
}

export async function indexWorkspaceFileForSearch(
  input: unknown,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted()
  const owner = resolveFileSearchOwner(input)
  if (
    !isRecordLike(input) ||
    typeof input.fileId !== 'string' ||
    !input.fileId ||
    typeof input.sourceContentUpdatedAt !== 'string' ||
    (input.dispatchToken !== undefined && typeof input.dispatchToken !== 'string')
  )
    throw new Error('Invalid file search payload')
  const payload: WorkspaceFileSearchIndexPayload = {
    owner,
    fileId: input.fileId,
    sourceContentUpdatedAt: input.sourceContentUpdatedAt,
    dispatchToken: input.dispatchToken,
  }
  if (!payload.dispatchToken) return
  const revision = parseRevision(payload)
  const build = await beginFileSearchBuild(revision, payload.dispatchToken)
  if (!build) {
    logger.info('Workspace file search run no longer owns its revision', payload)
    return
  }
  const startedAt = Date.now()
  try {
    const source = await loadFileSearchSource(revision, signal)
    if (!source) return
    const { file, bytes, dependencies, artifactKey } = source
    if (artifactKey && !(await bindFileSearchBuildArtifact(build, artifactKey, dependencies)))
      return
    const extracted = await extractIndexText(bytes, file.originalName, signal)
    if (!extracted) {
      await publishFileSearchBuild(
        build,
        { status: 'skipped', failureReason: 'binary_or_degraded' },
        signal
      )
      return
    }
    const plan = planFileSearchIndex(extracted, signal)
    let chunkCount = 0
    for (const batch of iterateFileSearchBatches(iterateFileSearchChunks(plan, signal), signal)) {
      const batchBytes = batch.reduce((sum, chunk) => sum + Buffer.byteLength(chunk.content), 0)
      if (!(await appendTimedBatch(build, batch, batchBytes, signal))) return
      chunkCount += batch.length
    }
    const published = await publishFileSearchBuild(
      build,
      {
        status: 'ready',
        chunkCount,
        lineCount: plan.lineCount,
        indexedBytes: plan.indexedBytes,
        dependencies,
        ...(artifactKey ? { artifactKey } : {}),
      },
      signal
    )
    logger.info('Workspace file search build completed', {
      ...payload,
      buildId: build.id,
      published,
      sourceBytes: bytes.buffer.length,
      indexedBytes: plan.indexedBytes,
      chunkCount,
      lineCount: plan.lineCount,
      durationMs: Date.now() - startedAt,
    })
  } catch (error) {
    signal.throwIfAborted()
    if (isPayloadSizeLimitError(error) || error instanceof FileSearchExclusionError) {
      const failureReason =
        error instanceof FileSearchExclusionError ? error.reason : 'source_too_large'
      await publishFileSearchBuild(build, { status: 'skipped', failureReason }, signal)
      logger.info('Workspace file excluded from search', { ...payload, reason: failureReason })
      return
    }
    logger.error('Workspace file search indexing failed', {
      ...payload,
      error: describeError(error),
      durationMs: Date.now() - startedAt,
    })
    /** Trigger records the thrown message verbatim; Drizzle's carries the bound file text. */
    throw redactDatabaseQueryError(error, 'Workspace file search database query')
  } finally {
    // Best effort: a stamp left behind costs at most one miscounted build, never the run's result.
    await endFileSearchBuildClaim(build).catch((error: unknown) =>
      logger.warn('Could not clear the file search build claim', {
        ...payload,
        buildId: build.id,
        error: describeError(error),
      })
    )
  }
}

/** Called only after the task exhausts its retries. */
export async function markWorkspaceFileSearchIndexFailed(
  payload: WorkspaceFileSearchIndexPayload
): Promise<void> {
  if (!payload.dispatchToken || Number.isNaN(new Date(payload.sourceContentUpdatedAt).getTime()))
    return
  await failFileSearchRevision(parseRevision(payload), payload.dispatchToken)
}

const FILE_SEARCH_INDEX_RETRY_POLICY: BackgroundRetryPolicy = {
  maxAttempts: FILE_SEARCH_INDEX_MAX_ATTEMPTS,
  database: {
    maxAttempts: FILE_SEARCH_INDEX_CAPACITY_MAX_ATTEMPTS,
    baseDelayMs: FILE_SEARCH_INDEX_CAPACITY_RETRY_BASE_MS,
    maxDelayMs: FILE_SEARCH_INDEX_CAPACITY_RETRY_MAX_MS,
  },
}

/**
 * Chooses the next attempt after `attempt` (1-based) failed. A transient database failure (a
 * statement, lock, or transaction timeout, a deadlock, or a dropped connection) means the database
 * could not take this build right now, not that the file is bad: those back off for minutes so the
 * retries outlast a slow window instead of all landing inside it. Anything else keeps the ordinary
 * short retries. `undefined` keeps the runner's default delay.
 */
export function getWorkspaceFileSearchRetry(
  error: unknown,
  attempt: number,
  now = Date.now()
): BackgroundRetryDecision {
  return getBackgroundRetryDecision(error, attempt, FILE_SEARCH_INDEX_RETRY_POLICY, now)
}
