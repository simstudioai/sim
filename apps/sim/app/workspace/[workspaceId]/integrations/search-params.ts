import { parseAsString } from 'nuqs/server'

/** Default category — the unfiltered "All" view. */
export const ALL_CATEGORY = 'All'

/**
 * Co-located, typed URL query-param definitions for the Integrations gallery.
 *
 * - `category` is the category filter: an `IntegrationType` value, or `All`. The
 *   values are derived from the data set, so a plain string is used; the `All`
 *   default clears from the URL.
 * - `search` is the integration search term. The input is controlled directly by
 *   the nuqs value; only its URL write is debounced via
 *   `useDebouncedSearchSetter` — never written on every keystroke.
 */
export const integrationsParsers = {
  category: parseAsString.withDefault(ALL_CATEGORY),
  search: parseAsString.withDefault(''),
} as const

/** Filter/search view-state: clean URLs, no back-stack churn. */
export const integrationsUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const

/** The search field's placeholder, shared by the page and its loading chrome. */
export const INTEGRATIONS_SEARCH_PLACEHOLDER = 'Search integrations…'
