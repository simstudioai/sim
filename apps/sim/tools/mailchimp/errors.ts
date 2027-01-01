import { isRecordLike, toArray, toRecord } from '@sim/utils/object'

/**
 * The reason in a Mailchimp problem-detail error body
 * (https://mailchimp.com/developer/marketing/docs/errors/): `detail` explains the `title`, and a
 * rejected resource can add `errors: [{ field, message }]` naming each invalid field.
 */
export function describeMailchimpError(data: unknown): string | undefined {
  if (!isRecordLike(data)) return undefined
  const title = typeof data.title === 'string' ? data.title.trim() : ''
  const detail = typeof data.detail === 'string' ? data.detail.trim() : ''
  const fieldErrors = toArray(data.errors).flatMap((entry) => {
    const { field, message } = toRecord(entry)
    if (typeof message !== 'string' || !message.trim()) return []
    return [typeof field === 'string' && field ? `${field}: ${message.trim()}` : message.trim()]
  })
  const summary = title && detail && title !== detail ? `${title}: ${detail}` : detail || title
  if (fieldErrors.length === 0) return summary || undefined
  return summary ? `${summary} (${fieldErrors.join('; ')})` : fieldErrors.join('; ')
}
