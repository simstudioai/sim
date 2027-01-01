import { addAbortSignal } from 'node:stream'
import { db } from '@sim/db'
import {
  asyncJobs,
  executionLargeValueDependencies,
  executionLargeValueReferences,
  executionLargeValues,
  jobExecutionLogs,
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
import { and, type AnyColumn, eq, inArray, isNull, ne, notInArray, sql } from 'drizzle-orm'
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
import { contentIdsOf, type PurgeTarget, runIdIn } from '@/lib/logs/purge/plan'
import { UPLOAD_SWEEP_EVENT } from '@/lib/logs/purge/upload-sweep-event'
import { isUsingCloudStorage } from '@/lib/uploads/config'
import { executionFolder } from '@/lib/uploads/contexts/execution/utils'
import { isObjectNotFoundError } from '@/lib/uploads/core/errors'
import { listStorageKeyPage, storageCleanupAvailableAt } from '@/lib/uploads/core/prefix-sweep'
import { LOCAL_UPLOAD_METADATA_SUFFIX } from '@/lib/uploads/core/storage-key'
import { deleteFiles, downloadFileStream } from '@/lib/uploads/core/storage-service'
import {
  abortUnfinishedUploads,
  UPLOAD_SESSION_TTL_MS,
  type UploadSessionRecord,
} from '@/lib/uploads/upload-session/service'
import { hasDotSegment, sanitizeFileKey } from '@/lib/uploads/utils/file'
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
    /** Storage can refuse a key with a dot segment, so its object is deleted only when a folder lists it. */
    fileKeys: toArray(run?.files)
      .flatMap((file) => toStringOrNull(toRecord(file).key) ?? [])
      .filter((key) => !hasDotSegment(key)),
  }
}

type ExecutionFolder = Parameters<typeof executionFolder>[0]

/** A path segment that stays inside its folder, which a run id or a recorded key may not. */
function isFolderName(segment: string): boolean {
  return /^[A-Za-z0-9._:-]+$/.test(segment) && segment !== '.' && segment !== '..'
}

/**
 * The folder `key` is stored in, when it names one of `runIds`. Keys once had no `execution/` first. A
 * caller can have made the key up, so it does not say whose object it is.
 */
function runFolderOf(key: string, runIds: ReadonlySet<string>): ExecutionFolder | null {
  const older = key.split('/')
  const folder =
    getExecutionKeyParts(key) ??
    (older.length === 4 && older[0] !== 'execution'
      ? { workspaceId: older[0], workflowId: older[1], executionId: older[2] }
      : null)
  return folder &&
    runIds.has(folder.executionId) &&
    isFolderName(folder.workspaceId) &&
    isFolderName(folder.workflowId)
    ? folder
    : null
}

/** Where the files of `folder` were stored while keys had no `execution/` first. */
const olderExecutionFolder = ({ workspaceId, workflowId, executionId }: ExecutionFolder) =>
  `${workspaceId}/${workflowId}/${executionId}/`

/** Those of `workflowIds` that are in the workspace now. What they stored before a move came along. */
async function findWorkflowsIn(
  workspaceId: string,
  workflowIds: ReadonlySet<string>
): Promise<Set<string>> {
  const found = new Set<string>()
  for (const chunk of chunkArray([...workflowIds], KEY_CHUNK_SIZE)) {
    const workflows = await db
      .select({ id: workflow.id })
      .from(workflow)
      .where(and(inArray(workflow.id, chunk), eq(workflow.workspaceId, workspaceId)))
    for (const { id } of workflows) found.add(id)
  }
  return found
}

/** Those of `keys` that are recorded as files of the workspace. */
async function findFilesRecordedIn(
  workspaceId: string,
  keys: readonly string[]
): Promise<Set<string>> {
  const found = new Set<string>()
  for (const chunk of chunkArray([...keys], KEY_CHUNK_SIZE)) {
    const files = await db
      .select({ key: workspaceFiles.key })
      .from(workspaceFiles)
      .where(
        and(
          inArray(workspaceFiles.key, chunk),
          eq(workspaceFiles.workspaceId, workspaceId),
          eq(workspaceFiles.context, 'execution')
        )
      )
    for (const { key } of files) found.add(key)
  }
  return found
}

