/** A comma-separated list (or an array) as trimmed, non-empty strings. */
export function splitList(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.map((entry) => String(entry).trim()).filter((entry) => entry !== '')
  }
  if (typeof value !== 'string') return []
  return value
    .split(',')
    .map((entry) => entry.trim())
    .filter((entry) => entry !== '')
}

/**
 * The raw entries of a list param. Text starting with `[` (once trimmed) is parsed as a JSON
 * array, other text is split on commas, and anything else comes back unchanged for the caller to
 * check.
 *
 * @throws `invalidJsonMessage` when text starting with `[` is not valid JSON
 */
export function readListEntries(value: unknown, invalidJsonMessage: string): unknown {
  if (typeof value !== 'string') return value
  const text = value.trim()
  if (!text.startsWith('[')) return text.split(',')
  try {
    return JSON.parse(text)
  } catch {
    throw new Error(invalidJsonMessage)
  }
}
