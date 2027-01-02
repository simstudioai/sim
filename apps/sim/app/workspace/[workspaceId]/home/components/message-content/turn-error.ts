import { lastMothershipErrorTag, MOTHERSHIP_ERROR_TAG_CLOSE } from '@/lib/mothership/chat/error-tag'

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
  const tag = lastMothershipErrorTag(trimmed)
  if (!tag) return null
  return { content: trimmed.slice(0, tag.start), message: tag.message }
}
