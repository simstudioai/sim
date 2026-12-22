import { parseAsString } from 'nuqs/server'

/**
 * Co-located, typed URL query-param definitions for the Admin user-management
 * view.
 *
 * - `q` is the user search, written to the URL on a debounce as the admin types.
 */
export const adminParsers = {
  q: parseAsString.withDefault(''),
} as const

/** Search view-state: clean URLs, no back-stack churn. */
export const adminUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const
