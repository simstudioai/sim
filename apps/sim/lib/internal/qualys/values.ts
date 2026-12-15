import { toBooleanOrNull, toNumberOrNull, toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike, toArray } from '@sim/utils/object'
import { QualysOperationError } from '@/lib/internal/qualys/errors'

/** The records in a JSON array; anything else in it is dropped. */
export function records(value: unknown): Record<string, unknown>[] {
  return toArray(value).filter(isRecordLike)
}

export function text(value: unknown): string | null {
  return toStringOrNull(value)
}

/** A finite number, also read from a numeric string, since Qualys sends some counts as strings. */
export function num(value: unknown): number | null {
  const direct = toNumberOrNull(value)
  if (direct !== null) return Number.isFinite(direct) ? direct : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

export function bool(value: unknown): boolean | null {
  return toBooleanOrNull(value)
}

/** The strings in a JSON array. */
export function texts(value: unknown): string[] {
  return toArray(value).filter((item): item is string => typeof item === 'string')
}

/** Ids that Qualys sends as numbers in one reply and strings in another, as strings. */
export function idTexts(value: unknown): string[] {
  return toArray(value).flatMap((item) => {
    if (typeof item === 'string') return [item]
    if (typeof item === 'number' && Number.isFinite(item)) return [String(item)]
    return []
  })
}

/** An id that goes into a URL path: letters, digits and dashes only, so it cannot leave its segment. */
export function pathId(value: string, label: string): string {
  const trimmed = value.trim()
  if (!/^[A-Za-z0-9-]{1,128}$/.test(trimmed)) {
    throw new QualysOperationError(400, `${label} must contain only letters, digits and dashes`)
  }
  return trimmed
}
