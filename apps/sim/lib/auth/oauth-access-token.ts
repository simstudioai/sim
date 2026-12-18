import { AsyncLocalStorage } from 'node:async_hooks'
import type { OAuthAccessTokenPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { oauthAccessToken, oauthClient, oauthConsent, oauthTokenFamily, user } from '@sim/db/schema'
import { createLogger, setRequestAuth } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { and, eq, inArray, type SQLWrapper, sql } from 'drizzle-orm'
import { isAccountBlocked } from '@/lib/auth/ban'
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_API_READ_SCOPE,
  oauthScopeSatisfies,
} from '@/lib/auth/oauth-provider'
import type { DbOrTx } from '@/lib/db/types'

const logger = createLogger('OAuthAccessToken')

const BEARER_SCHEME = /^Bearer[ ]+/i

/**
 * Hashes an issued token for storage and lookup. Handed to the plugin as
 * `storeTokens.hash`, so the row the plugin writes and the row this file reads
 * are computed by one function. The tokens are 32 random alphanumerics (190
 * bits), so a fast digest is the right construction — see the note on
 * {@link sha256Hex}.
 *
 * It lives here rather than beside the other OAuth vocabulary because
 * `sha256Hex` pulls in `node:crypto`: the consent card and the authorized-apps
 * settings page both import that module for their scope wording, so anything
 * server-only in it would follow them into the browser bundle.
 */
export function hashOAuthToken(token: string): string {
  return sha256Hex(token)
}

export type InvalidOAuthAccessTokenReason =
  | 'malformed'
  | 'unknown'
  | 'expired'
  | 'client_disabled'
  | 'user_missing'
  | 'user_banned'
  | 'wrong_resource'

export class InvalidOAuthAccessTokenError extends Error {
  constructor(readonly reason: InvalidOAuthAccessTokenReason) {
    super('Invalid access token')
    this.name = 'InvalidOAuthAccessTokenError'
  }
}

/**
 * The single token in an `Authorization: Bearer` header, or `null` when the
 * header is absent or carries another scheme.
 *
 * The scheme is matched case-insensitively because RFC 7235 §2.1 defines it
 * that way — `bearer foo` is a well-formed credential, and treating it as no
 * credential at all would let it through the optional-auth path as an
 * anonymous request instead of refusing it. The credential itself is still
 * strict: a header carrying two tokens or an empty value is refused rather
 * than guessed at.
 */
export function parseBearerToken(headers: Headers): string | null {
  const header = headers.get('authorization')
  if (!header || !BEARER_SCHEME.test(header)) return null
  const token = header.replace(BEARER_SCHEME, '').trim()
  return token && !/\s/.test(token) ? token : null
}

/** Whether a bearer credential is one of Sim's own OAuth access tokens, by its prefix. */
function looksLikeOAuthAccessToken(token: string): boolean {
  return token.startsWith(OAUTH_ACCESS_TOKEN_PREFIX)
}

export interface OAuthAccessTokenOptions {
  resource?: string
  /** Search MCP also accepts existing full-API grants; Search-only tokens still need an audience. */
  allowUnboundApiTokens?: boolean
}

const audience = new AsyncLocalStorage<OAuthAccessTokenOptions>()

/**
 * Runs `work` with v2 bearer tokens verified against `options` rather than the
 * unbound API audience.
 *
 * The Sim MCP server dispatches each tool call to its v2 route handler
 * in-process, and those handlers authenticate the request themselves. This is
 * how they accept a token bound to the MCP server — the same audience the MCP
 * endpoint already verified — without the REST API accepting MCP tokens from
 * anyone else. Only server code can set it; no request input reaches it.
 */
export function withOAuthAccessTokenAudience<T>(
  options: OAuthAccessTokenOptions,
  work: () => Promise<T>
): Promise<T> {
  return audience.run(options, work)
}

/** The audience set by {@link withOAuthAccessTokenAudience}, or the unbound API audience. */
export function getOAuthAccessTokenAudience(): OAuthAccessTokenOptions {
  return audience.getStore() ?? {}
}

/**
 * Resolves an opaque OAuth access token to the principal it stands for.
 *
 * One indexed read: the token is hashed the same way the provider stored it and
 * joined to its client and user, so the checks the API-key path makes about a
 * key row — not expired, owner still exists, owner not banned — are made here
 * about the token row, plus the one that is new: the client has not been
 * disabled. Nothing about the token is cached; that is what makes revoking an
 * app in settings, or `sim logout`, take effect on the very next request.
 */
