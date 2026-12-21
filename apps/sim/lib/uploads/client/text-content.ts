import { PASTE_LIMITS } from '@sim/utils/paste'
import { detectBomlessUtf16 } from '@/lib/file-parsers/utils'

export const MAX_TEXT_PREVIEW_BYTES = PASTE_LIMITS.TEXT_EDITOR_BYTES

export const TEXT_PREVIEW_SIZE_MESSAGE =
  'This file is too large to preview. Download it to view its contents.'

/** A deterministic preview limit failure that must not trigger a download retry. */
export class FileTextSizeError extends Error {
  constructor() {
    super(TEXT_PREVIEW_SIZE_MESSAGE)
    this.name = 'FileTextSizeError'
  }
}

/**
 * How a text file is stored. The editor can only write UTF-8, so saving an `unsupported` file would
 * replace every character the lossy decode got wrong.
 */
export type FileTextEncoding = 'utf-8' | 'utf-8-bom' | 'unsupported'

export interface FileText {
  /** Never starts with the file's byte order mark, which `JSON.parse` and other parsers reject. */
  text: string
  encoding: FileTextEncoding
}

const BYTE_ORDER_MARK = '\uFEFF'

/** Takes the byte order mark off UTF-8 content, recording it so a save can restore it. */
export function splitByteOrderMark(content: string): FileText {
  return content.startsWith(BYTE_ORDER_MARK)
    ? { text: content.slice(BYTE_ORDER_MARK.length), encoding: 'utf-8-bom' }
    : { text: content, encoding: 'utf-8' }
}

/** Restores what {@link splitByteOrderMark} removed, for text leaving the editor as a file. */
export function restoreByteOrderMark(text: string, encoding: FileTextEncoding | undefined): string {
  return encoding === 'utf-8-bom' ? BYTE_ORDER_MARK + text : text
}

/**
 * Decodes the whole file at once, so a character split between chunks is never read as invalid.
 * UTF-16 without a byte order mark can pass for UTF-8, and the server refuses to change it as such.
 */
function decodeFileText(bytes: Uint8Array): FileText {
  const unmarkedUtf16 = detectBomlessUtf16(bytes)
  if (unmarkedUtf16) {
    return { text: new TextDecoder(unmarkedUtf16).decode(bytes), encoding: 'unsupported' }
  }
  try {
    return splitByteOrderMark(
      new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
    )
  } catch {
    return { text: decodeUnsupportedText(bytes), encoding: 'unsupported' }
  }
}

const DECODED_NON_ASCII = /[^\0-\x7F\uFFFD]/

/** The most legible reading of bytes that are not valid UTF-8, for display only. */
function decodeUnsupportedText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  /** A UTF-8 mark or readable accents mean a damaged UTF-8 file, which Windows-1252 would garble. */
  const utf8 = new TextDecoder().decode(bytes)
  const isMarkedUtf8 = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf
  return isMarkedUtf8 || DECODED_NON_ASCII.test(utf8)
    ? utf8
    : new TextDecoder('windows-1252').decode(bytes)
}

/** Bytes read from the start of a file to tell whether it is text. */
export const TEXT_SAMPLE_BYTES = 8192

/**
 * Whether a file's first bytes are text, by the rule git uses: binary data almost always holds a NUL
 * byte within its first 8 KB, and text never does unless it is UTF-16, which starts with its byte
 * order mark. Text in a legacy encoding counts, since {@link readFileText} shows it legibly; UTF-16
 * without a mark does not, since its NUL bytes look like binary data.
 */
function isTextSample(sample: Uint8Array): boolean {
  if ((sample[0] === 0xff && sample[1] === 0xfe) || (sample[0] === 0xfe && sample[1] === 0xff)) {
    return true
  }
  return !sample.includes(0)
}

/** What a file's first bytes show it to be, for a file of no type the viewer knows. */
export type FileSampleKind = 'text' | 'zip' | 'binary'

/** A zip archive starts with a local file header, or with the end record when it is empty. */
function isZipSample(sample: Uint8Array): boolean {
  return (
    sample[0] === 0x50 &&
    sample[1] === 0x4b &&
    ((sample[2] === 0x03 && sample[3] === 0x04) || (sample[2] === 0x05 && sample[3] === 0x06))
  )
}

/** Tells a zip archive, such as a `.plugin` or `.skill` bundle, from text and other binary data. */
export function sampleKind(sample: Uint8Array): FileSampleKind {
  if (isZipSample(sample)) return 'zip'
  return isTextSample(sample) ? 'text' : 'binary'
}

/** Reads at most `limit` bytes from the start of a response body and cancels the rest. */
export async function readResponseSample(response: Response, limit: number): Promise<Uint8Array> {
  if (!response.body) return new Uint8Array()
  const reader = response.body.getReader()
  const sample = new Uint8Array(limit)
  let length = 0
  try {
    while (length < limit) {
      const { done, value } = await reader.read()
      if (done) break
      const take = Math.min(value.byteLength, limit - length)
      sample.set(value.subarray(0, take), length)
      length += take
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
  return sample.subarray(0, length)
}

/** Bounds decoded text; Content-Length measures wire bytes for encoded responses. */
export async function readFileText(response: Response): Promise<FileText> {
  if (
    !response.headers.has('content-encoding') &&
    Number(response.headers.get('content-length')) > MAX_TEXT_PREVIEW_BYTES
  ) {
    await response.body?.cancel().catch(() => {})
    throw new FileTextSizeError()
  }
  if (!response.body) return { text: '', encoding: 'utf-8' }

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let byteLength = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      byteLength += value.byteLength
      if (byteLength > MAX_TEXT_PREVIEW_BYTES) throw new FileTextSizeError()
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }

  const bytes = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return decodeFileText(bytes)
}
