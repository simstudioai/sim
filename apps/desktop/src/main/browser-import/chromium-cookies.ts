import { decryptChromiumValue } from '@/main/browser-import/chromium-crypto'
import { translateCookieRow } from '@/main/browser-import/cookie-translate'
import { isCookieHostInScope, type SiteScope } from '@/main/browser-import/site-scope'
import { allRows, readBrowserDatabase } from '@/main/browser-import/sqlite-source'
import {
  type ChromiumCookieRow,
  type CookieSkipCounts,
  emptySkipCounts,
  type ImportableCookie,
  toNumber,
  toText,
} from '@/main/browser-import/types'

/**
 * Decrypts a Chrome profile's cookies. The source database is copied and read
 * read-only by {@link readBrowserDatabase}; nothing here writes to Chrome.
 */

const MAX_COOKIE_ROWS = 50_000

/** `%`, `_`, and the escape itself are LIKE metacharacters; a hostname may carry `_`. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&')
}

/**
 * The cookie query, narrowed in SQL to a site's rows when there is a scope.
 * The narrowing is only an efficiency: {@link isCookieHostInScope} still
 * decides every row, since LIKE is case-insensitive and knows no labels.
 *
 * `changed_utc` is when a row last changed: Chromium added `last_update_utc`
 * in cookie schema 18 and leaves it 0 when unset, so the later of it and
 * `creation_utc` counts; an older database has only `creation_utc`.
 */
function cookieQuery(
  scope: SiteScope | undefined,
  { hasLastUpdate, hasPartitionKey }: { hasLastUpdate: boolean; hasPartitionKey: boolean }
): { query: string; params: string[] } {
  const changedAt = hasLastUpdate ? 'max(creation_utc, last_update_utc)' : 'creation_utc'
  const columns = `
  SELECT host_key, name, path, expires_utc, is_secure, is_httponly,
         has_expires, is_persistent, samesite, encrypted_value, value,
         ${changedAt} AS changed_utc
  FROM cookies`
  // A partitioned (CHIPS) cookie belongs to one embedding site; imported, it would become the
  // embedded site's own cookie everywhere.
  const conditions = hasPartitionKey ? ["top_frame_site_key = ''"] : []
  const params: string[] = []
  if (scope) {
    params.push(scope.domain, `.${scope.domain}`)
    if (scope.exact) conditions.push('host_key IN (?, ?)')
    else {
      conditions.push("(host_key IN (?, ?) OR host_key LIKE ? ESCAPE '\\')")
      params.push(`%.${escapeLike(scope.domain)}`)
    }
  }
  const where = conditions.length > 0 ? ` WHERE ${conditions.join(' AND ')}` : ''
  return { query: `${columns}${where} LIMIT ${MAX_COOKIE_ROWS}`, params }
}

export interface ReadCookiesResult {
  cookies: ImportableCookie[]
  skipped: CookieSkipCounts
  /** Rows examined, so the caller can tell "no cookies" from "none survived". */
  rowsSeen: number
  /** When the newest examined row last changed, in Chromium time; 0n with none. */
  newestChange: bigint
}

function toRow(raw: Record<string, unknown>): ChromiumCookieRow {
  return {
    hostKey: toText(raw.host_key),
    name: toText(raw.name),
    path: toText(raw.path),
    expiresUtc: toNumber(raw.expires_utc),
    isSecure: toNumber(raw.is_secure) !== 0,
    isHttpOnly: toNumber(raw.is_httponly) !== 0,
    hasExpires: toNumber(raw.has_expires) !== 0,
    isPersistent: toNumber(raw.is_persistent) !== 0,
    sameSite: toNumber(raw.samesite),
  }
}

interface ReadCookiesOptions {
  nowSeconds?: number
  /** Limits the read to one site; other rows are never decrypted, returned, or counted. */
  scope?: SiteScope
}

/**
 * Rows that fail to decrypt or cannot be aimed at a single host are counted,
 * not thrown — one unreadable cookie should not cost the user the other
 * thousand.
 */
export async function readBrowserCookies(
  cookiesPath: string,
  key: Buffer,
  { nowSeconds = Date.now() / 1000, scope }: ReadCookiesOptions = {}
): Promise<ReadCookiesResult> {
  const rows = await queryCookieRows(cookiesPath, scope)
  const cookies: ImportableCookie[] = []
  const skipped = emptySkipCounts()
  let rowsSeen = 0
  let newestChange = 0n

  for (const raw of rows) {
    const row = toRow(raw)
    if (scope && !isCookieHostInScope(row.hostKey, scope)) continue
    rowsSeen += 1
    if (typeof raw.changed_utc === 'bigint' && raw.changed_utc > newestChange) {
      newestChange = raw.changed_utc
    }
    const encrypted = raw.encrypted_value
    let value: string | null
    if (encrypted instanceof Uint8Array && encrypted.length > 0) {
      value = decryptChromiumValue(Buffer.from(encrypted), key, { domain: row.hostKey })
    } else {
      // Pre-encryption rows keep their value in the plain `value` column.
      value = toText(raw.value)
    }
    if (value === null) {
      skipped['decrypt-failed'] += 1
      continue
    }

    const outcome = translateCookieRow(row, value, nowSeconds)
    if (outcome.ok) {
      cookies.push(outcome.cookie)
    } else {
      skipped[outcome.reason] += 1
    }
  }

  return { cookies, skipped, rowsSeen, newestChange }
}

function queryCookieRows(
  cookiesPath: string,
  scope: SiteScope | undefined
): Promise<Record<string, unknown>[]> {
  return readBrowserDatabase(cookiesPath, 'Cookies', (database) => {
    const columns = new Set(
      allRows(database, 'SELECT name FROM pragma_table_info(?)', ['cookies']).map(
        ({ name }) => name
      )
    )
    const { query, params } = cookieQuery(scope, {
      hasLastUpdate: columns.has('last_update_utc'),
      hasPartitionKey: columns.has('top_frame_site_key'),
    })
    return allRows(database, query, params)
  })
}
