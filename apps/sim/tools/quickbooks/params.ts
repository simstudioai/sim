import Decimal from 'decimal.js'
import { optionalQuickBooksString, requiredQuickBooksString } from '@/tools/quickbooks/values'

/**
 * Parsers for the JSON and scalar params the QuickBooks write tools accept, shared by the sales,
 * purchasing, and accounting payload builders.
 */

/** Parses a JSON array param, given as an array or a JSON string; absent or empty reads as `undefined`. Throws on invalid JSON or a non-array. */
export function parseJsonArray(value: unknown, fieldName: string): unknown[] | undefined {
  if (value == null || value === '') return undefined
  let parsed = value
  if (typeof value === 'string') {
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error(`${fieldName} must be valid JSON`)
    }
  }
  if (!Array.isArray(parsed)) throw new Error(`${fieldName} must be a JSON array`)
  return parsed
}

/** Narrows a parsed param to a plain object, throwing when it is null, an array, or a primitive. */
export function assertObject(value: unknown, fieldName: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${fieldName} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

/** Throws on the first key of `value` outside `allowed`, so a typo in a JSON param fails loudly. */
export function assertAllowedKeys(
  value: Record<string, unknown>,
  allowed: Set<string>,
  fieldName: string
): void {
  const unknownKey = Object.keys(value).find((key) => !allowed.has(key))
  if (unknownKey) throw new Error(`${fieldName} contains unsupported field "${unknownKey}"`)
}

/**
 * Parses a monetary value into a `Decimal`, rejecting non-numeric input, values carrying more than
 * two decimal places, and magnitudes outside the range QuickBooks amounts can safely round-trip.
 */
export function quickBooksMoneyDecimal(
  value: unknown,
  fieldName: string,
  requirement: string
): Decimal {
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw new Error(`${fieldName} must be a ${requirement}`)
  }
  const normalized = typeof value === 'string' ? value.trim() : value
  if (normalized === '') throw new Error(`${fieldName} must be a ${requirement}`)

  let decimal: Decimal
  try {
    decimal = new Decimal(normalized)
  } catch {
    throw new Error(`${fieldName} must be a ${requirement}`)
  }
  if (!decimal.isFinite()) throw new Error(`${fieldName} must be a ${requirement}`)
  if (decimal.decimalPlaces() > 2) {
    throw new Error(`${fieldName} cannot have more than two decimal places`)
  }

  const number = decimal.toNumber()
  if (
    !Number.isSafeInteger(decimal.times(100).toNumber()) ||
    !Number.isFinite(number) ||
    !new Decimal(number).equals(decimal)
  ) {
    throw new Error(`${fieldName} is outside the safely supported amount range`)
  }
  return decimal
}

/** Parses a money amount that must be greater than zero, with at most two decimal places. */
export function requiredPositiveNumber(value: unknown, fieldName: string): number {
  const decimal = quickBooksMoneyDecimal(value, fieldName, 'positive finite number')
  if (decimal.lte(0)) throw new Error(`${fieldName} must be a positive finite number`)
  return decimal.toNumber()
}

/** Requires a non-blank string param, trimmed; throws on any other type. */
export function requiredStringValue(value: unknown, fieldName: string): string {
  if (typeof value !== 'string') throw new Error(`${fieldName} must be a string`)
  return requiredQuickBooksString(value, fieldName)
}

/** Reads an optional string param, trimmed, with blank as `undefined`; throws on any other type. */
export function optionalStringValue(value: unknown, fieldName: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string') throw new Error(`${fieldName} must be a string`)
  return optionalQuickBooksString(value)
}
