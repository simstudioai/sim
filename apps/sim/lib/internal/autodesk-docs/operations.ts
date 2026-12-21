import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isPayloadSizeLimitError } from '@/lib/core/utils/stream-limits'
import {
  type AutodeskDocsAuth,
  completeSignedUpload,
  dataManagementRequest,
  downloadSignedUrl,
  getSignedDownloadUrl,
  getSignedUploadUrl,
  putSignedUpload,
} from '@/lib/internal/autodesk-docs/client'
import type {
  AutodeskDocsDownloadFileInput,
  AutodeskDocsUploadFileInput,
} from '@/lib/internal/autodesk-docs/schema'
import { AutodeskOperationError } from '@/lib/internal/autodesk-oss/client'
import {
  createInternalToolFileResult,
  type InternalToolFileResult,
} from '@/lib/internal/tool-operations/file-result'
import { MAX_BUFFERED_TRANSFER_BYTES } from '@/lib/uploads/shared/types'
import { docNotReadyMessage, isDocNotReadyError } from '@/lib/uploads/utils/doc-not-ready'
import { processSingleFileToUserFile } from '@/lib/uploads/utils/file'
import { parseRawFileInput } from '@/lib/uploads/utils/file-schemas'
import { downloadServableFileFromStorage } from '@/lib/uploads/utils/file.server'
import type { FileReader } from '@/lib/workspace-files/file-reader'
import { assertToolFileAccess } from '@/app/api/files/authorization'
import type { UserFile } from '@/executor/types'
import {
  extensionTypes,
  includedOf,
  JSON_API_VERSION,
  mapItem,
  mapVersion,
  parseStorageId,
  projectPath,
  requireUrn,
  resourceOf,
  urnSegment,
  validDataManagementName,
} from '@/tools/autodesk_docs/utils'

const logger = createLogger('AutodeskDocsOperations')

/** Files are buffered in process both ways, so uploads and downloads share the transfer cap. */
const MAX_FILE_BYTES = MAX_BUFFERED_TRANSFER_BYTES

export interface AutodeskDocsOperationContext {
  requestId: string
  signal?: AbortSignal
  userId?: string
  workspaceId: string | undefined
  /** Who a file this one embeds is read as. */
  fileReader: FileReader
}

function tooLarge(bytes: number): AutodeskOperationError {
  const limit = MAX_FILE_BYTES / (1024 * 1024)
  return new AutodeskOperationError(
    `File is ${(bytes / (1024 * 1024)).toFixed(1)} MB; Autodesk Docs transfers are limited to ${limit} MB`,
    413
  )
}

/** Runs an ID or name check, turning its message into a 400 instead of a 500. */
function validated<T>(check: () => T): T {
  try {
    return check()
  } catch (error) {
    throw new AutodeskOperationError(getErrorMessage(error, 'Invalid input'), 400)
  }
}

function authOf(input: { accessToken: string; userId?: string | null }): AutodeskDocsAuth {
  const userId = input.userId?.trim()
  return { accessToken: input.accessToken, ...(userId ? { userId } : {}) }
}

async function resolveSourceFile(
  file: AutodeskDocsUploadFileInput['file'],
  context: AutodeskDocsOperationContext
): Promise<UserFile> {
  const rawFile = parseRawFileInput(file)
  if (!rawFile) throw new AutodeskOperationError('A file to upload is required', 400)
  if (!context.userId) throw new AutodeskOperationError('Authentication required', 401)
  let userFile
  try {
    userFile = processSingleFileToUserFile(rawFile, context.requestId, logger)
  } catch (error) {
    throw new AutodeskOperationError(getErrorMessage(error, 'Invalid file input'), 400)
  }
  const denied = await assertToolFileAccess(
    userFile.key,
    { userId: context.userId, workspaceId: context.workspaceId },
    context.requestId,
    logger
  )
  context.signal?.throwIfAborted()
  if (denied) throw new AutodeskOperationError('File not found', denied.status)
  if (userFile.size > MAX_FILE_BYTES) throw tooLarge(userFile.size)
  return userFile
}

