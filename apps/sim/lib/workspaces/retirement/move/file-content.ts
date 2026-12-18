import { type WorkspaceFileRow, workspaceFileVersion } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { and, eq, inArray, or } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { MAX_SUPERSEDED_FILE_VERSIONS } from '@/lib/uploads/contexts/workspace/file-version-store'
import { isObjectNotFoundError } from '@/lib/uploads/core/errors'
import { downloadFile } from '@/lib/uploads/core/storage-service'
import {
  collectReferencedFileIds,
  getDocumentSourceLanguage,
  getE2BDocFormat,
  isCompiledDocumentBuffer,
} from '@/lib/uploads/documents'
import type { E2BDocFormat } from '@/lib/uploads/documents/compile'
import { DocCompileUserError } from '@/lib/uploads/documents/compile-error'
import { copyCompiledDoc, findCompiledDocBuilds } from '@/lib/uploads/documents/compiled-store'
import { embedScanFormat, listEmbeddedFileRefs } from '@/lib/uploads/server/embedded-image-refs'
import { getWorkspaceFileSize } from '@/lib/uploads/shared/types'
import { storedFileId } from '@/lib/uploads/utils/embedded-image-ref'
import {
  GENERATED_DOCUMENT_SOURCE_TYPES,
  isMarkdownFile,
  needsRenderedArtifact,
  resolveEffectiveMimeType,
} from '@/lib/uploads/utils/file'
import type { EditableFileOwner } from '@/lib/workspace-files/ownership'
import { isSimPageSource } from '@/lib/workspace-files/page-compile'
import { SIM_PAGE_CONTENT_TYPE } from '@/lib/workspace-files/page-content-type'
import { renderSimPageDocument } from '@/lib/workspace-files/page-document'
import {
  collectSimPageFileReferences,
  MAX_INLINE_IMAGE_REFERENCES,
} from '@/lib/workspace-files/page-document.server'

const MAX_READ_BYTES = 10 * 1024 * 1024

/** The workspace files that a file's content displays, named by id or by storage key. */
export interface FileReferences {
  ids: string[]
  keys: string[]
  /** False when the content could not be read to its end, so it may display others too. */
  complete: boolean
}

const NO_REFERENCES: FileReferences = { ids: [], keys: [], complete: true }

type ContentFile = Pick<
  WorkspaceFileRow,
  'id' | 'key' | 'originalName' | 'contentType' | 'sizeBytes'
>

/** How a file's content can name other files; null when its bytes stand alone. */
function referencingFormat(file: ContentFile): 'generated' | 'markdown' | 'html' | null {
  if (needsRenderedArtifact(file.contentType, file.originalName)) return 'generated'
  if (isMarkdownFile({ type: file.contentType, name: file.originalName })) return 'markdown'
  const type = resolveEffectiveMimeType(file.contentType, file.originalName)
  return type === SIM_PAGE_CONTENT_TYPE || embedScanFormat(type) === 'html' ? 'html' : null
}

/** Whether a file can name others but is too large to read for them. */
export function isTooLargeToRead(file: ContentFile): boolean {
  return referencingFormat(file) !== null && getWorkspaceFileSize(file) > MAX_READ_BYTES
}

/**
 * Reads what a file displays: the images a document or page embeds and the inputs a generated
 * document is built from. A link is followed rather than displayed, so it is not one, and a file
 * named only by a page's own script cannot be seen here.
 */
export async function readFileReferences(
  file: ContentFile,
  sourceWorkspaceId: string
): Promise<FileReferences> {
  const format = referencingFormat(file)
  if (format === null || isTooLargeToRead(file)) return NO_REFERENCES
  const content = await readContent(file.key)
  if (content === null) return NO_REFERENCES

  const text = content.toString('utf8')
  if (format === 'generated') return readDocumentInputs(file, content, text)
  if (format === 'html' && isSimPageSource(text)) {
    const page = renderSimPageDocument(text, { workspaceId: sourceWorkspaceId })
    const references = collectSimPageFileReferences(page)
    return {
      ids: references.map(({ fileId }) => storedFileId(fileId)),
      keys: [],
      complete: references.length <= MAX_INLINE_IMAGE_REFERENCES,
    }
  }
  const source: EditableFileOwner = { entityType: 'workspace', entityId: sourceWorkspaceId }
  const { ids, keys, complete } = listEmbeddedFileRefs(text, source, format)
  return { ids: ids.map(storedFileId), keys, complete }
}

/**
 * Retained versions of generated documents one move may copy the builds of: six documents at their
 * longest history. Each version costs a check of what was built from it, and a copy of anything
 * that was, so this is what keeps a move within its request.
 */
const MAX_GENERATED_VERSIONS_PER_MOVE = 6 * (MAX_SUPERSEDED_FILE_VERSIONS + 1)

/** Sources checked for builds at a time, two existence checks each: 32 storage calls at most. */
const CHECK_CONCURRENCY = 16

/**
 * Sources hashed or copied at a time. Either may read a source of up to `MAX_READ_BYTES`, and a
 * copy makes up to three storage calls at once, so a move holds at most 80 MB and 24 calls here.
 */
const READ_CONCURRENCY = 8

/** One retained version of a generated document, from which a build may have been stored. */
interface GeneratedSource {
  key: string
  contentHash: string | null
  sizeBytes: number
  format: E2BDocFormat
}

