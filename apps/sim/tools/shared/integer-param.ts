/**
 * A whole-number tool param, given as a number or as its text, optionally bounded. Blank means
 * absent.
 * @throws a message naming the param when the value is not a whole number or is out of range
 */
export function parseIntegerParam(
  value: unknown,
  name: string,
  range: { min?: number; max?: number } = {}
): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const parsed = Number(String(value).trim())
  if (!Number.isSafeInteger(parsed)) throw new Error(`${name} must be a whole number`)
  if (range.min !== undefined && parsed < range.min) {
    throw new Error(`${name} must be ${range.min} or more`)
  }
  if (range.max !== undefined && parsed > range.max) {
    throw new Error(`${name} must be ${range.max} or less`)
  }
  return parsed
}
