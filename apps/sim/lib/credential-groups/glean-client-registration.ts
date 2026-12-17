import { discoverOAuthServerInfo, registerClient } from '@modelcontextprotocol/sdk/client/auth.js'
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js'
import { createLogger } from '@sim/logger'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { GLEAN_SIGN_IN_SCOPES } from '@/lib/credential-groups/managed-mcp-connectors'
import { getMcpOauthRedirectUrl } from '@/lib/mcp/oauth/client-metadata'
import { assertPinnedOauthOrigin } from '@/lib/mcp/oauth/origin-pin'
import { createSsrfGuardedMcpFetch } from '@/lib/mcp/pinned-fetch'

const logger = createLogger('GleanClientRegistration')

const TOKEN_AUTH_METHOD = 'client_secret_post'

/**
 * `not_found`: nothing at this address describes a Glean sign-in, so the address is likely wrong.
 * `refused`: this Glean does not register apps by itself, so its admin has to make the client.
 * `missing_scopes`: it did, with less access than a sign-in asks for, so every sign-in would fail.
 * `unavailable`: it did not answer properly. Worth another try.
 */
type GleanClientRegistrationProblem = 'not_found' | 'refused' | 'missing_scopes' | 'unavailable'

export class GleanClientRegistrationError extends Error {
  constructor(readonly problem: GleanClientRegistrationProblem) {
    super(`Glean client registration failed (${problem})`)
    this.name = 'GleanClientRegistrationError'
  }
}

export interface GleanOauthClient {
  clientId: string
  clientSecret: string
}

/**
 * Registers Sim with a company's Glean through its own registration endpoint (RFC 7591), for an
 * organization that did not bring a client. The result is kept and used like one an admin typed
 * in. `serverUrl` must already have passed the Glean URL and SSRF checks.
 */
export async function registerGleanOauthClient(serverUrl: string): Promise<GleanOauthClient> {
  const guardedFetch = createSsrfGuardedMcpFetch({ serverUrl })
  /** The SDK turns some failed requests into "not supported", so whether one failed is kept here. */
  let isAnswering = true
  const fetchFn: FetchLike = async (url, init) => {
    try {
      const response = await guardedFetch(url, init)
      if (response.status === 429 || response.status >= 500) isAnswering = false
      return response
    } catch (error) {
      isAnswering = false
      throw error
    }
  }

  const scope = GLEAN_SIGN_IN_SCOPES.join(' ')
  let client: Awaited<ReturnType<typeof registerClient>>
  try {
    const { authorizationServerUrl, authorizationServerMetadata: metadata } =
      await discoverOAuthServerInfo(serverUrl, { fetchFn })
    if (!metadata) throw new GleanClientRegistrationError(isAnswering ? 'not_found' : 'unavailable')
    if (!metadata.registration_endpoint) throw new Error('No registration endpoint')
    /** Sign-ins refuse to leave the tenant too, so a client for one that does is of no use. */
    const { origin } = new URL(serverUrl)
    assertPinnedOauthOrigin(metadata.registration_endpoint, origin, 'registration endpoint')
    assertPinnedOauthOrigin(metadata.authorization_endpoint, origin, 'authorization endpoint')
    assertPinnedOauthOrigin(metadata.token_endpoint, origin, 'token endpoint')
    isAnswering = true
    client = await registerClient(authorizationServerUrl, {
      metadata,
      clientMetadata: {
        client_name: 'Sim',
        redirect_uris: [getMcpOauthRedirectUrl()],
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        token_endpoint_auth_method: TOKEN_AUTH_METHOD,
      },
      scope,
      fetchFn,
    })
  } catch (error) {
    /** Sim's own network being down or busy says nothing about Glean, and has its own message. */
    if (asOrchestrationError(error)) throw error
    if (error instanceof GleanClientRegistrationError) throw error
    /** A `SyntaxError` is a page where JSON belongs, such as a proxy's or a maintenance one. */
    const problem = isAnswering && !(error instanceof SyntaxError) ? 'refused' : 'unavailable'
    /** The error's own text can quote the answer, so only its class is logged. */
    logger.warn('Could not register with Glean', {
      problem,
      errorName: error instanceof Error ? error.name : 'unknown',
    })
    throw new GleanClientRegistrationError(problem)
  }

  /** Sign-ins post a secret that does not run out. A client for anything else is no use to them. */
  const authMethod = client.token_endpoint_auth_method ?? TOKEN_AUTH_METHOD
  if (
    !client.client_secret ||
    client.client_secret_expires_at ||
    authMethod !== TOKEN_AUTH_METHOD
  ) {
    logger.warn('Glean registered a client that sign-ins cannot use')
    throw new GleanClientRegistrationError('refused')
  }
  /** An answer may leave `scope` out to mean what was asked for. */
  const granted = new Set((client.scope ?? scope).split(/\s+/))
  const missing = GLEAN_SIGN_IN_SCOPES.filter((name) => !granted.has(name))
  if (missing.length > 0) {
    logger.warn('Glean registered a client without every scope', { missing })
    throw new GleanClientRegistrationError('missing_scopes')
  }
  return { clientId: client.client_id, clientSecret: client.client_secret }
}
