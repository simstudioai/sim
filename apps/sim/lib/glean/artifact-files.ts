import { createLogger } from '@sim/logger'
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
const MAX_FILES = 200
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

const extensionOf = ({ fileName, mimeType }: GleanFile) =>
  getFileExtension(ensureFileNameExtension(fileName, mimeType))

/** The one file with the ending the title has, or else the only document among them. */
function documentAmong(files: readonly GleanFile[], title: string): GleanFile | undefined {
  const ending = getFileExtension(title)
  const titled = files.filter((file) => ending !== '' && extensionOf(file) === ending)
  if (titled.length === 1) return titled[0]
  const documents = files.filter((file) => DOCUMENT_EXTENSIONS.has(extensionOf(file)))
  return documents.length === 1 ? documents[0] : undefined
}

async function archiveOf(files: readonly GleanFile[]): Promise<GleanFile> {
  const sorted = [...files].sort((a, b) => compareStrings(a.fileName, b.fileName))
  const paths = buildZipEntryPaths(
    sorted.map(({ fileName, mimeType }) => ({ name: fileName, contentType: mimeType }))
  )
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
  const tooLarge = () =>
    new GleanUnreadableError('too_large', 'The files are over the size limit together')
  const listed = links.reduce((total, { size = 0 }) => total + size, 0)
  if (links.length > MAX_FILES || (links.length > 1 && listed > GLEAN_MAX_FILE_BYTES)) {
    throw tooLarge()
  }

  const files: GleanFile[] = []
  let total = 0
  for (const { uri, name, size } of links) {
    const { bytes, mimeType } = await mcp.readResource({ uri, size })
    total += bytes.byteLength
    if (total > GLEAN_MAX_FILE_BYTES) throw tooLarge()
    files.push({ bytes, mimeType, fileName: name })
  }
  if (files.length === 1) return { file: files[0] }

  const document = documentAmong(files, title)
  logger.info('Glean gave an artifact in several files', {
    count: files.length,
    extensions: [...new Set(files.map(extensionOf))].sort(compareStrings),
    document: document ? extensionOf(document) : null,
  })
  if (!document) return { file: await archiveOf(files) }
  return {
    file: document,
    otherFiles: await archiveOf(files.filter((file) => file !== document)),
  }
}