async function* archiveText(keys: readonly string[], signal: AbortSignal): AsyncGenerator<string> {
  for (const key of keys) {
    try {
      const archive = await downloadFileStream({ key, context: 'execution' })
      for await (const chunk of addAbortSignal(signal, archive))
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

/** Where `folder` is stored. A local disk has `_` for most punctuation in the names of folders. */
const storedFolder = (folder: string): string =>
  isUsingCloudStorage() ? folder : sanitizeFileKey(folder)

/** The run id in an execution key, as {@link storedFolder} names its folder. */
const storedRunName = (key: AnyColumn) => sql`translate(${runIdIn(key)}, '.:', '__')`

interface RunFolders {
  folders: readonly string[]
  runIds: ReadonlySet<string>
  /** Whose records say which run stored an object. A move brings the records along. */
  workspaceId: string
  signal: AbortSignal
}

/**
 * Lists the objects in a run's folders, and the recorded files among them whose path is not their key.
 *
 * On a local disk the folder of `run_1` is also that of `run.1`, so there the objects of such a run are
 * matched to recorded keys and those of other runs are left out. Throws when an object has no record
 * and another run may have stored it.
 */
async function listRunObjects({
  folders,
  runIds,
  workspaceId,
  signal,
}: RunFolders): Promise<{ keys: string[]; renamedFileKeys: string[] }> {
  const listed = (
    await mapWithConcurrency(
      [...new Set(folders.map(storedFolder))],
      STORAGE_CONCURRENCY,
      (folder) => listFolder(folder, signal)
    )
  ).flat()
  const names = [...runIds].filter((id) => /[._:]/.test(id)).map((id) => id.replace(/[.:]/g, '_'))
  if (isUsingCloudStorage() || names.length === 0) return { keys: listed, renamedFileKeys: [] }

  const [files, values, uploads, runs] = await Promise.all([
    db
      .select({ key: workspaceFiles.key })
      .from(workspaceFiles)
      .where(
        and(
          eq(workspaceFiles.workspaceId, workspaceId),
          eq(workspaceFiles.context, 'execution'),
          inArray(storedRunName(workspaceFiles.key), names)
        )
      ),
    db
      .select({ key: executionLargeValues.key })
      .from(executionLargeValues)
      .where(
        and(
          eq(executionLargeValues.workspaceId, workspaceId),
          inArray(storedRunName(executionLargeValues.key), names)
        )
      ),
    db
      .select({ key: uploadSession.finalKey })
      .from(uploadSession)
      .where(
        and(
          eq(uploadSession.workspaceId, workspaceId),
          inArray(storedRunName(uploadSession.finalKey), names)
        )
      ),
    db
      .select({ id: workflowExecutionLogs.executionId })
      .from(workflowExecutionLogs)
      .where(
        and(
          eq(workflowExecutionLogs.workspaceId, workspaceId),
          inArray(sql`translate(${workflowExecutionLogs.executionId}, '.:', '__')`, names)
        )
      ),
  ])
  const keyAt = new Map(
    [...files, ...values, ...uploads].map(({ key }) => [sanitizeFileKey(key), key])
  )
  const isOwn = (key: string) => Boolean(runFolderOf(key, runIds))
  const shared = runs.some(({ id }) => !runIds.has(id)) || ![...keyAt.values()].every(isOwn)
  const keys = listed.flatMap((path) => {
    const sidecar = path.endsWith(LOCAL_UPLOAD_METADATA_SUFFIX) ? LOCAL_UPLOAD_METADATA_SUFFIX : ''
    const key = keyAt.get(path.slice(0, path.length - sidecar.length))
    if (key) return isOwn(key) ? `${key}${sidecar}` : []
    if (shared) throw new Error('A stored object could belong to another run')
    return path
  })
  return { keys, renamedFileKeys: files.map(({ key }) => key).filter(isOwn) }
}

const deleteFileRows = (keys: readonly string[]) =>
  db
    .delete(workspaceFiles)
    .where(and(inArray(workspaceFiles.key, [...keys]), eq(workspaceFiles.context, 'execution')))

/**
 * Deletes the upload records of the files at `keys`. A link signed for an upload outlives its record
 * and could write the file again, so the upload's own folder is swept once the link has expired. A
 * transfer that began before then may still be running, so it is swept again a day later.
 */
async function deleteUploadRows(keys: readonly string[]): Promise<void> {
  await db.transaction(async (tx) => {
    const uploads = await tx
      .delete(uploadSession)
      .where(inArray(uploadSession.finalKey, [...keys]))
      .returning({ key: uploadSession.finalKey, createdAt: uploadSession.createdAt })
    const unsettledSince = Date.now() - UPLOAD_SESSION_TTL_MS
    const sweeps = uploads
      .filter(({ createdAt }) => createdAt.getTime() > unsettledSince)
      .map(({ key }) => ({ folder: storedFolder(key.slice(0, key.lastIndexOf('/') + 1)) }))
    for (const availableAt of [
      storageCleanupAvailableAt(),
      new Date(Date.now() + UPLOAD_SESSION_TTL_MS),
    ])
      await enqueueOutboxEvents(tx, UPLOAD_SWEEP_EVENT, sweeps, { availableAt })
  })
}

interface DeleteObjectsOptions {
  purging: readonly string[]
  /** Files whose rows are kept, for a retry that could not find the file or its run without them. */
  keepRowsOf: ReadonlySet<string>
  signal: AbortSignal
}

/**
 * Deletes the objects at `keys` with their file and upload rows, except stored values that something
 * outside `purging` uses. Returns the keys it kept. Repeating it is safe.
 *
 * A file's row goes before its object, since a retry finds the file by its object. A stored value's
 * row goes after: should nobody retry, log retention finds the object through that row.
 */
async function deleteStoredObjects(
  keys: readonly string[],
  { purging, keepRowsOf, signal }: DeleteObjectsOptions
): Promise<string[]> {
  const kept: string[] = []
  for (const chunk of chunkArray([...keys], KEY_CHUNK_SIZE)) {
    const used = await claimUnusedLargeValues(chunk, purging)
    kept.push(...used)
    const doomed = chunk.filter((key) => !used.has(key))
    const spentRows = doomed.filter((key) => !keepRowsOf.has(key))
    await deleteFileRows(spentRows.filter((key) => !parseLargeValueStorageKey(key)))
    await deleteUploadRows(doomed)
    const { failed } = await deleteFiles(doomed, 'execution', signal)
    signal.throwIfAborted()
    if (failed.length > 0)
      throw new Error(`Could not delete ${failed.length} stored objects: ${failed[0].error}`)
    await deleteFileRows(spentRows)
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
  /** Every run being purged together, and its resumes, so that values only they share can go. */
  purging: readonly string[]
  /** Clears what the purged runs left in the agent turns of these workflows. */
  clearAgentTurns: (workflowIds: Iterable<string>) => Promise<void>
  /** The uploads for any run in `purging` that never completed. */
  unfinishedUploads: readonly UploadSessionRecord[]
  signal: AbortSignal
}

export interface PurgedContent {
  /** How many stored values stay because something else uses them. */
  keptValueCount: number
  /** Deleted files whose rows still have to go, with the run's own. */
  fileKeys: string[]
}

/**
 * Deletes what a run stored beyond its own rows: its files, stored values and trace, with the rows
 * that name them, its copies in Redis, and what background jobs and agents kept of it. Throws when
 * any of it could not be deleted. The run's own rows must outlive this call, because they and the
 * trace, which goes last, are how a retry finds the rest.
 */
export async function purgeRunContent(
  target: PurgeTarget,
  { purging, clearAgentTurns, unfinishedUploads, signal }: PurgeContentOptions
): Promise<PurgedContent> {
  const { runId } = target
  if (!isFolderName(runId)) throw new Error('Run id cannot name a storage folder')
  const run = await readRecordedRun(target)
  const resumes = target.pauses.flatMap(({ workflowId, resumedAs }) =>
    resumedAs ? { workflowId, executionId: resumedAs } : []
  )
  const runIds = new Set(contentIdsOf(target))
  const values = await loadStoredValues(runIds, target.workspaceId)

  const traceRef = run.executionData[TRACE_STORE_REF_KEY]
  let traceKeys: string[] = []
  if (isLargeValueRef(traceRef) && traceRef.key) traceKeys = [traceRef.key]
  /** Which stored value is the trace was lost with the log, so each of the run's own may be it. */
  if (target.kind === 'unlogged') traceKeys = [...values].filter((key) => runFolderOf(key, runIds))

  const workflowIds = new Set(
    await findChildWorkflowIds(
      traceKeys.length > 0 ? archiveText(traceKeys, signal) : [JSON.stringify(run.executionData)],
      signal
    )
  )
  if (run.workflowId) workflowIds.add(run.workflowId)
  for (const pause of target.pauses) workflowIds.add(pause.workflowId)
  for (const workflowId of target.workflowIds) workflowIds.add(workflowId)

  /** The log lists every file a caller named in the run's input, whoever stored it. */
  const listed = [...traceKeys, ...run.fileKeys].flatMap((key) => {
    const folder = runFolderOf(key, runIds)
    return folder ? { key, folder } : []
  })
  const [ownWorkflowIds, recordedKeys] = await Promise.all([
    findWorkflowsIn(
      target.workspaceId,
      new Set([...workflowIds, ...listed.map(({ folder }) => folder.workflowId)])
    ),
    findFilesRecordedIn(
      target.workspaceId,
      listed.map(({ key }) => key)
    ),
  ])
  /** What a workflow stored before it moved here stays under the workspace it left. */
  const isOwnFolder = (folder: Pick<ExecutionFolder, 'workspaceId' | 'workflowId'>) =>
    folder.workspaceId === target.workspaceId || ownWorkflowIds.has(folder.workflowId)
  const ownListedKeys = listed
    .filter(({ key, folder }) => recordedKeys.has(key) || isOwnFolder(folder))
    .map(({ key }) => key)
  const keyFolders = [...values, ...target.fileKeys, ...ownListedKeys].flatMap(
    (key) => runFolderOf(key, runIds) ?? []
  )
  for (const { workflowId } of keyFolders) workflowIds.add(workflowId)

  const uploadKeys = await abortUnfinishedUploads(
    unfinishedUploads.filter(({ finalKey }) => {
      const folder = runFolderOf(finalKey, runIds)
      return folder !== null && isOwnFolder(folder)
    })
  )
  const workspaceIds = new Set([
    target.workspaceId,
    ...keyFolders.map(({ workspaceId }) => workspaceId),
  ])
  const folders = [...workspaceIds].flatMap((workspaceId) =>
    [...[...workflowIds].map((workflowId) => ({ workflowId, executionId: runId })), ...resumes]
      .map((part) => ({ workspaceId, ...part }))
      .filter(isOwnFolder)
  )
  const stored = await listRunObjects({
    folders: [...folders, ...keyFolders].flatMap((folder) => [
      executionFolder(folder),
      olderExecutionFolder(folder),
    ]),
    runIds,
    workspaceId: target.workspaceId,
    signal,
  })
  const rowsToKeep = new Set([...target.fileKeys, ...stored.renamedFileKeys])

  const files = new Set([
    ...stored.keys,
    ...stored.renamedFileKeys,
    ...uploadKeys,
    ...target.fileKeys,
    ...ownListedKeys,
  ])
  const usedElsewhere = await findKeysUsedElsewhere(
    [...files].filter((key) => !values.has(key)),
    target.workspaceId,
    purging
  )
  const doomed = new Set([...files, ...values].filter((key) => !usedElsewhere.has(key)))
  const doomedTraces = traceKeys.filter((key) => doomed.delete(key))

  const options = { purging, keepRowsOf: rowsToKeep, signal }
  const kept = await deleteStoredObjects([...doomed], options)
  await Promise.all([
    deleteLiveCopies(runIds),
    clearAgentTurns(ownWorkflowIds),
    deleteRunJobs(target),
  ])
  const keptTraces = await deleteStoredObjects(doomedTraces, options)
  const keptKeys = new Set([...usedElsewhere, ...kept, ...keptTraces])
  return {
    keptValueCount: keptKeys.size,
    fileKeys: [...rowsToKeep].filter((key) => !keptKeys.has(key)),
  }
}
