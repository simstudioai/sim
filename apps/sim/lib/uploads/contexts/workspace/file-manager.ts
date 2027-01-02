/**
 * Workspace file storage system
 * Files uploaded at workspace level persist indefinitely and are accessible across all workflows
 */

import { randomBytes } from 'crypto'
import { db } from '@sim/db'
import {
  displaySegmentKey,
  folder,
  permissions,
  uploadSession,
  user,
  workspace,
  workspaceFileLastUsed,
  type WorkspaceFileRow,
  workspaceFiles,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import {
  describeError,
  getErrorMessage,
  getPostgresConstraintName,
  getPostgresErrorCode,
  isPostgresCommitRejection,
} from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import { omit } from '@sim/utils/object'
import { escapeLikePattern, escapeRegExp } from '@sim/utils/string'
import {
  and,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  or,
  type SQL,
  sql,
  type SQLWrapper,
} from 'drizzle-orm'
import type { ShareRecord } from '@/lib/api/contracts/public-shares'
import type { V2FileSortBy } from '@/lib/api/contracts/v2/files'
import {
  type CursorKey,
  encodeKeyset,
  INVALID_CURSOR_MESSAGE,
  keysetAfter,
  type KeysetKey,
  keysetOrderBy,
  type ListSortOrder,
  numberKey,
  preciseTimestampText,
  resumableTimestampKey,
  searchFilter,
  textKey,
} from '@/lib/api/list-query'
import {
  lockWorkspaceStorageForMutationInTx,
  maybeNotifyStorageLimitForBillingContext,
  prepareFileAccountingInTx,
} from '@/lib/billing/storage'
import {
  CollabDocStateConflictError,
  type PreparedCollabDocState,
  saveCollabDocStateInTx,
} from '@/lib/collab-doc/state'
import { getUserFacingErrorMessage } from '@/lib/core/errors/database-query-error'
import { asOrchestrationError, OrchestrationError } from '@/lib/core/orchestration/types'
import { generateRequestId } from '@/lib/core/utils/request'
import { generateRestoreName } from '@/lib/core/utils/restore-name'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { MAX_FOLDERS_PER_WORKSPACE } from '@/lib/folders/constants'
import { buildFolderPath, parseFolderPath } from '@/lib/folders/paths'
import { loadActiveFolderPathIndex, resolveFolderPathFromIndex } from '@/lib/folders/queries'
import type { FolderIdScope } from '@/lib/folders/scope'
import { normalizeVfsSegment } from '@/lib/mothership/vfs/normalize-segment'
import { canonicalWorkspaceFilePath } from '@/lib/mothership/vfs/path-utils'
import { lockWorkspaceProject } from '@/lib/projects/membership'
import { notifyWorkspaceFilesChanged } from '@/lib/realtime/notify'
import { getServePathPrefix } from '@/lib/uploads'
import type { WorkspaceFileFolderRecord } from '@/lib/uploads/contexts/workspace/file-folder-manager'
import {
  assertFileFolderTarget,
  assertWorkspaceFileFolderTarget,
  buildWorkspaceFileFolderPathMap,
  fileNameExistsInWorkspaceFolder,
  findWorkspaceFileFolderIdByPath,
  getWorkspaceFileFolderPath,
  listFileFolders,
  listWorkspaceFileFolders,
  loadActiveFileFolderPathIndex,
  normalizeWorkspaceFileItemName,
  resolveFileFolderTarget,
  resolveWorkspaceFileFolderTarget,
  workspaceFileNameFolderCondition,
} from '@/lib/uploads/contexts/workspace/file-folder-manager'
import {
  applyWorkspaceFileSecretProvenancePolicyInTx,
  EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE,
  initializeWorkspaceFileSecretProvenanceInTx,
  replaceWorkspaceFileSecretProvenanceInTx,
  snapshotWorkspaceFileSecretProvenanceInTx,
  type WorkspaceFileSecretProvenance,
  type WorkspaceFileSecretProvenancePolicy,
} from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import {
  cancelWorkspaceFileStorageCleanupInTx,
  enqueueWorkspaceFileStorageCleanups,
  processWorkspaceFileStorageCleanupsNow,
} from '@/lib/uploads/contexts/workspace/file-storage-cleanup-outbox'
import {
  currentWorkspaceFileVersionNumberSql,
  deleteWorkspaceFileVersionInTx,
  isVersionHeadCurrent,
  listWorkspaceFileVersionKeysInTx,
  loadWorkspaceFileVersionHead,
  recordWorkspaceFileVersionInTx,
  type WorkspaceFileVersionDeletion,
  type WorkspaceFileVersionWrite,
} from '@/lib/uploads/contexts/workspace/file-version-store'
import { buildStorageKeySegment } from '@/lib/uploads/core/storage-key'
import {
  deleteFile,
  downloadFile,
  hasCloudStorage,
  headObject,
  uploadFile,
} from '@/lib/uploads/core/storage-service'
import { finishFileContentEffects } from '@/lib/uploads/server/content-effects'
import {
  CONTENT_CHECK_BYTES,
  refusedFileContent,
  refusedFileName,
} from '@/lib/uploads/server/content-policy'
import { enqueueFileLiveDocReconciliation } from '@/lib/uploads/server/live-doc-outbox'
import { getWorkspaceFileSize, MAX_WORKSPACE_FILE_SIZE } from '@/lib/uploads/shared/types'
import {
  getVerifiedUploadSessionObject,
  type UploadSessionRecord,
} from '@/lib/uploads/upload-session/service'
import { getFileExtension, isMarkdownFile } from '@/lib/uploads/utils/file'
import type { ServableFile } from '@/lib/uploads/utils/file.server'
import {
  decodeVfsPathSegments,
  decodeVfsReferenceSegments,
  displaySegmentPattern,
  normalizeDisplaySegment,
  VfsPathError,
} from '@/lib/vfs/path'
import type { FileBrowserSize, FileBrowserType } from '@/lib/workspace-files/browser'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { lockFileDirectories } from '@/lib/workspace-files/locks'
import {
  OWNED_FILE_CONTEXTS,
  type OwnedFileContext,
  ownedFileKind,
  type OwnedFileNamespace,
  parseOwnedFileReference,
} from '@/lib/workspace-files/owned-files'
import {
  type EditableFileOwner,
  editableFileOwnerColumns,
  matchesFileOwner,
  resolveFileOwner,
} from '@/lib/workspace-files/ownership'
import { fileFolderOwnerCondition, fileOwnerCondition } from '@/lib/workspace-files/ownership-query'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'
import {
  MAX_SIM_PAGE_UPLOAD_SNIFF_BYTES,
  restoreSimPageSourceBuffer,
} from '@/lib/workspace-files/page-source-embed'
import {
  contentWritableWorkspaceFileContextCondition,
  workspaceFileFolderIdCondition,
  workspaceFileFolderKey,
  workspaceFileFolderScopeCondition,
  workspaceFileKindCondition,
  workspaceFileSizeCondition,
  workspaceFileTypeLabelExpression,
} from '@/lib/workspace-files/query-scope'
import { getWorkspaceWithOwner } from '@/lib/workspaces/permissions/utils'
import { isUuid } from '@/executor/constants'
import type { UserFile } from '@/executor/types'

const logger = createLogger('WorkspaceFileStorage')

type WorkspaceFileScope = 'active' | 'archived' | 'all'

/**
 * An {@link OrchestrationError} so every surface reaches 409 by class rather than by
 * searching the message for "already exists". Carries the inherited `code: 'conflict'`;
 * the old `'FILE_EXISTS'` discriminator had no readers.
 */
export class FileConflictError extends OrchestrationError {
  constructor(name: string) {
    super('conflict', `A file named "${name}" already exists in this workspace`)
    this.name = 'FileConflictError'
  }
}

export interface WorkspaceFileRecord {
  id: string
  workspaceId: string
  name: string
  key: string
  path: string // Full serve path including storage type
  url?: string // Presigned URL for external access (optional, regenerated as needed)
  size: number
  type: string
  /** Intrinsic image pixel dimensions, populated lazily on first view. Null/absent for non-images. */
  width?: number | null
  height?: number | null
  uploadedBy: string
  folderId?: string | null
  folderPath?: string | null
  deletedAt?: Date | null
  uploadedAt: Date
  updatedAt: Date
  /**
   * Content-scoped version (see the `content_updated_at` column): advances only on content writes, never
   * on metadata. The collab persist's optimistic-concurrency validator. Optional on the DTO because
   * display/mothership constructors don't carry it — the real DB mapper (the only source seed/persist
   * read) always populates it from the NOT NULL column.
   */
  contentUpdatedAt?: Date | null
  /** When the content was last returned to a person or an agent, at most once a day (`lib/content-use`). */
  lastUsedAt?: Date | null
  /** Pass-through to `downloadFile` when not default `workspace` (e.g. chat mothership uploads). */
  storageContext?: 'workspace' | 'mothership'
  /**
   * Set on chat uploads (`context = 'mothership'`), which the VFS addresses as
   * `uploads/<name>` rather than `files/…`, and on owned files, addressed under their owner's
   * namespace (`tests/…`, `changelog/…`); `name` then carries the name in that namespace.
   */
  vfsNamespace?: 'uploads' | OwnedFileNamespace
  /** Public share state, attached at the API boundary. `null` when never shared. */
  share?: ShareRecord | null
}

/** A file record paired with the version number of the content it describes. */
export interface VersionedWorkspaceFileRecord extends WorkspaceFileRecord {
  currentVersion: number
}

/** Shared file metadata never substitutes an environment ID for its owning Project. */
export interface OwnedFileRecord<O extends EditableFileOwner = EditableFileOwner> extends Omit<
  WorkspaceFileRecord,
  'workspaceId' | 'storageContext' | 'vfsNamespace'
> {
  owner: O
  folderId: string | null
  folderPath: string | null
}

export interface UploadedWorkspaceFileRecord extends WorkspaceFileRecord {
  url: string
  context: 'workspace'
  folderId: string | null
  folderPath: string | null
  deletedAt: Date | null
}

export interface ActiveWorkspaceFileContext {
  fileId: string
  /** `workspace_files.context`: an owned file's context makes it follow its owner's policy. */
  fileContext: string
  workspaceId: string
  workspaceOrganizationId: string | null
  allowPersonalApiKeys: boolean
  billedAccountUserId: string
}

export interface WorkspaceFileLifecycleContext extends ActiveWorkspaceFileContext {
  deletedAt: Date | null
}

export interface ActiveWorkspaceContext {
  workspaceId: string
  workspaceOrganizationId: string | null
  allowPersonalApiKeys: boolean
  billedAccountUserId: string
}

interface ListWorkspaceFilesOptions {
  scope?: WorkspaceFileScope
  folders?: WorkspaceFileFolderRecord[]
  hydrateFolderPaths?: boolean
  /** Propagate storage errors when an incomplete list would be unsafe. */
  throwOnError?: boolean
}

/**
 * Workspace file key pattern: workspace/{workspaceId}/{timestamp}-{random}-{filename}
 */
const WORKSPACE_KEY_PATTERN = /^workspace\/([a-f0-9-]{36})\/(\d+)-([a-z0-9]+)-(.+)$/

/**
 * Check if a key matches workspace file pattern
 * Format: workspace/{workspaceId}/{timestamp}-{random}-{filename}
 */
function matchesWorkspaceFilePattern(key: string): boolean {
  if (!key || key.startsWith('/api/') || key.startsWith('http')) {
    return false
  }
  return WORKSPACE_KEY_PATTERN.test(key)
}

/**
 * Parse workspace file key to extract workspace ID
 * Format: workspace/{workspaceId}/{timestamp}-{random}-{filename}
 * @returns workspaceId if key matches pattern, null otherwise
 */
function parseWorkspaceFileKey(key: string): string | null {
  if (!matchesWorkspaceFilePattern(key)) {
    return null
  }

  const match = key.match(WORKSPACE_KEY_PATTERN)
  if (!match) {
    return null
  }

  const workspaceId = match[1]
  return isUuid(workspaceId) ? workspaceId : null
}

/**
 * Generate workspace-scoped storage key with explicit prefix
 * Format: workspace/{workspaceId}/{timestamp}-{random}-{filename}
 */
export function generateWorkspaceFileKey(workspaceId: string, fileName: string): string {
  const timestamp = Date.now()
  const random = randomBytes(8).toString('hex')
  return `workspace/${workspaceId}/${buildStorageKeySegment(`${timestamp}-${random}-`, fileName)}`
}

/**
 * Numbered ` (n)` candidates probed before falling back to a random suffix. Keeps
 * the familiar `a (1).pdf` naming for the common case while bounding every
 * allocation to a fixed number of point lookups however many copies exist.
 */
const MAX_NUMBERED_COPY_SUFFIX = 20
const MAX_UPLOAD_UNIQUE_RETRIES = 8

interface WorkspaceFileMetadataInsert {
  id: string
  key: string
  userId: string
  workspaceId: string
  folderId: string | null
  originalName: string
  contentType: string
  size: number
  context?: 'workspace' | OwnedFileContext
}

/**
 * Attempts one active workspace-file insert and reports the row that this call
 * created. Conflict losers receive `undefined` and must inspect the active key
 * in the same transaction before deciding whether the operation is idempotent.
 * Locks the workspace row first so the insert follows the storage lock order.
 */
async function insertFileMetadataInTx(
  tx: DbOrTx,
  owner: EditableFileOwner,
  metadata: Omit<WorkspaceFileMetadataInsert, 'workspaceId'>
): Promise<WorkspaceFileRow | undefined> {
  if (owner.entityType === 'workspace')
    await lockWorkspaceStorageForMutationInTx(tx, owner.entityId)
  const now = new Date()
  const [inserted] = await tx
    .insert(workspaceFiles)
    .values({
      ...omit(metadata, ['size', 'context']),
      ...editableFileOwnerColumns(owner),
      sizeBytes: metadata.size,
      context: metadata.context ?? owner.entityType,
      displayName: metadata.originalName,
      deletedAt: null,
      uploadedAt: now,
      updatedAt: now,
      contentUpdatedAt: now,
    })
    .onConflictDoNothing()
    .returning()
  return inserted
}

async function insertWorkspaceFileMetadataInTx(
  tx: DbOrTx,
  metadata: WorkspaceFileMetadataInsert
): Promise<WorkspaceFileRow | undefined> {
  return insertFileMetadataInTx(
    tx,
    { entityType: 'workspace', entityId: metadata.workspaceId },
    omit(metadata, ['workspaceId'])
  )
}

class WorkspaceFileRegistrationConflictError extends Error {
  constructor(key: string) {
    super(`Storage key ${key} is already registered to a different workspace file operation`)
  }
}

/**
 * Reads metadata by upload-operation key across its full lifecycle, preferring an active row.
 */
async function findWorkspaceFileByRegistrationKey(
  executor: DbOrTx,
  key: string
): Promise<WorkspaceFileRow | undefined> {
  const files = await executor
    .select()
    .from(workspaceFiles)
    .where(eq(workspaceFiles.key, key))
    .orderBy(sql`${workspaceFiles.deletedAt} IS NULL DESC`)
    .limit(1)
  return files[0]
}

/**
 * Reads one workspace file for a lifecycle transition, including archived rows.
 */
async function findWorkspaceFileForLifecycle(
  executor: DbOrTx,
  workspaceId: string,
  fileId: string
): Promise<WorkspaceFileRow | undefined> {
  const [file] = await executor
    .select()
    .from(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.id, fileId),
        eq(workspaceFiles.workspaceId, workspaceId),
        eq(workspaceFiles.context, 'workspace')
      )
    )
    .limit(1)
  return file
}

/**
 * Confirms that a key belongs to the same upload-session
 * operation. The generated storage key is the operation identity; immutable
 * ownership and object attributes prevent unrelated callers from reusing it.
 */
function isSameWorkspaceFileRegistration(
  file: WorkspaceFileRow,
  params: {
    workspaceId: string
    userId: string
    key: string
    contentType: string
    size: number
  }
): boolean {
  return (
    file.key === params.key &&
    file.workspaceId === params.workspaceId &&
    file.userId === params.userId &&
    file.context === 'workspace' &&
    file.contentType === params.contentType &&
    getWorkspaceFileSize(file) === params.size
  )
}

/**
 * Removes a blob whose metadata transaction failed. Cleanup is intentionally
 * outside the database transaction and never masks the finalization error.
 */
async function cleanupWorkspaceStorageObject(key: string, reason: string): Promise<void> {
  try {
    await deleteFile({ key, context: 'workspace' })
  } catch (error) {
    logger.error(`Failed to clean up workspace object after ${reason}`, error)
  }
}

/** Splits a name where {@link withCopySuffix} inserts its ` (n)`: before the last extension. */
function copySuffixParts(fileName: string): { stem: string; extension: string } {
  const lastDot = fileName.lastIndexOf('.')
  const hasExtension = lastDot > 0 && lastDot < fileName.length - 1
  return hasExtension
    ? { stem: fileName.slice(0, lastDot), extension: fileName.slice(lastDot) }
    : { stem: fileName, extension: '' }
}

/**
 * Inserts ` (n)` before the last extension (e.g. `a.pdf` → `a (1).pdf`), or appends for names without.
 */