export async function verifyOAuthAccessToken(
  token: string,
  options: OAuthAccessTokenOptions = {}
): Promise<OAuthAccessTokenPrincipal> {
  if (!looksLikeOAuthAccessToken(token)) throw new InvalidOAuthAccessTokenError('malformed')
  const raw = token.slice(OAUTH_ACCESS_TOKEN_PREFIX.length)
  if (!raw) throw new InvalidOAuthAccessTokenError('malformed')

  const [row] = await db
    .select({
      id: oauthAccessToken.id,
      userId: oauthAccessToken.userId,
      clientId: oauthAccessToken.clientId,
      clientName: sql<string | null>`left(${oauthClient.name}, 256)`,
      scopes: oauthAccessToken.scopes,
      resource: oauthAccessToken.resource,
      expiresAt: oauthAccessToken.expiresAt,
      clientDisabled: oauthClient.disabled,
      userBanned: user.banned,
      userBanExpires: user.banExpires,
      userSuspendedAt: user.suspendedAt,
      userExists: user.id,
    })
    .from(oauthAccessToken)
    .innerJoin(oauthClient, eq(oauthAccessToken.clientId, oauthClient.clientId))
    .leftJoin(user, eq(oauthAccessToken.userId, user.id))
    .where(eq(oauthAccessToken.token, hashOAuthToken(raw)))
    .limit(1)

  if (!row) throw new InvalidOAuthAccessTokenError('unknown')
  const acceptsUnboundApiToken =
    options.allowUnboundApiTokens &&
    options.resource &&
    row.resource == null &&
    oauthScopeSatisfies(row.scopes, OAUTH_API_READ_SCOPE)
  if ((row.resource ?? null) !== (options.resource ?? null) && !acceptsUnboundApiToken) {
    throw new InvalidOAuthAccessTokenError('wrong_resource')
  }
  if (row.expiresAt <= new Date()) throw new InvalidOAuthAccessTokenError('expired')
  if (row.clientDisabled) throw new InvalidOAuthAccessTokenError('client_disabled')
  if (!row.userId || !row.userExists) throw new InvalidOAuthAccessTokenError('user_missing')
  if (
    isAccountBlocked({
      banned: row.userBanned,
      banExpires: row.userBanExpires,
      suspendedAt: row.userSuspendedAt,
    })
  ) {
    throw new InvalidOAuthAccessTokenError('user_banned')
  }

  logger.debug('Authenticated OAuth access token', { tokenId: row.id, clientId: row.clientId })
  setRequestAuth({ kind: 'oauth_access_token', clientId: row.clientId }, { preserveExisting: true })
  return {
    kind: 'oauth_access_token',
    userId: row.userId,
    clientId: row.clientId,
    ...(row.clientName ? { clientName: row.clientName } : {}),
    tokenId: row.id,
    scopes: row.scopes,
    expiresAt: row.expiresAt,
  }
}

/**
 * Revokes every refresh family and access token a user holds. Families outlive the session that
 * minted them (`session_id` is set null on delete), so deleting sessions alone leaves them
 * rotatable. Consents are kept, so a legitimate client re-authorizes without a new consent prompt.
 */
export async function revokeUserOAuthGrants(userId: string, database: DbOrTx = db): Promise<void> {
  await revokeOAuthGrantsForUsers([userId], database)
}

/** {@link revokeUserOAuthGrants} for many users at once: one statement per table, not per user. */
export async function revokeOAuthGrantsForUsers(
  userIds: readonly string[],
  database: DbOrTx = db
): Promise<void> {
  if (userIds.length === 0) return
  await database.delete(oauthTokenFamily).where(inArray(oauthTokenFamily.userId, [...userIds]))
  await database.delete(oauthAccessToken).where(inArray(oauthAccessToken.userId, [...userIds]))
}

/**
 * Signs `userIds` out of one OAuth client: their consent (so the next sign-in
 * asks again), their refresh families (so it can't mint another access token),
 * and their access tokens (so the ones it holds stop working). The client's
 * registration is left alone. Returns the users who held anything.
 */
export async function revokeOAuthClientGrantsForUsers(
  clientId: string,
  userIds: SQLWrapper,
  database: DbOrTx = db
): Promise<string[]> {
  const consents = await database
    .delete(oauthConsent)
    .where(and(eq(oauthConsent.clientId, clientId), inArray(oauthConsent.userId, userIds)))
    .returning({ userId: oauthConsent.userId })
  const families = await database
    .delete(oauthTokenFamily)
    .where(and(eq(oauthTokenFamily.clientId, clientId), inArray(oauthTokenFamily.userId, userIds)))
    .returning({ userId: oauthTokenFamily.userId })
  const tokens = await database
    .delete(oauthAccessToken)
    .where(and(eq(oauthAccessToken.clientId, clientId), inArray(oauthAccessToken.userId, userIds)))
    .returning({ userId: oauthAccessToken.userId })
  return [
    ...new Set(
      [...consents, ...families, ...tokens].flatMap(({ userId }) => (userId ? [userId] : []))
    ),
  ]
}
