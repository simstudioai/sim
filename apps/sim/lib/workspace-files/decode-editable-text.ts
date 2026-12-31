import { isUtf8 } from 'node:buffer'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { detectBomlessUtf16 } from '@/lib/file-parsers/utils'

/**
 * Whether stored bytes can be changed and written back as UTF-8. UTF-16 saved without a byte order
 * mark can be valid UTF-8 too, since its ASCII characters are ASCII bytes with a NUL byte between.
 */
export function isUtf8Text(content: Buffer): boolean {
  return isUtf8(content) && detectBomlessUtf16(content) === null
}

/**
 * Decodes stored bytes that will be changed and written back. Decoding anything but UTF-8 replaces
 * the characters it cannot read, and the write would make that loss permanent.
 */
export function decodeEditableText(content: Buffer): string {
  if (!isUtf8Text(content)) {
    throw new OrchestrationError(
      'validation',
      'This file is not UTF-8 text, so changing it would corrupt its contents. Upload a UTF-8 copy to edit it.'
    )
  }
  return content.toString('utf-8')
}
