import { toRecord } from '@sim/utils/object'

/**
 * Airtable answers an `offset` whose server-side iterator has expired (client inactivity or a
 * server restart) with 422 and this type, and no message of its own.
 *
 * @see https://airtable.com/developers/web/api/list-records
 */
const LIST_RECORDS_ITERATOR_NOT_AVAILABLE = 'LIST_RECORDS_ITERATOR_NOT_AVAILABLE'

/** Whether an Airtable error body reports an expired list offset. */
export function isAirtableExpiredIterator(data: unknown): boolean {
  return toRecord(toRecord(data).error).type === LIST_RECORDS_ITERATOR_NOT_AVAILABLE
}

/**
 * The message for an Airtable error body, which is `{ error: "TYPE" }` or
 * `{ error: { type, message } }`: the message when Airtable gives one, else the type. An expired
 * list offset gets an explanation of how to recover, since Airtable sends only its type.
 *
 * @see https://airtable.com/developers/web/api/errors
 */
export function describeAirtableError(data: unknown): string | undefined {
  const error = toRecord(data).error
  if (typeof error === 'string') return error || undefined
  const { type, message } = toRecord(error)
  if (isAirtableExpiredIterator(data)) {
    return 'Airtable expired this pagination offset (LIST_RECORDS_ITERATOR_NOT_AVAILABLE). Offsets stop working after a period of inactivity; list again without an offset to start over from the first page.'
  }
  if (typeof message === 'string' && message) return message
  return typeof type === 'string' && type ? type : undefined
}