function withCopySuffix(fileName: string, n: number | string): string {
  const { stem, extension } = copySuffixParts(fileName)
  return `${stem} (${n})${extension}`
}

/**
 * Picks a display name that does not collide with an active workspace file (`original_name`).
 *
 * Tries the base name, then `name (1)` … `name (20)`, then a random short-id suffix. The
 * result is a hint: the unique index stays the authority, and callers retry on 23505.
 */
export async function allocateUniqueWorkspaceFileName(
  workspaceId: string,
  baseName: string,
  folderId?: string | null
): Promise<string> {
  if (!(await fileExistsInWorkspace(workspaceId, baseName, folderId))) {
    return baseName
  }
  for (let n = 1; n <= MAX_NUMBERED_COPY_SUFFIX; n++) {
    const candidate = withCopySuffix(baseName, n)
    if (!(await fileExistsInWorkspace(workspaceId, candidate, folderId))) {
      return candidate
    }
  }
  return withCopySuffix(baseName, generateShortId(8))
}

export interface StagedFileContent {
  readonly owner: Readonly<EditableFileOwner>
  readonly key: string
  readonly name: string
  readonly size: number
  readonly contentType: string
  readonly contentHash: string | null
}

const stagedFileContents = new WeakSet<StagedFileContent>()
const adoptedUploadContents = new WeakSet<StagedFileContent>()
/** The scheduled cleanup of content staged with `deleteIfAbandoned`, which its commit takes back. */
const abandonedContentCleanups = new WeakMap<StagedFileContent, string>()

/** Long after any process that staged content could still commit it. */
const STAGED_CONTENT_ABANDONED_AFTER_MS = 6 * 60 * 60 * 1000

export interface PlannedFileIdentity {
  readonly id: string
}

const plannedFileOwners = new WeakMap<PlannedFileIdentity, Readonly<EditableFileOwner>>()

/** Reserves an in-process destination identity so a compound copy can rewrite selected references. */
export function planFileIdentity(owner: EditableFileOwner): PlannedFileIdentity {
  const identity = Object.freeze({ id: `wf_${generateShortId()}` })
  plannedFileOwners.set(identity, Object.freeze({ ...owner }))
  return identity
}

/** Adopts verified session bytes without making generic staging cleanup their owner. */
export function adoptVerifiedUploadSession(
  session: UploadSessionRecord,
  owner: EditableFileOwner
): StagedFileContent {
  const object = getVerifiedUploadSessionObject(session)
  if (
    owner.entityType !== 'project' ||
    object.purpose !== 'project_file' ||
    object.projectId !== owner.entityId ||
    object.workspaceId !== null ||
    object.storageContext !== 'project' ||
    !object.finalKey.startsWith(`project/${owner.entityId}/`)
  )
    throw new Error('Verified upload does not belong to this file owner')
  const staged = Object.freeze({
    owner: Object.freeze({ ...owner }),
    key: object.finalKey,
    name: normalizeWorkspaceFileItemName(object.fileName, 'File'),
    size: object.fileSize,
    contentType: object.contentType,
    contentHash: null,
  })
  stagedFileContents.add(staged)
  adoptedUploadContents.add(staged)
  return staged
}

/** Writes private bytes before the owner-authorized metadata transaction begins. */
export async function stageFileContent(args: {
  owner: EditableFileOwner
  userId: string
  name: string
  contentType: string
  content: Buffer
  folderId?: string | null
  /** What the stored object is called where the file's own name should not show; its name by default. */
  storageName?: string
  /**
   * Deletes the object hours later unless `commitFileCreateInTx` or `commitFileContentInTx` took
   * it, so that nothing is left behind by a process that died in between.
   */
  deleteIfAbandoned?: boolean
  /** Bytes of a file Sim already stores, being copied or restored; they keep working as they are. */
  copiedFromStoredFile?: boolean
  signal?: AbortSignal
}): Promise<StagedFileContent> {
  args.signal?.throwIfAborted()
  const name = normalizeWorkspaceFileItemName(args.name, 'File')
  const refusal = args.copiedFromStoredFile
    ? null
    : refusedFileContent(name, args.content.subarray(0, CONTENT_CHECK_BYTES), args.contentType)
  if (refusal) throw new OrchestrationError('validation', refusal)
  const owner = Object.freeze({ ...args.owner })
  const storageName = args.storageName ?? name
  const key =
    owner.entityType === 'workspace'
      ? generateWorkspaceFileKey(owner.entityId, storageName)
      : `project/${owner.entityId}/${buildStorageKeySegment(`${Date.now()}-${generateShortId(16)}-`, storageName)}`
  const staged = Object.freeze({
    owner,
    key,
    name,
    size: args.content.length,
    contentType: args.contentType,
    contentHash: sha256Hex(args.content),
  })
  if (args.deleteIfAbandoned) {
    const [cleanupId] = await enqueueWorkspaceFileStorageCleanups(db, [key], owner.entityType, {
      availableAt: new Date(Date.now() + STAGED_CONTENT_ABANDONED_AFTER_MS),
    })
    abandonedContentCleanups.set(staged, cleanupId)
  }
  stagedFileContents.add(staged)
  try {
    const uploaded = await uploadFile({
      file: args.content,
      fileName: key,
      contentType: args.contentType,
      context: owner.entityType,
      preserveKey: true,
      customKey: key,
      metadata: {
        originalName: storageName,
        uploadedAt: new Date().toISOString(),
        purpose: owner.entityType,
        userId: args.userId,
        entityType: owner.entityType,
        entityId: owner.entityId,
        ...(owner.entityType === 'workspace' ? { workspaceId: owner.entityId } : {}),
        ...(args.folderId ? { folderId: args.folderId } : {}),
      },
      persistMetadata: false,
      signal: args.signal,
    })
    if (uploaded.key !== key) throw new Error('Storage returned an unexpected file key')
  } catch (error) {
    await discardStagedFileContent(staged)
    throw error
  }
  return staged
}

function assertStagedFileOwner(owner: EditableFileOwner, staged: StagedFileContent) {
  if (
    !stagedFileContents.has(staged) ||
    owner.entityType !== staged.owner.entityType ||
    owner.entityId !== staged.owner.entityId ||
    !staged.key.startsWith(`${owner.entityType}/${owner.entityId}/`)
  ) {
    throw new Error('Staged file content does not belong to this owner')
  }
}

/** Keeps the staged object for the file this transaction gives it to. */
async function keepStagedFileContentInTx(
  tx: DbTransaction,
  staged: StagedFileContent
): Promise<void> {
  const cleanupId = abandonedContentCleanups.get(staged)
  if (cleanupId && !(await cancelWorkspaceFileStorageCleanupInTx(tx, cleanupId)))
    throw new Error('Staged file content was abandoned before it was committed')
}

/** Discards definitely uncommitted bytes without replacing the operation's original failure. */
export async function discardStagedFileContent(staged: StagedFileContent): Promise<void> {
  assertStagedFileOwner(staged.owner, staged)
  if (adoptedUploadContents.has(staged))
    throw new Error('Staged bytes are owned by their upload session')
  let events: string[]
  try {
    events = await db.transaction(async (tx) => {
      const cleanupId = abandonedContentCleanups.get(staged)
      if (cleanupId) await cancelWorkspaceFileStorageCleanupInTx(tx, cleanupId)
      return enqueueWorkspaceFileStorageCleanups(tx, [staged.key], staged.owner.entityType)
    })
  } catch (error) {
    logger.warn('Staged cleanup could not be persisted; attempting direct deletion', {
      owner: staged.owner,
      key: staged.key,
      error: describeError(error),
    })
    try {
      await deleteFile({ key: staged.key, context: staged.owner.entityType })
    } catch (cleanupError) {
      logger.error('Uncommitted file content could not be deleted or queued for cleanup', {
        owner: staged.owner,
        key: staged.key,
        error: describeError(cleanupError),
      })
    }
    return
  }
  await processWorkspaceFileStorageCleanupsNow(events, {
    owner: staged.owner,
    reason: 'content commit failed',
  })
}

/** Discards known rollbacks while retaining bytes whose COMMIT outcome is uncertain. */
async function finalizeStagedFileContent<T>(
  staged: StagedFileContent,
  prepare: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  let preparedForCommit = false
  try {
    return await db.transaction(async (tx) => {
      const result = await prepare(tx)
      preparedForCommit = true
      return result
    })
  } catch (error) {
    if (preparedForCommit && !isPostgresCommitRejection(error)) {
      logger.error(
        'File commit outcome is uncertain; retaining staged content for reconciliation',
        {
          owner: staged.owner,
          key: staged.key,
          error: describeError(error),
        }
      )
    } else {
      await discardStagedFileContent(staged)
    }
    throw error
  }
}

/** Commits new canonical metadata and provenance under the owner's directory lock. */
export async function commitFileCreateInTx(
  tx: DbTransaction,
  args: {
    owner: EditableFileOwner
    staged: StagedFileContent
    userId: string
    /** The file's name where it is decided after the bytes were staged; theirs by default. */
    name?: string
    folderId?: string | null
    folderPath?: string
    exactName?: boolean
    identity?: PlannedFileIdentity
    secretProvenance?: WorkspaceFileSecretProvenance
  }
): Promise<WorkspaceFileRow> {
  assertStagedFileOwner(args.owner, args.staged)
  if (args.identity) {
    const plannedOwner = plannedFileOwners.get(args.identity)
    if (
      plannedOwner?.entityType !== args.owner.entityType ||
      plannedOwner.entityId !== args.owner.entityId
    )
      throw new Error('Planned file identity does not belong to this owner')
  }
  if (args.owner.entityType === 'workspace') await lockWorkspaceProject(tx, args.owner.entityId)
  await lockFileDirectories(tx, [args.owner])
  const folderId =
    args.folderPath === undefined
      ? await assertFileFolderTarget(args.owner, args.folderId, tx)
      : ((await resolveFileFolderTarget(args.owner, args, tx))?.id ?? null)
  const exists = async (name: string) => {
    const [row] = await tx
      .select({ id: workspaceFiles.id })
      .from(workspaceFiles)
      .where(
        and(
          fileOwnerCondition(args.owner),
          eq(workspaceFiles.originalName, name),
          workspaceFileNameFolderCondition(folderId),
          isNull(workspaceFiles.deletedAt)
        )
      )
      .limit(1)
    return Boolean(row)
  }
  const requestedName =
    args.name === undefined ? args.staged.name : normalizeWorkspaceFileItemName(args.name, 'File')
  let name = requestedName
  if (await exists(name)) {
    if (args.exactName) throw new FileConflictError(name)
    let suffix = 1
    do {
      name = withCopySuffix(
        requestedName,
        suffix <= MAX_NUMBERED_COPY_SUFFIX ? suffix : generateShortId(8)
      )
      suffix += 1
    } while (suffix <= MAX_NUMBERED_COPY_SUFFIX + 2 && (await exists(name)))
  }
  const inserted = await insertFileMetadataInTx(tx, args.owner, {
    id: args.identity?.id ?? `wf_${generateShortId()}`,
    key: args.staged.key,
    userId: args.userId,
    folderId,
    originalName: name,
    contentType: args.staged.contentType,
    size: args.staged.size,
  })
  if (!inserted) throw new FileConflictError(name)
  await keepStagedFileContentInTx(tx, args.staged)
  if (args.secretProvenance) {
    await replaceWorkspaceFileSecretProvenanceInTx(
      tx,
      inserted.id,
      inserted.contentUpdatedAt,
      args.secretProvenance
    )
  }
  return inserted
}

/**
 * Upload a file to workspace-scoped storage
 */
export async function uploadWorkspaceFile(
  workspaceId: string,
  userId: string,
  fileBuffer: Buffer,
  fileName: string,
  contentType: string,
  options?: {
    folderId?: string | null
    folderPath?: string
    exactName?: boolean
    secretProvenance?: WorkspaceFileSecretProvenance
    notifyWorkspaceChange?: boolean
  }
): Promise<UploadedWorkspaceFileRecord> {
  logger.info(`Uploading workspace file: ${fileName} for workspace ${workspaceId}`)

  if (options?.folderId !== undefined && options.folderPath !== undefined) {
    throw new OrchestrationError('validation', 'Specify either folderId or folderPath, not both')
  }

  let folderId: string | null
  let folderPath: string | null
  if (options?.folderPath !== undefined) {
    const folderPathSegments = parseFolderPath(options.folderPath)
    const folderIndex = await loadActiveFolderPathIndex(workspaceId, 'file')
    const resolvedFolderId = resolveFolderPathFromIndex(folderIndex, options.folderPath)
    if (resolvedFolderId === undefined) {
      throw new OrchestrationError('not_found', 'Target folder not found')
    }
    folderId = resolvedFolderId
    folderPath = resolvedFolderId ? folderPathSegments.join('/') : null
  } else {
    const folderTarget = await resolveWorkspaceFileFolderTarget(workspaceId, options?.folderId)
    folderId = folderTarget?.id ?? null
    folderPath = folderTarget?.path ?? null
  }
  const normalizedFileName = normalizeWorkspaceFileItemName(fileName, 'File')
  const pageRestore = restoreSimPageSourceBuffer(normalizedFileName, fileBuffer)
  const effectiveBuffer = pageRestore?.buffer ?? fileBuffer
  const effectiveName = pageRestore?.name ?? normalizedFileName
  const effectiveContentType = pageRestore ? SIM_PAGE_CONTENT_TYPE : contentType
  const exactName = options?.exactName ?? false

  let lastError: unknown
  const maxAttempts = exactName ? 1 : MAX_UPLOAD_UNIQUE_RETRIES
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const uniqueName = exactName
      ? effectiveName
      : await allocateUniqueWorkspaceFileName(workspaceId, effectiveName, folderId)
    if (exactName && (await fileExistsInWorkspace(workspaceId, uniqueName, folderId))) {
      throw new FileConflictError(uniqueName)
    }
    const identity = planFileIdentity({ entityType: 'workspace', entityId: workspaceId })

    try {
      const uploadResult = await stageFileContent({
        owner: { entityType: 'workspace', entityId: workspaceId },
        userId,
        name: uniqueName,
        contentType: effectiveContentType,
        content: effectiveBuffer,
        ...(options?.folderPath === undefined ? { folderId } : {}),
      })

      const finalized = await finalizeStagedFileContent(uploadResult, async (tx) => {
        const accounting = await prepareFileAccountingInTx(tx, {
          entityType: 'workspace',
          entityId: workspaceId,
        })
        let activeFolderId = folderId
        if (options?.folderPath !== undefined) {
          await lockFileDirectories(tx, [{ entityType: 'workspace', entityId: workspaceId }])
          const folderIndex = await loadActiveFolderPathIndex(workspaceId, 'file', tx)
          const resolvedFolderId = resolveFolderPathFromIndex(folderIndex, options.folderPath)
          if (resolvedFolderId === undefined) {
            throw new OrchestrationError('not_found', 'Target folder not found')
          }
          activeFolderId = resolvedFolderId
        }
        const inserted = await commitFileCreateInTx(tx, {
          owner: { entityType: 'workspace', entityId: workspaceId },
          staged: uploadResult,
          identity,
          userId,
          folderId: activeFolderId,
          exactName: true,
          secretProvenance: options?.secretProvenance,
        })
        const usage = await accounting.mutation.applyDelta(effectiveBuffer.length)
        return { inserted, updatedUsage: usage, billing: accounting.billing }
      })

      void maybeNotifyStorageLimitForBillingContext(finalized.billing, finalized.updatedUsage)

      logger.info(
        `Successfully uploaded workspace file: ${uniqueName} with key: ${uploadResult.key}`
      )

      if (options?.notifyWorkspaceChange !== false) {
        await notifyWorkspaceFilesChanged(workspaceId)
      }

      return mapUploadedWorkspaceFileRecord(finalized.inserted, workspaceId, folderPath)
    } catch (error) {
      lastError = error
      if (error instanceof FileConflictError) {
        if (exactName) {
          throw error
        }
        logger.warn(
          `Unique name conflict on upload (attempt ${attempt + 1}/${MAX_UPLOAD_UNIQUE_RETRIES}), retrying with a new name`
        )
        continue
      }
      if (getPostgresErrorCode(error) === '23505') {
        if (exactName) {
          throw new FileConflictError(effectiveName)
        }
        logger.warn(
          `Unique name conflict on upload (attempt ${attempt + 1}/${MAX_UPLOAD_UNIQUE_RETRIES}), retrying with a new name`
        )
        continue
      }
      // A classified failure (a blown storage quota, a missing target folder) keeps its class:
      // re-wrapping it in a bare Error is what forced every caller to substring-match the
      // message to recover the status.
      const classified = asOrchestrationError(error)
      if (classified) throw classified
      logger.error(`Failed to upload workspace file ${fileName}:`, {
        cause: describeError(error),
      })
      throw new Error(
        `Failed to upload file: ${getUserFacingErrorMessage(error, 'Unknown error')}`,
        { cause: error }
      )
    }
  }

  logger.error(`Failed to upload workspace file after ${MAX_UPLOAD_UNIQUE_RETRIES} attempts`, {
    cause: describeError(lastError),
  })
  throw new FileConflictError(fileName)
}

