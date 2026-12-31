import { isRecordLike, toRecord } from '@sim/utils/object'
import { truncateAtCodePoint } from '@sim/utils/string'

const MAX_TEXT_LENGTH = 500

/** Why BambooHR refused when it says so only in a header, which tool errors cannot read. */
const STATUS_REASONS: Record<number, string> = {
  401: 'BambooHR did not accept the sign-in. Reconnect the BambooHR account.',
  403: "BambooHR refused access. The connected user's access level may not allow this, or may hide this record or field.",
  404: 'BambooHR found no such record, or the connected user cannot see it.',
  429: 'BambooHR is limiting requests. Try again shortly.',
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** `detail` with the per-field reasons BambooHR names in `fields`. */
function describeProblem(data: Record<string, unknown>): string | undefined {
  const summary = text(data.detail) ?? text(data.title)
  if (!summary) return undefined
  const fields = Object.entries(toRecord(data.fields)).flatMap(([field, reason]) => {
    const explained = text(reason)
    return explained ? `${field}: ${explained}` : []
  })
  return fields.length > 0 ? `${summary} (${fields.join('; ')})` : summary
}

/**
 * The reason in a BambooHR error: `{error: {code, message}}` from the employee endpoints, an RFC
 * 9457 problem (`title`, `detail`, `fields`) from the newer ones, or plain text. Many refusals have
 * no body, so the status explains them.
 */
export function describeBambooHRError(
  status: number | undefined,
  data: unknown
): string | undefined {
  if (isRecordLike(data)) {
    const { error } = data
    const reason =
      text(error) ?? text(toRecord(error).message) ?? describeProblem(data) ?? text(data.message)
    if (reason) return reason
  } else {
    const body = text(data)
    if (body && !body.startsWith('<')) return truncateAtCodePoint(body, MAX_TEXT_LENGTH)
  }
  return status === undefined ? undefined : STATUS_REASONS[status]
}
