import {
  discoverOAuthServerInfo,
  refreshAuthorization,
  selectResourceURL,
} from '@modelcontextprotocol/sdk/client/auth.js'
import {
  InvalidClientError,
  InvalidGrantError,
  UnauthorizedClientError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { db } from '@sim/db'
import { credential, credentialGroup, credentialGroupEnrollment, mcpServers } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, desc, eq, inArray, isNull } from 'drizzle-orm'
import type { ResourceScope } from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import type { ManagedMcpConnectorId } from '@/lib/credential-groups/managed-mcp-connectors'
import {
  loadScopedManagedMcpRuntimeCredential,
  ManagedMcpCredentialError,
  type ManagedMcpRuntimeCredential,
} from '@/lib/credentials/managed-mcp'
import { createManagedMcpAuthProvider } from '@/lib/mcp/application/managed-auth-provider'
import { withMcpOauthRefreshLock } from '@/lib/mcp/oauth'
import { McpOauthOriginPinError } from '@/lib/mcp/oauth/origin-pin'
import { createSsrfGuardedMcpFetch } from '@/lib/mcp/pinned-fetch'

const logger = createLogger('GleanTokenSource')

/** What the token will be presented to. Callers always name it, so a second grant can serve one. */
export type GleanTokenAudience = 'mcp' | 'rest'

/**
 * The managed connector whose personal grant serves each audience. Glean documents one token for
 * its MCP server and its REST APIs; if a tenant proves otherwise, `rest` points at a second
 * connector and no caller changes.
 */
const GLEAN_GRANT_CONNECTORS = {
  mcp: 'glean',
  rest: 'glean',
} as const satisfies Record<GleanTokenAudience, ManagedMcpConnectorId>

/** Refresh this long before the deadline, so a call started now does not outlive its token. */
const REFRESH_AHEAD_MS = 5 * 60 * 1000

export interface GleanTokenOwner {
  organizationId: string
  /** The person the import runs as. Only this person's own sign-in is ever read. */
  userId: string
}

export interface GleanToken {
  accessToken: string
  /** Scopes Glean reported at the last grant or refresh; null when it reported none. */
  grantedScopes: string[] | null
  /** The tenant's backend origin, which serves the REST and Platform APIs. */
  backendOrigin: string
  mcpServerUrl: string
}

export interface GleanTokenSource {
  getToken(audience: GleanTokenAudience, signal?: AbortSignal): Promise<GleanToken>
  /** After Glean refused `rejectedAccessToken` with a 401: refresh once and return the new token. */
  refreshToken(
    audience: GleanTokenAudience,
    rejectedAccessToken: string,
    signal?: AbortSignal
  ): Promise<GleanToken>
}

type GleanSignInRequiredReason = 'not_registered' | 'not_signed_in' | 'needs_reauth'

/** A lasting answer: nothing works until the admin registers Glean or the person signs in. */
export class GleanSignInRequiredError extends Error {
  constructor(readonly reason: GleanSignInRequiredReason) {
    super(
      reason === 'not_registered'
        ? 'Glean is not registered for this organization'
        : reason === 'not_signed_in'
          ? 'This person has not signed in to Glean'
          : 'This person needs to sign in to Glean again'
    )
    this.name = 'GleanSignInRequiredError'
  }
}

type GleanRegistrationProblem =
  | 'invalid_client'
  | 'unauthorized_client'
  | 'token_endpoint_off_tenant'
  | 'authorization_server_changed'

/**
 * The organization's registration no longer works with its tenant, so an admin has to fix it.
 * Signing in again would not help, and the person's grant is left as it is: it works again once
 * the registration does.
 */
export class GleanRegistrationRejectedError extends Error {
  constructor(readonly problem: GleanRegistrationProblem) {
    super(`The organization's Glean registration needs attention (${problem})`)
    this.name = 'GleanRegistrationRejectedError'
  }
}

