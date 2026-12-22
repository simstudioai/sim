import {
  ANONYMOUS_USER_ID,
  type ApiKeyAccess,
  type OAuthAccessTokenPrincipal,
  type OrganizationApiKeyPrincipal,
  type PersonalApiKeyPrincipal,
  type WorkspaceApiKeyPrincipal,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import { apiKey, organizationApiKey, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { eq } from 'drizzle-orm'
import { hashApiKey, isOrganizationApiKeyFormat } from '@/lib/api-key/crypto'
import { API_KEY_EXPIRED } from '@/lib/api-key/policy-messages'
import { AUTH_DISABLED_PRINCIPAL, personalApiKeyPrincipal } from '@/lib/api-key/principal'
import { type ApiKeyRejectionReason, recordApiKeyRejection } from '@/lib/api-key/rejection-audit'
import { updateApiKeyLastUsed, updateOrganizationApiKeyLastUsed } from '@/lib/api-key/service'
import { parseOrganizationApiKeyScopes } from '@/lib/api/contracts/api-keys'
import type { V2CredentialHeaders } from '@/lib/api/server/routes/v2-credential-headers'
import {
  InvalidOAuthAccessTokenError,
  type OAuthAccessTokenOptions,
  verifyOAuthAccessToken,
} from '@/lib/auth/oauth-access-token'
import { resolveWorkspaceBillingPayer } from '@/lib/billing/core/attribution'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { getSubscriptionInOrganization } from '@/lib/billing/core/member-plan'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import { isAuthDisabled } from '@/lib/core/config/env-flags'

const logger = createLogger('V2ApiKeyAuth')

/**
 * The credentials v2 authenticates: an API key in `x-api-key`, or one of Sim's
 * own OAuth access tokens as `Authorization: Bearer`. The module keeps its
 * API-key name because the key path is unchanged and every route names its
 * policy object; the bearer path is the addition.
 */
type V2ApiKeyPrincipal =
  | PersonalApiKeyPrincipal
  | WorkspaceApiKeyPrincipal
  | OAuthAccessTokenPrincipal
  | OrganizationApiKeyPrincipal

/** Which credential the caller presented. */
export type V2CredentialType = 'personal' | 'workspace' | 'organization' | 'oauth_access_token'

/** Which challenge a 401 should lead with: the scheme the caller tried, or the key when it tried nothing. */
export type V2AuthChallenge = 'api_key' | 'bearer'

interface RateLimitSubscription {
  plan: string
  referenceId: string
}

export interface V2ApiKeyAuthContext {
  principal: V2ApiKeyPrincipal
  rateLimitSubjectIds: readonly [string, ...string[]]
  rateLimitSubscription: RateLimitSubscription | null
  keyType: V2CredentialType
  /**
   * When the authenticated credential expires, or `null` when it never does —
   * read from the same row the authenticator has just checked, so no surface
   * has to go back to the credential table for it. `/api/v2/meta` reports it,
   * and the application layer must never query `api_key` itself to find it out.
   */
  keyExpiresAt: Date | null
}

export class V2ApiKeyUnauthenticatedError extends Error {
  constructor(
    message = 'Invalid API key',
    readonly challenge: V2AuthChallenge = 'api_key'
  ) {
    super(message)
    this.name = 'V2ApiKeyUnauthenticatedError'
  }
}

interface ApiKeyRow {
  id: string
  userId: string
  workspaceId: string | null
  type: string
  name: string
  access: ApiKeyAccess
  scopes: string[] | null
  expiresAt: Date | null
  /** The joined owner's id: `null` only when the owner row is gone (`user.banned` is itself nullable). */
  ownerUserId: string | null
  userBanned: boolean | null
  userSuspendedAt: Date | null
}

function requireValidRow(row: ApiKeyRow | undefined): ApiKeyRow {
  if (!row) throw new V2ApiKeyUnauthenticatedError()
  const recordRejection = (reason: ApiKeyRejectionReason) =>
    recordApiKeyRejection(
      {
        id: row.id,
        name: row.name,
        workspaceId: row.workspaceId,
        ...(row.type === 'personal' ? { ownerId: row.userId } : {}),
      },
      reason
    )
  if (row.type === 'personal' && row.workspaceId === null) {
    if (row.ownerUserId === null) {
      logger.error('Personal API key is missing its credential owner', { keyId: row.id })
      throw new V2ApiKeyUnauthenticatedError()
    }
    if (row.userBanned) {
      recordRejection('owner_banned')
      throw new V2ApiKeyUnauthenticatedError()
    }
    /**
     * A suspension keeps the account's resources — and therefore its keys —
     * intact, so refusing the key here is what ends its machine access.
     */
    if (row.userSuspendedAt) {
      recordRejection('owner_suspended')
      throw new V2ApiKeyUnauthenticatedError()
    }
  } else if (row.type !== 'workspace' || !row.workspaceId) {
    throw new Error(`API key ${row.id} has an invalid persisted type/workspace combination`)
  }
  /** Last, so a key that fails any other gate reports invalid rather than expired. */
  if (row.expiresAt && row.expiresAt < new Date()) {
    recordRejection('expired')
    throw new V2ApiKeyUnauthenticatedError(API_KEY_EXPIRED)
  }
  return row
}

async function personalSubscription(
  userId: string,
  organizationId: string | undefined
): Promise<RateLimitSubscription | null> {
  const subscription = await getSubscriptionInOrganization(userId, organizationId, {
    onError: 'throw',
  })
  return subscription ? { plan: subscription.plan, referenceId: subscription.referenceId } : null
}

/**
 * An organization key rate-limits per key and per organization, on the
 * organization's plan. It is entitled on every request, like a SCIM credential,
 * so a lapsed plan stops keys that already exist.
 */
async function authenticateOrganizationApiKey(
  apiKeyHeader: string
): Promise<V2ApiKeyAuthContext | null> {
  const [row] = await db
    .select({
      id: organizationApiKey.id,
      organizationId: organizationApiKey.organizationId,
      name: organizationApiKey.name,
      scopes: organizationApiKey.scopes,
      expiresAt: organizationApiKey.expiresAt,
    })
    .from(organizationApiKey)
    .where(eq(organizationApiKey.keyHash, hashApiKey(apiKeyHeader)))
    .limit(1)
  if (!row) return null
  if (row.expiresAt && row.expiresAt < new Date()) {
    recordApiKeyRejection(
      { id: row.id, name: row.name, organizationId: row.organizationId },
      'expired'
    )
    throw new V2ApiKeyUnauthenticatedError(API_KEY_EXPIRED)
  }
  if (!(await isOrganizationFeatureEntitled(row.organizationId, true, db, { onError: 'throw' }))) {
    throw new V2ApiKeyUnauthenticatedError('Organization API keys require an Enterprise plan')
  }

  updateOrganizationApiKeyLastUsed(row.id)
  logger.debug('Authenticated v2 organization API key', { keyId: row.id })
  const subscription = await getOrganizationSubscription(row.organizationId, { onError: 'throw' })
  return {
    principal: {
      kind: 'organization_api_key',
      organizationId: row.organizationId,
      keyId: row.id,
      keyName: row.name,
      scopes: parseOrganizationApiKeyScopes(row.scopes),
    },
    rateLimitSubjectIds: [`org-api-key:${row.id}`, `organization:${row.organizationId}`],
    rateLimitSubscription: subscription
      ? { plan: subscription.plan, referenceId: subscription.referenceId }
      : null,
    keyType: 'organization',
    keyExpiresAt: row.expiresAt,
  }
}

async function authenticateApiKey(
  apiKeyHeader: string,
  organizationId: string | undefined,
  admitOrganizationApiKeys: boolean
): Promise<V2ApiKeyAuthContext> {
  /**
   * Routed by prefix, and only where organization keys are admitted; anywhere
   * else one reads as invalid. A miss falls through to `api_key`: no personal or
   * workspace key is issued with the organization prefix, but one minted before
   * that rule existed still authenticates.
   */
  if (admitOrganizationApiKeys && isOrganizationApiKeyFormat(apiKeyHeader)) {
    const organizationKey = await authenticateOrganizationApiKey(apiKeyHeader)
    if (organizationKey) return organizationKey
  }
  const [candidate] = await db
    .select({
      id: apiKey.id,
      userId: apiKey.userId,
      workspaceId: apiKey.workspaceId,
      type: apiKey.type,
      name: apiKey.name,
      access: apiKey.access,
      scopes: apiKey.scopes,
      expiresAt: apiKey.expiresAt,
      ownerUserId: user.id,
      userBanned: user.banned,
      userSuspendedAt: user.suspendedAt,
    })
    .from(apiKey)
    .leftJoin(user, eq(apiKey.userId, user.id))
    .where(eq(apiKey.keyHash, hashApiKey(apiKeyHeader)))
    .limit(1)
  const row = requireValidRow(candidate)

  updateApiKeyLastUsed(row.id)
  logger.debug('Authenticated v2 API key', { keyId: row.id, keyType: row.type })

  if (row.type === 'personal') {
    return {
      principal: personalApiKeyPrincipal(row),
      rateLimitSubjectIds: [`api-key:${row.id}`, `user:${row.userId}`],
      rateLimitSubscription: await personalSubscription(row.userId, organizationId),
      keyType: 'personal',
      keyExpiresAt: row.expiresAt,
    }
  }

  const workspaceId = row.workspaceId
  if (!workspaceId) {
    throw new Error(`Workspace API key ${row.id} is missing its workspace scope`)
  }
  const payer = await resolveWorkspaceBillingPayer(workspaceId)
  if (!payer) {
    throw new Error(`Workspace ${workspaceId} is missing its billing owner`)
  }
  return {
    principal: { kind: 'workspace_api_key', workspaceId, keyId: row.id, access: row.access },
    rateLimitSubjectIds: [`api-key:${row.id}`, `workspace:${workspaceId}`],
    rateLimitSubscription: payer.payerSubscription
      ? {
          plan: payer.payerSubscription.plan,
          referenceId: payer.payerSubscription.referenceId,
        }
      : null,
    keyType: 'workspace',
    keyExpiresAt: row.expiresAt,
  }
}

/**
 * An OAuth token is rate-limited like the personal key it stands in for: per
 * token and per user, on the user's own plan. A client that holds many tokens
 * for one user still shares that user's bucket.
 */
async function authenticateBearer(
  token: string,
  options: OAuthAccessTokenOptions,
  organizationId: string | undefined
): Promise<V2ApiKeyAuthContext> {
  let principal: OAuthAccessTokenPrincipal
  try {
    principal = options.resource
      ? await verifyOAuthAccessToken(token, options)
      : await verifyOAuthAccessToken(token)
  } catch (error) {
    if (error instanceof InvalidOAuthAccessTokenError) {
      logger.warn('Invalid OAuth access token attempted', { reason: error.reason })
      throw new V2ApiKeyUnauthenticatedError('Invalid access token', 'bearer')
    }
    throw error
  }
  return {
    principal,
    rateLimitSubjectIds: [`oauth-token:${principal.tokenId}`, `user:${principal.userId}`],
    rateLimitSubscription: await personalSubscription(principal.userId, organizationId),
    keyType: 'oauth_access_token',
    keyExpiresAt: principal.expiresAt,
  }
}

/**
 * Authenticates a v2 request from its credential headers. An organization API
 * key reads as invalid here; only {@link authenticateV2Credential} admits one.
 *
 * `x-api-key` wins when both are present, so a client that always sends a key
 * and happens to also carry an `Authorization` header keeps the behavior it
 * had before bearer tokens existed. A bearer token is only consulted when no
 * key is offered.
 *
 * `organizationId` is the organization the request names, if any: its plan limits
 * a Search-only member there, who is on their own plan everywhere else.
 */
export function authenticateV2ApiKey(
  credential: V2CredentialHeaders,
  options: OAuthAccessTokenOptions = {},
  organizationId?: string
): Promise<V2ApiKeyAuthContext> {
  return authenticate(credential, options, organizationId, false)
}

/**
 * {@link authenticateV2ApiKey} that also admits an organization API key. Only
 * the v2 route builders call it, because their admission refuses the key for
 * every operation that has not opted in.
 */
export function authenticateV2Credential(
  credential: V2CredentialHeaders,
  options: OAuthAccessTokenOptions = {},
  organizationId?: string
): Promise<V2ApiKeyAuthContext> {
  return authenticate(credential, options, organizationId, true)
}

async function authenticate(
  credential: V2CredentialHeaders,
  options: OAuthAccessTokenOptions,
  organizationId: string | undefined,
  admitOrganizationApiKeys: boolean
): Promise<V2ApiKeyAuthContext> {
  if (isAuthDisabled) {
    return {
      principal: AUTH_DISABLED_PRINCIPAL,
      rateLimitSubjectIds: [`user:${ANONYMOUS_USER_ID}`],
      rateLimitSubscription: null,
      keyType: 'personal',
      keyExpiresAt: null,
    }
  }
  if (credential.apiKey) {
    return authenticateApiKey(credential.apiKey, organizationId, admitOrganizationApiKeys)
  }
  if (credential.bearer) return authenticateBearer(credential.bearer, options, organizationId)
  if (credential.malformedOAuthBearer) {
    throw new V2ApiKeyUnauthenticatedError('Invalid access token', 'bearer')
  }
  throw new V2ApiKeyUnauthenticatedError('API key or OAuth access token required')
}
