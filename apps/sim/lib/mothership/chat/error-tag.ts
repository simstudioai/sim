import type { MothershipStreamV1ErrorPayload } from '@/lib/mothership/generated/mothership-stream-v1'

/** What the chat shows for a failed turn whose error carries no copy written for people. */
export const MOTHERSHIP_ERROR_FALLBACK = "Couldn't get response"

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
  return `<mothership-error>${JSON.stringify({
    message,
    ...(payload.code ? { code: payload.code } : {}),
    ...(payload.provider ? { provider: payload.provider } : {}),
  })}</mothership-error>`
}
