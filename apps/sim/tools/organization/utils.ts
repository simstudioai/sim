/**
 * Drops blank optional fields so a cleared block field means "not set", not an empty value: a
 * multi-select the user emptied holds `[]`.
 */
export function presentFields(fields: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(fields).filter(
      ([, value]) =>
        value !== undefined &&
        value !== null &&
        !(typeof value === 'string' && !value.trim()) &&
        !(Array.isArray(value) && !value.length)
    )
  )
}

/**
 * Document IDs from a list, or from text with one ID per line, as a block field holds them. Lines,
 * not commas, separate them: a link such as a Jira search URL can hold a comma.
 */
export function documentIdList(value: string[] | string | undefined): unknown {
  if (typeof value !== 'string') return value
  const ids = value
    .split('\n')
    .map((id) => id.trim())
    .filter(Boolean)
  return ids.length ? ids : undefined
}
