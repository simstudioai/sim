/**
 * Lists a zip archive from its central directory alone, read in two byte ranges, so an archive of any
 * size is listed without downloading it and nothing is ever decompressed.
 */

import { FileDisplayError } from '@/lib/file-parsers/display-error'

/** The end-of-central-directory record is 22 bytes plus a comment of at most 65,535. */
const END_RECORD_BYTES = 22
const MAX_TAIL_BYTES = END_RECORD_BYTES + 0xffff

/** Enough central directory for tens of thousands of entries; a larger one is listed in part. */
export const MAX_CENTRAL_DIRECTORY_BYTES = 4 * 1024 * 1024

const END_RECORD_SIGNATURE = 0x06054b50
const ENTRY_SIGNATURE = 0x02014b50
const ENTRY_HEADER_BYTES = 46
const UTF8_NAMES_FLAG = 0x0800
const DAMAGED = 'This archive is damaged or is not a zip file.'

interface ZipEntry {
  path: string
  /** Uncompressed size in bytes. */
  size: number
}

export interface ZipListing {
  /** The archive's files, in archive order; folders are implied by the paths. */
  files: ZipEntry[]
  /** The central directory was larger than {@link MAX_CENTRAL_DIRECTORY_BYTES}, so `files` stops early. */
  truncated: boolean
}

/** Why an archive cannot be listed: a damaged file, or a ZIP64 archive this reader does not parse. */
export class ZipListingError extends FileDisplayError {
  constructor(message: string) {
    super(message)
    this.name = 'ZipListingError'
  }
}

/** Reads bytes `start` through `end`, inclusive. */
export type ReadRange = (start: number, end: number) => Promise<Uint8Array>

/**
 * The end record, found from the end of the file. A candidate counts only if its comment fits in
 * the file and its central directory ends where the record starts, so an end-record signature
 * inside a comment is skipped. ZIP64 markers are let through to be refused by the caller.
 */
function findEndRecord(tail: Uint8Array, tailStart: number): number {
  const view = new DataView(tail.buffer, tail.byteOffset, tail.byteLength)
  for (let offset = tail.byteLength - END_RECORD_BYTES; offset >= 0; offset--) {
    if (view.getUint32(offset, true) !== END_RECORD_SIGNATURE) continue
    if (offset + END_RECORD_BYTES + view.getUint16(offset + 20, true) > tail.byteLength) continue
    const directorySize = view.getUint32(offset + 12, true)
    const directoryOffset = view.getUint32(offset + 16, true)
    const isZip64 = directorySize === 0xffffffff || directoryOffset === 0xffffffff
    if (isZip64 || directoryOffset + directorySize === tailStart + offset) return offset
  }
  return -1
}

/** Code page 437, which zip names use unless their UTF-8 flag is set: bytes 0x80 to 0xFF. */
const CP437_HIGH =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜ¢£¥₧ƒáíóúñÑªº¿⌐¬½¼¡«»░▒▓│┤╡╢╖╕╣║╗╝╜╛┐└┴┬├─┼╞╟╚╔╩╦╠═╬╧╨╤╥╙╘╒╓╫╪┘┌█▄▌▐▀αßΓπΣσµτΦΘΩδ∞φε∩≡±≥≤⌠⌡÷≈°∙·√ⁿ²■\u00a0'

function decodeCp437(bytes: Uint8Array): string {
  let text = ''
  for (const byte of bytes)
    text += byte < 0x80 ? String.fromCharCode(byte) : CP437_HIGH[byte - 0x80]
  return text
}

const ZIP64_EXTRA_ID = 0x0001

/**
 * An entry's uncompressed size. A size of `0xFFFFFFFF` means the real one is in the entry's ZIP64
 * extra field, where it comes first.
 */
function entrySize(view: DataView, offset: number, extraStart: number, extraEnd: number): number {
  const size = view.getUint32(offset + 24, true)
  if (size !== 0xffffffff) return size
  for (let field = extraStart; field + 4 <= extraEnd; ) {
    const id = view.getUint16(field, true)
    const length = view.getUint16(field + 2, true)
    if (id === ZIP64_EXTRA_ID && length >= 8 && field + 12 <= extraEnd) {
      return Number(view.getBigUint64(field + 4, true))
    }
    field += 4 + length
  }
  throw new ZipListingError(DAMAGED)
}

/**
 * Lists the files of the zip archive `size` bytes long that `readRange` reads. Throws
 * {@link ZipListingError} for anything but a well-formed classic zip.
 */
export async function readZipListing(readRange: ReadRange, size: number): Promise<ZipListing> {
  const tailStart = Math.max(0, size - MAX_TAIL_BYTES)
  const tail = await readRange(tailStart, size - 1)
  const endOffset = findEndRecord(tail, tailStart)
  if (endOffset < 0) throw new ZipListingError(DAMAGED)

  const end = new DataView(tail.buffer, tail.byteOffset + endOffset, END_RECORD_BYTES)
  const entryCount = end.getUint16(10, true)
  const directorySize = end.getUint32(12, true)
  const directoryOffset = end.getUint32(16, true)
  if (entryCount === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) {
    throw new ZipListingError('This archive is too large to list here.')
  }

  const readSize = Math.min(directorySize, MAX_CENTRAL_DIRECTORY_BYTES)
  const truncated = readSize < directorySize
  const directory =
    directoryOffset >= tailStart || readSize === 0
      ? tail.subarray(directoryOffset - tailStart, directoryOffset - tailStart + readSize)
      : await readRange(directoryOffset, directoryOffset + readSize - 1)

  const view = new DataView(directory.buffer, directory.byteOffset, directory.byteLength)
  const utf8 = new TextDecoder('utf-8')
  const files: ZipEntry[] = []
  let offset = 0
  for (let index = 0; index < entryCount; index++) {
    if (offset + ENTRY_HEADER_BYTES > directory.byteLength) {
      if (truncated) break
      throw new ZipListingError(DAMAGED)
    }
    if (view.getUint32(offset, true) !== ENTRY_SIGNATURE) throw new ZipListingError(DAMAGED)
    const flags = view.getUint16(offset + 8, true)
    const nameLength = view.getUint16(offset + 28, true)
    const recordEnd =
      offset +
      ENTRY_HEADER_BYTES +
      nameLength +
      view.getUint16(offset + 30, true) +
      view.getUint16(offset + 32, true)
    if (recordEnd > directory.byteLength) {
      if (truncated) break
      throw new ZipListingError(DAMAGED)
    }
    const nameStart = offset + ENTRY_HEADER_BYTES
    const nameBytes = directory.subarray(nameStart, nameStart + nameLength)
    const path = flags & UTF8_NAMES_FLAG ? utf8.decode(nameBytes) : decodeCp437(nameBytes)
    if (!path.endsWith('/')) {
      const extraStart = nameStart + nameLength
      const extraEnd = extraStart + view.getUint16(offset + 30, true)
      files.push({ path, size: entrySize(view, offset, extraStart, extraEnd) })
    }
    offset = recordEnd
  }

  return { files, truncated }
}
