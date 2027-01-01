import { isRecordLike, toArray, toRecord } from '@sim/utils/object'

function describe(entry: unknown): string | undefined {
  const { field, message } = toRecord(entry)
  if (typeof message !== 'string' || !message) return undefined
  return typeof field === 'string' && field ? `${field}: ${message}` : message
}

/**
 * The reason in a Freshdesk or Freshservice error body: `{description, errors: [{field, message,
 * code}]}` for a rejected request, or a lone `{code, message}`. Both products answer in this
 * shape. https://developers.freshdesk.com/api/#error
 */
export function describeFreshworksError(data: unknown): string | undefined {
  if (!isRecordLike(data)) return undefined
  const reasons = toArray(data.errors)
    .map(describe)
    .filter((reason) => reason !== undefined)
  if (reasons.length > 0) return reasons.join('; ')
  if (typeof data.description === 'string' && data.description) return data.description
  return describe(data)
}