/** Glean's token endpoint answered with a server error. Retry later; the grant is unchanged. */
export class GleanTokenEndpointUnavailableError extends Error {
  constructor(readonly status: number) {
    super(`Glean token endpoint answered ${status}`)
    this.name = 'GleanTokenEndpointUnavailableError'
  }
}

/** The grant changed while it was being refreshed and the new one is not usable yet. Retry. */
export class GleanTokenRefreshConflictError extends Error {
  constructor() {
    super('The Glean sign-in changed during a refresh')
    this.name = 'GleanTokenRefreshConflictError'
  }
}

type OwnGleanGrant = Omit<ManagedMcpRuntimeCredential, 'workspaceId'>

function organizationScope(owner: GleanTokenOwner): ResourceScope {
  return { kind: 'organization', organizationId: owner.organizationId }
}

/**
 * Loads the caller's own Glean sign-in for an audience and nobody else's: the grant must hang off
 * an enrollment whose user is the caller, on the organization's live Glean registration. There is
 * no fallback to another member, a workspace grant or a shared token. The Glean connector opens
 * its MCP session on the grant this returns.
 */
export async function loadOwnGleanGrant(
  owner: GleanTokenOwner,
  audience: GleanTokenAudience
): Promise<OwnGleanGrant> {
  const scope = organizationScope(owner)
  const [server] = await db
    .select({ id: mcpServers.id })
    .from(mcpServers)
    .innerJoin(credentialGroup, eq(credentialGroup.id, mcpServers.credentialGroupId))
    .where(
      and(
        resourceScopeCondition(mcpServers, scope),
        resourceScopeCondition(credentialGroup, scope),
        eq(credentialGroup.status, 'active'),
        eq(mcpServers.managedConnectorId, GLEAN_GRANT_CONNECTORS[audience]),
        eq(mcpServers.authType, 'oauth'),
        eq(mcpServers.enabled, true),
        isNull(mcpServers.deletedAt)
      )
    )
    .limit(1)
  if (!server) throw new GleanSignInRequiredError('not_registered')

  const [grant] = await db
    .select({ id: credential.id, status: credential.managedOauthStatus })
    .from(credential)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credential.credentialGroupEnrollmentId)
    )
    .where(
      and(
        resourceScopeCondition(credential, scope),
        eq(credential.type, 'managed_mcp'),
        eq(credential.mcpServerId, server.id),
        eq(credentialGroupEnrollment.userId, owner.userId),
        inArray(credential.managedOauthStatus, ['active', 'needs_reauth']),
        isNull(credential.revokedAt)
      )
    )
    .orderBy(desc(credential.grantedAt))
    .limit(1)
  if (!grant) throw new GleanSignInRequiredError('not_signed_in')
  if (grant.status !== 'active') throw new GleanSignInRequiredError('needs_reauth')

  try {
    return await loadScopedManagedMcpRuntimeCredential(grant.id, scope, owner.userId)
  } catch (error) {
    if (error instanceof ManagedMcpCredentialError) {
      if (error.statusCode === 401) throw new GleanSignInRequiredError('needs_reauth')
      if (error.statusCode === 404) throw new GleanSignInRequiredError('not_signed_in')
    }
    throw error
  }
}

function toToken(grant: OwnGleanGrant): GleanToken {
  const scope = grant.tokens.scope?.trim()
  return {
    accessToken: grant.tokens.access_token,
    grantedScopes: scope ? scope.split(/\s+/) : null,
    backendOrigin: new URL(grant.mcpServerUrl).origin,
    mcpServerUrl: grant.mcpServerUrl,
  }
}

/** A token with no recorded deadline is used until Glean refuses it. */
function isUsable(grant: OwnGleanGrant, now: number): boolean {
  return !grant.accessTokenExpiresAt || grant.accessTokenExpiresAt.getTime() > now
}