/**
 * Creates a file another resource owns: a test file's source or a release body.
 * `insertOwner` runs in the file's insert transaction, so the owner row and its file commit together or not at all.
 */
export async function createOwnedWorkspaceFile<T>(params: {
  context: OwnedFileContext
  workspaceId: string
  userId: string
  content: string
  contentType: string
  fileName: (fileId: string) => string
  insertOwner: (tx: DbTransaction, fileId: string) => Promise<T>
}): Promise<{ fileId: string; owner: T }> {
  const fileId = `wf_${generateShortId()}`
  const name = params.fileName(fileId)
  const buffer = Buffer.from(params.content, 'utf-8')
  const staged = await stageFileContent({
    owner: { entityType: 'workspace', entityId: params.workspaceId },
    userId: params.userId,
    name,
    contentType: params.contentType,
    content: buffer,
  })
  const { owner, updatedUsage, billing } = await finalizeStagedFileContent(staged, async (tx) => {
    const accounting = await prepareFileAccountingInTx(tx, {
      entityType: 'workspace',
      entityId: params.workspaceId,
    })
    const inserted = await insertWorkspaceFileMetadataInTx(tx, {
      id: fileId,
      key: staged.key,
      userId: params.userId,
      workspaceId: params.workspaceId,
      folderId: null,
      originalName: name,
      contentType: params.contentType,
      size: buffer.length,
      context: params.context,
    })
    if (!inserted) throw new Error(`Owned ${params.context} file ${fileId} was not inserted`)
    const updatedUsage = await accounting.mutation.applyDelta(buffer.length)
    return {
      owner: await params.insertOwner(tx, fileId),
      updatedUsage,
      billing: accounting.billing,
    }
  })
  void maybeNotifyStorageLimitForBillingContext(billing, updatedUsage)
  return { fileId, owner }
}

/**
 * Finalize a workspace file that was uploaded through a transfer session
 * (signed PUT or completed multipart). Verifies the object exists,
 * checks quota, allocates a non-colliding display name, inserts metadata,
 * and increments storage usage.
 *
 * Throws if the object is missing in storage, quota is exceeded, or the
 * caller cannot resolve a unique name within the retry budget.
 */
export interface RegisterUploadedWorkspaceFileResult {
  file: UserFile
  /** True when a new metadata row was inserted; false when an existing row was reused. */
  created: boolean
}

/**
 * Detects a page-source upload on the presigned/multipart path, whose bytes
 * are already in storage at registration time. Returns the page registration
 * values plus, for a compiled standalone download, the extracted source bytes
 * to write back at the same key.
 *
 * The write-back must NOT happen here: until the registration transaction
 * records the session's completed file id, a finalize retry re-verifies the
 * stored object against the session's declared size and content type
 * (assertObjectIdentity in upload-session/service.ts), and a rewritten object
 * would fail that check on every retry, permanently stranding the session.
 * The caller performs the rewrite strictly AFTER the transaction commits —
 * from then on retries take the completed-file path and never re-verify — and
 * a replay that arrives before a rewrite landed re-detects the still-compiled
 * bytes and rewrites after its own commit.
 */
async function detectUploadedSimPageSource(params: {
  key: string
  name: string
  size: number
}): Promise<{ contentType: string; name: string; size: number; rewrite: Buffer | null } | null> {
  const { key, name, size } = params
  if (!name.toLowerCase().endsWith('.html')) return null
  if (size === 0 || size > MAX_SIM_PAGE_UPLOAD_SNIFF_BYTES) return null
  let uploaded: Buffer
  try {
    uploaded = await downloadFile({ key, context: 'workspace' })
  } catch (error) {
    logger.warn(`Page-source sniff skipped for ${key}: ${getErrorMessage(error)}`)
    return null
  }
  const restored = restoreSimPageSourceBuffer(name, uploaded)
  if (restored === null) return null
  return {
    contentType: SIM_PAGE_CONTENT_TYPE,
    name: restored.name,
    size: restored.buffer.length,
    rewrite: restored.buffer === uploaded ? null : restored.buffer,
  }
}

export async function registerUploadedWorkspaceFile(params: {
  workspaceId: string
  userId: string
  key: string
  originalName: string
  contentType: string
  folderId?: string | null
  uploadSessionId?: string
  /** Private runtime classification committed with the uploaded file's first content version. */
  secretProvenance?: WorkspaceFileSecretProvenance
}): Promise<RegisterUploadedWorkspaceFileResult> {
  const { workspaceId, userId, key, originalName, contentType } = params
  const secretProvenance = params.secretProvenance ?? EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE
  const normalizedOriginalName = normalizeWorkspaceFileItemName(originalName, 'File')

  if (parseWorkspaceFileKey(key) !== workspaceId) {
    throw new Error('Storage key does not belong to this workspace')
  }

  const head = await headObject(key, 'workspace')
  if (!head) {
    throw new Error('Uploaded object not found in storage')
  }
  const verifiedSize = head.size

  if (verifiedSize > MAX_WORKSPACE_FILE_SIZE) {
    await cleanupWorkspaceStorageObject(key, 'size-cap rejection')
    throw new Error(`File size exceeds maximum of ${MAX_WORKSPACE_FILE_SIZE} bytes`)
  }

  const pageRestore = await detectUploadedSimPageSource({
    key,
    name: normalizedOriginalName,
    size: verifiedSize,
  })
  const effectiveContentType = pageRestore?.contentType ?? contentType
  const effectiveName = pageRestore?.name ?? normalizedOriginalName
  const effectiveSize = pageRestore?.size ?? verifiedSize
  /**
   * Swaps the compiled bytes for the extracted page source, strictly after the
   * registration transaction committed (see detectUploadedSimPageSource).
   * Best-effort: the row is already committed, so a failure here leaves a
   * page-typed file whose bytes are the compiled document — it still renders
   * everywhere (the compiled doc is self-contained) and only loses source
   * editing until rewritten, which beats failing a registration that
   * succeeded.
   */
  const commitPageRestoreRewrite = async () => {
    if (!pageRestore?.rewrite) return
    try {
      await uploadFile({
        file: pageRestore.rewrite,
        fileName: key,
        contentType: SIM_PAGE_CONTENT_TYPE,
        context: 'workspace',
        preserveKey: true,
        customKey: key,
        persistMetadata: false,
      })
    } catch (error) {
      logger.error(`Page-source rewrite failed after registration for ${key}`, {
        cause: describeError(error),
      })
    }
  }

  const registrationIdentity = {
    workspaceId,
    userId,
    key,
    contentType: effectiveContentType,
    size: effectiveSize,
  }
  const existing = await db.transaction(async (tx) => {
    await lockWorkspaceProject(tx, workspaceId)
    const found = await findWorkspaceFileByRegistrationKey(tx, key)
    if (!found) return undefined
    if (!isSameWorkspaceFileRegistration(found, registrationIdentity)) {
      throw new WorkspaceFileRegistrationConflictError(key)
    }
    assertActiveWorkspaceFileRegistration(found)
    if (found.secretProvenanceVersion === 1) {
      await initializeWorkspaceFileSecretProvenanceInTx(
        tx,
        found.id,
        found.contentUpdatedAt,
        secretProvenance
      )
    }
    await markUploadSessionFileRegistered(tx, params.uploadSessionId, workspaceId, found.id)
    return found
  })
  if (existing) {
    logger.info(`Using existing metadata record for upload session: ${key}`)
    await commitPageRestoreRewrite()
    const pathPrefix = getServePathPrefix()
    return {
      file: {
        id: existing.id,
        name: existing.originalName,
        size: getWorkspaceFileSize(existing),
        type: existing.contentType,
        url: `${pathPrefix}${encodeURIComponent(existing.key)}?context=workspace`,
        key: existing.key,
        context: 'workspace',
      },
      created: false,
    }
  }

  const folderId = params.folderId ?? null

  for (let attempt = 0; attempt < MAX_UPLOAD_UNIQUE_RETRIES; attempt++) {
    const fileId = `wf_${generateShortId()}`
    const displayName = await allocateUniqueWorkspaceFileName(workspaceId, effectiveName, folderId)

    const finalized = await db.transaction(async (tx) => {
      const accounting = await prepareFileAccountingInTx(tx, {
        entityType: 'workspace',
        entityId: workspaceId,
      })
      await lockFileDirectories(tx, [{ entityType: 'workspace', entityId: workspaceId }])
      const activeFolderId = await assertWorkspaceFileFolderTarget(workspaceId, folderId, tx)
      const inserted = await insertWorkspaceFileMetadataInTx(tx, {
        id: fileId,
        key,
        userId,
        workspaceId,
        folderId: activeFolderId,
        originalName: displayName,
        contentType: effectiveContentType,
        size: effectiveSize,
      })
      if (!inserted) {
        const raceWinner = await findWorkspaceFileByRegistrationKey(tx, key)
        if (!raceWinner) return { kind: 'name-conflict' } as const
        if (!isSameWorkspaceFileRegistration(raceWinner, registrationIdentity)) {
          throw new WorkspaceFileRegistrationConflictError(key)
        }
        assertActiveWorkspaceFileRegistration(raceWinner)
        if (raceWinner.secretProvenanceVersion === 1) {
          await initializeWorkspaceFileSecretProvenanceInTx(
            tx,
            raceWinner.id,
            raceWinner.contentUpdatedAt,
            secretProvenance
          )
        }
        await markUploadSessionFileRegistered(
          tx,
          params.uploadSessionId,
          workspaceId,
          raceWinner.id
        )
        return { kind: 'existing', file: raceWinner } as const
      }

      const updatedUsage = await accounting.mutation.applyDelta(effectiveSize)
      await replaceWorkspaceFileSecretProvenanceInTx(
        tx,
        inserted.id,
        inserted.contentUpdatedAt,
        secretProvenance
      )
      await markUploadSessionFileRegistered(tx, params.uploadSessionId, workspaceId, inserted.id)
      return { kind: 'created', file: inserted, updatedUsage, billing: accounting.billing } as const
    })

    if (finalized.kind === 'name-conflict') {
      logger.warn(
        `Unique name conflict on register (attempt ${attempt + 1}/${MAX_UPLOAD_UNIQUE_RETRIES}), retrying with a new name`
      )
      continue
    }

    if (finalized.kind === 'created') {
      void maybeNotifyStorageLimitForBillingContext(finalized.billing, finalized.updatedUsage)
    }

    await commitPageRestoreRewrite()
    const pathPrefix = getServePathPrefix()
    return {
      file: {
        id: finalized.file.id,
        name: finalized.file.originalName,
        size: getWorkspaceFileSize(finalized.file),
        type: finalized.file.contentType,
        url: `${pathPrefix}${encodeURIComponent(finalized.file.key)}?context=workspace`,
        key: finalized.file.key,
        context: 'workspace',
      },
      created: finalized.kind === 'created',
    }
  }

  throw new FileConflictError(normalizedOriginalName)
}

async function markUploadSessionFileRegistered(
  tx: DbOrTx,
  uploadSessionId: string | undefined,
  workspaceId: string,
  fileId: string
): Promise<void> {
  if (!uploadSessionId) return
  const [marked] = await tx
    .update(uploadSession)
    .set({ completedFileId: fileId, updatedAt: new Date() })
    .where(
      and(
        eq(uploadSession.id, uploadSessionId),
        eq(uploadSession.workspaceId, workspaceId),
        eq(uploadSession.purpose, 'workspace_file'),
        eq(uploadSession.status, 'finalizing'),
        or(isNull(uploadSession.completedFileId), eq(uploadSession.completedFileId, fileId))
      )
    )
    .returning({ id: uploadSession.id })
  if (!marked) throw new Error('Workspace upload registration marker could not be persisted')
}

function assertActiveWorkspaceFileRegistration(file: WorkspaceFileRow): void {
  if (file.deletedAt) {
    throw new OrchestrationError('conflict', 'Upload result was deleted')
  }
}

/**
 * Like `withCopySuffix` but with `n=1` meaning "no suffix" — used by retry loops where
 * the first attempt should try the original name (`image.png`, `image (2).png`, ...).
 * Exported for tests.
 */
export function suffixedName(name: string, n: number): string {
  return n <= 1 ? name : withCopySuffix(name, n)
}

const MAX_CHAT_DISPLAY_NAME_RETRIES = 1000

/** Postgres constraint name for the partial unique index on `(chat_id, display_name)`. */
const CHAT_DISPLAY_NAME_INDEX = 'workspace_files_chat_display_name_unique'

/**
 * The first `suffixedName(fileName, n)` free in the chat under {@link CHAT_DISPLAY_NAME_INDEX}.
 *
 * Reads with the index's own predicate, so soft-deleted rows keep their slot, and skips the row
 * being re-linked so it keeps its current name. One indexed read replaces probing each
 * candidate with a write; `knownTaken` carries names that lost a race since the read.
 */
async function nextFreeChatDisplayName(
  tx: DbTransaction,
  chatId: string,
  fileName: string,
  relinkedFileId: string | null,
  knownTaken: ReadonlySet<string>
): Promise<string> {
  const { stem, extension } = copySuffixParts(fileName)
  const suffixedPattern = `${escapeLikePattern(stem)} (%)${escapeLikePattern(extension)}`
  const rows = await tx
    .select({ displayName: workspaceFiles.displayName })
    .from(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.chatId, chatId),
        eq(workspaceFiles.context, 'mothership'),
        or(
          eq(workspaceFiles.displayName, fileName),
          sql`${workspaceFiles.displayName} LIKE ${suffixedPattern} ESCAPE '\\'`
        ),
        relinkedFileId ? ne(workspaceFiles.id, relinkedFileId) : undefined
      )
    )
  const taken = new Set(knownTaken)
  for (const row of rows) if (row.displayName) taken.add(row.displayName)
  for (let n = 1; n <= MAX_CHAT_DISPLAY_NAME_RETRIES; n++) {
    const candidate = suffixedName(fileName, n)
    if (!taken.has(candidate)) return candidate
  }
  throw new FileConflictError(fileName)
}

/**
 * Raised when a caller-supplied storage key may not be bound to a chat upload —
 * it addresses another workspace, or it already has a `workspace_files` record
 * the caller does not own as an active chat upload.
 */
class WorkspaceFileKeyOwnershipError extends Error {
  readonly code = 'KEY_NOT_OWNED' as const
  constructor(key: string) {
    super(`Storage key is not available for a chat attachment: ${key}`)
  }
}

type ClaimableChatUploadRow = { kind: 'update'; id: string } | { kind: 'insert' }

/**
 * Decide how `trackChatUpload` may bind `s3Key`, or reject the key outright.
 *
 * Only two outcomes are safe. Either the caller already owns an active
 * chat-upload row for the key (re-linking their own upload to a chat), or the
 * key has no `workspace_files` record whatsoever and a fresh binding can be
 * minted. Anything else — another member's row, a `context='workspace'` file,
 * or a soft-deleted record whose object is still readable through the binding —
 * belongs to somebody else's file and must not be touched.
 *
 * Soft-deleted rows count: the active-key unique index is partial on
 * `deleted_at IS NULL`, so inserting over an archived row would succeed and
 * hand the caller read access to the archived file's bytes.
 *
 * An upload also binds to exactly one chat: a row already linked to a different
 * chat is not claimable, matching the 409 the sibling `local-files/stage` route
 * returns for the same case. Re-sending the key within its own chat still works.
 */
async function resolveClaimableChatUploadRow(
  workspaceId: string,
  userId: string,
  chatId: string,
  s3Key: string
): Promise<ClaimableChatUploadRow> {
  const rows = await db
    .select({
      id: workspaceFiles.id,
      userId: workspaceFiles.userId,
      workspaceId: workspaceFiles.workspaceId,
      context: workspaceFiles.context,
      chatId: workspaceFiles.chatId,
      deletedAt: workspaceFiles.deletedAt,
    })
    .from(workspaceFiles)
    .where(eq(workspaceFiles.key, s3Key))

  if (rows.length === 0) {
    return { kind: 'insert' }
  }

  const owned = rows.find(
    (row) =>
      row.userId === userId &&
      row.workspaceId === workspaceId &&
      row.context === 'mothership' &&
      row.deletedAt === null &&
      (row.chatId === null || row.chatId === chatId)
  )

  if (!owned) {
    throw new WorkspaceFileKeyOwnershipError(s3Key)
  }

  return { kind: 'update', id: owned.id }
}

/**
 * Track a file that was already uploaded to workspace S3 as a chat-scoped upload.
 * Links the existing workspaceFiles metadata record (created by the storage service
 * during upload) to the chat by setting chatId and context='mothership'.
 * Falls back to inserting a new record if none exists for the key.
 *
 * `s3Key` reaches this function from client-supplied request bodies, and
 * `workspace_files.key` is the trusted binding every file authorization check
 * resolves the owning workspace from. So the key is treated as untrusted here:
 * it must address the target workspace, it may only re-link a chat-upload row
 * the caller already owns, and minting a brand-new binding requires the key to
 * have no prior record at all. Without those invariants a member could hand in
 * another member's key and re-parent their file (hiding it from the workspace
 * Files listing, or destroying it through the chat-delete FK cascade).
 *
 * Allocates a collision-free `displayName` (the partial unique index on
 * (chat_id, display_name) WHERE context='mothership' enforces this) and returns it
 * so callers can surface the same name to the model in the VFS read hint.
 * This is a metadata-only operation: it preserves any content provenance already
 * attached to the uploaded bytes. Direct user uploads use the established
 * exact-empty/legacy classification and do not need a chat-time reclassification.
 */
