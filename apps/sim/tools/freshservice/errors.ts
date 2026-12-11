import { isRecordLike, toArray, toRecord } from '@sim/utils/object'

function describe(entry: unknown): string | undefined {
  const { field, message } = toRecord(entry)
  if (typeof message !== 'string' || !message) return undefined
  return typeof field === 'string' && field ? `${field}: ${message}` : message
}

/**
 * The reason in a Freshservice error body. Its docs name the `field`, `message` and `code` of an
 * error but do not show the surrounding body, so a lone error and an `errors` list are both read.
 */
export function describeFreshserviceError(data: unknown): string | undefined {
  if (!isRecordLike(data)) return undefined
  const reasons = toArray(data.errors)
    .map(describe)
    .filter((reason) => reason !== undefined)
  if (reasons.length > 0) return reasons.join('; ')
  if (typeof data.description === 'string' && data.description) return data.description
  return describe(data)
}

/** The documented codes that mean the key is valid but its agent or plan lacks access. */
const VALID_KEY_CODES: ReadonlySet<unknown> = new Set(['access_denied', 'require_feature'])

/** Whether an error proves the API key signed in, so it can be saved. */
export function isFreshserviceAccessError(data: unknown): boolean {
  const { code, errors } = toRecord(data)
  return [code, ...toArray(errors).map((entry) => toRecord(entry).code)].some((value) =>
    VALID_KEY_CODES.has(value)
  )
}