/** Reads the bytes of an access-checked file, capped at {@link MAX_FILE_BYTES}. */
async function readSourceFile(
  userFile: UserFile,
  context: AutodeskDocsOperationContext
): Promise<Buffer> {
  try {
    const downloaded = await downloadServableFileFromStorage(userFile, context.requestId, logger, {
      reader: context.fileReader,
      maxBytes: MAX_FILE_BYTES,
      signal: context.signal,
    })
    return downloaded.buffer
  } catch (error) {
    context.signal?.throwIfAborted()
    if (isDocNotReadyError(error)) throw new AutodeskOperationError(docNotReadyMessage(), 409)
    if (isPayloadSizeLimitError(error)) throw tooLarge(error.observedBytes ?? userFile.size)
    throw new AutodeskOperationError(
      getErrorMessage(error, 'Failed to read the file to upload'),
      500
    )
  }
}

/** The lowercased extension of a file name, or `''` when it has none. */
function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : ''
}

/**
 * The item's current file name (its tip version's `name`). A new version's `name` becomes the
 * file's name in ACC and BIM 360, so a version added without a File Name keeps the existing one.
 */
async function currentFileName(
  auth: AutodeskDocsAuth,
  project: string,
  itemId: string,
  signal?: AbortSignal
): Promise<string | null> {
  const tip = await dataManagementRequest(
    auth,
    'GET',
    `${project}/items/${validated(() => urnSegment(itemId, 'itemId'))}/tip`,
    undefined,
    signal
  )
  return mapVersion(resourceOf(tip)).name
}

/**
 * Uploads a Sim file to an Autodesk project: as a new item in a folder, or as a new version of an
 * existing item. Storage → signed S3 upload → complete → register, as one operation so a failed
 * step never leaves the caller holding an upload key.
 *
 * @see https://aps.autodesk.com/en/docs/data/v2/tutorials/upload-file/
 */
export async function executeAutodeskDocsUploadFile(
  input: AutodeskDocsUploadFileInput,
  context: AutodeskDocsOperationContext
) {
  context.signal?.throwIfAborted()
  const itemId = input.itemId?.trim()
  // A new version lands on its item wherever it lives, so a folder still set from another
  // operation is ignored rather than rejected.
  const folderId = itemId ? undefined : input.folderId?.trim()
  if (!folderId && !itemId) {
    throw new AutodeskOperationError(
      'A Folder ID (new file) or an Item ID (new version) is required',
      400
    )
  }

  const project = validated(() => projectPath(input.projectId))
  const target = validated(() =>
    folderId
      ? { type: 'folders', id: requireUrn(folderId, 'folderId') }
      : { type: 'items', id: requireUrn(itemId, 'itemId') }
  )
  const types = validated(() => extensionTypes(input.projectId, input.folderKind ?? 'auto'))

  const sourceFile = await resolveSourceFile(input.file, context)

  const auth = authOf(input)
  let fileName = input.fileName?.trim()
  if (!fileName && target.type === 'items') {
    const tipName = await currentFileName(auth, project, target.id, context.signal)
    if (tipName && extensionOf(tipName) !== extensionOf(sourceFile.name)) {
      throw new AutodeskOperationError(
        `The file's extension differs from the current version (${tipName}); set File Name to name the new version`,
        400
      )
    }
    fileName = tipName ?? undefined
  }
  const validName = validated(() =>
    validDataManagementName(fileName || sourceFile.name, 'File name')
  )

  const buffer = await readSourceFile(sourceFile, context)
  if (buffer.length === 0) throw new AutodeskOperationError('File is empty', 400)
  if (buffer.length > MAX_FILE_BYTES) throw tooLarge(buffer.length)

  const storage = resourceOf(
    await dataManagementRequest(
      auth,
      'POST',
      `${project}/storage`,
      {
        jsonapi: JSON_API_VERSION,
        data: {
          type: 'objects',
          attributes: { name: validName },
          relationships: {
            target: { data: target },
          },
        },
      },
      context.signal
    )
  )
  const storageId = typeof storage.id === 'string' ? storage.id : ''
  if (!storageId) throw new AutodeskOperationError('Autodesk did not create storage', 502)
  const object = parseStorageId(storageId)

  const signed = await getSignedUploadUrl(auth, object, context.signal)
  await putSignedUpload(signed.url, buffer, context.signal)
  const objectId = await completeSignedUpload(auth, object, signed.uploadKey, context.signal)

  const storageRelationship = { data: { type: 'objects', id: objectId } }
  if (target.type === 'folders') {
    const created = await dataManagementRequest(
      auth,
      'POST',
      `${project}/items`,
      {
        jsonapi: JSON_API_VERSION,
        data: {
          type: 'items',
          attributes: {
            displayName: validName,
            extension: { type: types.item, version: '1.0' },
          },
          relationships: {
            tip: { data: { type: 'versions', id: '1' } },
            parent: { data: target },
          },
        },
        included: [
          {
            type: 'versions',
            id: '1',
            attributes: {
              name: validName,
              extension: { type: types.version, version: '1.0' },
            },
            relationships: { storage: storageRelationship },
          },
        ],
      },
      context.signal
    )
    const included = includedOf(created)
    const version = included.find((entry) => entry.type === 'versions')
    const item = mapItem(resourceOf(created), included)
    return {
      success: true,
      output: {
        item,
        version: item.tipVersion ?? (version ? mapVersion(version) : null),
        objectId,
      },
    }
  }

  const created = await dataManagementRequest(
    auth,
    'POST',
    `${project}/versions`,
    {
      jsonapi: JSON_API_VERSION,
      data: {
        type: 'versions',
        attributes: {
          name: validName,
          extension: { type: types.version, version: '1.0' },
        },
        relationships: {
          item: { data: target },
          storage: storageRelationship,
        },
      },
    },
    context.signal
  )
  const versionResource = resourceOf(created)
  const itemResource = includedOf(created).find((entry) => entry.type === 'items')
  return {
    success: true,
    output: {
      item: itemResource ? mapItem(itemResource, [versionResource]) : null,
      version: mapVersion(versionResource),
      objectId,
    },
  }
}

