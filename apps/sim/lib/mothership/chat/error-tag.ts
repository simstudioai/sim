import type { MothershipStreamV1ErrorPayload } from '@/lib/mothership/generated/mothership-stream-v1'

/** What the chat shows for a failed turn whose error carries no copy written for people. */
export const MOTHERSHIP_ERROR_FALLBACK = "Couldn't get response"

/**
 * The error code turn admission answers when a turn's id names an input a run of the chat already
 * applied as a steer: the message is in that run, so the refused turn is no failure and shows none.
 */
export const INPUT_APPLIED_CODE = 'input_applied'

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

/** The last whole error tag in `text`, if any. */
function lastMothershipErrorTag(text: string): string | undefined {
  const end = text.lastIndexOf(MOTHERSHIP_ERROR_TAG_CLOSE)
  const start = end < 0 ? -1 : text.lastIndexOf(MOTHERSHIP_ERROR_TAG_OPEN, end)
  return start < 0 ? undefined : text.slice(start, end + MOTHERSHIP_ERROR_TAG_CLOSE.length)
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
  for (const text of texts) tag = lastMothershipErrorTag(text) ?? tag
  return tag ?? buildMothershipErrorTag({})
}
