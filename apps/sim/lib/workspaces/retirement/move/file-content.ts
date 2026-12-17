import { type WorkspaceFileRow, workspaceFileVersion } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { eq } from 'drizzle-orm'
import type { DbOrTx } from '@/lib/db/types'
import { isObjectNotFoundError } from '@/lib/uploads/core/errors'
import { downloadFile } from '@/lib/uploads/core/storage-service'
import {
  collectReferencedFileIds,
  getDocumentSourceLanguage,
  getE2BDocFormat,
  isCompiledDocumentBuffer,
} from '@/lib/uploads/documents'
import { DocCompileUserError } from '@/lib/uploads/documents/compile-error'
import { copyCompiledDoc } from '@/lib/uploads/documents/compiled-store'
import { embedScanFormat, listEmbeddedFileRefs } from '@/lib/uploads/server/embedded-image-refs'
import { getWorkspaceFileSize } from '@/lib/uploads/shared/types'
import { storedFileId } from '@/lib/uploads/utils/embedded-image-ref'
import {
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
 * Copies what was built from a generated document to the target workspace: from its current source,
 * and from those of its earlier versions, which a revert makes current.
 */
export async function copyGeneratedDocuments(
  executor: DbOrTx,
  file: ContentFile,
  sourceWorkspaceId: string,
  targetWorkspaceId: string
): Promise<void> {
  const format = await getE2BDocFormat(file.originalName)
  if (!format) return
  const versions = await executor
    .select({
      key: workspaceFileVersion.key,
      contentType: workspaceFileVersion.contentType,
      contentHash: workspaceFileVersion.contentHash,
      sizeBytes: workspaceFileVersion.sizeBytes,
    })
    .from(workspaceFileVersion)
    .where(eq(workspaceFileVersion.fileId, file.id))
  /** A file that was never edited may have no version row yet. */
  const contents = versions.some(({ key }) => key === file.key)
    ? versions
    : [...versions, { ...file, contentHash: null }]
  const sources = new Map<string, () => Promise<Buffer | null>>()
  for (const content of contents) {
    if (!needsRenderedArtifact(content.contentType, file.originalName)) continue
    const readSource = async () =>
      (content.sizeBytes ?? 0) > MAX_READ_BYTES ? null : readContent(content.key)
    let hash = content.contentHash
    if (hash === null) {
      const source = await readSource()
      if (source !== null) hash = sha256Hex(source)
    }
    if (hash !== null) sources.set(hash, readSource)
  }
  for (const [hash, readSource] of sources) {
    await copyCompiledDoc(
      sourceWorkspaceId,
      targetWorkspaceId,
      hash,
      readSource,
      format.ext,
      format.contentType
    )
  }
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
