import { isRecordLike } from '@sim/utils/object'

const OPEN_TAG = '<mothership-error>'
const CLOSE_TAG = '</mothership-error>'

/** What a failed turn says when its error tag carries no readable message. */
export const TURN_ERROR_FALLBACK = "Couldn't get response"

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
  if (!trimmed.endsWith(CLOSE_TAG)) return null
  const start = trimmed.lastIndexOf(OPEN_TAG)
  if (start < 0) return null
  const body = trimmed.slice(start + OPEN_TAG.length, -CLOSE_TAG.length)
  let message = ''
  try {
    const data: unknown = JSON.parse(body)
    if (isRecordLike(data) && typeof data.message === 'string') message = data.message.trim()
  } catch {}
  return { content: trimmed.slice(0, start), message: message || TURN_ERROR_FALLBACK }
}