export async function trackChatUpload(
  workspaceId: string,
  userId: string,
  chatId: string,
  s3Key: string,
  fileName: string,
  contentType: string,
  size: number,
  messageId?: string
): Promise<{ displayName: string }> {
  if (parseWorkspaceFileKey(s3Key) !== workspaceId) {
    throw new WorkspaceFileKeyOwnershipError(s3Key)
  }

  const claimable = await resolveClaimableChatUploadRow(workspaceId, userId, chatId, s3Key)

  if (claimable.kind === 'insert' && hasCloudStorage()) {
    // Hygiene only — the format and no-prior-record guards above already carry
    // authorization, and a binding to a nonexistent object grants nothing
    // readable. So reject only on a definitive not-found (`null`); a provider
    // 5xx/throttle throws, and failing the attachment on that would drop a
    // legitimate >50MB multipart upload (the sole path reaching this branch).
    let head: Awaited<ReturnType<typeof headObject>> = null
    try {
      head = await headObject(s3Key, 'workspace')
    } catch (error) {
      logger.warn('Chat upload existence probe failed; proceeding on the ownership guards', {
        key: s3Key,
        error: getErrorMessage(error),
      })
      head = { size }
    }
    if (!head) {
      throw new WorkspaceFileKeyOwnershipError(s3Key)
    }
  }

  const lostRaces = new Set<string>()
  for (let attempt = 1; attempt <= MAX_CHAT_DISPLAY_NAME_RETRIES; attempt++) {
    let candidate = fileName
    try {
      if (claimable.kind === 'update') {
        await db.transaction(async (tx) => {
          await lockWorkspaceProject(tx, workspaceId)
          candidate = await nextFreeChatDisplayName(tx, chatId, fileName, claimable.id, lostRaces)
          const updated = await tx
            .update(workspaceFiles)
            .set({
              chatId,
              messageId: messageId ?? null,
              context: 'mothership',
              displayName: candidate,
            })
            .where(
              and(
                eq(workspaceFiles.id, claimable.id),
                eq(workspaceFiles.userId, userId),
                eq(workspaceFiles.workspaceId, workspaceId),
                eq(workspaceFiles.context, 'mothership'),
                isNull(workspaceFiles.deletedAt),
                // Compare-and-swap on the chat binding: an upload belongs to one
                // chat. Two overlapping requests both observe `chat_id IS NULL`,
                // but only the first satisfies this predicate — the loser matches
                // zero rows and fails closed instead of stealing the binding and
                // its delete-cascade lifecycle.
                or(isNull(workspaceFiles.chatId), eq(workspaceFiles.chatId, chatId))
              )
            )
            .returning({ id: workspaceFiles.id })

          if (updated.length === 0) {
            // The ownership lookup is a separate statement, so re-assert every
            // predicate here — this UPDATE is the atomic check. A concurrent
            // save of the upload to the workspace flips the same row to context='workspace' and
            // clears chatId; matching on id alone would drag that saved file back
            // into chat scope, hiding it from the Files listing and re-exposing it
            // to the chat-delete cascade.
            throw new WorkspaceFileKeyOwnershipError(s3Key)
          }
        })

        logger.info(
          `Linked existing file record to chat: ${fileName} (display: ${candidate}) for chat ${chatId}`
        )
        return { displayName: candidate }
      }

      const fileId = `wf_${generateShortId()}`

      await db.transaction(async (tx) => {
        await lockWorkspaceProject(tx, workspaceId)
        candidate = await nextFreeChatDisplayName(tx, chatId, fileName, null, lostRaces)
        const [inserted] = await tx
          .insert(workspaceFiles)
          .values({
            id: fileId,
            key: s3Key,
            userId,
            workspaceId,
            context: 'mothership',
            chatId,
            messageId: messageId ?? null,
            originalName: fileName,
            displayName: candidate,
            contentType,
            sizeBytes: size,
          })
          .returning({ id: workspaceFiles.id })

        if (!inserted) {
          throw new Error(`Failed to track chat upload for key: ${s3Key}`)
        }
      })

      logger.info(`Tracked chat upload: ${fileName} (display: ${candidate}) for chat ${chatId}`)
      return { displayName: candidate }
    } catch (error) {
      // Other 23505s (e.g. active-key collision from a racing same-s3Key insert) signal
      // a different invariant — retrying would silently rename a row another caller owns.
      if (
        getPostgresErrorCode(error) === '23505' &&
        getPostgresConstraintName(error) === CHAT_DISPLAY_NAME_INDEX
      ) {
        logger.warn(
          `Chat upload displayName collision on attempt ${attempt} for "${candidate}" in chat ${chatId}, retrying with suffix`
        )
        lostRaces.add(candidate)
        continue
      }
      throw error
    }
  }

  throw new FileConflictError(fileName)
}

/**
 * Check if a file with the same name already exists in workspace
 */
async function fileExistsInWorkspace(
  workspaceId: string,
  fileName: string,
  folderId?: string | null
): Promise<boolean> {
  try {
    return await fileNameExistsInWorkspaceFolder(workspaceId, fileName, folderId)
  } catch (error) {
    logger.error(`Failed to check file existence for ${fileName}:`, error)
    return false
  }
}

function mapWorkspaceFileRecord(
  file: WorkspaceFileListRow,
  workspaceId: string,
  folderPaths: Map<string, string>
): WorkspaceFileRecord {
  return {
    ...omit(mapFileRecord(file, { entityType: 'workspace', entityId: workspaceId }, folderPaths), [
      'owner',
    ]),
    workspaceId: file.workspaceId || workspaceId,
  }
}

/** Projects the same persisted file metadata for either supported editable owner. */
export function mapFileRecord<const O extends EditableFileOwner>(
  file: WorkspaceFileListRow,
  owner: O,
  folderPaths: Map<string, string>
): OwnedFileRecord<O> {
  const pathPrefix = getServePathPrefix()
  return {
    id: file.id,
    owner,
    name: file.originalName,
    key: file.key,
    path:
      owner.entityType === 'project'
        ? `/api/projects/${encodeURIComponent(owner.entityId)}/files/${encodeURIComponent(file.id)}/content`
        : `${pathPrefix}${encodeURIComponent(file.key)}?context=workspace`,
    size: getWorkspaceFileSize(file),
    type: file.contentType,
    width: file.width,
    height: file.height,
    uploadedBy: file.userId,
    folderId: file.folderId,
    folderPath: file.folderId ? (folderPaths.get(file.folderId) ?? null) : null,
    deletedAt: file.deletedAt,
    uploadedAt: file.uploadedAt,
    updatedAt: file.updatedAt,
    contentUpdatedAt: file.contentUpdatedAt,
    lastUsedAt: file.lastUsedAt,
  }
}

function mapUploadedWorkspaceFileRecord(
  file: WorkspaceFileRow,
  workspaceId: string,
  folderPath: string | null
): UploadedWorkspaceFileRecord {
  const record = mapWorkspaceFileRecord(
    file,
    workspaceId,
    file.folderId && folderPath ? new Map([[file.folderId, folderPath]]) : new Map()
  )
  return {
    ...record,
    url: record.path,
    context: 'workspace',
    folderId: record.folderId ?? null,
    folderPath: record.folderPath ?? null,
    deletedAt: record.deletedAt ?? null,
  }
}

/**
 * A chat upload keeps the collision-suffixed display name its upload notice told the
 * model as `name`, sits under `uploads/` rather than in a folder, and reads through the
 * `mothership` storage context its row is bound to.
 */
function mapChatUploadRecord(file: WorkspaceFileRow, workspaceId: string): WorkspaceFileRecord {
  return {
    ...mapWorkspaceFileRecord(file, workspaceId, new Map()),
    name: file.displayName ?? file.originalName,
    path: `${getServePathPrefix()}${encodeURIComponent(file.key)}?context=mothership`,
    folderId: null,
    folderPath: null,
    storageContext: 'mothership',
    vfsNamespace: 'uploads',
  }
}

async function mapSingleWorkspaceFileRecord(
  file: WorkspaceFileRow & WithLastUsed,
  workspaceId: string
): Promise<WorkspaceFileRecord> {
  if (file.context === 'mothership') {
    return mapChatUploadRecord(file, workspaceId)
  }
  if (ownedFileKind(file.context)) return mapOwnedFileRecord(file, workspaceId)
  if (!file.folderId) {
    return mapWorkspaceFileRecord(file, workspaceId, new Map())
  }

  const folderPath = await getWorkspaceFileFolderPath(workspaceId, file.folderId, {
    includeDeleted: true,
  })
  return mapWorkspaceFileRecord(
    file,
    workspaceId,
    folderPath ? new Map([[file.folderId, folderPath]]) : new Map()
  )
}

/** An owned file reads under its owner's namespace, by the name its owner gives it. */
async function mapOwnedFileRecord(
  file: WorkspaceFileRow,
  workspaceId: string
): Promise<WorkspaceFileRecord> {
  const record = mapWorkspaceFileRecord(file, workspaceId, new Map())
  const kind = ownedFileKind(file.context)
  if (!kind) throw new Error(`File ${file.id} is not an owned file`)
  const name = await kind.fileName(file.id)
  if (name === null) return record
  return { ...record, name, vfsNamespace: kind.namespace }
}

/**
 * Store an image file's intrinsic pixel dimensions (a pure rendering hint used to reserve layout space
 * before the image loads). The client reports the browser's own EXIF-corrected `naturalWidth/Height`, and
 * only when it differs from what's stored, so this overwrites rather than backfilling once — a stale value
 * self-corrects on the next view instead of sticking behind a `width IS NULL` guard.
 *
 * `key` is a content-version guard: the write commits only if the row still has the storage key the
 * client measured. The key is regenerated on every content replacement, so an in-flight write measured
 * against superseded bytes is rejected here rather than persisting the old aspect ratio for new content.
 * Does NOT touch `updatedAt` — dimensions are not content and must not cache-bust the served image bytes.
 * Returns whether a live row was written.
 */
export async function updateWorkspaceFileDimensions(
  workspaceId: string,
  fileId: string,
  dimensions: { key: string; width: number; height: number }
): Promise<boolean> {
  const updated = await db.transaction(async (tx) => {
    await lockWorkspaceProject(tx, workspaceId)
    return tx
      .update(workspaceFiles)
      .set({ width: dimensions.width, height: dimensions.height })
      .where(
        and(
          eq(workspaceFiles.id, fileId),
          eq(workspaceFiles.workspaceId, workspaceId),
          eq(workspaceFiles.key, dimensions.key),
          isNull(workspaceFiles.deletedAt)
        )
      )
      .returning({ id: workspaceFiles.id })
  })
  return updated.length > 0
}

/**
 * Look up a single active workspace file by its original name.
 * Returns the record if found, or null if no matching file exists.
 * Throws on DB errors so callers can distinguish "not found" from "lookup failed."
 */
export async function getWorkspaceFileByName(
  workspaceId: string,
  fileName: string,
  options?: { folderId?: string | null }
): Promise<WorkspaceFileRecord | null> {
  const files = await db
    .select()
    .from(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.workspaceId, workspaceId),
        eq(workspaceFiles.originalName, fileName),
        eq(workspaceFiles.context, 'workspace'),
        workspaceFileNameFolderCondition(options?.folderId),
        isNull(workspaceFiles.deletedAt)
      )
    )
    .limit(1)

  if (files.length === 0) return null

  return mapSingleWorkspaceFileRecord(files[0], workspaceId)
}

/**
 * Chat uploads (`context = 'mothership'`) are hidden from every listing and closed to
 * writes. A read may opt in to one by explicit reference only — its `uploads/<name>`
 * VFS path or its own id — which is what this option grants.
 */
export interface WorkspaceFileLookupOptions {
  includeChatUploads?: boolean
  /**
   * Admit owned files (test files, release bodies), by id or by their owner's path
   * (`tests/<name>.test.js`, `changelog/<id>.md`). Only content reads and writes set this, and
   * their use cases apply the owner's policy to whatever they admit.
   */
  includeOwnedFiles?: boolean
  /** Internal Mothership scope for uploads/<name>; ordinary API lookup remains workspace-wide. */
  chatId?: string
}

/** Row context a single-file lookup admits: workspace files, plus chat uploads and owned files on opt-in. */
function workspaceFileContextCondition(options?: WorkspaceFileLookupOptions) {
  const contexts: string[] = [
    'workspace',
    ...(options?.includeChatUploads ? ['mothership'] : []),
    ...(options?.includeOwnedFiles ? OWNED_FILE_CONTEXTS : []),
  ]
  return contexts.length === 1
    ? eq(workspaceFiles.context, 'workspace')
    : inArray(workspaceFiles.context, contexts)
}

/** Workspace-file rows for one scope: live, Recently Deleted, or both. */
function workspaceFileScopeCondition(
  workspaceId: string,
  scope: WorkspaceFileScope,
  lookup?: WorkspaceFileLookupOptions
) {
  const base = [
    eq(workspaceFiles.workspaceId, workspaceId),
    isNull(workspaceFiles.projectId),
    isNull(workspaceFiles.organizationId),
    workspaceFileContextCondition(lookup),
  ]
  if (scope === 'all') return and(...base)
  return scope === 'archived'
    ? and(...base, isNotNull(workspaceFiles.deletedAt))
    : and(...base, isNull(workspaceFiles.deletedAt))
}

/** When the file's content was last used (`workspace_file_last_used`), read by primary key. */
const fileLastUsedAt = sql<Date | null>`(SELECT ${workspaceFileLastUsed.lastUsedAt}
  FROM ${workspaceFileLastUsed} WHERE ${workspaceFileLastUsed.fileId} = ${workspaceFiles.id})`.mapWith(
  workspaceFileLastUsed.lastUsedAt
)

/**
 * The columns {@link mapWorkspaceFileRecord} reads. These list reads are workspace-wide,
 * so `select()` would ship five unprojected columns for every row of the scan.
 */
const workspaceFileListColumns = {
  id: workspaceFiles.id,
  key: workspaceFiles.key,
  userId: workspaceFiles.userId,
  workspaceId: workspaceFiles.workspaceId,
  folderId: workspaceFiles.folderId,
  originalName: workspaceFiles.originalName,
  contentType: workspaceFiles.contentType,
  sizeBytes: workspaceFiles.sizeBytes,
  width: workspaceFiles.width,
  height: workspaceFiles.height,
  deletedAt: workspaceFiles.deletedAt,
  uploadedAt: workspaceFiles.uploadedAt,
  updatedAt: workspaceFiles.updatedAt,
  contentUpdatedAt: workspaceFiles.contentUpdatedAt,
} as const

/**
 * When each of these files' content was last used, by primary key, for a page whose own query
 * cannot carry the per-row read.
 */
export async function readFileLastUsedAt(
  fileIds: readonly string[],
  client: DbOrTx = db
): Promise<Map<string, Date>> {
  if (fileIds.length === 0) return new Map()
  const rows = await client
    .select({ fileId: workspaceFileLastUsed.fileId, lastUsedAt: workspaceFileLastUsed.lastUsedAt })
    .from(workspaceFileLastUsed)
    .where(inArray(workspaceFileLastUsed.fileId, [...fileIds]))
  return new Map(rows.map((row) => [row.fileId, row.lastUsedAt]))
}

/** The listing columns plus `lastUsedAt`, for the listings that present it. */
const presentedWorkspaceFileColumns = { ...workspaceFileListColumns, lastUsedAt: fileLastUsedAt }

/** When the file's content was last used, read only by the queries that present it. */
type WithLastUsed = { lastUsedAt?: Date | null }

/** A row carrying exactly the columns {@link mapWorkspaceFileRecord} needs; a full row satisfies it. */
type WorkspaceFileListRow = Pick<WorkspaceFileRow, keyof typeof workspaceFileListColumns> &
  WithLastUsed

/** Resolves `folderPath` for a page of rows, reading the folder tree only if any row needs it. */
async function hydrateWorkspaceFilePaths(
  files: WorkspaceFileListRow[],
  workspaceId: string,
  options?: {
    folders?: readonly Pick<WorkspaceFileFolderRecord, 'id' | 'name' | 'parentId'>[]
    hydrateFolderPaths?: boolean
  }
): Promise<WorkspaceFileRecord[]> {
  const needsFolderPaths =
    files.some((file) => file.folderId) && (options?.hydrateFolderPaths ?? true)
  const folders = needsFolderPaths
    ? (options?.folders ?? (await listWorkspaceFileFolders(workspaceId, { scope: 'all' })))
    : []
  const folderPaths = needsFolderPaths ? buildWorkspaceFileFolderPathMap([...folders]) : new Map()
  return files.map((file) => mapWorkspaceFileRecord(file, workspaceId, folderPaths))
}

/**
 * List all files for a workspace, oldest upload first; `id` orders files uploaded at the same
 * instant, so the order is stable across reads.
 */