function isFresh(grant: OwnGleanGrant, now: number): boolean {
  return (
    !grant.accessTokenExpiresAt || grant.accessTokenExpiresAt.getTime() - now > REFRESH_AHEAD_MS
  )
}

function sameAuthorizationServer(stamped: string, discovered: string): boolean {
  const normalize = (value: string) => new URL(value).href.replace(/\/$/, '')
  return normalize(stamped) === normalize(discovered)
}

function isGrantChanged(error: unknown): boolean {
  return error instanceof ManagedMcpCredentialError && error.statusCode === 401
}

/**
 * A 5xx is an outage whatever its body says, so it is decided here: the SDK picks its error
 * class from the body alone and would read a 503 carrying `invalid_grant` as a lost sign-in.
 */
function tokenEndpointFetch(fetchFn: FetchLike, signal?: AbortSignal): FetchLike {
  return async (url, init) => {
    const response = await fetchFn(url, { ...init, ...(signal ? { signal } : {}) })
    if (response.status >= 500) {
      await response.body?.cancel()
      throw new GleanTokenEndpointUnavailableError(response.status)
    }
    return response
  }
}

/** The token a caller is acting on, so a refresh can tell whether someone else already replaced it. */
interface HeldToken {
  accessToken: string
  /** Absent when Glean refused the token itself, which makes its recorded deadline meaningless. */
  expiresAt?: number | null
}

function heldToken(grant: OwnGleanGrant): HeldToken {
  return {
    accessToken: grant.tokens.access_token,
    expiresAt: grant.accessTokenExpiresAt?.getTime() ?? null,
  }
}

