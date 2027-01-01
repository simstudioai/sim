import { isRecordLike, toRecord } from '@sim/utils/object'

function messageOf(entry: unknown): string | undefined {
  const { message } = toRecord(entry)
  return typeof message === 'string' && message ? message : undefined
}

/**
 * The reason in a Freshsales error body, documented as `{errors: {code, message}}`. A list of
 * errors, or a lone `{message}`, is read the same way.
 * https://developers.freshworks.com/crm/api/#error
 */
export function describeFreshsalesError(data: unknown): string | undefined {
  if (!isRecordLike(data)) return undefined
  const { errors } = data
  const reasons = (Array.isArray(errors) ? errors : [errors])
    .map((entry) => (typeof entry === 'string' && entry ? entry : messageOf(entry)))
    .filter((reason) => reason !== undefined)
  if (reasons.length > 0) return reasons.join('; ')
  return messageOf(data)
}
