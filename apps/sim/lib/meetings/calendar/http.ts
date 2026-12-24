import type { z } from 'zod'
import { readResponseJsonWithLimit } from '@/lib/core/utils/stream-limits'
import { fetchWithRetry } from '@/lib/knowledge/documents/secure-fetch.server'

/** For everything one listing reads, so that a slow calendar does not hold up the others. */
const READ_TIMEOUT_MS = 10_000
const RESPONSE_MAX_BYTES = 4 * 1024 * 1024
export const EVENTS_PER_PAGE = 50
/** Together, more events than anyone has in the day around a meeting. */
const MAX_PAGES = 4

/** The provider refuses to show the calendar until the person connects it again. */
export class CalendarAccessError extends Error {
  constructor(
    /** It refused the token itself, rather than what the token may read. */
    readonly tokenRejected: boolean
  ) {
    super('The calendar connection was refused')
    this.name = 'CalendarAccessError'
  }
}

interface CalendarReaderOptions {
  headers?: Record<string, string>
  /** Whether a 403 is about what the person consented to, rather than a limit or a setting of Sim's. */
  lacksConsent: (response: Response) => boolean | Promise<boolean>
}

/** Reads a provider's API as one person, for as long as one listing may take. */
export function calendarReader(
  accessToken: string,
  { headers, lacksConsent }: CalendarReaderOptions
) {
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS)
  return async <T>(url: string, schema: z.ZodType<T>): Promise<T> => {
    const response = await fetchWithRetry(
      url,
      {
        headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}`, ...headers },
        signal,
        redirect: 'error',
      },
      { maxRetries: 1, initialDelayMs: 300, retryBudgetMs: READ_TIMEOUT_MS }
    )
    if (response.status === 401) throw new CalendarAccessError(true)
    if (response.status === 403 && (await lacksConsent(response)))
      throw new CalendarAccessError(false)
    if (!response.ok) throw new Error(`The calendar request failed with HTTP ${response.status}`)
    return schema.parse(
      await readResponseJsonWithLimit(response, {
        maxBytes: RESPONSE_MAX_BYTES,
        label: 'Calendar response',
      })
    )
  }
}

/** The items of a listing and of the pages that follow it, as far as `MAX_PAGES`. */
export async function readPages(
  first: string,
  readPage: (url: string) => Promise<{ items: unknown[]; next: string | undefined }>
): Promise<unknown[]> {
  const items: unknown[] = []
  let url: string | undefined = first
  for (let page = 0; url && page < MAX_PAGES; page++) {
    const read = await readPage(url)
    items.push(...read.items)
    url = read.next
  }
  return items
}