export async function listWorkspaceFiles(
  workspaceId: string,
  options?: ListWorkspaceFilesOptions
): Promise<WorkspaceFileRecord[]> {
  try {
    const files = await db
      .select(presentedWorkspaceFileColumns)
      .from(workspaceFiles)
      .where(workspaceFileScopeCondition(workspaceId, options?.scope ?? 'active'))
      .orderBy(workspaceFiles.uploadedAt, workspaceFiles.id)

    return await hydrateWorkspaceFilePaths(files, workspaceId, options)
  } catch (error) {
    logger.error(`Failed to list workspace files for ${workspaceId}:`, error)
    if (options?.throwOnError) throw error
    return []
  }
}

const TIMESTAMP_SORT_COLUMNS = {
  uploadedAt: workspaceFiles.uploadedAt,
  updatedAt: workspaceFiles.updatedAt,
} as const

/**
 * A page row's columns: the listing columns plus, under a timestamp sort, that column's
 * full-precision cursor text (see {@link resumableTimestampKey}); other sorts select an empty
 * placeholder.
 */
function workspaceFilePageColumns(sortBy: WorkspaceFileSortBy) {
  const column =
    sortBy === 'uploadedAt' || sortBy === 'updatedAt' ? TIMESTAMP_SORT_COLUMNS[sortBy] : null
  return {
    ...presentedWorkspaceFileColumns,
    timestampCursor: column ? preciseTimestampText(column) : sql<string>`''`,
  }
}

/** Every field a workspace file page can be sorted by: the v2 list's, plus the browser's Type and Owner. */
export type WorkspaceFileSortBy = V2FileSortBy | 'type' | 'owner'

/**
 * The name of the file's uploader as the workspace's member list shows it, or `NULL` for an
 * uploader no longer a member (whose Owner cell is blank). A Project has no member list, so its
 * files show the user's name.
 */
function fileOwnerNameExpression(owner: EditableFileOwner): SQL<string | null> {
  if (owner.entityType !== 'workspace') {
    return sql<
      string | null
    >`(SELECT ${user.name} FROM ${user} WHERE ${user.id} = ${workspaceFiles.userId})`
  }
  return sql<string | null>`(SELECT ${user.name} FROM ${permissions}
    INNER JOIN ${user} ON ${user.id} = ${permissions.userId}
    WHERE ${permissions.entityType} = 'workspace' AND ${permissions.entityId} = ${owner.entityId}
      AND ${permissions.userId} = ${workspaceFiles.userId}
    LIMIT 1)`
}

type WorkspaceFilePageRow = WorkspaceFileListRow & { timestampCursor: string }

/**
 * The keyset behind {@link queryFileRecords}' indexed sorts. The `Record` makes it total over
 * the v2 sort enum: a new sortable field fails to compile until it has a keyset here.
 *
 * Every key column is `NOT NULL`, and `id` closes each keyset so a page boundary inside a run of
 * equal names/sizes/timestamps is still stable. The name key bounds its scan so a later page
 * seeks the `(owner, folder, original_name)` index instead of filtering down from its top; the
 * timestamp keys order on the raw column for the upload-order indexes (see `schema.ts`).
 */
function workspaceFileSortKeys(
  sortBy: V2FileSortBy,
  after: CursorKey[] | undefined
): KeysetKey<WorkspaceFilePageRow>[] {
  const fileId = textKey<WorkspaceFilePageRow>(workspaceFiles.id, (row) => row.id)
  const sorts: Record<V2FileSortBy, () => KeysetKey<WorkspaceFilePageRow>> = {
    name: () => ({
      ...textKey<WorkspaceFilePageRow>(workspaceFiles.originalName, (row) => row.originalName),
      boundsScan: true,
    }),
    size: () =>
      numberKey<WorkspaceFilePageRow>(
        sql<number>`${workspaceFiles.sizeBytes}`.mapWith(Number),
        (row) => getWorkspaceFileSize(row)
      ),
    uploadedAt: () =>
      resumableTimestampKey(
        workspaceFiles.uploadedAt,
        (row) => row.uploadedAt,
        (row) => row.timestampCursor,
        after
      ),
    updatedAt: () =>
      resumableTimestampKey(
        workspaceFiles.updatedAt,
        (row) => row.updatedAt,
        (row) => row.timestampCursor,
        after
      ),
  }
  return [sorts[sortBy](), fileId]
}

export interface QueryWorkspaceFilesOptions {
  /** Exact file ids. */
  fileIds?: readonly string[]
  scope?: WorkspaceFileScope
  /** Restrict to one file folder. */
  /** `undefined` lists every folder, `null` lists only root files. */
  /**
   * The folder to match: one id, `null` for the workspace root, or several ids for a folder
   * and its descendants. Omit to match every folder.
   *
   * An empty array matches nothing — the honest answer for an empty set of folders, and the
   * shape Drizzle already emits (`false`) for an empty `IN`.
   */
  folderId?: string | null | readonly string[]
  /** A resolved union of folder ids and workspace-root files. */
  folderScope?: FolderIdScope
  /** Exact file name. */
  name?: string
  /** Case-insensitive substring match on the file name. */
  search?: string
  /** Files of any of these kinds; absent or empty applies no kind filter. */
  kinds?: readonly FileBrowserType[]
  /** Files in any of these size buckets; absent or empty applies no size filter. */
  sizeBuckets?: readonly FileBrowserSize[]
  /** Files uploaded by any of these users; absent or empty applies no uploader filter. */
  uploadedBy?: readonly string[]
  sortBy: WorkspaceFileSortBy
  sortOrder: ListSortOrder
  limit: number
  /** Keyset values from a cursor, in the sort's key order. */
  after?: CursorKey[]
  /**
   * Folder rows to resolve the page's folder paths from, for a caller that already read the
   * tree; they must cover every folder a returned file can sit in. Omitted, the owner's whole
   * folder tree is read when the page holds a foldered file.
   */
  folders?: readonly Pick<WorkspaceFileFolderRecord, 'id' | 'name' | 'parentId'>[]
}

export interface QueryWorkspaceFilesResult {
  files: WorkspaceFileRecord[]
  /** Keyset values to resume from, or `null` when this page is the last one. */
  nextKeys: CursorKey[] | null
}

/**
 * One filtered, sorted, bounded page of a workspace's files.
 *
 * Distinct from {@link listWorkspaceFiles}, which materializes the whole scope
 * for callers that genuinely need it. Here the filter, the ordering, and the
 * slice are all in the query: a name search must not become "read every row,
 * then discard almost all of them in JS".
 *
 * Throws rather than returning a short page — a swallowed storage error here is
 * indistinguishable from "no more results" and would silently end pagination.
 * A cursor that does not fit the requested sort is a classified `validation`
 * failure, so the route renders it as a 400 rather than a 500.
 */
export async function queryWorkspaceFiles(
  workspaceId: string,
  options: QueryWorkspaceFilesOptions
): Promise<QueryWorkspaceFilesResult> {
  const result = await queryFileRecords({ entityType: 'workspace', entityId: workspaceId }, options)
  return {
    files: result.files.map((file) => {
      return {
        ...omit(file, ['owner']),
        workspaceId,
      }
    }),
    nextKeys: result.nextKeys,
  }
}

/** Authorized callers share one owner-filtered keyset query under their transaction. */
export async function queryFileRecords<const O extends EditableFileOwner>(
  owner: O,
  options: QueryWorkspaceFilesOptions,
  client: DbOrTx = db
): Promise<{ files: OwnedFileRecord<O>[]; nextKeys: CursorKey[] | null }> {
  const { scope = 'active', folderId, folderScope, name, search, sortBy } = options
  if (folderId !== undefined && folderScope !== undefined) {
    throw new OrchestrationError('validation', 'Specify either folderId or folderScope, not both')
  }
  const scoped = [
    fileOwnerCondition(owner),
    options.fileIds ? inArray(workspaceFiles.id, [...options.fileIds]) : undefined,
    scope === 'all'
      ? undefined
      : scope === 'archived'
        ? isNotNull(workspaceFiles.deletedAt)
        : isNull(workspaceFiles.deletedAt),
    folderId === undefined ? undefined : workspaceFileFolderIdCondition(folderId),
    workspaceFileFolderScopeCondition(folderScope),
    name === undefined ? undefined : eq(workspaceFiles.originalName, name),
    searchFilter(workspaceFiles.originalName, search),
    workspaceFileKindCondition(options.kinds),
    workspaceFileSizeCondition(options.sizeBuckets),
    options.uploadedBy && options.uploadedBy.length > 0
      ? inArray(workspaceFiles.userId, [...options.uploadedBy])
      : undefined,
  ]
  const { page, nextKeys } =
    sortBy === 'type' || sortBy === 'owner'
      ? await readComputedSortPage(owner, sortBy, scoped, options, client)
      : await readIndexedSortPage(sortBy, scoped, options, client)

  const folders = !page.some((file) => file.folderId)
    ? []
    : (options.folders ?? (await listFileFolders(owner, { scope: 'all' }, client)))
  const paths = buildWorkspaceFileFolderPathMap([...folders])
  const files = page.map((file) => mapFileRecord(file, owner, paths))
  return { files, nextKeys }
}

/** One page of `rows` over-fetched by one, and the keys that resume after it. */
function cutPage<Row>(keys: readonly KeysetKey<Row>[], rows: Row[], limit: number) {
  const page = rows.slice(0, limit)
  const last = page.at(-1)
  return { page, nextKeys: rows.length > limit && last ? encodeKeyset(keys, last) : null }
}

/** The cursor's `WHERE` half, or a classified 400 when the cursor does not fit the sort. */
function resumeCondition<Row>(
  keys: readonly KeysetKey<Row>[],
  after: CursorKey[] | undefined,
  sortOrder: ListSortOrder
): SQL | undefined {
  if (!after) return undefined
  const condition = keysetAfter(keys, after, sortOrder)
  if (!condition) throw new OrchestrationError('validation', INVALID_CURSOR_MESSAGE)
  return condition
}

/** A page under a sort an index serves: name, size, or a timestamp. */
async function readIndexedSortPage(
  sortBy: V2FileSortBy,
  scoped: (SQL | undefined)[],
  options: QueryWorkspaceFilesOptions,
  client: DbOrTx
) {
  const keys = workspaceFileSortKeys(sortBy, options.after)
  const rows: WorkspaceFilePageRow[] = await client
    .select(workspaceFilePageColumns(sortBy))
    .from(workspaceFiles)
    .where(and(...scoped, resumeCondition(keys, options.after, options.sortOrder)))
    .orderBy(...keysetOrderBy(keys, options.sortOrder))
    .limit(options.limit + 1)
  return cutPage(keys, rows, options.limit)
}

/**
 * A page under the Type or Owner sort, which order by a computed value: the label the Type column
 * shows, or the uploader's member name. Both order as the browser always has: by the value in the
 * requested direction, then by file name A→Z whichever way the column runs, then by id; a file
 * without a member owner last in both directions.
 *
 * Neither value is indexed, so the page sorts its scope (one folder's rows, reached through the
 * folder index). The value is computed once per scoped row, in a fenced subquery (`OFFSET 0`
 * keeps the planner from inlining it into the order and the cursor predicate), and the order,
 * keyset, and cursor all read that one column.
 */
async function readComputedSortPage(
  owner: EditableFileOwner,
  sortBy: 'type' | 'owner',
  scoped: (SQL | undefined)[],
  options: QueryWorkspaceFilesOptions,
  client: DbOrTx
) {
  const value =
    sortBy === 'type' ? workspaceFileTypeLabelExpression : fileOwnerNameExpression(owner)
  const sorted = client
    .select({
      ...workspaceFileListColumns,
      sortValue: sql<string | null>`${value}`.as('sort_value'),
    })
    .from(workspaceFiles)
    .where(and(...scoped))
    .offset(0)
    .as('sorted')
  type SortedRow = WorkspaceFileListRow & { sortValue: string | null }
  const name: KeysetKey<SortedRow> = {
    ...textKey<SortedRow>(sorted.originalName, (row) => row.originalName),
    direction: 'asc',
  }
  const id: KeysetKey<SortedRow> = {
    ...textKey<SortedRow>(sorted.id, (row) => row.id),
    direction: 'asc',
  }
  const keys: KeysetKey<SortedRow>[] =
    sortBy === 'type'
      ? [textKey<SortedRow>(sql`${sorted.sortValue}`, (row) => row.sortValue ?? ''), name, id]
      : [
          {
            ...numberKey<SortedRow>(
              sql`(case when ${sorted.sortValue} is null then 1 else 0 end)`,
              (row) => (row.sortValue === null ? 1 : 0)
            ),
            direction: 'asc',
          },
          textKey<SortedRow>(sql`coalesce(${sorted.sortValue}, '')`, (row) => row.sortValue ?? ''),
          name,
          id,
        ]
  const rows: SortedRow[] = await client
    .select()
    .from(sorted)
    .where(resumeCondition(keys, options.after, options.sortOrder))
    .orderBy(...keysetOrderBy(keys, options.sortOrder))
    .limit(options.limit + 1)
  const cut = cutPage(keys, rows, options.limit)
  const lastUsed = await readFileLastUsedAt(
    cut.page.map((row) => row.id),
    client
  )
  return {
    ...cut,
    page: cut.page.map((row) => ({ ...row, lastUsedAt: lastUsed.get(row.id) ?? null })),
  }
}

function normalizeWorkspaceFileReferenceSegments(fileReference: string): string[] {
  const trimmed = fileReference.trim().replace(/^\/+/, '')
  const withoutDeletedPrefix = trimmed.startsWith('recently-deleted/')
    ? trimmed.slice('recently-deleted/'.length)
    : trimmed

  if (withoutDeletedPrefix.startsWith('files/')) {
    const withoutPrefix = withoutDeletedPrefix.slice('files/'.length)
    if (withoutPrefix.endsWith('/meta.json')) {
      return decodeVfsReferenceSegments(withoutPrefix.slice(0, -'/meta.json'.length))
    }
    if (withoutPrefix.endsWith('/content')) {
      return decodeVfsReferenceSegments(withoutPrefix.slice(0, -'/content'.length))
    }
    return decodeVfsReferenceSegments(withoutPrefix)
  }

  return decodeVfsReferenceSegments(withoutDeletedPrefix)
}

/**
 * Canonical VFS path of a stored record: `uploads/<name>` for a chat upload, else the
 * `files/…` path of its folder and name.
 */
export function workspaceFileVfsPath(
  file: Pick<WorkspaceFileRecord, 'folderPath' | 'name' | 'vfsNamespace'>
): string {
  return canonicalWorkspaceFilePath({
    folderPath: file.folderPath,
    name: file.name,
    prefix: file.vfsNamespace,
  })
}

/**
 * Canonical sandbox mount path for an existing workspace file.
 */
export function getSandboxWorkspaceFilePath(
  file: Pick<WorkspaceFileRecord, 'folderPath' | 'name' | 'vfsNamespace'>
): string {
  return `/home/user/${workspaceFileVfsPath(file)}`
}

/**
 * Display name addressed by an `uploads/<name>` reference (percent-encoded per the VFS
 * convention), or null for any other shape. Only the two-segment form names a chat
 * upload: `files/uploads/…` is an ordinary folder path and keeps its meaning.
 */
export function parseChatUploadReference(fileReference: string): string | null {
  const trimmed = fileReference.trim().replace(/^\/+/, '')
  if (!trimmed.startsWith('uploads/')) return null
  const segments = decodeVfsPathSegments(trimmed)
  return segments.length === 2 ? segments[1] : null
}

/**
 * Display names are unique per chat. Mothership supplies that namespace; callers
 * without a chat scope retain the workspace-wide newest-name lookup.
 *
 * `name` is decoded from the path the upload notice prints, which VFS encoding normalizes
 * (NFC, control characters removed, whitespace runs collapsed and trimmed), while the stored
 * name keeps the uploaded spelling: a macOS screenshot carries U+202F before AM/PM. The stored
 * name is composed and stripped of control characters in SQL, and
 * {@link displaySegmentPattern} matches its whitespace the way the encoding collapses it.
 */
async function getChatUploadByName(
  workspaceId: string,
  name: string,
  chatId?: string
): Promise<WorkspaceFileRecord | null> {
  const storedName = sql`coalesce(${workspaceFiles.displayName}, ${workspaceFiles.originalName})`
  const [file] = await db
    .select()
    .from(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.workspaceId, workspaceId),
        eq(workspaceFiles.context, 'mothership'),
        chatId === undefined ? undefined : eq(workspaceFiles.chatId, chatId),
        sql`regexp_replace(normalize(${storedName}, NFC), '[\\x01-\\x1f\\x7f]', '', 'g') ~ ${displaySegmentPattern(name)}`,
        isNull(workspaceFiles.deletedAt)
      )
    )
    .orderBy(desc(workspaceFiles.uploadedAt))
    .limit(1)

  return file ? mapChatUploadRecord(file, workspaceId) : null
}

/**
 * Find a workspace file record in an existing list from either its id or a VFS/name reference.
 * For copilot `open_resource` and the resource panel, use {@link getWorkspaceFile} with the file id.
 */
