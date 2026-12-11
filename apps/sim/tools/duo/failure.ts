import { toRecord } from '@sim/utils/object'

/** Duo's own failure text, naming the parameter it rejected. */
export function describeDuoFailure(data: unknown): string | undefined {
  const { message, message_detail: detail, code } = toRecord(data)
  if (typeof message !== 'string' || !message) return undefined
  const explained = typeof detail === 'string' && detail ? `${message}: ${detail}` : message
  return typeof code === 'number' ? `${explained} (Duo error ${code})` : explained
}

/** {@link describeDuoFailure} for a failed HTTP answer, explaining Duo's unspecific 403. */
export function describeDuoHttpFailure(
  status: number | undefined,
  data: unknown
): string | undefined {
  const message = describeDuoFailure(data)
  if (status !== 403) return message
  const hint =
    'Check that this Duo credential is for the right API (Admin API or Auth API) and that its application has the permission this operation needs.'
  return message ? `${message}. ${hint}` : hint
}
