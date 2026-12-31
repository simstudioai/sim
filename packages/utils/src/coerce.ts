/**
 * Coercions for reading a single value out of an untyped payload — the scalar
 * counterparts to {@link toRecord} and {@link toArray} in `./object`. Each
 * returns the value when it is already of that type and `null` otherwise, so a
 * malformed field reads as absent rather than throwing at the read site.
 */

const TRUTHY_ENV_VALUES = new Set(['true', '1', 'yes', 'on'])
const FALSY_ENV_VALUES = new Set(['false', '0', 'no', 'off'])

/** Whether an environment flag is on: `true`, `1`, `yes`, or `on`, in any case and trimmed. */
export function isTruthyEnv(value: unknown): boolean {
  if (typeof value === 'string') return TRUTHY_ENV_VALUES.has(value.trim().toLowerCase())
  return value === true || value === 1
}

/**
 * Whether an environment flag is explicitly off: `false`, `0`, `no`, or `off`, in any case and
 * trimmed. Unset is neither on nor off, so a flag that defaults on checks this, not `!isTruthyEnv`.
 */
export function isFalsyEnv(value: unknown): boolean {
  if (typeof value === 'string') return FALSY_ENV_VALUES.has(value.trim().toLowerCase())
  return value === false || value === 0
}

/** Returns {@link value} when it is a string, `null` otherwise. */
export function toStringOrNull(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

/**
 * Returns {@link value} when it is a number, `null` otherwise.
 *
 * @remarks Deliberately a `typeof` test only: `NaN` and the infinities are
 * numbers and pass through. Callers that need a finite value should say so.
 */
export function toNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null
}

/** Returns {@link value} when it is a boolean, `null` otherwise. */
export function toBooleanOrNull(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

/**
 * Reads an optional boolean that may arrive as a real boolean or as its string form
 * from block inputs and agent tool calls. Strings are matched trimmed and
 * case-insensitively against `'true'`/`'false'`; anything else is `undefined`, so the
 * caller can leave the field unset.
 */
export function toBooleanFromInput(value: unknown): boolean | undefined {
  if (typeof value === 'boolean') return value
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase()
    if (normalized === 'true') return true
    if (normalized === 'false') return false
  }
  return undefined
}