export function createGleanTokenSource(owner: GleanTokenOwner): GleanTokenSource {
  /** The grant another writer left behind, if it can be used; otherwise the caller retries. */
  const recoverFromChangedGrant = async (audience: GleanTokenAudience): Promise<OwnGleanGrant> => {
    const replaced = await loadOwnGleanGrant(owner, audience)
    if (!isUsable(replaced, Date.now())) throw new GleanTokenRefreshConflictError()
    return replaced
  }

  /**
   * Refreshes without the SDK's `auth()`, which answers a network or server failure during a
   * refresh with "authorization required" and so would report an outage as a lost sign-in.
   */
  const refresh = (
    audience: GleanTokenAudience,
    credentialId: string,
    held: HeldToken,
    signal?: AbortSignal
  ): Promise<OwnGleanGrant> =>
    withMcpOauthRefreshLock(
      credentialId,
      async () => {
        signal?.throwIfAborted()
        const current = await loadOwnGleanGrant(owner, audience)
        const changed =
          current.tokens.access_token !== held.accessToken ||
          (held.expiresAt !== undefined &&
            (current.accessTokenExpiresAt?.getTime() ?? null) !== held.expiresAt)
        if (changed && isUsable(current, Date.now())) return current

        const provider = await createManagedMcpAuthProvider(current)
        // Without the hook nothing holds the token request to the tenant, so nothing is sent.
        const addClientAuthentication = provider.addClientAuthentication
        if (!addClientAuthentication) throw new GleanSignInRequiredError('not_registered')
        const markNeedsReauth = async (): Promise<OwnGleanGrant> => {
          // An uncoordinated refresh elsewhere may have just rotated this token and saved it.
          const latest = await loadOwnGleanGrant(owner, audience)
          if (
            latest.tokens.access_token !== current.tokens.access_token &&
            isUsable(latest, Date.now())
          )
            return latest
          try {
            await provider.invalidateCredentials?.('tokens')
          } catch (error) {
            if (isGrantChanged(error)) return recoverFromChangedGrant(audience)
            throw error
          }
          logger.warn('Glean sign-in needs reauthorization', {
            credentialId: current.credentialId,
            audience,
          })
          throw new GleanSignInRequiredError('needs_reauth')
        }

        const tokens = await provider.tokens()
        if (!tokens?.refresh_token) return markNeedsReauth()

        const guardedFetch = createSsrfGuardedMcpFetch({ serverUrl: current.mcpServerUrl })
        const discovered = await discoverOAuthServerInfo(current.mcpServerUrl, {
          fetchFn: guardedFetch,
        })
        const issuer = String(discovered.authorizationServerUrl)
        if (tokens.issuer && !sameAuthorizationServer(tokens.issuer, issuer)) {
          throw new GleanRegistrationRejectedError('authorization_server_changed')
        }
        const clientInformation = await provider.clientInformation()
        if (!clientInformation) throw new GleanSignInRequiredError('not_registered')
        const selectedResource = await selectResourceURL(
          current.mcpServerUrl,
          provider,
          discovered.resourceMetadata
        )
        const resource =
          selectedResource && discovered.resourceMetadata && !provider.validateResourceURL
            ? discovered.resourceMetadata.resource
            : selectedResource

        signal?.throwIfAborted()
        let refreshed: Awaited<ReturnType<typeof refreshAuthorization>>
        try {
          refreshed = await refreshAuthorization(discovered.authorizationServerUrl, {
            metadata: discovered.authorizationServerMetadata,
            clientInformation,
            refreshToken: tokens.refresh_token,
            resource,
            addClientAuthentication,
            fetchFn: tokenEndpointFetch(guardedFetch, signal),
          })
        } catch (error) {
          if (error instanceof InvalidGrantError) return markNeedsReauth()
          if (error instanceof InvalidClientError)
            throw new GleanRegistrationRejectedError('invalid_client')
          if (error instanceof UnauthorizedClientError)
            throw new GleanRegistrationRejectedError('unauthorized_client')
          if (error instanceof McpOauthOriginPinError)
            throw new GleanRegistrationRejectedError('token_endpoint_off_tenant')
          throw error
        }

        try {
          // A refresh response may leave `scope` out to mean it is unchanged.
          await provider.saveTokens({
            ...refreshed,
            scope: refreshed.scope ?? tokens.scope,
            issuer,
          })
        } catch (error) {
          if (isGrantChanged(error)) return recoverFromChangedGrant(audience)
          throw error
        }
        logger.info('Refreshed Glean sign-in', { credentialId: current.credentialId, audience })
        return loadOwnGleanGrant(owner, audience)
      },
      signal
    )

  return {
    async getToken(audience, signal) {
      signal?.throwIfAborted()
      const grant = await loadOwnGleanGrant(owner, audience)
      const now = Date.now()
      if (isFresh(grant, now)) return toToken(grant)
      // Nothing can renew it, so it is used until its last moment and only then given up.
      if (!grant.tokens.refresh_token && isUsable(grant, now)) return toToken(grant)
      try {
        return toToken(await refresh(audience, grant.credentialId, heldToken(grant), signal))
      } catch (error) {
        if (
          error instanceof GleanSignInRequiredError ||
          error instanceof GleanTokenRefreshConflictError ||
          signal?.aborted
        )
          throw error
        // Read again: the sign-in may have been removed or replaced while the refresh failed.
        const current = await loadOwnGleanGrant(owner, audience)
        if (!isUsable(current, Date.now())) throw error
        // The error's own text can echo what was posted, so only its class is logged.
        logger.warn('Glean refresh failed; using the token until it expires', {
          credentialId: current.credentialId,
          audience,
          errorName: error instanceof Error ? error.name : 'unknown',
        })
        return toToken(current)
      }
    },

    async refreshToken(audience, rejectedAccessToken, signal) {
      signal?.throwIfAborted()
      const grant = await loadOwnGleanGrant(owner, audience)
      if (grant.tokens.access_token !== rejectedAccessToken && isUsable(grant, Date.now())) {
        return toToken(grant)
      }
      return toToken(
        await refresh(audience, grant.credentialId, { accessToken: rejectedAccessToken }, signal)
      )
    },
  }
}
