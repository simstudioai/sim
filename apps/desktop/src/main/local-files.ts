import type { BigIntStats } from 'node:fs'
import { lstat, stat } from 'node:fs/promises'
import { basename, join, relative, resolve, sep } from 'node:path'
import type {
  DesktopLocalFileEntry,
  DesktopLocalFileManifest,
  DesktopLocalFileRead,
  DesktopLocalFileResponse,
} from '@sim/desktop-bridge'
import { MAX_DESKTOP_IMPORT_FILE_BYTES } from '@sim/desktop-bridge'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { PDFDocument } from 'pdf-lib'
import { sameFileIdentity } from '@/main/file-identity'
import {
  accessDeniedMessage,
  detectTextEncoding,
  type LocalFileAccess,
  TEXT_ENCODING_SAMPLE_BYTES,
} from '@/main/local-filesystem'
import { localRealpath } from '@/main/local-realpath'
import { isWithinRoot } from '@/main/path-containment'

const CHUNK_BYTES = 8 * 1024 * 1024
const MAX_ENTRIES = 1000
const MAX_READ_BYTES = 64_000
/** Operating-system metadata files that are never the user's content. */
const IMPORT_SKIPPED_FILES: ReadonlySet<string> = new Set([
  '.DS_Store',
  'Thumbs.db',
  'desktop.ini',
  'Icon\r',
])
/** Version-control and dependency folders, large and regenerable, skipped inside an imported folder. */
const IMPORT_SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set(['.git', 'node_modules'])
const FINDER_ALIAS_MAGIC = Buffer.from('book\0\0\0\0mark', 'latin1')
const WINDOWS_1252_NOTE =
  'This file is not valid UTF-8, so it was decoded as Windows-1252 (Western European). Some characters may be wrong if it uses another encoding.'

type OpenedFile = Awaited<ReturnType<LocalFileAccess['open']>>

export interface LocalFileAuthorization {
  toolName: string
  args: Record<string, unknown>
}

/** Bigint fields, since NTFS file IDs exceed 2^53 and would collide as numbers. */
function revision(info: BigIntStats): string {
  return `${info.dev}:${info.ino}:${info.size}:${info.mtimeNs}`
}

function boundedInteger(value: unknown, fallback: number, max: number): number {
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > max)
    throw new Error(`Expected an integer between 0 and ${max}.`)
  return value
}

function assertImportPath(root: string, candidate: string): void {
  if (!isWithinRoot(root, candidate)) throw new Error('The file is outside this import source.')
}

function isSkippedImportName(name: string): boolean {
  return (
    IMPORT_SKIPPED_FILES.has(name) || IMPORT_SKIPPED_DIRECTORIES.has(name) || name.startsWith('._')
  )
}

/**
 * Whether a UTF-8 read's offset lands inside a multi-byte character, which a nextOffset this tool
 * returned never does. Such a read is a caller error, not a stray invalid byte.
 */
async function startsInsideUtf8Character(
  file: OpenedFile,
  offset: number,
  bytes: Buffer
): Promise<boolean> {
  if (offset === 0 || (bytes[0] & 0xc0) !== 0x80) return false
  let continuation = 1
  while (continuation < Math.min(3, bytes.length) && (bytes[continuation] & 0xc0) === 0x80)
    continuation++
  const before = Buffer.alloc(Math.min(3, offset))
  const { bytesRead } = await file.read(before, 0, before.length, offset - before.length)
  for (let length = 1; length <= bytesRead; length++) {
    try {
      // Complete unless the page ends first, so a malformed sequence is not taken for a split one.
      new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.concat([before.subarray(before.length - length), bytes.subarray(0, continuation)]),
        { stream: continuation === bytes.length }
      )
      return true
    } catch {}
  }
  return false
}