export function findWorkspaceFileRecord(
  files: WorkspaceFileRecord[],
  fileReference: string
): WorkspaceFileRecord | null {
  const exactIdMatch = files.find((file) => file.id === fileReference)
  if (exactIdMatch) {
    return exactIdMatch
  }

  const referenceSegments = normalizeWorkspaceFileReferenceSegments(fileReference)
  const normalizedReference = referenceSegments.join('/')
  const normalizedIdMatch = files.find((file) => file.id === normalizedReference)
  if (normalizedIdMatch) {
    return normalizedIdMatch
  }

  const segmentKey = referenceSegments.map(normalizeVfsSegment).join('/')
  const normalizedPathMatch = files.find(
    (file) =>
      canonicalWorkspaceFilePath({ folderPath: file.folderPath, name: file.name }).slice(
        'files/'.length
      ) === segmentKey
  )
  if (normalizedPathMatch) return normalizedPathMatch

  return files.find((file) => normalizeVfsSegment(file.name) === segmentKey) ?? null
}

/** Resolves an ID or scoped VFS path without widening to another owner or scanning file contents. */
export async function resolveFileReference<const O extends EditableFileOwner>(
  owner: O,
  reference: string,
  client: DbOrTx = db
): Promise<OwnedFileRecord<O> | null> {
  let localReference = reference.trim().replace(/^\/+/, '')
  const namespace = owner.entityType === 'project' ? 'projects' : 'workspaces'
  if (localReference.startsWith(`${namespace}/`)) {
    const prefix = `${namespace}/${owner.entityId}/`
    if (!localReference.startsWith(prefix)) {
      throw new OrchestrationError('validation', 'File reference does not match its owner')
    }
    localReference = localReference.slice(prefix.length)
  }
  const isFileId = localReference.startsWith('wf_') || isUuid(localReference)
  if (!isFileId && !localReference.startsWith('files/')) {
    throw new OrchestrationError(
      'validation',
      'File reference must be an ID or an owner-scoped files path'
    )
  }
  let segments: string[]
  try {
    segments = decodeVfsPathSegments(
      isFileId ? localReference : localReference.slice('files/'.length)
    )
  } catch {
    throw new OrchestrationError('validation', 'Invalid file reference path')
  }
  if (segments.length === 0) throw new OrchestrationError('validation', 'File reference is empty')

  let folders: Awaited<ReturnType<typeof loadActiveFileFolderPathIndex>> | undefined
  const loadFolders = async () =>
    (folders ??= await loadActiveFileFolderPathIndex(owner, client, {
      maxRows: MAX_FOLDERS_PER_WORKSPACE,
    }))
  let selector: SQL
  if (isFileId) {
    selector = eq(workspaceFiles.id, localReference)
  } else {
    const folderPath = buildFolderPath(segments.slice(0, -1))
    let folderId: string | null = null
    if (folderPath !== '/') {
      const matchingFolders = [...(await loadFolders()).pathById].filter(
        ([, path]) =>
          parseFolderPath(path).map(normalizeVfsSegment).join('/') ===
          segments.slice(0, -1).map(normalizeVfsSegment).join('/')
      )
      if (matchingFolders.length > 1) {
        throw new OrchestrationError('conflict', 'File folder reference is ambiguous')
      }
      const match = matchingFolders[0]
      if (!match) return null
      folderId = match[0]
    }
    const name = segments.at(-1) ?? ''
    selector =
      and(
        workspaceFileNameFolderCondition(folderId),
        sql`regexp_replace(normalize(${workspaceFiles.originalName}, NFC), '[\\x01-\\x1f\\x7f]', '', 'g') ~ ${displaySegmentPattern(name)}`
      ) ?? sql`false`
  }
  const rows = await client
    .select()
    .from(workspaceFiles)
    .where(and(fileOwnerCondition(owner), isNull(workspaceFiles.deletedAt), selector))
    .limit(2)
  if (rows.length > 1) throw new OrchestrationError('conflict', 'File reference is ambiguous')
  const row = rows[0]
  if (!row) return null
  const folderRows = row.folderId ? [...(await loadFolders()).rowById.values()] : []
  return mapFileRecord(row, owner, buildWorkspaceFileFolderPathMap(folderRows))
}

async function getWorkspaceFileByExactReference(
  workspaceId: string,
  segments: string[]
): Promise<WorkspaceFileRecord | null> {
  if (segments.length === 0) return null
  if (segments.length === 1) {
    return getWorkspaceFileByName(workspaceId, segments[0], { folderId: null })
  }

  const folderId = await findWorkspaceFileFolderIdByPath(workspaceId, segments.slice(0, -1))
  return folderId ? getWorkspaceFileByName(workspaceId, segments.at(-1) ?? '', { folderId }) : null
}

/**
 * Resolve a workspace file record from either its id or a VFS/name reference.
 *
 * A reference that is already a file id resolves through the versioned read, so the record
 * carries the version of the very bytes it describes. The name and listing fallbacks return
 * records without one rather than pairing a row with a version a second query read later.
 * With `includeChatUploads`, an `uploads/<name>` path (or a chat upload's own id) reaches
 * the chat upload it names; chat uploads are never found through the listing fallback.
 * With `includeOwnedFiles`, an owner's path (`tests/<name>.test.js`, `changelog/<id>.md`) or the
 * file's own id reaches that owned file.
 */
export async function resolveWorkspaceFileReference(
  workspaceId: string,
  fileReference: string,
  options?: WorkspaceFileLookupOptions
): Promise<WorkspaceFileRecord | null> {
  if (options?.includeOwnedFiles) {
    const owned = parseOwnedFileReference(fileReference)
    if (owned) {
      const bodyFileId = await owned.kind.bodyFileIdForKey(workspaceId, owned.key)
      return bodyFileId
        ? getWorkspaceFileWithCurrentVersion(workspaceId, bodyFileId, { includeOwnedFiles: true })
        : null
    }
  }
  const includeChatUploads = options?.includeChatUploads === true
  if (includeChatUploads) {
    const uploadName = parseChatUploadReference(fileReference)
    if (uploadName !== null) {
      const upload = await getChatUploadByName(workspaceId, uploadName, options?.chatId)
      if (upload || options?.chatId !== undefined) return upload
    }
  }

  const referenceSegments = normalizeWorkspaceFileReferenceSegments(fileReference)
  const normalizedReference = referenceSegments.join('/')
  if (normalizedReference.startsWith('wf_') || isUuid(normalizedReference)) {
    const file = await getWorkspaceFileWithCurrentVersion(workspaceId, normalizedReference, {
      includeChatUploads,
      includeOwnedFiles: options?.includeOwnedFiles,
    })
    if (file) return file
  }

  const exactReferenceFile = await getWorkspaceFileByExactReference(workspaceId, referenceSegments)
  if (exactReferenceFile) return exactReferenceFile

  return (await findListedWorkspaceFiles(workspaceId, [fileReference])).get(fileReference) ?? null
}

/**
 * The live workspace file {@link findWorkspaceFileRecord} would pick for each reference from
 * the whole `listWorkspaceFiles` listing, read through one query for the references' candidate
 * rows instead of every file the workspace has. Ties on `uploadedAt` break by id, where the
 * listing had no order.
 */
export async function findListedWorkspaceFiles(
  workspaceId: string,
  fileReferences: readonly string[]
): Promise<Map<string, WorkspaceFileRecord | null>> {
  if (fileReferences.length === 0) return new Map()
  const candidates = await listWorkspaceFileCandidates(
    workspaceId,
    referenceCandidates(fileReferences)
  )
  return resolveListedReferences(candidates, fileReferences)
}

/** The ids and display-name keys {@link findWorkspaceFileRecord} can match `references` by. */
function referenceCandidates(references: readonly string[]) {
  const ids = new Set<string>()
  const leafNames = new Set<string>()
  for (const reference of references) {
    const segments = referenceSegmentsOrNull(reference)
    ids.add(reference)
    if (!segments) continue
    ids.add(segments.join('/'))
    const leaf = segments.at(-1)
    if (leaf !== undefined) leafNames.add(normalizeDisplaySegment(leaf))
  }
  return { ids: [...ids], leafNames: [...leafNames] }
}

/**
 * A batch reference's segments, or `null` for one that cannot name a file path (an empty or
 * dot segment). It still matches by exact id; it never fails the rest of the batch.
 */
function referenceSegmentsOrNull(reference: string): string[] | null {
  try {
    return normalizeWorkspaceFileReferenceSegments(reference)
  } catch (error) {
    if (error instanceof VfsPathError) return null
    throw error
  }
}

function resolveListedReferences(
  candidates: WorkspaceFileRecord[],
  references: readonly string[]
): Map<string, WorkspaceFileRecord | null> {
  return new Map(
    references.map((reference) => [
      reference,
      referenceSegmentsOrNull(reference) === null
        ? (candidates.find((file) => file.id === reference) ?? null)
        : findWorkspaceFileRecord(candidates, reference),
    ])
  )
}

/**
 * The live workspace files whose id is one of `ids`, whose storage key is one of `keys`, or
 * whose name displays as one of `leafNames`, oldest upload first, with folder paths.
 *
 * {@link findWorkspaceFileRecord}'s rules each require an id or a display-name match, so it picks
 * the same file from these rows as from the whole workspace, and extra rows matched by `keys`
 * change nothing. Read through the primary key, `workspace_files_key_active_unique`, and
 * `workspace_files_workspace_display_name_idx` instead of every file the workspace has.
 */
async function listWorkspaceFileCandidates(
  workspaceId: string,
  match: { ids: readonly string[]; keys?: readonly string[]; leafNames: readonly string[] }
): Promise<WorkspaceFileRecord[]> {
  const keys = match.keys ?? []
  const rows = await db
    .select(workspaceFileListColumns)
    .from(workspaceFiles)
    .where(
      and(
        workspaceFileScopeCondition(workspaceId, 'active'),
        or(
          match.ids.length === 0 ? undefined : inArray(workspaceFiles.id, [...match.ids]),
          keys.length === 0 ? undefined : inArray(workspaceFiles.key, [...keys]),
          match.leafNames.length === 0
            ? undefined
            : inArray(displaySegmentKey(workspaceFiles.originalName), [...match.leafNames])
        )
      )
    )
    .orderBy(workspaceFiles.uploadedAt, workspaceFiles.id)
  return hydrateWorkspaceFilePaths(rows, workspaceId)
}

/**
 * Live workspace files by id, by storage key, by exact name in any folder (`names`, taken as
 * written rather than as a VFS path), and by reference (resolved as
 * {@link findListedWorkspaceFiles} resolves it), from one read and one folder-path hydration.
 * `files` holds each match once, oldest upload first. Another workspace's ids and keys, deleted
 * files, chat uploads, and owned files never match.
 */
export async function lookupActiveWorkspaceFiles(
  workspaceId: string,
  lookup: {
    ids: readonly string[]
    keys: readonly string[]
    names?: readonly string[]
    references: readonly string[]
  }
): Promise<{ files: WorkspaceFileRecord[]; references: Map<string, WorkspaceFileRecord | null> }> {
  const names = new Set(lookup.names)
  if (lookup.ids.length + lookup.keys.length + names.size + lookup.references.length === 0) {
    return { files: [], references: new Map() }
  }
  const byReference = referenceCandidates(lookup.references)
  const candidates = await listWorkspaceFileCandidates(workspaceId, {
    ids: [...lookup.ids, ...byReference.ids],
    keys: lookup.keys,
    leafNames: [...byReference.leafNames, ...[...names].map(normalizeDisplaySegment)],
  })
  const references = resolveListedReferences(candidates, lookup.references)
  const ids = new Set(lookup.ids)
  const keys = new Set(lookup.keys)
  const resolved = new Set([...references.values()].map((file) => file?.id))
  return {
    files: candidates.filter(
      (file) =>
        ids.has(file.id) || keys.has(file.key) || names.has(file.name) || resolved.has(file.id)
    ),
    references,
  }
}

/**
 * How a palette query can match a name, each spelled for SQL, mirroring the Cmd+K matcher the
 * file list used to run in the browser: the name containing the query; for a multi-word query,
 * containing every word in any order; its letters in order starting at a word boundary (`qrep`
 * finds `Quarterly-Report`); and, beyond what that matcher had, a fuzzy match (`query <%` name,
 * pg_trgm word similarity) so a typo still finds the file. All case-insensitive.
 */
function paletteNameMatches(column: SQLWrapper, query: string) {
  const escaped = escapeLikePattern(query)
  const words = query.split(/\s+/).filter(Boolean)
  const letters = [...query.replace(/\s+/g, '')]
  return {
    exact: sql`${column} ILIKE ${escaped}`,
    prefix: sql`${column} ILIKE ${`${escaped}%`}`,
    contains: sql`${column} ILIKE ${`%${escaped}%`}`,
    allWords:
      words.length > 1
        ? and(...words.map((word) => sql`${column} ILIKE ${`%${escapeLikePattern(word)}%`}`))
        : undefined,
    initials:
      letters.length > 1
        ? sql`${column} ~* ${`(^|[ _/.:()-])${letters.map(escapeRegExp).join('.*')}`}`
        : undefined,
    fuzzy: sql`${query} <% ${column}`,
  }
}

/**
 * The ids of the workspace's live file folders whose name a palette query matches (see
 * {@link paletteNameMatches}), for a search that also finds files by the folders they sit in.
 */
export async function findWorkspaceFileFoldersMatching(
  workspaceId: string,
  query: string
): Promise<string[]> {
  const matches = paletteNameMatches(folder.name, query)
  const rows = await db
    .select({ id: folder.id })
    .from(folder)
    .where(
      and(
        eq(folder.workspaceId, workspaceId),
        eq(folder.resourceType, 'file'),
        isNull(folder.deletedAt),
        or(matches.contains, matches.allWords, matches.initials, matches.fuzzy)
      )
    )
  return rows.map((row) => row.id)
}

export interface SearchWorkspaceFileRecordsOptions {
  query: string
  /** The folder scope searched: one id, `null` for the root, or several ids; absent, every folder. */
  folderId?: string | null | readonly string[]
  /** Folders whose files match by path: files in any of them count as matches. */
  pathFolderIds: readonly string[]
  limit: number
  /** The workspace's active folders, to hydrate folder paths without reading the tree again. */
  folders?: readonly Pick<WorkspaceFileFolderRecord, 'id' | 'name' | 'parentId'>[]
}

/** How well a file matched, lowest first; `initials` sits with `loose`, after it. */
const SEARCH_TIER = { exact: 0, prefix: 1, contains: 2, loose: 3, path: 4 } as const

/**
 * Live workspace files a palette query finds (see {@link paletteNameMatches}), best match first:
 * the name equal to the query, then starting with it, then containing it or every word of it,
 * then a fuzzy match or its initials, then files under a folder that matched (`pathFolderIds`).
 * Within a tier, closer word similarity first, then by name.
 *
 * The first read is the one the `(workspace_id, original_name gin_trgm_ops)` index answers —
 * substring, word, and fuzzy predicates, plus the matched folders — with each row's tier and
 * similarity computed once. An initials pattern holds too few letters to index, so it runs as a
 * second read only when the first leaves room under `limit`, and its files rank after the first
 * read's fuzzy matches.
 */
export async function searchWorkspaceFileRecords(
  workspaceId: string,
  options: SearchWorkspaceFileRecordsOptions
): Promise<WorkspaceFileRecord[]> {
  const { query, limit } = options
  const name = workspaceFiles.originalName
  const matches = paletteNameMatches(name, query)
  const containsAll = or(matches.contains, matches.allWords) ?? matches.contains
  const inPath =
    options.pathFolderIds.length > 0
      ? workspaceFileFolderIdCondition(options.pathFolderIds)
      : undefined
  const scope = and(
    workspaceFileScopeCondition(workspaceId, 'active'),
    options.folderId === undefined ? undefined : workspaceFileFolderIdCondition(options.folderId)
  )
  const tier = sql<number>`(case
    when ${matches.exact} then ${SEARCH_TIER.exact}
    when ${matches.prefix} then ${SEARCH_TIER.prefix}
    when ${containsAll} then ${SEARCH_TIER.contains}
    when ${matches.fuzzy} then ${SEARCH_TIER.loose}
    else ${SEARCH_TIER.path} end)`.mapWith(Number)
  const similarity = sql<number>`word_similarity(${query}, ${name})`
  const indexed = await db
    .select({
      ...workspaceFileListColumns,
      tier: tier.as('search_tier'),
      similarity: similarity.as('search_similarity'),
    })
    .from(workspaceFiles)
    .where(and(scope, or(containsAll, matches.fuzzy, inPath)))
    .orderBy(
      sql`search_tier`,
      sql`search_similarity desc`,
      workspaceFiles.originalName,
      workspaceFiles.id
    )
    .limit(limit)

  let rows: WorkspaceFileListRow[] = indexed
  if (matches.initials && indexed.length < limit) {
    const byInitials = await db
      .select(workspaceFileListColumns)
      .from(workspaceFiles)
      .where(
        and(
          scope,
          matches.initials,
          indexed.length > 0
            ? not(
                inArray(
                  workspaceFiles.id,
                  indexed.map((row) => row.id)
                )
              )
            : undefined
        )
      )
      .orderBy(desc(similarity), workspaceFiles.originalName, workspaceFiles.id)
      .limit(limit - indexed.length)
    const before = indexed.filter((row) => row.tier <= SEARCH_TIER.loose)
    rows = [...before, ...byInitials, ...indexed.slice(before.length)]
  }
  return hydrateWorkspaceFilePaths(rows, workspaceId, { folders: options.folders })
}

