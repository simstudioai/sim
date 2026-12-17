import { isUtf8 } from 'node:buffer'
import { OrchestrationError } from '@/lib/core/orchestration/types'

/**
 * Decodes stored bytes that will be changed and written back. Decoding anything but UTF-8 replaces
 * the characters it cannot read, and the write would make that loss permanent.
 */
export function decodeEditableText(content: Buffer): string {
  if (!isUtf8(content)) {
    throw new OrchestrationError(
      'validation',
      'This file is not UTF-8 text, so changing it would corrupt its contents. Upload a UTF-8 copy to edit it.'
    )
  }
  return content.toString('utf-8')
}
