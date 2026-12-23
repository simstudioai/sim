import { createSerializer, parseAsString, parseAsStringLiteral } from 'nuqs/server'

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

/** A query is a filter-like view change, not navigation: replace, and clear when empty. */
export const organizationHomeUrlKeys = {
  history: 'replace',
  clearOnDefault: true,
} as const
