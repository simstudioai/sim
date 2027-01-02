import { isRecordLike } from '@sim/utils/object'
import type { MothershipStreamV1ErrorPayload } from '@/lib/mothership/generated/mothership-stream-v1'

/** What the chat shows for a failed turn whose error carries no copy written for people. */
export const MOTHERSHIP_ERROR_FALLBACK = "Couldn't get response"

export const MOTHERSHIP_ERROR_TAG_OPEN = '<mothership-error>'
export const MOTHERSHIP_ERROR_TAG_CLOSE = '</mothership-error>'

/** A worker error's most specific text, for the run's own record and logs: never for display. */
export function mothershipErrorDiagnostic(
  payload: MothershipStreamV1ErrorPayload
): string | undefined {
  return payload.displayMessage || payload.message || payload.error || undefined
}

/**
 * One display encoding for live, replayed and persisted assistant failures. It shows only
 * `displayMessage`, the copy written for people, or a fixed fallback: `message` and `error` are
 * diagnostics for logs and support.
 */
export function buildMothershipErrorTag(
  payload: Pick<MothershipStreamV1ErrorPayload, 'displayMessage' | 'code' | 'provider'>
): string {
  const message = payload.displayMessage || MOTHERSHIP_ERROR_FALLBACK
  return `${MOTHERSHIP_ERROR_TAG_OPEN}${JSON.stringify({
    message,
    ...(payload.code ? { code: payload.code } : {}),
    ...(payload.provider ? { provider: payload.provider } : {}),
  })}${MOTHERSHIP_ERROR_TAG_CLOSE}`
}

function parseTagBody(body: string): unknown {
  try {
    return JSON.parse(body)
  } catch {
    return undefined
  }
}

interface MothershipErrorTagMatch {
  /** Index of the tag's opening delimiter. */
  start: number
  /** Index just past its closing delimiter. */
  end: number
  /** The display message it carries, or the fallback when it has none. */
  message: string
}

/**
 * The last whole error tag in `text`. Its JSON body may itself quote the opening delimiter (JSON does
 * not escape `<`), so each opening before the last close is tried from the nearest back and the first
 * whose body parses wins. A tag with no parseable body opens at the nearest opening and carries the
 * fallback message.
 */
export function lastMothershipErrorTag(text: string): MothershipErrorTagMatch | undefined {
  const close = text.lastIndexOf(MOTHERSHIP_ERROR_TAG_CLOSE)
  const nearest = close < 0 ? -1 : text.lastIndexOf(MOTHERSHIP_ERROR_TAG_OPEN, close)
  if (nearest < 0) return undefined
  const end = close + MOTHERSHIP_ERROR_TAG_CLOSE.length
  let start = nearest
  while (start >= 0) {
    const data = parseTagBody(text.slice(start + MOTHERSHIP_ERROR_TAG_OPEN.length, close))
    if (isRecordLike(data)) {
      const message = typeof data.message === 'string' ? data.message.trim() : ''
      return { start, end, message: message || MOTHERSHIP_ERROR_FALLBACK }
    }
    start = start === 0 ? -1 : text.lastIndexOf(MOTHERSHIP_ERROR_TAG_OPEN, start - 1)
  }
  return { start: nearest, end, message: MOTHERSHIP_ERROR_FALLBACK }
}

/**
 * The failure notice a failed turn must end on in its main lane, or undefined when it already does.
 * The live turn model and the server's replayed transcript both apply it, so a reloaded failed turn
 * ends on the same notice the live one did, even when the error was raised only inside a subagent
 * lane or reported only by `complete{status: error}`.
 *
 * `lastMainText` is the main lane's text when the turn ends on it, else undefined. `texts` are every
 * text the turn carried, in order: the latest error in any lane is reused, else the generic fallback.
 */
export function failedTurnNotice(
  lastMainText: string | undefined,
  texts: Iterable<string>
): string | undefined {
  if (lastMainText?.trimEnd().endsWith(MOTHERSHIP_ERROR_TAG_CLOSE)) return undefined
  let tag: string | undefined
  for (const text of texts) {
    const match = lastMothershipErrorTag(text)
    if (match) tag = text.slice(match.start, match.end)
  }
  return tag ?? buildMothershipErrorTag({})
}
