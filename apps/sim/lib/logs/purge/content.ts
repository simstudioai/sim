import { db } from '@sim/db'
import {
  asyncJobs,
  executionLargeValueDependencies,
  executionLargeValueReferences,
  executionLargeValues,
  jobExecutionLogs,
  pausedExecutions,
  resumeQueue,
  uploadSession,
  workflow,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspaceFiles,
} from '@sim/db/schema'
import { toStringOrNull } from '@sim/utils/coerce'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { chunkArray } from '@sim/utils/helpers'
import { toArray, toRecord } from '@sim/utils/object'
import { and, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm'
import { enqueueOutboxEvents } from '@/lib/core/outbox/service'
import { deleteExecutionStream } from '@/lib/execution/event-buffer'
import { getExecutionKeyParts } from '@/lib/execution/payloads/access-keys'
import {
  claimUnusedLargeValues,
  parseLargeValueStorageKey,
  unreferencedLargeValuePredicate,
} from '@/lib/execution/payloads/large-value-metadata'
import { isLargeValueRef } from '@/lib/execution/payloads/large-value-ref'
import { deleteProgressMarkers } from '@/lib/logs/execution/progress-markers'
import { TRACE_STORE_REF_KEY } from '@/lib/logs/execution/trace-store'
import type { PurgeTarget } from '@/lib/logs/purge/plan'
import { UPLOAD_SWEEP_EVENT } from '@/lib/logs/purge/upload-sweep-event'
import { executionFolder } from '@/lib/uploads/contexts/execution/utils'
import { isObjectNotFoundError } from '@/lib/uploads/core/errors'
import { listStorageKeyPage, storageCleanupAvailableAt } from '@/lib/uploads/core/prefix-sweep'
import { deleteFiles, downloadFileStream } from '@/lib/uploads/core/storage-service'
import { deleteExecutionBase64Cache } from '@/lib/uploads/utils/user-file-base64.server'
import { SCHEDULE_EXECUTION_QUEUE_NAME } from '@/lib/workflows/schedules/execution-limits'

/** Folders one run lists at a time. */
const STORAGE_CONCURRENCY = 5
const KEY_CHUNK_SIZE = 500

/** Ids a trace names: child workflows, their snapshots, and the workflows tool calls were given. */
const WORKFLOW_MENTION =
  /"(childWorkflowId|childWorkflowSnapshotId|workflowId)"\s*:\s*"([A-Za-z0-9_-]{1,128})"/g
/** Longer than any {@link WORKFLOW_MENTION} match, so one split between two chunks is still found. */
const MENTION_OVERLAP = 512

interface RecordedRun {
  workflowId: string | null
  executionData: Record<string, unknown>
  /** Storage keys the log lists. Callers can write some of them, so each is checked before use. */
  fileKeys: string[]
}

async function readRecordedRun({ runId, kind }: PurgeTarget): Promise<RecordedRun> {
  if (kind === 'job') {
    const [job] = await db
      .select({ executionData: jobExecutionLogs.executionData })
      .from(jobExecutionLogs)
      .where(eq(jobExecutionLogs.executionId, runId))
    return { workflowId: null, executionData: toRecord(job?.executionData), fileKeys: [] }
  }
  const [run] = await db
    .select({
      workflowId: workflowExecutionLogs.workflowId,
      executionData: workflowExecutionLogs.executionData,
      files: workflowExecutionLogs.files,
    })
    .from(workflowExecutionLogs)
    .where(eq(workflowExecutionLogs.executionId, runId))
  return {
    workflowId: run?.workflowId ?? null,
    executionData: toRecord(run?.executionData),
    fileKeys: toArray(run?.files).flatMap((file) => toStringOrNull(toRecord(file).key) ?? []),
  }
}

/**
 * The workflow a run paused in and the ids it was resumed under, one row for each. A resume logs under
 * the run's own id, but it streams, and stores values too large for its stream, under its own.
 */
function loadPauses(runId: string) {
  return db
    .selectDistinct({
      workflowId: pausedExecutions.workflowId,
      resumedAs: resumeQueue.newExecutionId,
    })
    .from(pausedExecutions)
    .leftJoin(resumeQueue, eq(resumeQueue.pausedExecutionId, pausedExecutions.id))
    .where(eq(pausedExecutions.executionId, runId))
}

/** A path segment that stays inside its folder, which a run id or a recorded key may not. */
function isFolderName(segment: string): boolean {
  return /^[A-Za-z0-9._:-]+$/.test(segment) && segment !== '.' && segment !== '..'
}

/** The workspace and workflow `key` is stored under, when it is an object of one of `runIds`. */
function runFolderOf(
  key: string,
  runIds: ReadonlySet<string>
): { workspaceId: string; workflowId: string } | null {
  const parts = getExecutionKeyParts(key)
  return parts &&
    runIds.has(parts.executionId) &&
    isFolderName(parts.workspaceId) &&
    isFolderName(parts.workflowId)
    ? parts
    : null
}

async function* archiveText(keys: readonly string[]): AsyncGenerator<string> {
  for (const key of keys) {
    try {
      for await (const chunk of await downloadFileStream({ key, context: 'execution' }))
        yield Buffer.from(chunk).toString('latin1')
    } catch (error) {
      /** An archive that is already gone names nothing; one that cannot be read fails the purge. */
      if (!isObjectNotFoundError(error)) throw error
    }
  }
}

/**
 * The child workflows that ran inside this run. They share its run id but store their files under
 * their own workflow id, which only the trace records. A failed child leaves a snapshot id, or only
 * the workflow id its tool call was given, so those are looked up. The archive can be very large, so
 * it is searched as it streams and never held whole.
 */
async function findChildWorkflowIds(
  text: AsyncIterable<string> | Iterable<string>,
  signal: AbortSignal
): Promise<string[]> {
  const found = {
    childWorkflowId: new Set<string>(),
    childWorkflowSnapshotId: new Set<string>(),
    workflowId: new Set<string>(),
  }
  let tail = ''
  for await (const chunk of text) {
    signal.throwIfAborted()
    const window = tail + chunk
    for (const [, field, id] of window.matchAll(WORKFLOW_MENTION))
      found[field as keyof typeof found].add(id)
    tail = window.slice(-MENTION_OVERLAP)
  }
  for (const ids of chunkArray([...found.childWorkflowSnapshotId], KEY_CHUNK_SIZE)) {
    const snapshots = await db
      .selectDistinct({ workflowId: workflowExecutionSnapshots.workflowId })
      .from(workflowExecutionSnapshots)
      .where(inArray(workflowExecutionSnapshots.id, ids))
    for (const { workflowId } of snapshots) if (workflowId) found.childWorkflowId.add(workflowId)
  }
  for (const ids of chunkArray([...found.workflowId], KEY_CHUNK_SIZE)) {
    const workflows = await db
      .select({ id: workflow.id })
      .from(workflow)
      .where(inArray(workflow.id, ids))
    for (const { id } of workflows) found.childWorkflowId.add(id)
  }
  return [...found.childWorkflowId]
}

/**
 * Keys of the stored values `runIds` own or use. A value of an earlier run counts too: these may be the
 * last ones keeping it. So does one an interrupted purge marked deleted, whose object may remain.
 */
async function loadStoredValues(
  runIds: ReadonlySet<string>,
  workspaceId: string
): Promise<Set<string>> {
  const [owned, referenced] = await Promise.all([
    db
      .select({ key: executionLargeValues.key })
      .from(executionLargeValues)
      .where(inArray(executionLargeValues.ownerExecutionId, [...runIds])),
    db
      .select({ key: executionLargeValueReferences.key })
      .from(executionLargeValueReferences)
      .where(
        and(
          eq(executionLargeValueReferences.workspaceId, workspaceId),
          inArray(executionLargeValueReferences.executionId, [...runIds])
        )
      ),
  ])
  const keys = new Set([...owned, ...referenced].map((row) => row.key))
  for (const chunk of chunkArray([...keys], KEY_CHUNK_SIZE)) {
    const nested = await db
      .select({ key: executionLargeValueDependencies.childKey })
      .from(executionLargeValueDependencies)
      .where(inArray(executionLargeValueDependencies.parentKey, chunk))
    for (const { key } of nested) keys.add(key)
  }
  const values = new Set<string>()
  for (const chunk of chunkArray([...keys], KEY_CHUNK_SIZE)) {
    const recorded = await db
      .select({ key: executionLargeValues.key })
      .from(executionLargeValues)
      .where(
        and(
          inArray(executionLargeValues.key, chunk),
          eq(executionLargeValues.workspaceId, workspaceId)
        )
      )
    for (const { key } of recorded) values.add(key)
  }
  return values
}

/**
 * Which of `keys` something outside the purge uses: the log of another run, or a stored value that is
 * itself in use and was built from the key. It covers a stored value whose own row is missing, which
 * {@link claimUnusedLargeValues} cannot answer for.
 */
async function findKeysUsedElsewhere(
  keys: readonly string[],
  workspaceId: string,
  purging: readonly string[]
): Promise<Set<string>> {
  const used = new Set<string>()
  for (const chunk of chunkArray([...keys], KEY_CHUNK_SIZE)) {
    const [references, dependencies] = await Promise.all([
      db
        .selectDistinct({ key: executionLargeValueReferences.key })
        .from(executionLargeValueReferences)
        .innerJoin(
          workflowExecutionLogs,
          eq(workflowExecutionLogs.executionId, executionLargeValueReferences.executionId)
        )
        .where(
          and(
            inArray(executionLargeValueReferences.key, chunk),
            notInArray(executionLargeValueReferences.executionId, [...purging])
          )
        ),
      db
        .selectDistinct({ key: executionLargeValueDependencies.childKey })
        .from(executionLargeValueDependencies)
        .innerJoin(
          executionLargeValues,
          eq(executionLargeValues.key, executionLargeValueDependencies.parentKey)
        )
        .where(
          and(
            eq(executionLargeValueDependencies.workspaceId, workspaceId),
            inArray(executionLargeValueDependencies.childKey, chunk),
            isNull(executionLargeValues.deletedAt),
            sql`NOT (${unreferencedLargeValuePredicate(purging)})`
          )
        ),
    ])
    for (const { key } of [...references, ...dependencies]) used.add(key)
  }
  return used
}

async function listFolder(folder: string, signal: AbortSignal): Promise<string[]> {
  const keys: string[] = []
  let pageToken: string | undefined
  for (;;) {
    const page = await listStorageKeyPage(folder, 'execution', signal, pageToken)
    keys.push(...page.keys)
    if (page.done) return keys
    pageToken = page.nextPageToken
  }
}

const deleteFileRows = (keys: readonly string[]) =>
  db
    .delete(workspaceFiles)
    .where(and(inArray(workspaceFiles.key, [...keys]), eq(workspaceFiles.context, 'execution')))

/**
 * Deletes the upload records of the files at `keys`. A link signed for an upload outlives its record
 * and could write the file again, so the upload's own folder is swept once the link has expired.
 */
async function deleteUploadRows(keys: readonly string[]): Promise<void> {
  await db.transaction(async (tx) => {
    const uploads = await tx
      .delete(uploadSession)
      .where(inArray(uploadSession.finalKey, [...keys]))
      .returning({ key: uploadSession.finalKey, createdAt: uploadSession.createdAt })
    await enqueueOutboxEvents(
      tx,
      UPLOAD_SWEEP_EVENT,
      uploads
        .filter(({ createdAt }) => storageCleanupAvailableAt(createdAt).getTime() > Date.now())
        .map(({ key }) => ({ folder: key.slice(0, key.lastIndexOf('/') + 1) })),
      { availableAt: storageCleanupAvailableAt() }
    )
  })
}

/**
 * Deletes the objects at `keys` with their file and upload rows, except stored values that something
 * outside `purging` uses. Returns how many it kept. Repeating it is safe.
 *
 * A file's row goes before its object, since a retry finds the file by its object. A stored value's
 * row goes after: should nobody retry, log retention finds the object through that row.
 */
async function deleteStoredObjects(
  keys: readonly string[],
  purging: readonly string[],
  signal: AbortSignal
): Promise<number> {
  let kept = 0
  for (const chunk of chunkArray([...keys], KEY_CHUNK_SIZE)) {
    const used = await claimUnusedLargeValues(chunk, purging)
    kept += used.size
    const doomed = chunk.filter((key) => !used.has(key))
    await deleteFileRows(doomed.filter((key) => !parseLargeValueStorageKey(key)))
    await deleteUploadRows(doomed)
    const { failed } = await deleteFiles(doomed, 'execution', signal)
    signal.throwIfAborted()
    if (failed.length > 0)
      throw new Error(`Could not delete ${failed.length} stored objects: ${failed[0].error}`)
    await deleteFileRows(doomed)
  }
  return kept
}

async function deleteLiveCopies(runIds: ReadonlySet<string>): Promise<void> {
  for (const id of runIds)
    await Promise.all([
      deleteExecutionStream(id),
      deleteProgressMarkers(id),
      deleteExecutionBase64Cache(id),
    ])
}

/** Removes the run's input and output from its finished jobs, deleting all but a schedule's. */
async function deleteRunJobs({ jobIds }: PurgeTarget): Promise<void> {
  const jobs = inArray(asyncJobs.id, jobIds)
  /** Schedule recovery still reads a schedule's job, whose payload holds no run content. */
  await db
    .update(asyncJobs)
    .set({ output: null, error: null })
    .where(and(jobs, eq(asyncJobs.type, SCHEDULE_EXECUTION_QUEUE_NAME)))
  await db.delete(asyncJobs).where(and(jobs, ne(asyncJobs.type, SCHEDULE_EXECUTION_QUEUE_NAME)))
}

interface PurgeContentOptions {
  /** Every run being purged together, so that values only they share can go. */
  purging: readonly string[]
  /** Clears what the purged runs left in the agent turns of these workflows. */
  clearAgentTurns: (workflowIds: Iterable<string>) => Promise<void>
  signal: AbortSignal
}

/**
 * Deletes what a run stored beyond its own rows: its files, stored values and trace, with the rows
 * that name them, its copies in Redis, and what background jobs and agents kept of it. Throws when
 * any of it could not be deleted. The run's own rows must outlive this call, because they and the
 * trace, which goes last, are how a retry finds the rest. Returns how many stored values it kept
 * because something else uses them.
 */
export async function purgeRunContent(
  target: PurgeTarget,
  { purging, clearAgentTurns, signal }: PurgeContentOptions
): Promise<number> {
  const { runId } = target
  if (!isFolderName(runId)) throw new Error('Run id cannot name a storage folder')
  const [run, pauses] = await Promise.all([readRecordedRun(target), loadPauses(runId)])
  const resumes = pauses.flatMap(({ workflowId, resumedAs }) =>
    resumedAs ? { workflowId, executionId: resumedAs } : []
  )
  const runIds = new Set([runId, ...resumes.map((resume) => resume.executionId)])
  const values = await loadStoredValues(runIds, target.workspaceId)

  const traceRef = run.executionData[TRACE_STORE_REF_KEY]
  let traceKeys: string[] = []
  if (isLargeValueRef(traceRef) && traceRef.key) traceKeys = [traceRef.key]
  /** Which stored value is the trace was lost with the log, so each of the run's own may be it. */
  if (target.kind === 'unlogged') traceKeys = [...values].filter((key) => runFolderOf(key, runIds))

  const workspaceIds = new Set([target.workspaceId])
  const workflowIds = new Set(
    await findChildWorkflowIds(
      traceKeys.length > 0 ? archiveText(traceKeys) : [JSON.stringify(run.executionData)],
      signal
    )
  )
  if (run.workflowId) workflowIds.add(run.workflowId)
  for (const pause of pauses) workflowIds.add(pause.workflowId)
  /** A moved workflow's earlier runs stay stored under the workspace it left. */
  for (const key of [...traceKeys, ...values, ...run.fileKeys]) {
    const folder = runFolderOf(key, runIds)
    if (!folder) continue
    workspaceIds.add(folder.workspaceId)
    workflowIds.add(folder.workflowId)
  }
  const folders = [...workspaceIds].flatMap((workspaceId) =>
    [...[...workflowIds].map((workflowId) => ({ workflowId, executionId: runId })), ...resumes].map(
      (part) => executionFolder({ workspaceId, ...part })
    )
  )
  const stored = (
    await mapWithConcurrency(folders, STORAGE_CONCURRENCY, (folder) => listFolder(folder, signal))
  ).flat()

  const files = new Set([...stored, ...run.fileKeys.filter((key) => runFolderOf(key, runIds))])
  const usedElsewhere = await findKeysUsedElsewhere(
    [...files].filter((key) => !values.has(key)),
    target.workspaceId,
    purging
  )
  const doomed = new Set([...files, ...values].filter((key) => !usedElsewhere.has(key)))
  const doomedTraces = traceKeys.filter((key) => doomed.delete(key))

  const kept = await deleteStoredObjects([...doomed], purging, signal)
  await Promise.all([deleteLiveCopies(runIds), clearAgentTurns(workflowIds), deleteRunJobs(target)])
  return usedElsewhere.size + kept + (await deleteStoredObjects(doomedTraces, purging, signal))
}
