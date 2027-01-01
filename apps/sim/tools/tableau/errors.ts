import { toRecord } from '@sim/utils/object'

const TABLEAU_STATUS_MEANINGS: Partial<Record<number, string>> = {
  401: 'Tableau rejected the session. Check that the personal access token is still valid',
  403: 'Tableau refused the request. The token’s user lacks the permission or site role this needs',
  404: 'Tableau found nothing with that ID on this site',
  429: 'Tableau Cloud is busy with too many exports or downloads at once. Try again shortly',
}

/**
 * The reason for a Tableau failure: the `error` element's summary, detail, and code (`{ error: {
 * summary, detail, code } }`), or what the status means when the body is not Tableau's JSON (a
 * Tableau Cloud 429 answers with HTML).
 *
 * @see https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_concepts_errors.htm
 */
export function describeTableauError(
  status: number | undefined,
  data: unknown
): string | undefined {
  const error = toRecord(toRecord(data).error)
  const summary = typeof error.summary === 'string' ? error.summary.trim() : ''
  const detail = typeof error.detail === 'string' ? error.detail.trim() : ''
  const code = typeof error.code === 'string' || typeof error.code === 'number' ? error.code : ''
  const message = [summary, detail].filter(Boolean).join(': ')
  if (message) return code ? `${message} (${code})` : message
  return status ? TABLEAU_STATUS_MEANINGS[status] : undefined
}
