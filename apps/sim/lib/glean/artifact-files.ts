import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { compareStrings } from '@sim/utils/string'
import JSZip from 'jszip'
import { GleanUnreadableError } from '@/lib/glean/errors'
import type { GleanMcp } from '@/lib/glean/mcp'
import { GLEAN_MAX_FILE_BYTES } from '@/lib/glean/transport'
import type { GleanFile } from '@/lib/glean/types'
import { bufferZipWithinLimit } from '@/lib/uploads/server/zip'
import { ensureFileNameExtension, getFileExtension } from '@/lib/uploads/utils/file'
import { buildZipEntryPaths } from '@/lib/uploads/zip-entry-path'

const logger = createLogger('GleanArtifactFiles')

/** Each file is a request of its own, and one document must leave a worker's time for others. */
const MAX_FILES = 100
const FILE_CONCURRENCY = 5
/** What an archive's own records may add to files that do not get smaller. */
const ZIP_OVERHEAD_BYTES = 1024 * 1024
/** The same files have to give the same bytes each time, or they would count as changed. */
const ZIP_ENTRY_DATE = new Date(Date.UTC(1980, 0, 1))

/** What people open as a document, rather than as one of its pictures or sources. */
const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set(['pptx', 'docx', 'xlsx', 'pdf'])

export interface GleanArtifactFiles {
  /** The document, or an archive of every file where none of them is clearly it. */
  file: GleanFile
  /** An archive of the files that came with the document. */
  otherFiles?: GleanFile
}

const extensionOf = ({ fileName }: GleanFile) => getFileExtension(fileName)

/** The one file with the ending the title has, or else the only document among them. */
function documentAmong(files: readonly GleanFile[], title: string): GleanFile | undefined {
  const filled = files.filter(({ bytes }) => bytes.byteLength > 0)
  const ending = getFileExtension(title)
  const titled = filled.filter((file) => ending !== '' && extensionOf(file) === ending)
  if (titled.length === 1) return titled[0]
  const documents = filled.filter((file) => DOCUMENT_EXTENSIONS.has(extensionOf(file)))
  return documents.length === 1 ? documents[0] : undefined
}

async function archiveOf(files: readonly GleanFile[]): Promise<GleanFile> {
  const sorted = [...files].sort(
    (a, b) => compareStrings(a.fileName, b.fileName) || Buffer.compare(a.bytes, b.bytes)
  )
  const paths = buildZipEntryPaths(sorted.map(({ fileName }) => ({ name: fileName })))
  const zip = new JSZip()
  for (const [index, { bytes }] of sorted.entries()) {
    zip.file(paths[index], bytes, { date: ZIP_ENTRY_DATE })
  }
  return {
    bytes: await bufferZipWithinLimit(zip, GLEAN_MAX_FILE_BYTES + ZIP_OVERHEAD_BYTES),
    fileName: 'files.zip',
    mimeType: 'application/zip',
  }
}

/**
 * Reads every file of an artifact. Most have one; Glean gives some, such as slides, in several, and
 * does not say which of them is the document.
 *
 * @throws {GleanUnreadableError} If one cannot be read, or they are too large or too many together.
 */
export async function readGleanArtifactFiles(
  mcp: GleanMcp,
  title: string,
  links: readonly { uri: string; name: string; size?: number }[]
): Promise<GleanArtifactFiles> {
  const isOneOfSeveral = links.length > 1
  if (links.length > MAX_FILES) {
    throw new GleanUnreadableError(
      'unexpected_shape',
      `get_artifact_version: ${links.length} files, more than expected`
    )
  }
  let total = 0
  const add = (bytes: number) => {
    total += bytes
    if (isOneOfSeveral && total > GLEAN_MAX_FILE_BYTES) {
      throw new GleanUnreadableError('too_large', 'The files are over the size limit together')
    }
  }
  for (const { size = 0 } of links) add(size)
  total = 0

  const files = await mapWithConcurrency(
    links,
    FILE_CONCURRENCY,
    async ({ uri, name, size }): Promise<GleanFile> => {
      const { bytes, mimeType } = await mcp.readResource({ uri, size, mayBeEmpty: isOneOfSeveral })
      add(bytes.byteLength)
      return { bytes, mimeType, fileName: ensureFileNameExtension(name, mimeType) }
    }
  )
  if (!isOneOfSeveral) return { file: files[0] }
  if (total === 0) throw new GleanUnreadableError('unexpected_shape', 'resources/read: contents')

  const document = documentAmong(files, title)
  logger.info('Glean gave an artifact in several files', {
    count: files.length,
    types: [...new Set(files.map(({ mimeType }) => mimeType))].sort(compareStrings),
    documentType: document?.mimeType ?? null,
  })
  if (!document) return { file: await archiveOf(files) }
  return {
    file: document,
    otherFiles: await archiveOf(files.filter((file) => file !== document)),
  }
}