export interface WorkspaceFileFolderUsage {
  fileCount: number
  sizeBytes: number
}

/**
 * Live file count and stored bytes held directly in each of `folderIds` (not their subfolders),
 * as one grouped read. Folders holding no live file are absent from the result.
 *
 * The predicate is the live workspace-file indexes' own, with no `project_id`/`organization_id`
 * terms (`workspace_files_owner_check` rules both out once `workspace_id` is set), so the folder
 * key seeks `workspace_files_workspace_folder_uploaded_idx`; see its note in `schema.ts`.
 */
export async function aggregateWorkspaceFileFolderUsage(
  workspaceId: string,
  folderIds: readonly string[]
): Promise<Map<string, WorkspaceFileFolderUsage>> {
  if (folderIds.length === 0) return new Map()
  const rows = await db
    .select({
      folderId: workspaceFileFolderKey,
      fileCount: sql<number>`count(*)::int`.mapWith(Number),
      sizeBytes: sql<number>`coalesce(sum(${workspaceFiles.sizeBytes}), 0)::bigint`.mapWith(Number),
    })
    .from(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.workspaceId, workspaceId),
        eq(workspaceFiles.context, 'workspace'),
        isNull(workspaceFiles.deletedAt),
        workspaceFileFolderIdCondition(folderIds)
      )
    )
    .groupBy(workspaceFileFolderKey)
  return new Map(
    rows.map((row) => [row.folderId, { fileCount: row.fileCount, sizeBytes: row.sizeBytes }])
  )
}

async function loadWorkspaceFileContext(
  fileId: string,
  options: WorkspaceFileLookupOptions & {
    includeDeleted?: boolean
    includeArchivedWorkspace?: boolean
  }
): Promise<WorkspaceFileLifecycleContext | null> {
  const [context] = await db
    .select({
      fileId: workspaceFiles.id,
      fileContext: workspaceFiles.context,
      workspaceId: workspace.id,
      workspaceOrganizationId: workspace.organizationId,
      allowPersonalApiKeys: workspace.allowPersonalApiKeys,
      billedAccountUserId: workspace.billedAccountUserId,
      deletedAt: workspaceFiles.deletedAt,
      ownership: {
        projectId: workspaceFiles.projectId,
        context: workspaceFiles.context,
        workspaceId: workspaceFiles.workspaceId,
        organizationId: workspaceFiles.organizationId,
        userId: workspaceFiles.userId,
        chatId: workspaceFiles.chatId,
      },
    })
    .from(workspaceFiles)
    .innerJoin(workspace, eq(workspaceFiles.workspaceId, workspace.id))
    .where(
      and(
        eq(workspaceFiles.id, fileId),
        workspaceFileContextCondition(options),
        options.includeDeleted ? undefined : isNull(workspaceFiles.deletedAt),
        options.includeArchivedWorkspace ? undefined : isNull(workspace.archivedAt)
      )
    )
    .limit(1)

  if (
    !context ||
    !matchesFileOwner(resolveFileOwner(context.ownership), {
      entityType: 'workspace',
      entityId: context.workspaceId,
    })
  ) {
    return null
  }
  return omit(context, ['ownership'])
}

/** Loads canonical active-workspace identity; chat uploads and deleted files require explicit opt-in. */
export async function loadActiveWorkspaceFileContext(
  fileId: string,
  options?: WorkspaceFileLookupOptions & { includeDeleted?: boolean }
): Promise<ActiveWorkspaceFileContext | null> {
  const context = await loadWorkspaceFileContext(fileId, {
    includeDeleted: options?.includeDeleted,
    includeChatUploads: options?.includeChatUploads,
    includeOwnedFiles: options?.includeOwnedFiles,
  })
  return context ? omit(context, ['deletedAt']) : null
}

/** Loads workspace files for lifecycle transitions; the manager enforces the operation's archive policy. */
export async function loadWorkspaceFileLifecycleContext(
  fileId: string
): Promise<WorkspaceFileLifecycleContext | null> {
  return loadWorkspaceFileContext(fileId, { includeDeleted: true, includeArchivedWorkspace: true })
}

/**
 * Load the canonical authorization context for an active workspace.
 *
 * The query deliberately throws database failures so callers cannot mistake an unavailable
 * workspace for a missing one. Authentication and authorization remain the caller's concern.
 */
export async function loadActiveWorkspaceContext(
  workspaceId: string
): Promise<ActiveWorkspaceContext | null> {
  const [context] = await db
    .select({
      workspaceId: workspace.id,
      workspaceOrganizationId: workspace.organizationId,
      allowPersonalApiKeys: workspace.allowPersonalApiKeys,
      billedAccountUserId: workspace.billedAccountUserId,
    })
    .from(workspace)
    .where(and(eq(workspace.id, workspaceId), isNull(workspace.archivedAt)))
    .limit(1)

  return context ?? null
}

/**
 * Get a specific workspace file.
 *
 * By default a DB error is logged and swallowed to `null` — for most callers "couldn't load it"
 * and "doesn't exist" are handled the same way. Pass `{ throwOnError: true }` when the caller must
 * distinguish a genuinely-absent file (`null`) from a transient read failure (throws): the
 * collaborative-doc seed builder relies on this so a DB blip never looks like an empty file and gets
 * seeded as blank content over the real document.
 *
 * Chat uploads are admitted only on explicit opt-in (see {@link WorkspaceFileLookupOptions}).
 */
export async function getWorkspaceFile(
  workspaceId: string,
  fileId: string,
  options?: WorkspaceFileLookupOptions & {
    includeDeleted?: boolean
    throwOnError?: boolean
    /** Also read when the content was last used, for a read that presents it. */
    includeLastUsed?: boolean
  }
): Promise<WorkspaceFileRecord | null> {
  try {
    const { includeDeleted = false } = options ?? {}
    const files = await db
      .select()
      .from(workspaceFiles)
      .where(
        and(
          eq(workspaceFiles.id, fileId),
          eq(workspaceFiles.workspaceId, workspaceId),
          workspaceFileContextCondition(options),
          ...(includeDeleted ? [] : [isNull(workspaceFiles.deletedAt)])
        )
      )
      .limit(1)

    const [row] = files
    if (!row) return null
    const lastUsedAt = options?.includeLastUsed
      ? ((await readFileLastUsedAt([row.id])).get(row.id) ?? null)
      : undefined

    return mapSingleWorkspaceFileRecord({ ...row, lastUsedAt }, workspaceId)
  } catch (error) {
    logger.error(`Failed to get workspace file ${fileId}:`, error)
    if (options?.throwOnError) throw error
    return null
  }
}

/**
 * {@link getWorkspaceFile} plus the number of the version its record describes, read in one
 * statement so a concurrent write can never pair this record with another write's version.
 */
export async function getWorkspaceFileWithCurrentVersion(
  workspaceId: string,
  fileId: string,
  options?: WorkspaceFileLookupOptions & { includeDeleted?: boolean }
): Promise<VersionedWorkspaceFileRecord | null> {
  const [row] = await db
    .select({
      file: workspaceFiles,
      currentVersion: currentWorkspaceFileVersionNumberSql(),
      lastUsedAt: fileLastUsedAt,
    })
    .from(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.id, fileId),
        workspaceFileScopeCondition(
          workspaceId,
          options?.includeDeleted ? 'all' : 'active',
          options
        )
      )
    )
    .limit(1)
  if (!row) return null
  return {
    ...(await mapSingleWorkspaceFileRecord(
      { ...row.file, lastUsedAt: row.lastUsedAt },
      workspaceId
    )),
    currentVersion: row.currentVersion,
  }
}

/**
 * Current version numbers for files already loaded elsewhere, keyed by id, read in one statement.
 *
 * Each entry carries the storage key the number describes, so a caller pairs it with its own row
 * only when the two still name the same bytes; a file rewritten since that row was read is left
 * without a version rather than given one for content it no longer holds.
 */
export async function getWorkspaceFileVersionsByKey(
  workspaceId: string,
  fileIds: readonly string[]
): Promise<Map<string, { key: string; currentVersion: number }>> {
  if (fileIds.length === 0) return new Map()
  const rows = await db
    .select({
      id: workspaceFiles.id,
      key: workspaceFiles.key,
      currentVersion: currentWorkspaceFileVersionNumberSql(),
    })
    .from(workspaceFiles)
    .where(
      and(inArray(workspaceFiles.id, [...fileIds]), workspaceFileScopeCondition(workspaceId, 'all'))
    )
  return new Map(rows.map((row) => [row.id, { key: row.key, currentVersion: row.currentVersion }]))
}

/**
 * Download the bytes a user should actually receive for a workspace file.
 *
 * Generated docs (docx/pptx/pdf/xlsx) store their GENERATION SOURCE as the primary
 * file, so {@link fetchWorkspaceFileBuffer} hands back JavaScript/Python text under
 * a `.docx` name. This resolves the rendered artifact instead, and is what every
 * download/attachment surface should call. Reach for the raw reader only when the
 * source itself is wanted (style extraction, compile checks, the copilot VFS).
 *
 * Throws `DocCompileUserError` when a generated doc's artifact is still compiling —
 * callers turn that into a retryable 409 rather than shipping source.
 */
export async function fetchServableWorkspaceFileBuffer(
  fileRecord: WorkspaceFileRecord,
  options: { maxBytes: number; signal?: AbortSignal; requestId?: string; reader: FileReader }
): Promise<ServableFile> {
  const { downloadServableFileFromStorage } = await import('@/lib/uploads/utils/file.server')

  // Callers that return these bytes record the use by file id; ingestion and copies record none.
  return downloadServableFileFromStorage(
    {
      id: fileRecord.id,
      name: fileRecord.name,
      url: fileRecord.url ?? fileRecord.path,
      size: fileRecord.size,
      type: fileRecord.type,
      key: fileRecord.key,
      context: fileRecord.storageContext ?? 'workspace',
    },
    options.requestId ?? generateRequestId(),
    logger,
    { ...options, recordUse: false }
  )
}

/**
 * Download raw workspace file content. For generated docs this is the GENERATION
 * SOURCE, not the rendered document — see {@link fetchServableWorkspaceFileBuffer}.
 */
export async function fetchWorkspaceFileBuffer(
  fileRecord: WorkspaceFileRecord,
  options: { maxBytes: number; signal?: AbortSignal }
): Promise<Buffer> {
  logger.info(`Downloading workspace file: ${fileRecord.name}`)

  try {
    const buffer = await downloadFile({
      key: fileRecord.key,
      context: fileRecord.storageContext ?? 'workspace',
      maxBytes: options.maxBytes,
      signal: options.signal,
    })
    logger.info(
      `Successfully downloaded workspace file: ${fileRecord.name} (${buffer.length} bytes)`
    )
    return buffer
  } catch (error) {
    // A cancelled read is not a download failure: surface the abort itself so the
    // caller sees cancellation, not a transport error it might retry or record.
    options.signal?.throwIfAborted()
    logger.error(`Failed to download workspace file ${fileRecord.name}:`, error)
    // Rethrow a `maxBytes` breach unwrapped: callers distinguish "too large" from a
    // transport failure to answer with their own placeholder, and re-wrapping it in a
    // plain Error would erase the only thing that tells the two apart.
    if (isPayloadSizeLimitError(error)) throw error
    throw new Error(
      `Failed to download file: ${getUserFacingErrorMessage(error, 'Unknown error')}`,
      { cause: error }
    )
  }
}

/**
 * Thrown by {@link updateWorkspaceFileContent} when its `expectedUpdatedAt` optimistic-concurrency
 * guard fails — the file changed out-of-band since the caller read it. Callers catch this to reconcile
 * (re-read + merge) rather than overwrite. Not a failure: the durable file is left untouched.
 */
export class ContentVersionConflictError extends Error {
  constructor(readonly fileId: string) {
    super(`Workspace file ${fileId} changed since it was read (optimistic-concurrency conflict)`)
    this.name = 'ContentVersionConflictError'
  }
}

export interface CommitFileContentOptions {
  commitOwner?: (tx: DbOrTx) => Promise<void>
  owner: EditableFileOwner
  fileId: string
  staged: StagedFileContent
  version: WorkspaceFileVersionWrite
  expectedUpdatedAt?: Date
  collabDocState?: PreparedCollabDocState
  secretProvenancePolicy?: WorkspaceFileSecretProvenancePolicy
}

/** Commits bytes, history and provenance after the caller has prepared the owner's accounting. */
export async function commitFileContentInTx(tx: DbTransaction, options: CommitFileContentOptions) {
  const { owner, fileId, staged } = options
  if (staged.contentHash === null)
    throw new Error('Content replacement requires staged bytes with a verified content hash')
  assertStagedFileOwner(owner, staged)
  if (options.collabDocState && !options.expectedUpdatedAt)
    throw new Error('Collaborative state updates require an expected content version')
  const [currentFile] = await tx
    .select()
    .from(workspaceFiles)
    .where(
      and(
        eq(workspaceFiles.id, fileId),
        owner.entityType === 'project'
          ? fileOwnerCondition(owner)
          : and(
              eq(workspaceFiles.workspaceId, owner.entityId),
              isNull(workspaceFiles.projectId),
              isNull(workspaceFiles.organizationId),
              contentWritableWorkspaceFileContextCondition
            ),
        isNull(workspaceFiles.deletedAt)
      )
    )
    .for('update')
    .limit(1)
  if (!currentFile) throw new OrchestrationError('not_found', 'File not found')
  if (
    options.expectedUpdatedAt &&
    currentFile.contentUpdatedAt.getTime() !== options.expectedUpdatedAt.getTime()
  )
    throw new ContentVersionConflictError(fileId)
  await keepStagedFileContentInTx(tx, staged)
  if (options.collabDocState) await saveCollabDocStateInTx(tx, fileId, options.collabDocState)
  const versionHead = await loadWorkspaceFileVersionHead(fileId, tx)
  const missingProjectProvenance =
    owner.entityType === 'project' && currentFile.secretProvenanceVersion === null
  const previousProvenance = isVersionHeadCurrent(versionHead, currentFile)
    ? undefined
    : missingProjectProvenance
      ? { status: 'unknown' as const, entries: [] }
      : await snapshotWorkspaceFileSecretProvenanceInTx(
          tx,
          fileId,
          currentFile.contentUpdatedAt,
          currentFile.secretProvenanceVersion
        )
  const sizeDiff = staged.size - getWorkspaceFileSize(currentFile)
  const now = new Date()
  // A file's content revision must advance even when clocks regress or two writes share a millisecond.
  const contentUpdatedAt = new Date(
    Math.max(now.getTime(), currentFile.contentUpdatedAt.getTime() + 1)
  )
  const [updatedFile] = await tx
    .update(workspaceFiles)
    .set({
      key: staged.key,
      sizeBytes: staged.size,
      contentType: staged.contentType,
      width: null,
      height: null,
      updatedAt: now,
      contentUpdatedAt,
    })
    .where(
      and(
        eq(workspaceFiles.id, fileId),
        owner.entityType === 'project'
          ? fileOwnerCondition(owner)
          : and(
              eq(workspaceFiles.workspaceId, owner.entityId),
              isNull(workspaceFiles.projectId),
              isNull(workspaceFiles.organizationId),
              contentWritableWorkspaceFileContextCondition
            ),
        isNull(workspaceFiles.deletedAt)
      )
    )
    .returning()
  if (!updatedFile) throw new OrchestrationError('not_found', 'File not found')
  await options.commitOwner?.(tx)
  let provenancePolicy = options.secretProvenancePolicy
  if (
    owner.entityType === 'project' &&
    ((missingProjectProvenance && provenancePolicy?.mode === 'preserve') ||
      (provenancePolicy?.mode === 'reinstate' && provenancePolicy.snapshot.status === null))
  ) {
    provenancePolicy = { mode: 'replace', provenance: { status: 'unknown' } }
  }
  const nextProvenance = await applyWorkspaceFileSecretProvenancePolicyInTx(
    tx,
    fileId,
    currentFile,
    updatedFile.contentUpdatedAt,
    provenancePolicy
  )
  const recorded = await recordWorkspaceFileVersionInTx(tx, {
    workspaceId: owner.entityType === 'workspace' ? owner.entityId : null,
    head: versionHead,
    previous: currentFile,
    previousProvenance,
    next: updatedFile,
    nextProvenance,
    contentHash: staged.contentHash,
    write: options.version,
    now,
  })
  const storageCleanupEventIds = await enqueueWorkspaceFileStorageCleanups(
    tx,
    recorded.releasedKeys,
    owner.entityType
  )
  return {
    file: updatedFile,
    previous: currentFile,
    sizeDiff,
    currentVersion: recorded.version,
    storageCleanupEventIds,
  }
}

/**
 * Updates a workspace file through a versioned object swap. Blob I/O completes
 * before the short metadata-and-ledger transaction.
 */
