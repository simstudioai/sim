import { parseAsInteger, parseAsString, parseAsStringLiteral } from 'nuqs/server'
import { ADD_CONNECTOR_SEARCH_PARAM } from '@/lib/credentials/client-state'
import { createSortParams } from '@/lib/url-state'

/**
 * Co-located, typed URL query-param definitions for the knowledge base detail
 * page. The client (`KnowledgeBase`) consumes this typed param definition as the
 * single source of truth.
 *
 * `addConnector` is a deep-link that pre-opens the "add connector" modal. Its
 * presence (even as an empty string) opens the modal; its value seeds the
 * initial connector type. Mirrors the integrations `connect` deep-link pattern.
 */
export const addConnectorParam = {
  key: ADD_CONNECTOR_SEARCH_PARAM,
  parser: parseAsString,
} as const

/** Document `enabled` filter buckets, matching the status filter dropdown. */
const ENABLED_FILTERS = ['all', 'enabled', 'disabled'] as const

export type DocumentEnabledFilter = (typeof ENABLED_FILTERS)[number]

/** Sortable document columns, matching the `Resource` sort menu / `DocumentSortField`. */
const KB_SORT_COLUMNS = [
  'filename',
  'fileSize',
  'tokenCount',
  'chunkCount',
  'uploadedAt',
  'enabled',
] as const

/**
 * `sort` / `dir` follow the shared sort convention (see `useUrlSort`). The
 * default (most-recently-uploaded first) matches the document query's default
 * order, so a clean URL means the default sort.
 */
export const kbDocumentSortParams = createSortParams(KB_SORT_COLUMNS, {
  column: 'uploadedAt',
  direction: 'desc',
})

/**
 * Grouped filter/search/pagination URL state for the document list.
 *
 * - `search` is the document name search. The input is controlled directly by the
 *   instant nuqs value; only its URL write is debounced via
 *   `useDebouncedSearchSetter` — never written on every keystroke.
 * - `enabled` filters by processing/enabled status (`all` clears from the URL).
 * - `page` is the 1-based pagination index, grouped here so a search or filter
 *   change resets it in the SAME write. Resetting it from a second hook escapes
 *   the search's debounce and writes the URL on every keystroke. Distinct from
 *   the single-document subview's `page`, which is a different route.
 *
 * `tagFilterEntries` is intentionally NOT represented here: it is an array of
 * rich filter-rule objects (slot, field type, operator, value, value-to per
 * row), too large/structured for the URL per the URL-state doctrine. It stays
 * in local `useState`.
 */
export const documentFiltersParsers = {
  search: parseAsString.withDefault(''),
  enabled: parseAsStringLiteral(ENABLED_FILTERS).withDefault('all'),
  page: parseAsInteger.withDefault(1),
} as const

/** Filter/search/sort view-state: clean URLs, no back-stack churn. */
export const documentFiltersUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const
