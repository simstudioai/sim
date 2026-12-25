import type { AuditLogParams } from '@sim/audit'
import { db } from '@sim/db'
import {
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthRefreshToken,
  oauthTokenFamily,
  session,
  user,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { safeCompare } from '@sim/security/compare'
import { generateSecureToken } from '@sim/security/tokens'
import { generateId } from '@sim/utils/id'
import { symmetricDecrypt } from 'better-auth/crypto'
import { and, eq, isNull } from 'drizzle-orm'
import { isAccountBlocked } from '@/lib/auth/ban'
import { recordOAuthGrantAudit } from '@/lib/auth/lifecycle-audit'
import { hashOAuthToken, type InvalidOAuthAccessTokenReason } from '@/lib/auth/oauth-access-token'
import { logOAuthLoginsEnded, type OAuthLoginEndReason } from '@/lib/auth/oauth-login-end'
import {
  OAUTH_ACCESS_TOKEN_PREFIX,
  OAUTH_ACCESS_TOKEN_TTL_SECONDS,
  OAUTH_REFRESH_TOKEN_PREFIX,
  OAUTH_REFRESH_TOKEN_TTL_SECONDS,
  OAUTH_TOKEN_FAMILY_MAX_GENERATION,
  OAUTH_TOKEN_FAMILY_MAX_LIFETIME_SECONDS,
} from '@/lib/auth/oauth-provider'
import { parseOAuthResource } from '@/lib/auth/oauth-resource'
import {
  acquireOrganizationUserMutationLocks,
  getUserOrganization,
} from '@/lib/billing/organizations/membership'
import { env } from '@/lib/core/config/env'
import { capabilityRefusal } from '@/lib/permission-groups/capabilities'
import { capabilityDeniedBy } from '@/lib/permission-groups/capability-assertions'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { isOAuthClientDenied } from '@/lib/permission-groups/oauth-client-access'
import {
  getEntitledOrganizationPermissionConfig,
  isOrganizationPermissionRegimeActive,
} from '@/lib/permission-groups/resolve.server'

const logger = createLogger('OAuthTokenFamily')

type OAuthDatabase = typeof db
type OAuthReadDatabase = OAuthDatabase | Parameters<Parameters<OAuthDatabase['transaction']>[0]>[0]
type OAuthClientAuthenticationMethod = 'none' | 'client_secret_basic' | 'client_secret_post'

export interface OAuthClientCredentials {
  clientId: string
  clientSecret?: string
  method: OAuthClientAuthenticationMethod
}

export interface RotateOAuthRefreshTokenInput {
  credentials: OAuthClientCredentials
  refreshToken: string
  requestedScopes?: string[]
  resource?: string
  /** The client's request, for the audit entry a reused token leaves. */
  request?: AuditLogParams['request']
}

export type OAuthProtocolErrorCode =
  'invalid_client' | 'invalid_grant' | 'invalid_scope' | 'unauthorized_client' | 'invalid_target'

/**
 * Why a client authentication or refresh was refused, for operator logs only, never for clients.
 * Causes an access token can also be refused for keep that check's names.
 */
export type OAuthRefusalReason =
  | InvalidOAuthAccessTokenReason
  | 'client_unknown'
  | 'client_misconfigured'
  | 'wrong_auth_method'
  | 'bad_secret'
  | 'secret_unreadable'
  | 'refresh_not_allowed'
  /** Another rotation consumed this token first; no replay audit is written. */
  | 'consume_race'
  | 'client_mismatch'
  | 'resource_unsupported'
  | 'membership_changed'
  | 'session_ended'
  | 'consent_missing'
  | 'consent_withdrawn'
  | 'family_missing'
  | 'token_reused'
  | 'token_mismatch'
  | 'scope_withdrawn'
  | 'rotation_limit'
  | 'capability_refused'
  | 'client_denied'
  | 'invalid_scope'

export type OAuthProtocolResult<T> =
  | { success: true; value: T }
  | {
      success: false
      error: OAuthProtocolErrorCode
      description: string
      reason: OAuthRefusalReason
    }

export interface OAuthTokenPair {
  accessToken: string
  refreshToken: string
  expiresIn: number
  expiresAt: number
  scope: string
}

interface OAuthClientRow {
  clientId: string
  clientSecret: string | null
  disabled: boolean
  public: boolean | null
  tokenEndpointAuthMethod: string | null
  grantTypes: string[] | null
  scopes: string[] | null
  skipConsent: boolean | null
}

interface RefreshTokenRow {
  id: string
  clientId: string
  sessionId: string | null
  userId: string
  referenceId: string | null
  expiresAt: Date
  revoked: Date | null
  authTime: Date | null
  scopes: string[]
  resource: string | null
  familyId: string
  familyConsentId: string | null
  generation: number
}

function protocolError<T>(
  error: OAuthProtocolErrorCode,
  description: string,
  reason: OAuthRefusalReason
): OAuthProtocolResult<T> {
  return { success: false, error, description, reason }
}

function stripTokenPrefix(token: string, prefix: string): string | null {
  if (!token.startsWith(prefix)) return null
  const raw = token.slice(prefix.length)
  return raw || null
}

function clientAllowsRefresh(client: OAuthClientRow): boolean {
  const grants = client.grantTypes?.length ? client.grantTypes : ['authorization_code']
  return grants.includes('refresh_token') || grants.includes('authorization_code')
}

async function authenticateClient(
  client: OAuthClientRow | undefined,
  credentials: OAuthClientCredentials
): Promise<OAuthProtocolResult<OAuthClientRow>> {
  if (!client) {
    return protocolError('invalid_client', 'Client authentication failed.', 'client_unknown')
  }
  if (client.disabled) {
    return protocolError('invalid_client', 'Client authentication failed.', 'client_disabled')
  }

  const registeredMethod = client.tokenEndpointAuthMethod ?? 'client_secret_basic'
  if (
    registeredMethod !== 'none' &&
    registeredMethod !== 'client_secret_basic' &&
    registeredMethod !== 'client_secret_post'
  ) {
    logger.error('OAuth client has an unsupported token authentication method', {
      clientId: client.clientId,
      registeredMethod,
    })
    return protocolError('invalid_client', 'Client authentication failed.', 'client_misconfigured')
  }
  if (credentials.method !== registeredMethod) {
    return protocolError(
      'invalid_client',
      'Client authentication method does not match registration.',
      'wrong_auth_method'
    )
  }

  if (registeredMethod === 'none') {
    if (!client.public) {
      return protocolError(
        'invalid_client',
        'Client authentication failed.',
        'client_misconfigured'
      )
    }
    if (credentials.clientSecret) {
      return protocolError('invalid_client', 'Client authentication failed.', 'bad_secret')
    }
    return { success: true, value: client }
  }

  if (client.public || !client.clientSecret) {
    return protocolError('invalid_client', 'Client authentication failed.', 'client_misconfigured')
  }
  if (!credentials.clientSecret) {
    return protocolError('invalid_client', 'Client authentication failed.', 'bad_secret')
  }

  try {
    const expected = await symmetricDecrypt({
      key: env.BETTER_AUTH_SECRET,
      data: client.clientSecret,
    })
    if (!safeCompare(expected, credentials.clientSecret)) {
      return protocolError('invalid_client', 'Client authentication failed.', 'bad_secret')
    }
  } catch (error) {
    logger.error('Failed to decrypt an OAuth client secret', { clientId: client.clientId, error })
    return protocolError('invalid_client', 'Client authentication failed.', 'secret_unreadable')
  }

  return { success: true, value: client }
}

async function readClient(
  database: OAuthDatabase,
  clientId: string
): Promise<OAuthClientRow | undefined> {
  const [client] = await database
    .select({
      clientId: oauthClient.clientId,
      clientSecret: oauthClient.clientSecret,
      disabled: oauthClient.disabled,
      public: oauthClient.public,
      tokenEndpointAuthMethod: oauthClient.tokenEndpointAuthMethod,
      grantTypes: oauthClient.grantTypes,
      scopes: oauthClient.scopes,
      skipConsent: oauthClient.skipConsent,
    })
    .from(oauthClient)
    .where(eq(oauthClient.clientId, clientId))
    .limit(1)
  return client
}

/** Validates one token-endpoint client authentication attempt against its registered method. */
export async function validateOAuthClientCredentials(
  credentials: OAuthClientCredentials,
  database: OAuthDatabase = db
): Promise<OAuthProtocolResult<undefined>> {
  const authenticated = await authenticateClient(
    await readClient(database, credentials.clientId),
    credentials
  )
  return authenticated.success
    ? { success: true, value: undefined }
    : protocolError(authenticated.error, authenticated.description, authenticated.reason)
}

async function readRefreshToken(
  database: OAuthReadDatabase,
  tokenHash: string
): Promise<RefreshTokenRow | undefined> {
  const [token] = await database
    .select({
      id: oauthRefreshToken.id,
      clientId: oauthRefreshToken.clientId,
      sessionId: oauthRefreshToken.sessionId,
      userId: oauthRefreshToken.userId,
      referenceId: oauthRefreshToken.referenceId,
      expiresAt: oauthRefreshToken.expiresAt,
      revoked: oauthRefreshToken.revoked,
      authTime: oauthRefreshToken.authTime,
      scopes: oauthRefreshToken.scopes,
      resource: oauthRefreshToken.resource,
      familyId: oauthRefreshToken.familyId,
      familyConsentId: oauthTokenFamily.consentId,
      generation: oauthRefreshToken.generation,
    })
    .from(oauthRefreshToken)
    .innerJoin(oauthTokenFamily, eq(oauthRefreshToken.familyId, oauthTokenFamily.id))
    .where(eq(oauthRefreshToken.token, tokenHash))
    .limit(1)
  return token
}

function validateScopes(
  tokenScopes: string[],
  clientScopes: string[] | null,
  requestedScopes?: string[]
): OAuthProtocolResult<string[]> {
  const scopes = requestedScopes ?? tokenScopes
  const tokenScopeSet = new Set(tokenScopes)
  const clientScopeSet = clientScopes ? new Set(clientScopes) : null
  for (const scope of scopes) {
    if (!tokenScopeSet.has(scope) || (clientScopeSet && !clientScopeSet.has(scope))) {
      return protocolError(
        'invalid_scope',
        `The client cannot refresh scope ${scope}.`,
        'invalid_scope'
      )
    }
  }
  return { success: true, value: scopes }
}

/** The latest a login can last, however often it is used: a fixed span from the original sign-in. */
function familyLifetimeCap(familyCreatedAt: Date): Date {
  return new Date(familyCreatedAt.getTime() + OAUTH_TOKEN_FAMILY_MAX_LIFETIME_SECONDS * 1000)
}

/** A rotation keeps the login alive for the idle window from now, but never past its cap. */
function slidingFamilyExpiry(familyCreatedAt: Date, rotationTime: Date): Date {
  return new Date(
    Math.min(
      rotationTime.getTime() + OAUTH_REFRESH_TOKEN_TTL_SECONDS * 1000,
      familyLifetimeCap(familyCreatedAt).getTime()
    )
  )
}

/**
 * Rotates one refresh token under the stable family lock.
 *
 * Replay is intentionally fail-closed: after the first rotation commits, a
 * second presentation of any consumed generation deletes the family parent.
 * Cascades remove every refresh token and every access token issued by this
 * login while independent logins for the same user and client remain intact.
 */
export async function rotateOAuthRefreshToken(
  input: RotateOAuthRefreshTokenInput,
  database: OAuthDatabase = db
): Promise<OAuthProtocolResult<OAuthTokenPair>> {
  const rawRefreshToken = stripTokenPrefix(input.refreshToken, OAUTH_REFRESH_TOKEN_PREFIX)
  if (!rawRefreshToken) {
    return protocolError('invalid_grant', 'Refresh token is invalid.', 'malformed')
  }

  const clientAuthentication = await authenticateClient(
    await readClient(database, input.credentials.clientId),
    input.credentials
  )
  if (!clientAuthentication.success) return clientAuthentication
  if (!clientAllowsRefresh(clientAuthentication.value)) {
    return protocolError(
      'unauthorized_client',
      'Client is not allowed to use refresh tokens.',
      'refresh_not_allowed'
    )
  }

  const tokenHash = hashOAuthToken(rawRefreshToken)
  const provisionalToken = await readRefreshToken(database, tokenHash)
  if (!provisionalToken) {
    return protocolError('invalid_grant', 'Refresh token is invalid.', 'unknown')
  }
  if (provisionalToken.clientId !== input.credentials.clientId) {
    return protocolError('invalid_grant', 'Refresh token is invalid.', 'client_mismatch')
  }
  if (input.resource !== undefined && input.resource !== provisionalToken.resource) {
    return protocolError(
      'invalid_target',
      'The resource must match the original token grant.',
      'wrong_resource'
    )
  }
  try {
    parseOAuthResource(provisionalToken.resource)
  } catch {
    return protocolError(
      'invalid_target',
      'The original resource is no longer supported.',
      'resource_unsupported'
    )
  }

  const membership = await getUserOrganization(provisionalToken.userId, database)
  const organizationId = membership?.organizationId ?? null
  const nextRefreshBody = generateSecureToken(32)
  const nextAccessBody = generateSecureToken(32)
  const nextRefreshId = generateId()
  const nextAccessId = generateId()
  const replay: { token?: RefreshTokenRow } = {}
  const ended: { reason?: OAuthLoginEndReason; families: number } = { families: 0 }

  const result = await database.transaction<OAuthProtocolResult<OAuthTokenPair>>(async (tx) => {
    await acquireOrganizationUserMutationLocks(tx, {
      userId: provisionalToken.userId,
      organizationIds: organizationId ? [organizationId] : [],
    })
    const currentMembership = await getUserOrganization(provisionalToken.userId, tx)
    if ((currentMembership?.organizationId ?? null) !== organizationId) {
      return protocolError(
        'invalid_grant',
        'Organization membership changed. Please sign in again.',
        'membership_changed'
      )
    }
    const permissionRegimeActive =
      organizationId !== null && (await isOrganizationPermissionRegimeActive(organizationId, tx))

    const [activeUser] = await tx
      .select({
        id: user.id,
        banned: user.banned,
        banExpires: user.banExpires,
        suspendedAt: user.suspendedAt,
      })
      .from(user)
      .where(eq(user.id, provisionalToken.userId))
      .for('share')
      .limit(1)
    if (!activeUser) {
      return protocolError('invalid_grant', 'Refresh token is invalid.', 'user_missing')
    }
    if (isAccountBlocked(activeUser)) {
      return protocolError('invalid_grant', 'Refresh token is invalid.', 'user_banned')
    }

    if (provisionalToken.sessionId) {
      const [activeSession] = await tx
        .select({ id: session.id })
        .from(session)
        .where(eq(session.id, provisionalToken.sessionId))
        .for('share')
        .limit(1)
      if (!activeSession) {
        return protocolError('invalid_grant', 'Refresh token is invalid.', 'session_ended')
      }
    }

    const [lockedClient] = await tx
      .select({
        clientId: oauthClient.clientId,
        clientSecret: oauthClient.clientSecret,
        disabled: oauthClient.disabled,
        public: oauthClient.public,
        tokenEndpointAuthMethod: oauthClient.tokenEndpointAuthMethod,
        grantTypes: oauthClient.grantTypes,
        scopes: oauthClient.scopes,
        skipConsent: oauthClient.skipConsent,
      })
      .from(oauthClient)
      .where(eq(oauthClient.clientId, input.credentials.clientId))
      .for('share')
      .limit(1)
    const lockedAuthentication = await authenticateClient(lockedClient, input.credentials)
    if (!lockedAuthentication.success) return lockedAuthentication
    if (!clientAllowsRefresh(lockedAuthentication.value)) {
      return protocolError(
        'unauthorized_client',
        'Client is not allowed to use refresh tokens.',
        'refresh_not_allowed'
      )
    }

    let consentScopes: string[] | null = null
    if (!lockedClient?.skipConsent) {
      if (!provisionalToken.familyConsentId) {
        return protocolError('invalid_grant', 'Refresh token is invalid.', 'consent_missing')
      }
      const [consent] = await tx
        .select({ id: oauthConsent.id, scopes: oauthConsent.scopes })
        .from(oauthConsent)
        .where(eq(oauthConsent.id, provisionalToken.familyConsentId))
        .for('share')
        .limit(1)
      if (!consent) {
        return protocolError('invalid_grant', 'Refresh token is invalid.', 'consent_withdrawn')
      }
      consentScopes = consent.scopes
    }

    const [family] = await tx
      .select({
        id: oauthTokenFamily.id,
        clientId: oauthTokenFamily.clientId,
        userId: oauthTokenFamily.userId,
        sessionId: oauthTokenFamily.sessionId,
        referenceId: oauthTokenFamily.referenceId,
        currentGeneration: oauthTokenFamily.currentGeneration,
        createdAt: oauthTokenFamily.createdAt,
        expiresAt: oauthTokenFamily.expiresAt,
      })
      .from(oauthTokenFamily)
      .where(eq(oauthTokenFamily.id, provisionalToken.familyId))
      .for('update')
      .limit(1)
    if (!family) {
      return protocolError('invalid_grant', 'Refresh token is invalid.', 'family_missing')
    }

    const rotationTime = new Date()
    const familyExpired =
      family.expiresAt <= rotationTime || familyLifetimeCap(family.createdAt) <= rotationTime
    const endLogin = async (reason: OAuthLoginEndReason) => {
      const deleted = await tx
        .delete(oauthTokenFamily)
        .where(eq(oauthTokenFamily.id, family.id))
        .returning({ id: oauthTokenFamily.id })
      ended.reason = reason
      ended.families = deleted.length
    }
    const currentToken = await readRefreshToken(tx, tokenHash)
    if (
      !currentToken ||
      currentToken.familyId !== family.id ||
      currentToken.clientId !== family.clientId ||
      currentToken.userId !== family.userId ||
      currentToken.sessionId !== family.sessionId ||
      currentToken.referenceId !== family.referenceId ||
      currentToken.resource !== provisionalToken.resource ||
      currentToken.revoked ||
      currentToken.expiresAt <= rotationTime ||
      familyExpired ||
      currentToken.generation !== family.currentGeneration
    ) {
      /**
       * A consumed generation keeps the expiry it was issued with while later
       * rotations slide the family's forward, so reuse is judged by the
       * family's expiry alone.
       */
      if (
        currentToken &&
        !familyExpired &&
        (currentToken.revoked || currentToken.generation !== family.currentGeneration)
      ) {
        replay.token = currentToken
      }
      const reason = replay.token
        ? 'token_reused'
        : !currentToken
          ? 'unknown'
          : currentToken.expiresAt <= rotationTime || familyExpired
            ? 'expired'
            : 'token_mismatch'
      await endLogin(reason)
      return protocolError(
        'invalid_grant',
        'Refresh token is invalid or has already been used.',
        reason
      )
    }

    const originalScopesAllowedByClient =
      !lockedClient.scopes ||
      currentToken.scopes.every((scope) => lockedClient.scopes?.includes(scope))
    const originalScopesStillConsented =
      lockedClient.skipConsent ||
      (consentScopes !== null &&
        currentToken.scopes.every((scope) => consentScopes.includes(scope)))
    if (!originalScopesAllowedByClient || !originalScopesStillConsented) {
      await endLogin('scope_withdrawn')
      return protocolError(
        'invalid_grant',
        'Refresh token grant is no longer active.',
        'scope_withdrawn'
      )
    }
    if (family.currentGeneration >= OAUTH_TOKEN_FAMILY_MAX_GENERATION) {
      await endLogin('rotation_limit')
      return protocolError(
        'invalid_grant',
        'Refresh token grant reached its rotation limit.',
        'rotation_limit'
      )
    }

    /** permission-group-enforced: oauth_apps.use, oauth_apps.client — serialize the current policy with admin updates before consuming the token. */
    if (organizationId && permissionRegimeActive) {
      await acquirePermissionGroupOrgLock(tx, organizationId, { lockTimeoutAlreadyBounded: true })
      const config = await getEntitledOrganizationPermissionConfig(
        organizationId,
        authenticatedPerson(provisionalToken.userId),
        tx
      )
      if (capabilityDeniedBy('oauth_apps.use', config)) {
        return protocolError(
          'invalid_grant',
          capabilityRefusal('oauth_apps.use'),
          'capability_refused'
        )
      }
      if (await isOAuthClientDenied(config, lockedClient.clientId, tx)) {
        return protocolError(
          'invalid_grant',
          capabilityRefusal('oauth_apps.client'),
          'client_denied'
        )
      }
    }

    const scopes = validateScopes(currentToken.scopes, lockedClient.scopes, input.requestedScopes)
    if (!scopes.success) return scopes

    const [consumed] = await tx
      .update(oauthRefreshToken)
      .set({ revoked: rotationTime })
      .where(and(eq(oauthRefreshToken.id, currentToken.id), isNull(oauthRefreshToken.revoked)))
      .returning({ id: oauthRefreshToken.id })
    if (!consumed) {
      await endLogin('consume_race')
      return protocolError(
        'invalid_grant',
        'Refresh token is invalid or has already been used.',
        'consume_race'
      )
    }

    const nextGeneration = family.currentGeneration + 1
    const familyExpiresAt = slidingFamilyExpiry(family.createdAt, rotationTime)
    await tx
      .update(oauthTokenFamily)
      .set({ currentGeneration: nextGeneration, expiresAt: familyExpiresAt })
      .where(eq(oauthTokenFamily.id, family.id))

    const accessExpiresAt = new Date(rotationTime.getTime() + OAUTH_ACCESS_TOKEN_TTL_SECONDS * 1000)

    await tx.insert(oauthRefreshToken).values({
      id: nextRefreshId,
      token: hashOAuthToken(nextRefreshBody),
      clientId: currentToken.clientId,
      sessionId: currentToken.sessionId,
      userId: currentToken.userId,
      referenceId: currentToken.referenceId,
      expiresAt: familyExpiresAt,
      createdAt: rotationTime,
      revoked: null,
      authTime: currentToken.authTime,
      scopes: currentToken.scopes,
      resource: currentToken.resource,
      familyId: family.id,
      generation: nextGeneration,
    })
    await tx.insert(oauthAccessToken).values({
      id: nextAccessId,
      token: hashOAuthToken(nextAccessBody),
      clientId: currentToken.clientId,
      sessionId: currentToken.sessionId,
      userId: currentToken.userId,
      referenceId: currentToken.referenceId,
      refreshId: nextRefreshId,
      expiresAt: accessExpiresAt,
      createdAt: rotationTime,
      scopes: scopes.value,
      resource: currentToken.resource,
    })

    return {
      success: true,
      value: {
        accessToken: `${OAUTH_ACCESS_TOKEN_PREFIX}${nextAccessBody}`,
        refreshToken: `${OAUTH_REFRESH_TOKEN_PREFIX}${nextRefreshBody}`,
        expiresIn: OAUTH_ACCESS_TOKEN_TTL_SECONDS,
        expiresAt: Math.floor(accessExpiresAt.getTime() / 1000),
        scope: scopes.value.join(' '),
      },
    }
  })

  if (ended.reason) logOAuthLoginsEnded(ended.reason, ended.families)
  if (replay.token) {
    await recordOAuthGrantAudit({
      event: 'refresh_token_reused',
      userId: replay.token.userId,
      clientId: replay.token.clientId,
      scopes: replay.token.scopes,
      request: input.request,
    })
  }
  return result
}

/** Revokes one refresh family or one opaque access token. Unknown tokens are a successful no-op. */
export async function revokeOAuthToken(
  input: {
    credentials: OAuthClientCredentials
    token: string
    /** The client's request, for the audit entry of a grant it gives up. */
    request?: AuditLogParams['request']
  },
  database: OAuthDatabase = db
): Promise<OAuthProtocolResult<undefined>> {
  const clientAuthentication = await authenticateClient(
    await readClient(database, input.credentials.clientId),
    input.credentials
  )
  if (!clientAuthentication.success) return clientAuthentication

  const rawRefreshToken = stripTokenPrefix(input.token, OAUTH_REFRESH_TOKEN_PREFIX)
  if (rawRefreshToken) {
    const provisionalToken = await readRefreshToken(database, hashOAuthToken(rawRefreshToken))
    if (!provisionalToken || provisionalToken.clientId !== input.credentials.clientId) {
      return { success: true, value: undefined }
    }

    const grant = { families: 0 }
    const result = await database.transaction<OAuthProtocolResult<undefined>>(async (tx) => {
      await tx
        .select({ id: user.id })
        .from(user)
        .where(eq(user.id, provisionalToken.userId))
        .for('share')
        .limit(1)
      if (provisionalToken.sessionId) {
        await tx
          .select({ id: session.id })
          .from(session)
          .where(eq(session.id, provisionalToken.sessionId))
          .for('share')
          .limit(1)
      }
      const [lockedClient] = await tx
        .select({
          clientId: oauthClient.clientId,
          clientSecret: oauthClient.clientSecret,
          disabled: oauthClient.disabled,
          public: oauthClient.public,
          tokenEndpointAuthMethod: oauthClient.tokenEndpointAuthMethod,
          grantTypes: oauthClient.grantTypes,
          scopes: oauthClient.scopes,
          skipConsent: oauthClient.skipConsent,
        })
        .from(oauthClient)
        .where(eq(oauthClient.clientId, input.credentials.clientId))
        .for('share')
        .limit(1)
      const lockedAuthentication = await authenticateClient(lockedClient, input.credentials)
      if (!lockedAuthentication.success) return lockedAuthentication

      const [family] = await tx
        .select({ id: oauthTokenFamily.id, consentId: oauthTokenFamily.consentId })
        .from(oauthTokenFamily)
        .where(eq(oauthTokenFamily.id, provisionalToken.familyId))
        .limit(1)
      if (!family) return { success: true, value: undefined }

      if (family.consentId) {
        await tx
          .select({ id: oauthConsent.id })
          .from(oauthConsent)
          .where(eq(oauthConsent.id, family.consentId))
          .for('share')
          .limit(1)
      }
      await tx
        .select({ id: oauthTokenFamily.id })
        .from(oauthTokenFamily)
        .where(eq(oauthTokenFamily.id, family.id))
        .for('update')
        .limit(1)
      const deleted = await tx
        .delete(oauthTokenFamily)
        .where(eq(oauthTokenFamily.id, family.id))
        .returning({ id: oauthTokenFamily.id })
      grant.families = deleted.length
      return { success: true, value: undefined }
    })
    if (grant.families > 0) {
      logOAuthLoginsEnded('revoked_by_client', grant.families)
      await recordOAuthGrantAudit({
        event: 'revoked_by_client',
        userId: provisionalToken.userId,
        clientId: provisionalToken.clientId,
        scopes: provisionalToken.scopes,
        request: input.request,
      })
    }
    return result
  }

  const rawAccessToken = stripTokenPrefix(input.token, OAUTH_ACCESS_TOKEN_PREFIX)
  if (rawAccessToken) {
    await database
      .delete(oauthAccessToken)
      .where(
        and(
          eq(oauthAccessToken.token, hashOAuthToken(rawAccessToken)),
          eq(oauthAccessToken.clientId, input.credentials.clientId)
        )
      )
  }
  return { success: true, value: undefined }
}