/**
 * Downloads one version of an Autodesk file (or an item's latest version) into a Sim file: version
 * → storage object → signed S3 download URL → bytes.
 *
 * @see https://aps.autodesk.com/en/docs/data/v2/tutorials/download-file/
 */
export async function executeAutodeskDocsDownloadFile(
  input: AutodeskDocsDownloadFileInput,
  context: AutodeskDocsOperationContext
): Promise<InternalToolFileResult> {
  context.signal?.throwIfAborted()
  const versionId = input.versionId?.trim()
  const itemId = input.itemId?.trim()
  if (!versionId && !itemId) {
    throw new AutodeskOperationError(
      'A Version ID, or an Item ID to download its latest version, is required',
      400
    )
  }

  const versionPath = validated(() => {
    const project = projectPath(input.projectId)
    return versionId
      ? `${project}/versions/${urnSegment(versionId, 'versionId')}`
      : `${project}/items/${urnSegment(itemId, 'itemId')}/tip`
  })
  const versionBody = await dataManagementRequest(
    authOf(input),
    'GET',
    versionPath,
    undefined,
    context.signal
  )
  const version = mapVersion(resourceOf(versionBody))
  if (!version.storageId) {
    throw new AutodeskOperationError(
      'This version has no stored file to download (it may still be processing, or be a link or composite design)',
      400
    )
  }
  if (version.storageSize !== null && version.storageSize > MAX_FILE_BYTES) {
    throw tooLarge(version.storageSize)
  }

  const storageId = version.storageId
  const object = validated(() => parseStorageId(storageId))
  const signed = await getSignedDownloadUrl(authOf(input), object, context.signal)
  if (signed.size !== null && signed.size > MAX_FILE_BYTES) throw tooLarge(signed.size)
  let downloaded: { buffer: Buffer; contentType: string | null }
  try {
    downloaded = await downloadSignedUrl(signed.url, MAX_FILE_BYTES, context.signal)
  } catch (error) {
    context.signal?.throwIfAborted()
    if (isPayloadSizeLimitError(error)) throw tooLarge(error.observedBytes ?? MAX_FILE_BYTES + 1)
    throw error
  }

  return createInternalToolFileResult(
    {
      buffer: downloaded.buffer,
      name: input.fileName?.trim() || version.name || version.displayName || 'download',
      mimeType: version.mimeType || downloaded.contentType || 'application/octet-stream',
    },
    (file) => ({ success: true, output: { file, version } })
  )
}
