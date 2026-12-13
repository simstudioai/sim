import { interruptibleSleep } from '@sim/utils/helpers'
import { isRecordLike } from '@sim/utils/object'
import { backoffWithJitter, parseRetryAfter } from '@sim/utils/retry'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseJsonWithLimit,
} from '@/lib/core/utils/stream-limits'
import { parseGraphErrorFromData } from '@/tools/microsoft_excel/utils'
import { assertGraphNextPageUrl, getGraphNextPageUrl } from '@/tools/sharepoint/utils'

/**
 * Most `@odata.nextLink` pages a Planner list tool follows. Graph documents no Planner page size,
 * so {@link PLANNER_MAX_ITEMS} bounds a run as well.
 */
const PLANNER_MAX_PAGES = 50

/** Most items a Planner list tool returns, so one run's output stays bounded in memory. */
const PLANNER_MAX_ITEMS = 5000

const PLANNER_PAGE_MAX_BYTES = 16 * 1024 * 1024

/** Reads one Planner response body as a JSON object, refusing bodies over the page byte cap. */
export async function readPlannerJson(
  response: Response,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  const data = await readResponseJsonWithLimit<unknown>(response, {
    maxBytes: PLANNER_PAGE_MAX_BYTES,
    label: 'Microsoft Planner response',
    signal,
  })
  if (!isRecordLike(data)) {
    throw new Error('Microsoft Graph returned an invalid Planner response')
  }
  return data
}

const PLANNER_PAGE_RETRIES = 3
const RETRYABLE_PAGE_STATUSES = new Set([429, 503, 504])

/** Fetches a follow-up page, waiting out throttling so earlier pages aren't lost to one 429. */
async function fetchPlannerPage(
  url: string,
  accessToken: string,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  let response = await outboundFetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    signal,
  })
  for (
    let attempt = 1;
    attempt <= PLANNER_PAGE_RETRIES && RETRYABLE_PAGE_STATUSES.has(response.status);
    attempt++
  ) {
    await response.body?.cancel().catch(() => {})
    await interruptibleSleep(
      backoffWithJitter(attempt, parseRetryAfter(response.headers.get('retry-after'))),
      signal
    )
    signal?.throwIfAborted()
    response = await outboundFetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal,
    })
  }
  if (!response.ok) {
    const body = await readResponseJsonWithLimit<unknown>(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: 'Microsoft Planner error response',
      signal,
    }).catch(() => null)
    const message = parseGraphErrorFromData(body)
    throw new Error(
      `Microsoft Graph failed to return the next Planner page (HTTP ${response.status})${message ? `: ${message}` : ''}`
    )
  }
  return readPlannerJson(response, signal)
}

/**
 * Collects the items of a Planner collection, following `@odata.nextLink` from the first page and
 * passing each item through `project` as its page arrives, so raw pages are not held. Stops after
 * {@link PLANNER_MAX_PAGES} pages or {@link PLANNER_MAX_ITEMS} items and reports `hasMore` instead
 * of truncating silently.
 */
export async function collectPlannerPages<T = unknown>(
  firstPage: Record<string, unknown>,
  accessToken: string | undefined,
  signal?: AbortSignal,
  project: (item: unknown) => T = (item) => item as T
): Promise<{ items: T[]; hasMore: boolean }> {
  const items: T[] = []
  let page = firstPage
  let pages = 1

  while (true) {
    const values = Array.isArray(page.value) ? page.value : []
    for (const value of values) {
      if (items.length >= PLANNER_MAX_ITEMS) return { items, hasMore: true }
      items.push(project(value))
    }

    const nextLink = getGraphNextPageUrl(page)
    if (!nextLink) return { items, hasMore: false }
    if (pages >= PLANNER_MAX_PAGES || items.length >= PLANNER_MAX_ITEMS) {
      return { items, hasMore: true }
    }
    if (!accessToken) {
      throw new Error('Access token is required to read the next Planner page')
    }
    page = await fetchPlannerPage(assertGraphNextPageUrl(nextLink), accessToken, signal)
    pages++
  }
}

/**
 * Parses a list of IDs given as an array, a JSON array string, or a comma- or newline-separated
 * string. Blank entries are dropped and duplicates collapsed.
 */
export function parsePlannerIdList(value: unknown): string[] {
  return [...new Set(parsePlannerList(value, /[,\n]/))]
}

/**
 * Parses checklist item titles given as an array, a JSON array string, or a string with one title
 * per line. A single-line string is split on commas, so titles containing commas need the array or
 * one-per-line form.
 */
/** Titles may contain commas, so a string is split on new lines only. */
export function parsePlannerTitleList(value: unknown): string[] {
  return parsePlannerList(value, '\n')
}

function parsePlannerList(value: unknown, separator: string | RegExp): string[] {
  let entries: unknown[]
  if (Array.isArray(value)) {
    entries = value
  } else if (typeof value === 'string') {
    const trimmed = value.trim()
    let parsed: unknown
    if (trimmed.startsWith('[')) {
      try {
        parsed = JSON.parse(trimmed)
      } catch {
        parsed = undefined
      }
    }
    entries = Array.isArray(parsed) ? parsed : trimmed.split(separator)
  } else {
    return []
  }

  return entries
    .map((entry) => (typeof entry === 'string' || typeof entry === 'number' ? String(entry) : ''))
    .map((entry) => entry.trim())
    .filter(Boolean)
}
