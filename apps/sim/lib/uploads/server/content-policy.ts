import { isOle2Container } from '@/lib/file-parsers/office-archive'
import { sniffFileKind } from '@/lib/file-parsers/sniff'
import { isZipShaped } from '@/lib/file-parsers/zip-guard'
import { getExtensionFromMimeType, getFileExtension } from '@/lib/uploads/utils/file'
import { sniffImageContentType } from '@/lib/uploads/utils/validation'

/** Leading bytes {@link refusedFileContent} reads; enough for every signature below. */
export const CONTENT_CHECK_BYTES = 4096

/** Extensions of programs, installers and scripts that run on double-click. */
const EXECUTABLE_EXTENSIONS = new Set([
  'apk',
  'app',
  'appimage',
  'appx',
  'appxbundle',
  'bat',
  'cmd',
  'command',
  'cpl',
  'deb',
  'dll',
  'dmg',
  'exe',
  'hta',
  'ipa',
  'jar',
  'jse',
  'lnk',
  'msc',
  'msi',
  'msix',
  'msixbundle',
  'msp',
  'pif',
  'pkg',
  'ps1',
  'psm1',
  'reg',
  'rpm',
  'scf',
  'scr',
  'sys',
  'vbe',
  'vbs',
  'wsf',
  'wsh',
  'xll',
])

function startsWith(head: Buffer, signature: string, offset = 0): boolean {
  return head.toString('latin1', offset, offset + signature.length) === signature
}

/** Windows PE, ELF, Mach-O (thin and universal, either byte order) and Java class files. */
function isExecutable(head: Buffer): boolean {
  if (startsWith(head, 'MZ') && head.length >= 0x40) {
    const peOffset = head.readUInt32LE(0x3c)
    if (peOffset + 4 <= head.length) {
      if (startsWith(head, 'PE\0\0', peOffset)) return true
    } else if (sniffFileKind(head) === 'binary') {
      // A binary DOS header pointing past the bytes read is treated as the program it claims to be.
      return true
    }
  }
  if (startsWith(head, '\x7fELF')) return true
  if (head.length < 4) return false
  const magic = head.readUInt32BE(0)
  return (
    magic === 0xfeedface ||
    magic === 0xfeedfacf ||
    magic === 0xcefaedfe ||
    magic === 0xcffaedfe ||
    magic === 0xcafebabe ||
    magic === 0xcafebabf ||
    magic === 0xbebafeca ||
    magic === 0xbfbafeca
  )
}

/** Any raster image: one saved under another image format's extension still displays. */
const isImage = (head: Buffer) => sniffImageContentType(head) !== null
/** Markup of any kind: generated document source is code, which never opens with a tag. */
const startsWithMarkup = (head: Buffer) => head.toString('utf8', 0, 512).trimStart().startsWith('<')
/** Generated documents are stored as the source text they compile from. */
const isSourceText = (head: Buffer) => sniffFileKind(head) === 'text' && !startsWithMarkup(head)
const isPdf = (head: Buffer) =>
  isSourceText(head) || (!startsWithMarkup(head) && sniffFileKind(head, 'pdf') === 'pdf')
/** A ZIP container, a password-protected or legacy (OLE) Office file, or generated source. */
const isOfficeDocument = (head: Buffer) =>
  isZipShaped(head) || isOle2Container(head) || isSourceText(head)
const isWav = (head: Buffer) =>
  ['RIFF', 'RIFX', 'RF64', 'BW64'].some((chunk) => startsWith(head, chunk)) &&
  startsWith(head, 'WAVE', 8)
/** ISO media and QuickTime files open with one of these boxes. */
const isIsoMedia = (head: Buffer) =>
  ['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot', 'styp', 'moof'].some((box) =>
    startsWith(head, box, 4)
  )
const isBmp = (head: Buffer) => startsWith(head, 'BM')
/** Classic TIFF or BigTIFF, in either byte order. */
const isTiff = (head: Buffer) =>
  ['II*\0', 'MM\0*', 'II+\0', 'MM\0+'].some((signature) => startsWith(head, signature))
