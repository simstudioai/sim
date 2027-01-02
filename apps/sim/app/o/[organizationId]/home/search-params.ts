import {
  createLoader,
  createSerializer,
  parseAsString,
  parseAsStringLiteral,
  type SearchParams,
} from 'nuqs/server'

export const organizationHomeParsers = {
  q: parseAsString.withDefault(''),
  /**
   * Deliberately no default: an absent mode means "not chosen", which Home resolves from the
   * viewer's saved preference and what they may use, rather than a fixed mode.
   */
  mode: parseAsStringLiteral(['agent', 'assistant', 'search']),
} as const

/** Links into Home with a mode (and query) chosen. */
export const serializeOrganizationHome = createSerializer(organizationHomeParsers)

const loadOrganizationHome = createLoader(organizationHomeParsers)

/** Whether an Agent chat URL carries another Home mode, which Home sets while that mode shows. */
export function showsOtherHomeMode(params: SearchParams): boolean {
  const { mode } = loadOrganizationHome(params)
  return Boolean(mode) && mode !== 'agent'
}

/** Home with every given query param kept (mode, query and Search filters), `mode` defaulted. */
export function homeHrefWithParams(
  home: string,
  params: SearchParams,
  defaultMode?: 'search'
): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      if (item !== undefined) query.append(key, item)
    }
  }
  if (defaultMode && !query.get('mode')) query.set('mode', defaultMode)
  return `${home}?${query}`
}

/** A query is a filter-like view change, not navigation: replace, and clear when empty. */
export const organizationHomeUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const
