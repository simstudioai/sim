import { isRecordLike, toArray, toRecord } from '@sim/utils/object'

const MAX_DETAILS = 5

function describeDetail(entry: unknown): string | undefined {
  const { field, issue, description } = toRecord(entry)
  const reason =
    typeof description === 'string' && description
      ? description
      : typeof issue === 'string' && issue
        ? issue
        : undefined
  if (!reason) return undefined
  return typeof field === 'string' && field ? `${field}: ${reason}` : reason
}

/**
 * The reason in a PayPal error body. REST errors are `{name, message, debug_id, details: [{field,
 * issue, description}]}`; the token endpoint answers `{error, error_description}`. The debug ID is
 * kept because PayPal support asks for it.
 *
 * @see https://developer.paypal.com/api/rest/responses/
 */
export function describePaypalError(data: unknown): string | undefined {
  if (!isRecordLike(data)) return undefined
  const details = toArray(data.details)
    .map(describeDetail)
    .filter((reason) => reason !== undefined)
    .slice(0, MAX_DETAILS)
  const message =
    typeof data.message === 'string' && data.message
      ? data.message
      : typeof data.error_description === 'string' && data.error_description
        ? data.error_description
        : typeof data.error === 'string' && data.error
          ? data.error
          : typeof data.name === 'string' && data.name
            ? data.name
            : undefined
  if (!message && details.length === 0) return undefined
  const text = [message, details.join('; ')].filter(Boolean).join(': ')
  return typeof data.debug_id === 'string' && data.debug_id
    ? `${text} (debug ID ${data.debug_id})`
    : text
}
