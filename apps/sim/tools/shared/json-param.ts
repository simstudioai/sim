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

/** A value of one shape, given as itself or as JSON text. Blank is undefined. */
function readJsonShape<T>(
  value: unknown,
  message: string,
  isShape: (parsed: unknown) => parsed is T
): T | undefined {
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
  if (!isShape(parsed)) throw new Error(message)
  return parsed
}

/**
 * A JSON object given as an object or as JSON text. Blank is undefined.
 * @throws `message` for invalid JSON or anything but an object
 */
export function readJsonObject(
  value: unknown,
  message: string
): Record<string, unknown> | undefined {
  return readJsonShape(value, message, isRecordLike)
}

/**
 * A JSON array given as an array or as JSON text. Blank is undefined.
 * @throws `message` for invalid JSON or anything but an array
 */
export function readJsonArray(value: unknown, message: string): unknown[] | undefined {
  return readJsonShape(value, message, (parsed): parsed is unknown[] => Array.isArray(parsed))
}
