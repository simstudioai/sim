import { OrchestrationError } from '@/lib/core/orchestration/types'
import { isZipShaped } from '@/lib/file-parsers/zip-guard'
import { getFileExtension } from '@/lib/uploads/utils/file'
import { sniffImageContentType } from '@/lib/uploads/utils/validation'

/**
 * Which files Sim stores, judged from the name and the leading bytes on the server: never from the
 * size or the type the client declared alone.
 *
 * - Programs and installers are refused, by extension and by their executable headers.
 * - A file whose extension (or declared type) names a format with a reliable signature must have
 *   that signature: a `.png` must be a PNG, a `.pdf` a PDF, a `.docx` a ZIP container.
 * - Every other file, from code to 3D and game assets, is stored as it is. Stored files are always
 *   served as downloads or by type-checked previews, never run.
 */

/** Leading bytes the checks read; enough for every signature below. */
export const CONTENT_CHECK_BYTES = 4096

/** Extensions of programs, installers and scripts that run on double-click. */
const EXECUTABLE_EXTENSIONS = new Set([
  'apk',
  'app',
  'appimage',
  'bat',
  'cmd',
  'com',
  'cpl',
  'deb',
  'dll',
  'dmg',
  'exe',
  'hta',
  'ipa',
  'jar',
  'lnk',
  'msi',
  'msix',
  'msp',
  'pif',
  'pkg',
  'ps1',
  'reg',
  'rpm',
  'scr',
  'sys',
  'vbe',
  'vbs',
  'wsf',
])

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const PDF = Buffer.from('%PDF-', 'latin1')
/** pdf.js tolerates junk before the header, so real PDFs can carry some. */
const PDF_HEADER_WINDOW = 1024

function startsWith(head: Buffer, signature: Buffer | string, offset = 0): boolean {
  const bytes = typeof signature === 'string' ? Buffer.from(signature, 'latin1') : signature
  return head.subarray(offset, offset + bytes.length).equals(bytes)
}

/** Windows PE, ELF, Mach-O (thin and universal) and Java class files. */
function isExecutable(head: Buffer): boolean {
  if (startsWith(head, 'MZ') && head.length >= 0x40) {
    const peOffset = head.readUInt32LE(0x3c)
    if (peOffset + 4 <= head.length && startsWith(head, 'PE\0\0', peOffset)) return true
  }
  if (startsWith(head, '\x7fELF')) return true
  if (head.length < 4) return false
  const magic = head.readUInt32BE(0)
  return (
    magic === 0xfeedface ||
    magic === 0xfeedfacf ||
    magic === 0xcefaedfe ||
    magic === 0xcffaedfe ||
    magic === 0xcafebabe
  )
}

const isPng = (head: Buffer) => startsWith(head, PNG)
const isJpeg = (head: Buffer) => sniffImageContentType(head) === 'image/jpeg'
const isGif = (head: Buffer) => startsWith(head, 'GIF87a') || startsWith(head, 'GIF89a')
const isWebp = (head: Buffer) => startsWith(head, 'RIFF') && startsWith(head, 'WEBP', 8)
const isPdf = (head: Buffer) => head.subarray(0, PDF_HEADER_WINDOW).includes(PDF)
const isWav = (head: Buffer) => startsWith(head, 'RIFF') && startsWith(head, 'WAVE', 8)
const isIsoMedia = (head: Buffer) => startsWith(head, 'ftyp', 4)
/** QuickTime files predating `ftyp` open with any of these atoms. */
const isQuickTime = (head: Buffer) =>
  ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].some((atom) => startsWith(head, atom, 4))
const isMatroska = (head: Buffer) => startsWith(head, Buffer.from([0x1a, 0x45, 0xdf, 0xa3]))
const isOgg = (head: Buffer) => startsWith(head, 'OggS')
const isFlac = (head: Buffer) => startsWith(head, 'fLaC')
/** An ID3 tag, or an MPEG audio frame sync. */
const isMp3 = (head: Buffer) =>
  startsWith(head, 'ID3') || (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0)

/** Formats with a signature reliable enough that a file without it is not that format. */
const SIGNATURE_BY_EXTENSION: Record<string, (head: Buffer) => boolean> = {
  png: isPng,
  jpg: isJpeg,
  jpeg: isJpeg,
  gif: isGif,
  webp: isWebp,
  pdf: isPdf,
  docx: isZipShaped,
  docm: isZipShaped,
  dotx: isZipShaped,
  xlsx: isZipShaped,
  xlsm: isZipShaped,
  xltx: isZipShaped,
  pptx: isZipShaped,
  pptm: isZipShaped,
  potx: isZipShaped,
  odt: isZipShaped,
  ods: isZipShaped,
  odp: isZipShaped,
  epub: isZipShaped,
  zip: isZipShaped,
  wav: isWav,
  mp4: isIsoMedia,
  m4a: isIsoMedia,
  m4v: isIsoMedia,
  mov: isQuickTime,
  webm: isMatroska,
  mkv: isMatroska,
  ogg: isOgg,
  oga: isOgg,
  opus: isOgg,
  flac: isFlac,
  mp3: isMp3,
}

const SIGNATURE_BY_TYPE: Record<string, (head: Buffer) => boolean> = {
  'image/png': isPng,
  'image/jpeg': isJpeg,
  'image/gif': isGif,
  'image/webp': isWebp,
  'application/pdf': isPdf,
}

function refuse(message: string): never {
  throw new OrchestrationError('validation', message)
}

/** Refuses a file by its name alone, before any of its bytes are sent. */
export function assertFileNameAllowed(name: string): void {
  const extension = getFileExtension(name)
  if (EXECUTABLE_EXTENSIONS.has(extension)) {
    refuse(`Programs and installers (.${extension}) can't be uploaded: ${name}`)
  }
}

/**
 * Refuses a file whose name or leading bytes ({@link CONTENT_CHECK_BYTES} of them) make it a
 * program, or whose bytes are not the format its extension or declared type names.
 */
export function assertFileContentAllowed(
  name: string,
  head: Buffer,
  declaredType?: string | null
): void {
  assertFileNameAllowed(name)
  // An empty file is no format at all; refusing it would break creating a file before writing it.
  if (head.length === 0) return
  if (isExecutable(head)) refuse(`Programs and installers can't be uploaded: ${name}`)
  const extension = getFileExtension(name)
  const matchesExtension = SIGNATURE_BY_EXTENSION[extension]
  if (matchesExtension && !matchesExtension(head)) {
    refuse(`${name} isn't a valid .${extension} file`)
  }
  const type = declaredType?.split(';')[0].trim().toLowerCase()
  const matchesType = type ? SIGNATURE_BY_TYPE[type] : undefined
  if (matchesType && !matchesType(head)) refuse(`${name} isn't a valid ${type} file`)
}
