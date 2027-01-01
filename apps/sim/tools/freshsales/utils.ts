import { toRecord } from '@sim/utils/object'
import { stripTrailingSlashes } from '@sim/utils/string'
import type { FreshsalesAuthParams } from '@/tools/freshsales/types'
import {
  FRESHWORKS_REDIRECT_POLICY,
  FRESHWORKS_RETRY,
  freshworksList,
  freshworksNumericId,
  freshworksUrl,
  withJsonContentType,
} from '@/tools/shared/freshworks'
import type { OutputProperty, ToolConfig } from '@/tools/types'

export const FRESHSALES_ERROR_EXTRACTOR = 'freshsales-errors'

/** Freshsales tools authenticate with a saved API key bound to one bundle alias host. */
export const FRESHSALES_OAUTH = {
  required: true,
  provider: 'freshsales',
  credentialKind: 'service-account',
  authoritativeParams: ['domain'],
} as const

export const FRESHSALES_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'API key resolved from the selected Freshsales credential',
  },
  domain: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Freshsales bundle alias host bound to the selected credential',
  },
} as const satisfies ToolConfig['params']

export const FRESHSALES_PAGE_PARAM = {
  page: {
    type: 'number',
    required: false,
    visibility: 'user-or-llm',
    description: 'Page number, starting at 1. Pass nextPage from the previous call to continue',
  },
} as const satisfies ToolConfig['params']

const FRESHSALES_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.(?:myfreshworks|freshworks)\.com$/

/**
 * The host of a Freshsales bundle alias, such as `acme.myfreshworks.com` from
 * `https://acme.myfreshworks.com/crm/sales`, or from the bare alias `acme`. The API is served
 * only on the account's `myfreshworks.com` or `freshworks.com` host, so any other host is
 * refused: the API key must not reach it.
 */
export function normalizeFreshsalesDomain(value: string): string {
  const typed = stripTrailingSlashes(
    value
      .trim()
      .toLowerCase()
      .replace(/^https:\/\//, '')
  )
  const host = typed.replace(/\/crm\/sales$/, '')
  const domain = host.includes('.') ? host : `${host}.myfreshworks.com`
  if (!FRESHSALES_HOST.test(domain)) {
    throw new Error('Enter your Freshsales bundle alias, such as acme.myfreshworks.com/crm/sales')
  }
  return domain
}

export function freshsalesUrl(
  domain: string,
  path: string,
  query: Record<string, string | number | boolean | undefined> = {}
): string {
  return freshworksUrl(`https://${normalizeFreshsalesDomain(domain)}/crm/sales/api`, path, query)
}

/** Freshsales takes the API key as `Authorization: Token token=<key>`. */
export function freshsalesHeaders(params: Pick<FreshsalesAuthParams, 'accessToken'>) {
  return {
    Authorization: `Token token=${params.accessToken.trim()}`,
    Accept: 'application/json',
  }
}

/** The request of a tool that only reads, which is safe to repeat after a 429 or 5xx. */
export const FRESHSALES_READ = {
  method: 'GET',
  headers: freshsalesHeaders,
  redirectPolicy: () => FRESHWORKS_REDIRECT_POLICY,
  retry: FRESHWORKS_RETRY,
} as const

/** Headers and redirect handling of a tool that changes data. Writes are never retried. */
export const FRESHSALES_WRITE = {
  headers: (params: Pick<FreshsalesAuthParams, 'accessToken'>) =>
    withJsonContentType(freshsalesHeaders(params)),
  redirectPolicy: () => FRESHWORKS_REDIRECT_POLICY,
} as const

/** A Freshsales record ID: digits only, so nothing else ever reaches a URL path. */
export function freshsalesId(value: unknown, name: string): string {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : ''
  if (!/^[1-9]\d{0,18}$/.test(text)) throw new Error(`${name} must be a Freshsales ID, such as 12`)
  return text
}

export function freshsalesNumber(value: unknown, name: string): number | undefined {
  if (value === undefined || value === null || String(value).trim() === '') return undefined
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) throw new Error(`${name} must be a number`)
  return parsed
}

export function freshsalesPage(value: unknown): number | undefined {
  const page = freshsalesNumber(value, 'page')
  if (page !== undefined && (!Number.isSafeInteger(page) || page < 1)) {
    throw new Error('page must be a whole number, 1 or more')
  }
  return page
}

/** IDs given as an array, a JSON array, or comma-separated text. */
export function freshsalesIds(value: unknown, name: string): number[] | undefined {
  return freshworksList(value, name)?.map((id) => freshworksNumericId(freshsalesId(id, name), name))
}

/** Text values given as an array, a JSON array, or comma-separated text; none is absent. */
export function freshsalesList(value: unknown, name: string): string[] | undefined {
  const list = freshworksList(value, name)
  return list && list.length > 0 ? list : undefined
}

/** `value` as one of `allowed`, matched without regard to case; blank is absent. */
function oneOf<T extends string>(
  value: unknown,
  name: string,
  allowed: readonly T[]
): T | undefined {
  const text = String(value ?? '').trim()
  if (!text) return undefined
  const match = allowed.find((option) => option.toLowerCase() === text.toLowerCase())
  if (!match) throw new Error(`${name} must be one of: ${allowed.join(', ')}`)
  return match
}

/** The record a note, task, appointment or sales activity belongs to. */
export function freshsalesTargetableType(value: unknown): string | undefined {
  return oneOf(value, 'targetableType', ['Contact', 'SalesAccount', 'Deal'])
}

export function freshsalesSortType(value: unknown): string | undefined {
  return oneOf(value, 'sortType', ['asc', 'desc'])
}

/** The page size Freshsales uses when none is asked for. */
const DEFAULT_PAGE_SIZE = 25

/**
 * The next page of a list from its `meta`: `total_pages` when Freshsales gives it, otherwise the
 * `total` count against the page size.
 */
export function freshsalesNextPage(meta: unknown, page: unknown, perPage?: unknown): number | null {
  const { total, total_pages: totalPages } = toRecord(meta)
  const current = Number(page) || 1
  if (typeof totalPages === 'number') return totalPages > current ? current + 1 : null
  const size = Number(perPage) || DEFAULT_PAGE_SIZE
  return typeof total === 'number' && total > current * size ? current + 1 : null
}

export function freshsalesTotal(meta: unknown): number | null {
  const { total } = toRecord(meta)
  return typeof total === 'number' ? total : null
}

export const TOTAL_OUTPUT = {
  type: 'number',
  description: 'Total number of matching records',
  nullable: true,
} as const satisfies OutputProperty
