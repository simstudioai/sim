import type JSZip from 'jszip'
import { FileDisplayError } from '@/lib/file-parsers/display-error'

/** The first bytes of every OLE2 file: encrypted Office files and the formats before 2007. */
const OLE2_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]

/** The part every Office archive has, which tells it from any other zip file. */
const CONTENT_TYPES = /^\[Content_Types\]\.xml$/i

export function isOle2Container(data: Uint8Array): boolean {
  return OLE2_SIGNATURE.every((byte, index) => data[index] === byte)
}

/**
 * Opens a Word, Excel or PowerPoint file as the zip archive it is, reading only its directory.
 * A file that is not one is refused with a message fit for the person who opened it.
 */
export async function openOfficeArchive(data: ArrayBuffer | Uint8Array): Promise<JSZip> {
  if (isOle2Container(data instanceof Uint8Array ? data : new Uint8Array(data))) {
    throw new FileDisplayError('This file is password-protected or in an older Office format.')
  }
  // Dynamic, so a page that can only sometimes open an Office file does not carry jszip.
  const { default: JSZip } = await import('jszip')
  const archive = await JSZip.loadAsync(data).catch(() => null)
  if (!archive?.file(CONTENT_TYPES).length) {
    throw new FileDisplayError('This file is damaged or is not an Office file.')
  }
  return archive
}