export async function updateWorkspaceFileContent(
  workspaceId: string,
  fileId: string,
  userId: string,
  content: Buffer,
  contentType: string | undefined,
  options: {
    /** How this write is recorded in the file's version history. */
    version: WorkspaceFileVersionWrite
    /**
     * Whether to stream this write into any open collaborative editor as a live CRDT merge. Defaults
     * to `true`, so EVERY external write path (copilot tools, the file tool, the content route) reaches
     * an open editor through this one chokepoint — no per-writer wiring to forget. Pass `false` only
     * for a write that must NOT touch the live doc: the relay's own project-to-markdown persist (which
     * would otherwise merge the doc back into itself in a loop), and empty-shell creates whose real
     * content arrives via a subsequent write.
     */
    syncLiveDoc?: boolean
    /**
     * Optimistic-concurrency guard (RFC 7232 `If-Match` semantics). When set, the write commits only
     * if the file's `contentUpdatedAt` still equals this value — no content write intervened; otherwise it
     * throws {@link ContentVersionConflictError} without clobbering. Checked against the
     * `SELECT … FOR UPDATE`-locked row, so it is atomic with the write. Used by the collab persist so
     * projecting the live doc back to markdown can never silently overwrite an out-of-band edit.
     */
    expectedUpdatedAt?: Date
    /** Commit with the markdown projection; requires the expected content version. */
    collabDocState?: PreparedCollabDocState
    /**
     * Derived edits must explicitly preserve; trusted whole replacements must explicitly replace.
     * An omitted policy is classified as unknown rather than inheriting provenance across new bytes.
     */
    secretProvenancePolicy?: WorkspaceFileSecretProvenancePolicy
    /** Records what the file's owner derives from these bytes, atomically with the bytes. */
    commitOwner?: (tx: DbOrTx) => Promise<void>
  }
): Promise<VersionedWorkspaceFileRecord> {
  if (options.collabDocState && !options.expectedUpdatedAt) {
    throw new Error('Collaborative state updates require an expected content version')
  }
  logger.info(`Updating workspace file content: ${fileId} for workspace ${workspaceId}`)

  const fileRecord = await getWorkspaceFile(workspaceId, fileId, {
    includeOwnedFiles: true,
  })
  if (!fileRecord) {
    throw new OrchestrationError('not_found', 'File not found')
  }

  const nextContentType = contentType || fileRecord.type
  try {
    const staged = await stageFileContent({
      owner: { entityType: 'workspace', entityId: workspaceId },
      userId,
      name: fileRecord.name,
      contentType: nextContentType,
      content,
      folderId: fileRecord.folderId,
      copiedFromStoredFile: options.version.source === 'revert',
    })

    const finalized = await finalizeStagedFileContent(staged, async (tx) => {
      const accounting = await prepareFileAccountingInTx(tx, {
        entityType: 'workspace',
        entityId: workspaceId,
      })
      const committed = await commitFileContentInTx(tx, {
        owner: { entityType: 'workspace', entityId: workspaceId },
        fileId,
        staged,
        ...options,
      })
      const {
        file: updatedFile,
        previous: currentFile,
        sizeDiff,
        storageCleanupEventIds,
      } = committed
      const updatedUsage = await accounting.mutation.applyDelta(sizeDiff)

      const liveDocEventId =
        options.syncLiveDoc !== false &&
        (isMarkdownFile({ type: currentFile.contentType, name: currentFile.originalName }) ||
          isMarkdownFile({ type: updatedFile.contentType, name: updatedFile.originalName }))
          ? await enqueueFileLiveDocReconciliation(tx, {
              workspaceId,
              fileId,
              version: updatedFile.contentUpdatedAt.getTime(),
            })
          : undefined

      return {
        file: updatedFile,
        sizeDiff,
        updatedUsage,
        billing: accounting.billing,
        liveDocEventId,
        storageCleanupEventIds,
        currentVersion: committed.currentVersion,
      }
    })

    if (finalized.sizeDiff !== 0) {
      void maybeNotifyStorageLimitForBillingContext(
        finalized.billing,
        finalized.updatedUsage,
        finalized.sizeDiff < 0
      )
    }
    await finishFileContentEffects(
      { cleanupIds: finalized.storageCleanupEventIds, liveDocEventId: finalized.liveDocEventId },
      { workspaceId, fileId, reason: 'released version' }
    )

    const currentFolderPath =
      finalized.file.folderId === fileRecord.folderId ? fileRecord.folderPath : null

    logger.info(`Successfully updated workspace file content: ${finalized.file.originalName}`)

    return {
      ...mapWorkspaceFileRecord(
        finalized.file,
        workspaceId,
        finalized.file.folderId && currentFolderPath
          ? new Map([[finalized.file.folderId, currentFolderPath]])
          : new Map()
      ),
      currentVersion: finalized.currentVersion,
    }
  } catch (error) {
    // Preserve the typed conflict so callers can catch it and reconcile — it's an expected outcome of
    // the optimistic-concurrency guard, not a failure to wrap. The orphan upload was already cleaned up
    // by the inner finalization catch before it propagated here.
    if (
      error instanceof ContentVersionConflictError ||
      error instanceof CollabDocStateConflictError
    ) {
      throw error
    }
    // Same reasoning for an already-classified failure: a missing file and a blown storage quota are
    // caller-fixable outcomes that every surface maps to 404/413 by class. Re-wrapping them in a bare
    // Error stripped that classification and turned both into a 500.
    const classified = asOrchestrationError(error)
    if (classified) throw classified
    logger.error(`Failed to update workspace file content ${fileId}:`, error)
    throw new Error(
      `Failed to update file content: ${getUserFacingErrorMessage(error, 'Unknown error')}`,
      { cause: error }
    )
  }
}

/**
 * Deletes one superseded version of an active workspace file and releases its stored object. The
 * file row is locked so the delete serializes with content writes that supersede or prune history.
 */
export async function deleteWorkspaceFileVersion(
  workspaceId: string,
  fileId: string,
  version: number
): Promise<WorkspaceFileVersionDeletion['status']> {
  const deletion = await db.transaction(async (tx) => {
    await lockWorkspaceProject(tx, workspaceId)
    const [file] = await tx
      .select({ id: workspaceFiles.id })
      .from(workspaceFiles)
      .where(and(eq(workspaceFiles.id, fileId), workspaceFileScopeCondition(workspaceId, 'active')))
      .for('update')
      .limit(1)
    if (!file) throw new OrchestrationError('not_found', 'File not found')
    const result = await deleteWorkspaceFileVersionInTx(tx, fileId, version)
    return result.status === 'deleted'
      ? {
          status: result.status,
          cleanupEventIds: await enqueueWorkspaceFileStorageCleanups(tx, [result.key]),
        }
      : { status: result.status, cleanupEventIds: [] }
  })

  await processWorkspaceFileStorageCleanupsNow(deletion.cleanupEventIds, {
    workspaceId,
    fileId,
    reason: 'deleted version',
  })
  return deletion.status
}

/**
 * Rename a workspace file (updates the display name in the database)
 */
export async function renameWorkspaceFile(
  workspaceId: string,
  fileId: string,
  newName: string
): Promise<WorkspaceFileRecord> {
  return db.transaction(async (tx) => {
    const owner = { entityType: 'workspace', entityId: workspaceId } as const
    const row = await renameFileInTx(tx, owner, fileId, newName)
    const paths = buildWorkspaceFileFolderPathMap(
      await listFileFolders(owner, { scope: 'all' }, tx)
    )
    return mapWorkspaceFileRecord(row, workspaceId, paths)
  })
}

/** Renames under the owner's tree and file locks without changing the content identity. */
export async function renameFileInTx(
  tx: DbTransaction,
  owner: EditableFileOwner,
  fileId: string,
  newName: string
): Promise<WorkspaceFileRow> {
  const name = normalizeWorkspaceFileItemName(newName.trim(), 'File')
  if (owner.entityType === 'workspace') await lockWorkspaceProject(tx, owner.entityId)
  await lockFileDirectories(tx, [owner])
  const [file] = await tx
    .select()
    .from(workspaceFiles)
    .where(
      and(
        fileOwnerCondition(owner),
        eq(workspaceFiles.id, fileId),
        isNull(workspaceFiles.deletedAt)
      )
    )
    .for('update')
    .limit(1)
  if (!file) throw new OrchestrationError('not_found', 'File not found')
  if (file.originalName === name) return file
  // Renaming a stored file into a program would bypass the upload check; a stored one keeps its kind.
  const refusedName = refusedFileName(name)
  if (refusedName && getFileExtension(name) !== getFileExtension(file.originalName)) {
    throw new OrchestrationError('validation', refusedName)
  }
  const [conflict] = await tx
    .select({ id: workspaceFiles.id })
    .from(workspaceFiles)
    .where(
      and(
        fileOwnerCondition(owner),
        eq(workspaceFiles.originalName, name),
        workspaceFileNameFolderCondition(file.folderId),
        isNull(workspaceFiles.deletedAt)
      )
    )
    .limit(1)
  if (conflict) throw new FileConflictError(name)
  try {
    const [renamed] = await tx
      .update(workspaceFiles)
      .set({ originalName: name, updatedAt: new Date() })
      .where(
        and(
          fileOwnerCondition(owner),
          eq(workspaceFiles.id, fileId),
          isNull(workspaceFiles.deletedAt)
        )
      )
      .returning()
    if (!renamed) throw new OrchestrationError('not_found', 'File not found')
    return renamed
  } catch (error) {
    if (getPostgresErrorCode(error) === '23505') throw new FileConflictError(name)
    throw error
  }
}

/**
 * Soft delete a workspace file. With `expectedContentUpdatedAt`, refuses with
 * {@link ContentVersionConflictError} when its content was written since, checked under the row lock
 * the delete takes, so an edit that lands after the caller's read is never deleted with it.
 */
export async function deleteWorkspaceFile(
  workspaceId: string,
  fileId: string,
  options: { expectedContentUpdatedAt?: Date } = {}
): Promise<void> {
  logger.info(`Deleting workspace file: ${fileId}`)

  try {
    const fileRecord = await findWorkspaceFileForLifecycle(db, workspaceId, fileId)
    if (!fileRecord) {
      throw new OrchestrationError('not_found', 'File not found')
    }
    if (fileRecord.deletedAt) return

    const live = and(
      eq(workspaceFiles.id, fileId),
      eq(workspaceFiles.workspaceId, workspaceId),
      eq(workspaceFiles.context, 'workspace'),
      isNull(workspaceFiles.deletedAt)
    )
    const [archived] = await db.transaction(async (tx) => {
      await lockWorkspaceProject(tx, workspaceId)
      const expected = options.expectedContentUpdatedAt
      if (expected) {
        const [current] = await tx
          .select({ contentUpdatedAt: workspaceFiles.contentUpdatedAt })
          .from(workspaceFiles)
          .where(live)
          .for('update')
          .limit(1)
        if (current && current.contentUpdatedAt.getTime() !== expected.getTime()) {
          throw new ContentVersionConflictError(fileId)
        }
      }
      return tx
        .update(workspaceFiles)
        .set({ deletedAt: new Date(), updatedAt: new Date() })
        .where(live)
        .returning()
    })
    if (!archived) return

    logger.info(`Successfully archived workspace file: ${archived.originalName}`)
  } catch (error) {
    if (!(error instanceof ContentVersionConflictError)) {
      logger.error(`Failed to delete workspace file ${fileId}:`, error)
    }
    throw error
  }
}

/**
 * Permanently removes a file created by an in-flight archive extraction only while
 * its name, folder, and update timestamp still match the creation result. The matching
 * metadata deletion, accounting update, and durable storage-cleanup event commit together. This
 * is rollback-only: ordinary user deletion remains recoverable through
 * {@link deleteWorkspaceFile}.
 */
export async function purgeCreatedWorkspaceFile(params: {
  workspaceId: string
  fileId: string
  key: string
  expectedName: string
  expectedFolderId: string | null
  expectedUpdatedAt: Date
}): Promise<boolean> {
  const expectedFolder =
    params.expectedFolderId === null
      ? isNull(workspaceFiles.folderId)
      : eq(workspaceFiles.folderId, params.expectedFolderId)
  /** The full creation identity. Shared so the lock and the delete can never diverge. */
  const matchesCreatedFile = and(
    eq(workspaceFiles.id, params.fileId),
    eq(workspaceFiles.workspaceId, params.workspaceId),
    eq(workspaceFiles.key, params.key),
    eq(workspaceFiles.originalName, params.expectedName),
    expectedFolder,
    eq(workspaceFiles.updatedAt, params.expectedUpdatedAt),
    eq(workspaceFiles.context, 'workspace'),
    isNull(workspaceFiles.deletedAt)
  )
  const cleanupEventIds = await db.transaction(async (tx) => {
    const accounting = await prepareFileAccountingInTx(tx, {
      entityType: 'workspace',
      entityId: params.workspaceId,
    })
    const [lockedFile] = await tx
      .select({
        id: workspaceFiles.id,
        key: workspaceFiles.key,
        sizeBytes: workspaceFiles.sizeBytes,
      })
      .from(workspaceFiles)
      .where(matchesCreatedFile)
      .for('update')
      .limit(1)
    if (!lockedFile) return null

    const versionKeys = await listWorkspaceFileVersionKeysInTx(tx, lockedFile.id)

    const [deleted] = await tx
      .delete(workspaceFiles)
      .where(matchesCreatedFile)
      .returning({ id: workspaceFiles.id })
    if (!deleted) throw new Error('Locked archive-created file could not be deleted')

    await accounting.mutation.applyDelta(-getWorkspaceFileSize(lockedFile))
    const keys = new Set([lockedFile.key, ...versionKeys])
    return enqueueWorkspaceFileStorageCleanups(tx, [...keys])
  })
  if (!cleanupEventIds) return false

  await processWorkspaceFileStorageCleanupsNow(cleanupEventIds, {
    workspaceId: params.workspaceId,
    fileId: params.fileId,
    reason: 'archive rollback',
  })
  return true
}

export async function restoreWorkspaceFile(workspaceId: string, fileId: string): Promise<void> {
  const ws = await getWorkspaceWithOwner(workspaceId)
  if (!ws || ws.archivedAt) {
    throw new OrchestrationError('validation', 'Cannot restore file into an archived workspace')
  }
  const maxUniqueViolationRetries = 8
  for (let attempt = 0; attempt < maxUniqueViolationRetries; attempt++) {
    try {
      await db.transaction((tx) =>
        restoreFileInTx(tx, { entityType: 'workspace', entityId: workspaceId }, fileId)
      )
      return
    } catch (error) {
      if (!(error instanceof FileConflictError) || attempt === maxUniqueViolationRetries - 1) {
        throw error
      }
    }
  }
}

/**
 * Restores a retained head, re-rooting and deduplicating within its canonical owner. `restored`
 * reports whether this call restored it, read under the file's row lock.
 */
export async function restoreFileInTx(
  tx: DbTransaction,
  owner: EditableFileOwner,
  fileId: string
): Promise<{ file: WorkspaceFileRow; restored: boolean }> {
  if (owner.entityType === 'workspace') await lockWorkspaceProject(tx, owner.entityId)
  await lockFileDirectories(tx, [owner])
  const [file] = await tx
    .select()
    .from(workspaceFiles)
    .where(and(fileOwnerCondition(owner), eq(workspaceFiles.id, fileId)))
    .for('update')
    .limit(1)
  if (!file) throw new OrchestrationError('not_found', 'File not found')
  if (!file.deletedAt) return { file, restored: false }
  let folderId = file.folderId
  if (folderId) {
    const [parent] = await tx
      .select({ id: folder.id })
      .from(folder)
      .where(
        and(fileFolderOwnerCondition(owner), eq(folder.id, folderId), isNull(folder.deletedAt))
      )
      .limit(1)
    if (!parent) folderId = null
  }
  const originalName = await generateRestoreName(
    file.originalName,
    async (name) => {
      const [existing] = await tx
        .select({ id: workspaceFiles.id })
        .from(workspaceFiles)
        .where(
          and(
            fileOwnerCondition(owner),
            eq(workspaceFiles.originalName, name),
            workspaceFileNameFolderCondition(folderId),
            isNull(workspaceFiles.deletedAt)
          )
        )
        .limit(1)
      return Boolean(existing)
    },
    { hasExtension: true }
  )
  const [restored] = await tx
    .update(workspaceFiles)
    .set({ deletedAt: null, folderId, originalName, updatedAt: new Date() })
    .where(
      and(
        fileOwnerCondition(owner),
        eq(workspaceFiles.id, fileId),
        isNotNull(workspaceFiles.deletedAt)
      )
    )
    .returning()
    .catch((error: unknown) => {
      const nameConstraint =
        owner.entityType === 'project'
          ? 'workspace_files_project_folder_name_active_unique'
          : 'workspace_files_workspace_folder_name_active_unique'
      if (
        getPostgresErrorCode(error) === '23505' &&
        getPostgresConstraintName(error) === nameConstraint
      ) {
        throw new FileConflictError(originalName)
      }
      throw error
    })
  if (!restored) throw new OrchestrationError('conflict', 'File changed during restoration')
  return { file: restored, restored: true }
}