const isIcon = (head: Buffer) => startsWith(head, '\0\0\x01\0') || startsWith(head, '\0\0\x02\0')
const isAvi = (head: Buffer) => startsWith(head, 'RIFF') && startsWith(head, 'AVI ', 8)
const isMatroska = (head: Buffer) => startsWith(head, '\x1a\x45\xdf\xa3')
const isOgg = (head: Buffer) => startsWith(head, 'OggS')
/** A FLAC stream, after an ID3 tag if it carries one; a tag longer than the head is let through. */
function isFlac(head: Buffer): boolean {
  if (!startsWith(head, 'ID3')) return startsWith(head, 'fLaC')
  if (head.length < 10) return false
  // The size excludes the 10-byte header, and the 10-byte footer ID3v2.4 flags in bit 4.
  const footer = head[5] & 0x10 ? 10 : 0
  const tagEnd = 10 + footer + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9])
  return tagEnd + 4 > head.length || startsWith(head, 'fLaC', tagEnd)
}
/** An ID3 tag, or an MPEG audio frame sync. */
const isMp3 = (head: Buffer) =>
  startsWith(head, 'ID3') || (head.length >= 2 && head[0] === 0xff && (head[1] & 0xe0) === 0xe0)

/** Formats with a signature reliable enough that a file without it is not that format. */
const SIGNATURE_BY_EXTENSION = new Map<string, (head: Buffer) => boolean>([
  ['png', isImage],
  ['jpg', isImage],
  ['jpeg', isImage],
  ['gif', isImage],
  ['webp', isImage],
  ['pdf', isPdf],
  ['docx', isOfficeDocument],
  ['docm', isOfficeDocument],
  ['dotx', isOfficeDocument],
  ['xlsx', isOfficeDocument],
  ['xlsm', isOfficeDocument],
  ['xltx', isOfficeDocument],
  ['pptx', isOfficeDocument],
  ['pptm', isOfficeDocument],
  ['potx', isOfficeDocument],
  ['odt', isZipShaped],
  ['ods', isZipShaped],
  ['odp', isZipShaped],
  ['epub', isZipShaped],
  ['zip', isZipShaped],
  ['wav', isWav],
  ['mp4', isIsoMedia],
  ['m4a', isIsoMedia],
  ['m4v', isIsoMedia],
  ['mov', isIsoMedia],
  ['webm', isMatroska],
  ['mkv', isMatroska],
  ['ogg', isOgg],
  ['oga', isOgg],
  ['opus', isOgg],
  ['flac', isFlac],
  ['mp3', isMp3],
  ['avi', isAvi],
  ['bmp', isBmp],
  ['tif', isTiff],
  ['tiff', isTiff],
  ['ico', isIcon],
  ['heic', isIsoMedia],
  ['heif', isIsoMedia],
  ['avif', isIsoMedia],
])

/** Declared types that name a checked format under another spelling. */
const TYPE_ALIASES = new Map([['application/x-pdf', 'pdf']])

function declaredTypeExtension(declaredType: string): string | null {
  const type = declaredType.split(';')[0].trim().toLowerCase()
  return TYPE_ALIASES.get(type) ?? getExtensionFromMimeType(type)
}

/** Why a file with this name may not be stored, known before any of its bytes arrive; null if it may. */
export function refusedFileName(name: string): string | null {
  const extension = getFileExtension(name)
  return EXECUTABLE_EXTENSIONS.has(extension)
    ? `Programs and installers (.${extension}) can't be uploaded: ${name}`
    : null
}

/**
 * Why Sim will not store a file, judged on the server from its name and leading bytes
 * ({@link CONTENT_CHECK_BYTES} of them), never from its size or declared type alone; null if it
 * will. Programs and installers are refused by extension and by executable header. A file whose
 * extension or declared type names one of the formats in {@link SIGNATURE_BY_EXTENSION} (images,
 * PDF, Office and OpenDocument files, ZIP and EPUB archives, audio and video) must look like that
 * kind of file: an image extension needs a raster image, a PDF extension a PDF, an Office extension a
 * ZIP or OLE container, and either may also hold the source text Sim compiles generated documents
 * from. Every other file, from code
 * to 3D and game assets, is stored as it is, since stored files are only ever served as downloads
 * or type-checked previews.
 */
export function refusedFileContent(
  name: string,
  head: Buffer,
  declaredType?: string | null
): string | null {
  const refusedName = refusedFileName(name)
  if (refusedName) return refusedName
  // An empty file is no format at all; refusing it would break creating a file before writing it.
  if (head.length === 0) return null
  if (isExecutable(head)) return `Programs and installers can't be uploaded: ${name}`
  const extension = getFileExtension(name)
  if (SIGNATURE_BY_EXTENSION.get(extension)?.(head) === false) {
    return `${name} isn't a valid .${extension} file`
  }
  const typeExtension = declaredType ? declaredTypeExtension(declaredType) : null
  if (typeExtension && SIGNATURE_BY_EXTENSION.get(typeExtension)?.(head) === false) {
    return `${name} isn't a valid ${declaredType} file`
  }
  return null
}
