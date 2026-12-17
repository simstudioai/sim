import { PASTE_LIMITS } from '@sim/utils/paste'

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

/** Decodes the whole file at once, so a character split between chunks is never read as invalid. */
function decodeFileText(bytes: Uint8Array): FileText {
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
