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

/**
 * Home keeps an Agent chat's path while another mode shows, so a reload of that URL carries the
 * other mode: send it to Home with the same query string (mode, query and Search filters) instead
 * of reopening the chat.
 */
export async function otherModeHomeHref(
  home: string,
  searchParams: Promise<SearchParams>
): Promise<string | null> {
  const params = await searchParams
  const { mode } = loadOrganizationHome(params)
  if (!mode || mode === 'agent') return null
  return homeHrefWithParams(home, params)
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
