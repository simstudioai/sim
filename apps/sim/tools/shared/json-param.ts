import { isRecordLike } from '@sim/utils/object'

/**
 * A JSON tool param, given as a value or as its JSON text (a block code field). Blank means absent.
 * @throws a message naming the param, without quoting the value
 */
export function parseJsonParam(value: unknown, name: string): unknown {
  if (value === null) return undefined
  if (typeof value !== 'string') return value
  if (!value.trim()) return undefined
  try {
    return JSON.parse(value)
  } catch {
    throw new Error(`${name} must be valid JSON`)
  }
}

/**
 * A JSON object given as an object or as JSON text. Blank is undefined.
 * @throws `message` for invalid JSON or anything but an object
 */
export function readJsonObject(
  value: unknown,
  message: string
): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && !value.trim()) return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error(message)
    }
  }
  if (!isRecordLike(parsed)) throw new Error(message)
  return parsed
}

/**
 * Like {@link parseJsonParam}, but the value must be a JSON object. Blank means absent.
 * @throws `${label} must be valid JSON` for bad JSON, `${label} must be a JSON object` otherwise
 */
export function parseJsonObjectParam(
  value: unknown,
  label: string
): Record<string, unknown> | undefined {
  const parsed = parseJsonParam(value, label)
  if (parsed === undefined) return undefined
  if (!isRecordLike(parsed)) throw new Error(`${label} must be a JSON object`)
  return parsed
}

/**
 * A JSON array given as an array or as JSON text. Blank is undefined.
 * @throws `message` for invalid JSON or anything but an array
 */
export function readJsonArray(value: unknown, message: string): unknown[] | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'string' && !value.trim()) return undefined
  let parsed: unknown = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error(message)
    }
  }
  if (!Array.isArray(parsed)) throw new Error(message)
  return parsed
}
