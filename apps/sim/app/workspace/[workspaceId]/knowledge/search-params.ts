import { parseAsArrayOf, parseAsString, parseAsStringLiteral } from 'nuqs/server'
import { createSortParams } from '@/lib/url-state'
import type { ResourceListPreferenceConfig } from '@/stores/resource-list-preferences'

/** Sortable knowledge base columns, matching the `Resource.Options` sort menu. */
const KNOWLEDGE_SORT_COLUMNS = [
  'name',
  'documents',
  'tokens',
  'connectors',
  'created',
  'owner',
  'updated',
] as const

const CONNECTOR_FILTERS = ['all', 'connected', 'unconnected'] as const
const CONTENT_FILTERS = ['all', 'has-docs', 'empty'] as const

export type KnowledgeConnectorFilter = (typeof CONNECTOR_FILTERS)[number]
export type KnowledgeContentFilter = (typeof CONTENT_FILTERS)[number]

/**
 * `sort` / `dir` follow the shared sort convention (see `useUrlSort`). The
 * default (most-recently-updated first) matches the list's default ordering,
 * so a clean URL means the default sort.
 */
export const knowledgeSortParams = createSortParams(KNOWLEDGE_SORT_COLUMNS, {
  column: 'updated',
  direction: 'desc',
})

/**
 * Co-located, typed URL query-param definitions for the Knowledge Base list.
 *
 * - `search` is the knowledge base name/description filter. The input is
 *   controlled directly by the instant nuqs value; only its URL write is
 *   debounced via `useDebouncedSearchSetter` — never written on every
 *   keystroke.
 * - `connector` filters by connector presence and `content` by document
 *   presence, each one bucket or `all`. A legacy comma list no longer parses,
 *   so it falls back to `all`, which is what both buckets together meant.
 * - `owner` filters by creator id, a multi-select array.
 *
 * Selecting a knowledge base navigates to the `knowledge/[id]` route (via
 * `router`), so the active knowledge base is route state, not query state, and
 * is intentionally not represented here.
 */
export const knowledgeParsers = {
  search: parseAsString.withDefault(''),
  connector: parseAsStringLiteral(CONNECTOR_FILTERS).withDefault('all'),
  content: parseAsStringLiteral(CONTENT_FILTERS).withDefault('all'),
  owner: parseAsArrayOf(parseAsString).withDefault([]),
} as const

export const knowledgeListPreferenceConfig = {
  module: 'knowledge',
  sortColumns: KNOWLEDGE_SORT_COLUMNS,
  filterKeys: ['connector', 'content', 'owner'],
  filterValues: {
    connector: CONNECTOR_FILTERS.filter((value) => value !== 'all'),
    content: CONTENT_FILTERS.filter((value) => value !== 'all'),
  },
  singleValueFilterKeys: ['connector', 'content'],
  defaultPreference: {
    sort: knowledgeSortParams.default,
    filters: { connector: [], content: [], owner: [] },
  },
} as const satisfies ResourceListPreferenceConfig

/** Filter/search/sort view-state: clean URLs, no back-stack churn. */
export const knowledgeUrlKeys = {
  history: 'replace',
  shallow: true,
  clearOnDefault: true,
} as const
