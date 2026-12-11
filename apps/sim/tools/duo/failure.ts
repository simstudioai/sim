import { toRecord } from '@sim/utils/object'

/** Duo's own failure text, naming the parameter it rejected. */
export function describeDuoFailure(data: unknown): string | undefined {
  const { message, message_detail: detail, code } = toRecord(data)
  if (typeof message !== 'string' || !message) return undefined
  const explained = typeof detail === 'string' && detail ? `${message}: ${detail}` : message
  return typeof code === 'number' ? `${explained} (Duo error ${code})` : explained
}