interface HashedSource extends GeneratedSource {
  /** sha256 (hex) of the source, which names what was built from it. */
  hash: string
}

/**
 * Copies what was built from the generated documents among `files` to the target workspace: from
 * each one's current source, and from those of its earlier versions, which a revert makes current.
 * Returns the documents that cannot move together because their versions are more than one move
 * copies the builds of; nothing is copied then.
 */
export async function copyGeneratedDocuments(
  executor: DbOrTx,
  files: readonly ContentFile[],
  sourceWorkspaceId: string,
  targetWorkspaceId: string
): Promise<Set<string>> {
  const documents = (
    await Promise.all(
      files.map(async (file) => {
        const format = await getE2BDocFormat(file.originalName)
        return format ? [{ file, format }] : []
      })
    )
  ).flat()
  const versions = await readRetainedVersions(executor, documents)
  if (versions === null) return new Set(documents.map(({ file }) => file.id))

  /** Only a version recorded without reading its bytes has no hash, so few are read here. */
  const hashed = await mapWithConcurrency(
    versions,
    READ_CONCURRENCY,
    async (version): Promise<HashedSource | null> => {
      if (version.contentHash !== null) return { ...version, hash: version.contentHash }
      const content = await readSource(version)
      return content === null ? null : { ...version, hash: sha256Hex(content) }
    }
  )
  const unique = new Map<string, HashedSource>()
  for (const version of hashed) {
    if (version) unique.set(`${version.format.ext}/${version.hash}`, version)
  }
  const found = await mapWithConcurrency(
    [...unique.values()],
    CHECK_CONCURRENCY,
    async (version) => ({
      version,
      builds: await findCompiledDocBuilds(sourceWorkspaceId, version.hash, version.format.ext),
    })
  )
  await mapWithConcurrency(
    found.filter(({ builds }) => builds.binary || builds.published),
    READ_CONCURRENCY,
    ({ version, builds }) =>
      copyCompiledDoc(
        sourceWorkspaceId,
        targetWorkspaceId,
        version.hash,
        builds,
        () => readSource(version),
        version.format.ext
      )
  )
  return new Set()
}

/**
 * The retained versions of the generated documents that can have a build, or null when there are
 * more than one move copies the builds of. Reads no more rows than that, and counts only versions
 * that hold a generator's source: an uploaded binary has nothing built from it.
 */
async function readRetainedVersions(
  executor: DbOrTx,
  documents: readonly { file: ContentFile; format: E2BDocFormat }[]
): Promise<GeneratedSource[] | null> {
  if (documents.length === 0) return []
  const rows = await executor
    .select({
      fileId: workspaceFileVersion.fileId,
      key: workspaceFileVersion.key,
      contentType: workspaceFileVersion.contentType,
      contentHash: workspaceFileVersion.contentHash,
      sizeBytes: workspaceFileVersion.sizeBytes,
    })
    .from(workspaceFileVersion)
    .where(
      and(
        inArray(
          workspaceFileVersion.fileId,
          documents.map(({ file }) => file.id)
        ),
        /** Only a generator's source can have a build; an empty type is judged by name below. */
        or(
          inArray(workspaceFileVersion.contentType, [...GENERATED_DOCUMENT_SOURCE_TYPES]),
          eq(workspaceFileVersion.contentType, '')
        )
      )
    )
    .limit(MAX_GENERATED_VERSIONS_PER_MOVE + 1)
  if (rows.length > MAX_GENERATED_VERSIONS_PER_MOVE) return null
  const versions = documents.flatMap(({ file, format }) => {
    const own = rows.filter((row) => row.fileId === file.id)
    /** A file that was never edited may have no version row yet. */
    const contents = own.some(({ key }) => key === file.key)
      ? own
      : [...own, { ...file, contentHash: null }]
    return contents.flatMap((content) =>
      needsRenderedArtifact(content.contentType, file.originalName)
        ? [
            {
              key: content.key,
              contentHash: content.contentHash,
              sizeBytes: content.sizeBytes ?? 0,
              format,
            },
          ]
        : []
    )
  })
  return versions.length > MAX_GENERATED_VERSIONS_PER_MOVE ? null : versions
}

/** Null when the source is too large to read, or gone. */
function readSource(source: GeneratedSource): Promise<Buffer | null> {
  return source.sizeBytes > MAX_READ_BYTES ? Promise.resolve(null) : readContent(source.key)
}

/** Null when the object is gone: such a file displays nothing, wherever it is. */
async function readContent(key: string): Promise<Buffer | null> {
  try {
    return await downloadFile({ key, context: 'workspace', maxBytes: MAX_READ_BYTES })
  } catch (error) {
    if (isObjectNotFoundError(error)) return null
    throw error
  }
}

async function readDocumentInputs(
  file: ContentFile,
  content: Buffer,
  text: string
): Promise<FileReferences> {
  const format = await getE2BDocFormat(file.originalName)
  if (!format || isCompiledDocumentBuffer(file.originalName, content)) return NO_REFERENCES
  try {
    const language = getDocumentSourceLanguage(text, format, file.contentType)
    return { ids: [...collectReferencedFileIds(text, language)], keys: [], complete: true }
  } catch (error) {
    /** Source that does not parse never built, so it has no inputs. */
    if (error instanceof DocCompileUserError) return NO_REFERENCES
    throw error
  }
}