/** How many trailing bytes start a UTF-8 character that the buffer ends before completing. */
function incompleteUtf8Tail(bytes: Buffer): number {
  for (let index = bytes.length - 1; index >= Math.max(0, bytes.length - 3); index--) {
    const byte = bytes[index]
    if ((byte & 0xc0) === 0x80) continue
    if (byte < 0xc2 || byte > 0xf4) return 0
    const length = byte >= 0xf0 ? 4 : byte >= 0xe0 ? 3 : 2
    return bytes.length - index < length ? bytes.length - index : 0
  }
  return 0
}

/**
 * Text the read tool returns, in the encoding the file's start decides so every page decodes
 * alike, and ending so `nextOffset` always lands on a character boundary.
 */
async function decodeTextRead(
  file: OpenedFile,
  encoding: ReturnType<typeof detectTextEncoding>,
  bytes: Buffer,
  offset: number,
  more: boolean
): Promise<{ text: string; byteLength: number; note?: string } | null> {
  if (encoding === 'utf-16le' || encoding === 'utf-16be') {
    if (offset % 2 !== 0) throw new Error('This file is UTF-16 text; read from an even offset.')
    let text: string
    try {
      text = new TextDecoder(encoding, { fatal: true, ignoreBOM: true }).decode(bytes, {
        stream: more,
      })
    } catch {
      throw new Error(
        'The bytes at this offset are not valid UTF-16 text. Continue from a nextOffset this tool returned.'
      )
    }
    return { text, byteLength: text.length * 2 }
  }
  if (bytes.includes(0)) return null
  if (encoding === 'windows-1252') {
    const text = new TextDecoder('windows-1252').decode(bytes)
    return { text, byteLength: bytes.length, note: WINDOWS_1252_NOTE }
  }
  if (await startsInsideUtf8Character(file, offset, bytes))
    throw new Error(
      'This offset falls inside a UTF-8 character. Continue from a nextOffset this tool returned.'
    )
  // End before a character the page cut short; keeping the BOM keeps byte offsets exact.
  const page = more ? bytes.subarray(0, bytes.length - incompleteUtf8Tail(bytes)) : bytes
  const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(page)
  return { text, byteLength: page.length }
}

async function isFinderAlias(path: string, access: LocalFileAccess): Promise<boolean> {
  const file = await access.open(path)
  try {
    const header = Buffer.alloc(FINDER_ALIAS_MAGIC.length)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    return bytesRead === header.length && header.equals(FINDER_ALIAS_MAGIC)
  } finally {
    await file.close()
  }
}

/** A local file failure as shown to the model and user, without raw errno text or host paths for OS refusals. */
export function localFileErrorMessage(error: unknown): string {
  return accessDeniedMessage(error) ?? getErrorMessage(error)
}

async function readApprovedDirectory(path: string, access: LocalFileAccess) {
  const handle = await access.open(path, true)
  try {
    const listing = await handle.readDirectory(MAX_ENTRIES)
    const canonical = await access.resolve(path)
    const current = await lstat(canonical, { bigint: true })
    const opened = await handle.statBigint()
    if (canonical !== path || !sameFileIdentity(current, opened))
      throw new Error('The local directory changed while it was being read. Try again.')
    listing.entries.sort((left, right) => compareStrings(left.name, right.name))
    return listing
  } finally {
    await handle.close()
  }
}

