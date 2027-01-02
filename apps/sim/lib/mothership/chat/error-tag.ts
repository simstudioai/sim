import type { MothershipStreamV1ErrorPayload } from '@/lib/mothership/generated/mothership-stream-v1'

/** What the chat shows when a worker error carries no copy written for people. */
export const MOTHERSHIP_ERROR_FALLBACK = "Couldn't get response"

/**
 * The text a user reads for a worker error: `displayMessage`, the worker's copy for people, or
 * nothing. Its `message` and `error` are diagnostics for logs and support, never shown.
 */
export function mothershipErrorText(payload: MothershipStreamV1ErrorPayload): string | undefined {
  return payload.displayMessage || undefined
}

/** A worker error's most specific text, for the run's own record and logs: never for display. */
export function mothershipErrorDiagnostic(
  payload: MothershipStreamV1ErrorPayload
): string | undefined {
  return payload.displayMessage || payload.message || payload.error || undefined
}

/** One display encoding for live, replayed and persisted assistant failures. */
export function buildMothershipErrorTag(payload: MothershipStreamV1ErrorPayload): string {
  const message = mothershipErrorText(payload) ?? MOTHERSHIP_ERROR_FALLBACK
  return `<mothership-error>${JSON.stringify({
    message,
    ...(payload.code ? { code: payload.code } : {}),
    ...(payload.provider ? { provider: payload.provider } : {}),
  })}</mothership-error>`
}
