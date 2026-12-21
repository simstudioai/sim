import { account } from '@sim/db/schema'
import { type ReadableText, readableText, UNREADABLE_TEXT } from '@sim/db/sealed-text'

/** An account's tokens, selected so one that does not open never fails the read; see {@link openStoredTokens}. */
export const storedTokenColumns = {
  accessToken: readableText(account.accessToken),
  refreshToken: readableText(account.refreshToken),
  idToken: readableText(account.idToken),
  tenantDomain: account.tenantDomain,
  accessTokenExpiresAt: account.accessTokenExpiresAt,
}

interface StoredTokenRow {
  accessToken: ReadableText
  refreshToken: ReadableText
  idToken: ReadableText
  tenantDomain: string | null
  accessTokenExpiresAt: Date | null
}

/** The stored text, or null when it does not open. */
export function textOrNull(value: ReadableText): string | null {
  return value === UNREADABLE_TEXT ? null : value
}

/**
 * Whether a token that does not open leaves the account unable to produce an access token, so only
 * reconnecting restores it. A readable refresh token still replaces an unreadable access token, and
 * a readable access token still works until it expires. Decided on each read and never stored, so
 * putting a deployment key back clears it.
 */
export function hasUnusableTokens(
  stored: Pick<StoredTokenRow, 'accessToken' | 'refreshToken' | 'accessTokenExpiresAt'>
): boolean {
  if (stored.accessToken !== UNREADABLE_TEXT && stored.refreshToken !== UNREADABLE_TEXT)
    return false
  if (textOrNull(stored.refreshToken)) return false
  const expired = stored.accessTokenExpiresAt !== null && stored.accessTokenExpiresAt <= new Date()
  return expired || !textOrNull(stored.accessToken)
}

/**
 * A row selected with {@link storedTokenColumns}, its unreadable tokens as null and
 * `tokensUnusable` saying when that leaves no way to get a token. Shopify keeps its shop domain as
 * the id token, so an unreadable one falls back to the same domain in `tenant_domain`, which no
 * other provider sets.
 */
export function openStoredTokens<T extends StoredTokenRow>(row: T) {
  return {
    ...row,
    accessToken: textOrNull(row.accessToken),
    refreshToken: textOrNull(row.refreshToken),
    idToken: row.idToken === UNREADABLE_TEXT ? row.tenantDomain : textOrNull(row.idToken),
    tokensUnusable: hasUnusableTokens(row),
  }
}