async function inspect(
  path: string,
  args: Record<string, unknown>,
  access: LocalFileAccess
): Promise<DesktopLocalFileRead> {
  const info = await stat(path)
  if (info.isDirectory()) {
    const { entries, truncated } = await readApprovedDirectory(path, access)
    return {
      kind: 'read',
      path,
      representation: 'directory',
      truncated,
      entries,
    }
  }
  if (!info.isFile()) throw new Error('The path is not a regular file or directory.')
  const file = await access.open(path)
  try {
    const info = await file.stat()
    const header = Buffer.alloc(16)
    await file.read(header, 0, header.length, 0)
    const mediaType = header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      ? 'image/png'
      : header[0] === 255 && header[1] === 216
        ? 'image/jpeg'
        : header.toString('ascii', 0, 3) === 'GIF'
          ? 'image/gif'
          : header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP'
            ? 'image/webp'
            : header.toString('ascii', 0, 5) === '%PDF-'
              ? 'application/pdf'
              : null
    if (mediaType) {
      if (info.size > CHUNK_BYTES)
        throw new Error(
          'Visual files larger than 8 MB must be imported into Workspace Files first.'
        )
      let bytes = Buffer.alloc(info.size)
      const { bytesRead } = await file.read(bytes, 0, bytes.length, 0)
      bytes = bytes.subarray(0, bytesRead)
      let pageCount: number | undefined
      let truncated = false
      if (mediaType === 'application/pdf') {
        const source = await PDFDocument.load(bytes)
        pageCount = Math.min(source.getPageCount(), 20)
        if (!pageCount) throw new Error('The PDF has no pages.')
        truncated = source.getPageCount() > pageCount
        const subset = await PDFDocument.create()
        for (const page of await subset.copyPages(
          source,
          Array.from({ length: pageCount }, (_, i) => i)
        ))
          subset.addPage(page)
        bytes = Buffer.from(await subset.save())
      }
      if (bytes.length > CHUNK_BYTES)
        throw new Error('The rendered file exceeds the 8 MB visual limit; import it first.')
      return {
        kind: 'read',
        path,
        representation: 'visual',
        truncated,
        observations: [
          {
            name: basename(path),
            mediaType,
            data: bytes.toString('base64'),
            ...(pageCount ? { pageCount } : {}),
          },
        ],
      }
    }
    const offset = boundedInteger(args.offset, 0, Number.MAX_SAFE_INTEGER)
    const limit = boundedInteger(args.limit, MAX_READ_BYTES, MAX_READ_BYTES)
    if (!limit) throw new Error('Read limit must be positive.')
    const sample = Buffer.alloc(Math.min(info.size, TEXT_ENCODING_SAMPLE_BYTES))
    const sampled = await file.read(sample, 0, sample.length, 0)
    const buffer = Buffer.alloc(Math.min(limit, Math.max(0, info.size - offset)))
    const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
    const bytes = buffer.subarray(0, bytesRead)
    const decoded = await decodeTextRead(
      file,
      detectTextEncoding(sample.subarray(0, sampled.bytesRead), info.size > sampled.bytesRead),
      bytes,
      offset,
      offset + bytesRead < info.size
    )
    if (!decoded)
      return {
        kind: 'read',
        path,
        representation: 'binary',
        note: 'Binary content cannot be decoded as text. Import this file into Workspace Files for document extraction.',
      }
    if (bytesRead > 0 && decoded.byteLength === 0)
      throw new Error('The read limit must fit at least one complete character.')
    return {
      kind: 'read',
      path,
      representation: 'text',
      text: decoded.text,
      offset,
      nextOffset: offset + decoded.byteLength,
      truncated: offset + decoded.byteLength < info.size,
      ...(decoded.note ? { note: decoded.note } : {}),
    }
  } finally {
    await file.close()
  }
}

