import { toRecord } from '@sim/utils/object'

/**
 * The reason in an Iru error body. Iru documents three shapes: a bare JSON string
 * (`"This device is already locked."`), a list of strings, and `{ detail }`. An unknown path
 * answers with an HTML page, which carries no reason.
 */
export function describeIruError(data: unknown): string | undefined {
  if (typeof data === 'string') {
    const text = data.trim()
    return text && !text.startsWith('<') ? text : undefined
  }
  if (Array.isArray(data)) {
    const reasons = data.filter(
      (entry): entry is string => typeof entry === 'string' && entry.trim() !== ''
    )
    return reasons.length > 0 ? reasons.join('; ') : undefined
  }
  const { detail } = toRecord(data)
  return typeof detail === 'string' && detail.trim() ? detail.trim() : undefined
}
