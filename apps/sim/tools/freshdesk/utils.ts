import { stripTrailingSlashes } from '@sim/utils/string'
import type { FreshdeskAuthParams } from '@/tools/freshdesk/types'
import {
  FRESHWORKS_REDIRECT_POLICY,
  FRESHWORKS_RETRY,
  freshworksBasicHeaders,
  freshworksList,
  freshworksNumericId,
  freshworksUrl,
  freshworksWholeNumber,
  mapFreshworksFields,
  withJsonContentType,
} from '@/tools/shared/freshworks'
import type { OutputProperty, ToolConfig } from '@/tools/types'

/** Freshdesk tools authenticate with a saved API key bound to one helpdesk domain. */
export const FRESHDESK_OAUTH = {
  required: true,
  provider: 'freshdesk',
  credentialKind: 'service-account',
  authoritativeParams: ['domain'],
} as const

export const FRESHDESK_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'API key resolved from the selected Freshdesk credential',
  },
  domain: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Freshdesk domain bound to the selected credential',
  },
} as const satisfies ToolConfig['params']

export const FRESHDESK_PAGE_PARAMS = {
  page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Page number, starting at 1. Pass nextPage from the previous call to continue',
  },
  perPage: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Results per page, from 1 to 100 (default 30)',
  },
} as const satisfies ToolConfig['params']

/** The page of a filter query, which Freshdesk serves 30 results at a time up to page 10. */
export const FRESHDESK_SEARCH_PAGE_PARAM = {
  page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Page number from 1 to 10, 30 results each. Pass nextPage from the previous call to continue',
  },
} as const satisfies ToolConfig['params']

const FRESHDESK_DOMAIN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.freshdesk\.com$/

/**
 * The bare `account.freshdesk.com` host of a typed domain. Only Freshdesk's own hosts are
 * accepted, never a custom helpdesk domain, so the API key cannot be sent anywhere else.
 */
export function normalizeFreshdeskDomain(value: string): string {
  const domain = stripTrailingSlashes(
    value
      .trim()
      .toLowerCase()
      .replace(/^https:\/\//, '')
  )
  if (!FRESHDESK_DOMAIN.test(domain)) {
    throw new Error('Enter your Freshdesk domain, such as acme.freshdesk.com')
  }
  return domain
}

export function freshdeskUrl(
  domain: string,
  path: string,
  query: Record<string, string | number | boolean | undefined> = {}
): string {
  return freshworksUrl(`https://${normalizeFreshdeskDomain(domain)}/api/v2`, path, query)
}

/** The request of a tool that only reads, which is safe to repeat after a 429 or 5xx. */
export const FRESHDESK_READ = {
  method: 'GET',
  headers: freshworksBasicHeaders,
  redirectPolicy: () => FRESHWORKS_REDIRECT_POLICY,
  retry: FRESHWORKS_RETRY,
} as const

/** Headers and redirect handling of a tool that changes something. Writes are never retried. */
export const FRESHDESK_WRITE = {
  headers: (params: Pick<FreshdeskAuthParams, 'accessToken'>) =>
    withJsonContentType(freshworksBasicHeaders(params)),
  redirectPolicy: () => FRESHWORKS_REDIRECT_POLICY,
} as const

/**
 * The number in a Freshdesk ID. Accepts the `#12` form Freshdesk shows people. Returns `null` for
 * anything else, so nothing but digits ever reaches a URL path.
 */
export function parseFreshdeskId(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const digits = /^#?([1-9]\d{0,18})$/.exec(String(value).trim())
  return digits ? digits[1] : null
}

export function freshdeskId(value: unknown, name: string): string {
  const id = parseFreshdeskId(value)
  if (!id) throw new Error(`${name} must be a Freshdesk ID, such as 12`)
  return id
}

/** A boolean given as a boolean or as `true`/`false` text; blank means absent. */
export function freshdeskBoolean(value: unknown, name: string): boolean | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'boolean') return value
  const text = String(value).trim().toLowerCase()
  if (!text) return undefined
  if (text === 'true') return true
  if (text === 'false') return false
  throw new Error(`${name} must be true or false`)
}

/** Freshdesk records time spent as hours and minutes, such as 01:30. */
export function freshdeskTimeSpent(value: unknown): string | undefined {
  const text = String(value ?? '').trim()
  if (!text) return undefined
  if (!/^\d{1,4}:[0-5]\d$/.test(text)) {
    throw new Error('timeSpent must be hours and minutes, such as 01:30')
  }
  return text
}

export function freshdeskPage(params: { page?: number; perPage?: number }) {
  const page = freshworksWholeNumber(params.page, 'page')
  const perPage = freshworksWholeNumber(params.perPage, 'perPage')
  if (page !== undefined && page < 1) throw new Error('page must be 1 or more')
  if (perPage !== undefined && (perPage < 1 || perPage > 100)) {
    throw new Error('perPage must be from 1 to 100')
  }
  return { page, per_page: perPage }
}

/** Freshdesk names the next page in the `link` header and omits the header on the last page. */
export function freshdeskNextPage(response: Response): number | null {
  const next = /<\s*([^>]+?)\s*>\s*;\s*rel="?next"?/.exec(response.headers.get('link') ?? '')
  if (!next) return null
  const page = Number(new URLSearchParams(next[1].split('?')[1]).get('page'))
  return Number.isInteger(page) && page > 0 ? page : null
}

const SEARCH_PAGE_SIZE = 30
const SEARCH_LAST_PAGE = 10

export function freshdeskSearchPage(value: unknown): number | undefined {
  const page = freshworksWholeNumber(value, 'page')
  if (page !== undefined && (page < 1 || page > SEARCH_LAST_PAGE)) {
    throw new Error(`page must be from 1 to ${SEARCH_LAST_PAGE}`)
  }
  return page
}

/** The next page of a filter query, from the total it reports and its 10-page limit. */
export function freshdeskSearchNextPage(total: unknown, page: unknown): number | null {
  const current = Number(page) || 1
  return typeof total === 'number' &&
    total > current * SEARCH_PAGE_SIZE &&
    current < SEARCH_LAST_PAGE
    ? current + 1
    : null
}

const MAX_QUERY_LENGTH = 512

/** Freshdesk takes a filter query wrapped in double quotes and at most 512 characters long. */
export function freshdeskQuery(value: string): string {
  const query = String(value ?? '')
    .trim()
    .replace(/^"(.*)"$/s, '$1')
  if (!query) throw new Error('query is required')
  if (query.length > MAX_QUERY_LENGTH) {
    throw new Error(`query must be at most ${MAX_QUERY_LENGTH} characters`)
  }
  return `"${query}"`
}

export function freshdeskIds(value: unknown, name: string): number[] | undefined {
  return freshworksList(value, name)?.map((entry) =>
    freshworksNumericId(freshdeskId(entry, name), name)
  )
}

/** Maps each record of a list response, which Freshdesk sends as a bare array. */
export function mapFreshdeskList(
  value: unknown,
  properties: Record<string, OutputProperty>
): Record<string, unknown>[] {
  return (Array.isArray(value) ? value : []).map((entry) => mapFreshworksFields(entry, properties))
}
