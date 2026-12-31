import type { UserFile } from '@/executor/types'
import {
  findUnreadableAttachment,
  formatAttachmentSizes,
  prepareProviderAttachments,
} from '@/providers/attachments'
import type { EvaluationMedia } from '@/providers/evaluation/types'
import { getProviderFromModel } from '@/providers/models'

/**
 * The most file bytes one decision request carries. They travel inline as base64, a third larger,
 * on top of the request's own limit, so a request stays near 30 MB, under every vendor's cap.
 */
export const MAX_EVALUATION_FILE_BYTES = 15 * 1024 * 1024

/** Why `files` are too large for one decision request, naming each size, or `null`. */
export function describeOversizedEvaluationFiles(
  files: ReadonlyArray<{ name: string; bytes: number }>
): string | null {
  const total = files.reduce((sum, file) => sum + file.bytes, 0)
  if (total <= MAX_EVALUATION_FILE_BYTES) return null
  const format = (bytes: number) => formatAttachmentSizes(bytes, MAX_EVALUATION_FILE_BYTES)
  const sizes = files.map((file) => `"${file.name}" ${format(file.bytes).size}MB`).join(', ')
  const { size, limit } = format(total)
  return `Files for a decision model total ${size}MB (${sizes}), over the ${limit}MB limit per request.`
}

/** A file's name and the size of the bytes it carries. */
export function toDecodedSize({ name, base64 }: UserFile): { name: string; bytes: number } {
  return { name, bytes: base64 ? Buffer.byteLength(base64, 'base64') : 0 }
}

/**
 * The files of an evaluation as media for its vendor. Each image's format is read from its bytes,
 * and every file must already carry those bytes: a decision request never points a vendor at a
 * URL or an upload.
 */
export function toEvaluationMedia(model: string, files: UserFile[] | undefined): EvaluationMedia[] {
  if (!files?.length) return []
  const unreadable = findUnreadableAttachment(model, files)
  if (unreadable) throw new Error(unreadable)
  const oversized = describeOversizedEvaluationFiles(files.map(toDecodedSize))
  if (oversized) throw new Error(oversized)
  return prepareProviderAttachments(files, getProviderFromModel(model)).map(
    ({ filename, contentType, providerMimeType, base64 }) => {
      if (!base64) throw new Error(`File "${filename}" could not be read for ${model}`)
      if (contentType !== 'image' && contentType !== 'document') {
        throw new Error(`Model "${model}" can't read ${contentType} files such as "${filename}".`)
      }
      return { type: contentType, mimeType: providerMimeType, data: base64 }
    }
  )
}
