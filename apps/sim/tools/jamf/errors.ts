import { toArray, toRecord } from '@sim/utils/object'

const JAMF_STATUS_MEANINGS: Partial<Record<number, string>> = {
  401: 'Jamf Pro rejected the access token. Check that the API client is enabled',
  403: "Jamf Pro refused the request. The API client's role is missing a privilege this operation needs",
  404: 'Jamf Pro found nothing at that ID, or the server is too old for this operation (computer inventory needs Jamf Pro 11.32 or later)',
  409: 'Jamf Pro reported a conflict with an existing record',
}

/**
 * The reason for a Jamf Pro failure: the Jamf Pro API's `errors` list
 * (`{ httpStatus, errors: [{ code, field, description }] }`), led by what the status means. The
 * Classic API answers with HTML, so only the status meaning is used for it.
 */
export function describeJamfError(status: number | undefined, data: unknown): string | undefined {
  const detail = toArray(toRecord(data).errors)
    .map((entry) => {
      const { field, description, code } = toRecord(entry)
      const text = typeof description === 'string' && description ? description : code
      if (typeof text !== 'string' || !text) return ''
      return typeof field === 'string' && field ? `${field}: ${text}` : text
    })
    .filter(Boolean)
    .join('; ')
  const meaning = status ? JAMF_STATUS_MEANINGS[status] : undefined
  if (meaning) return detail ? `${meaning} (${detail})` : meaning
  return detail || undefined
}
