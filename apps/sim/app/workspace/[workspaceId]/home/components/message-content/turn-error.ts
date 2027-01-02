import { isRecordLike } from '@sim/utils/object'
import {
  MOTHERSHIP_ERROR_FALLBACK,
  MOTHERSHIP_ERROR_TAG_CLOSE,
  MOTHERSHIP_ERROR_TAG_OPEN,
} from '@/lib/mothership/chat/error-tag'

interface TrailingTurnError {
  /** The text before the error tag. */
  content: string
  message: string
}

/**
 * Splits the `<mothership-error>` tag a failed turn ends with off its text, so the failure can sit
 * in the reply's tail (with `Try again`) instead of inline. An error tag anywhere else (a subagent
 * lane's, or one more text followed) is not the turn's ending and is left in place.
 */
export function splitTrailingTurnError(text: string | undefined): TrailingTurnError | null {
  if (!text) return null
  const trimmed = text.trimEnd()
  if (!trimmed.endsWith(MOTHERSHIP_ERROR_TAG_CLOSE)) return null
  const start = trimmed.lastIndexOf(MOTHERSHIP_ERROR_TAG_OPEN)
  if (start < 0) return null
  const body = trimmed.slice(
    start + MOTHERSHIP_ERROR_TAG_OPEN.length,
    -MOTHERSHIP_ERROR_TAG_CLOSE.length
  )
  let message = ''
  try {
    const data: unknown = JSON.parse(body)
    if (isRecordLike(data) && typeof data.message === 'string') message = data.message.trim()
  } catch {}
  return { content: trimmed.slice(0, start), message: message || MOTHERSHIP_ERROR_FALLBACK }
}