async function manifest(
  path: string,
  args: Record<string, unknown>,
  access: LocalFileAccess
): Promise<DesktopLocalFileManifest> {
  if (typeof args.targetWorkspaceId !== 'string') throw new Error('A target workspace is required.')
  const root = await access.resolve(path)
  const entries: DesktopLocalFileEntry[] = []
  let skipped = 0
  async function walk(current: string, ancestors: ReadonlySet<string>): Promise<void> {
    if (current !== path) {
      if (
        isSkippedImportName(basename(current)) ||
        !isWithinRoot(root, await localRealpath(current))
      ) {
        skipped++
        return
      }
    }
    const canonical = await access.resolve(current)
    assertImportPath(root, canonical)
    const info = await stat(canonical, { bigint: true })
    const size = Number(info.size)
    if (!info.isDirectory() && !info.isFile())
      throw new Error(`Cannot import special filesystem entry: ${current}`)
    if (ancestors.has(canonical)) throw new Error(`Directory link cycle: ${current}`)
    if (info.isFile() && size > MAX_DESKTOP_IMPORT_FILE_BYTES)
      throw new Error(
        'Desktop imports support files up to 64 MB. Use the file uploader for larger files.'
      )
    if (current !== path && info.isFile() && (await isFinderAlias(canonical, access))) {
      skipped++
      return
    }
    if (entries.length >= MAX_ENTRIES)
      throw new Error(
        'The directory exceeds 1,000 entries. Import smaller subdirectories separately.'
      )
    entries.push({
      relativePath: relative(path, current).split(sep).join('/'),
      kind: info.isDirectory() ? 'directory' : 'file',
      size,
      revision: revision(info),
    })
    if (info.isDirectory()) {
      const next = new Set([...ancestors, canonical])
      const children = await readApprovedDirectory(canonical, access)
      if (children.truncated)
        throw new Error(
          'The directory exceeds 1,000 entries. Import smaller subdirectories separately.'
        )
      for (const entry of children.entries) await walk(join(current, entry.name), next)
    }
  }
  await walk(path, new Set())
  return {
    kind: 'manifest',
    name: basename(path),
    targetWorkspaceId: args.targetWorkspaceId,
    ...(typeof args.folderId === 'string' ? { folderId: args.folderId } : {}),
    entries,
    ...(skipped > 0 ? { skipped } : {}),
  }
}

/** Requires both a pending server call and a main-process grant before returning local data. */
export async function executeLocalFileRequest(
  request: unknown,
  authorization: LocalFileAuthorization,
  access: LocalFileAccess
): Promise<DesktopLocalFileResponse> {
  try {
    if (!isRecordLike(request)) throw new Error('Invalid local file request.')
    const path = await access.resolve(access.path)
    if (request.operation === 'read' && authorization.toolName === 'read_local_file') {
      const data = await inspect(path, authorization.args, access)
      await access.resolve(path)
      return { ok: true, data }
    }
    if (authorization.toolName !== 'import_local_files')
      throw new Error('The operation does not match the pending tool call.')
    if (request.operation === 'manifest') {
      const data = await manifest(path, authorization.args, access)
      await access.resolve(path)
      return { ok: true, data }
    }
    if (
      request.operation !== 'chunk' ||
      typeof request.relativePath !== 'string' ||
      typeof request.revision !== 'string'
    )
      throw new Error('Invalid file chunk request.')
    const child = resolve(path, request.relativePath)
    assertImportPath(path, child)
    const root = await access.resolve(path)
    const canonical = await access.resolve(child)
    assertImportPath(root, canonical)
    const offset = boundedInteger(request.offset, 0, Number.MAX_SAFE_INTEGER)
    const file = await access.open(canonical)
    try {
      const info = await file.statBigint()
      const size = Number(info.size)
      if (!info.isFile() || revision(info) !== request.revision)
        throw new Error(
          'The source file changed during import. Inspect the partial result before retrying.'
        )
      if (offset > size) throw new Error('The requested offset is outside the file.')
      const buffer = Buffer.alloc(Math.min(CHUNK_BYTES, size - offset))
      const { bytesRead } = await file.read(buffer, 0, buffer.length, offset)
      if (revision(await file.statBigint()) !== request.revision)
        throw new Error('The source file changed during import.')
      await access.resolve(child)
      return {
        ok: true,
        data: {
          kind: 'chunk',
          bytes: new Uint8Array(buffer.subarray(0, bytesRead)),
          eof: offset + bytesRead >= size,
        },
      }
    } finally {
      await file.close()
    }
  } catch (error) {
    return { ok: false, error: localFileErrorMessage(error) }
  }
}
