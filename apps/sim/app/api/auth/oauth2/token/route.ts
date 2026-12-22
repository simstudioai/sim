import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { toNextJsHandler } from 'better-auth/next-js'
import { type NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import {
  buildDelegatedOAuthRequest,
  isValidOAuthCodeVerifier,
  missingOAuthParameterResponse,
  normalizeDelegatedOAuthTokenResponse,
  oauthErrorResponse,
  type OAuthFormRefusalReason,
  oauthProtocolErrorResponse,
  parseOAuthFormRequest,
  parseRequestedScopes,
  unsupportedGrantResponse,
} from '@/lib/auth/oauth-protocol-request'
import { withOAuthProviderIssuanceCompensation } from '@/lib/auth/oauth-provider-adapter-guard'
import {
  InvalidOAuthResourceError,
  parseOAuthResource,
  withOAuthResourceIssuance,
} from '@/lib/auth/oauth-resource'
import {
  type OAuthProtocolErrorCode,
  type OAuthRefusalReason,
  rotateOAuthRefreshToken,
  validateOAuthClientCredentials,
} from '@/lib/auth/oauth-token-family'
import { isAuthDisabled } from '@/lib/core/config/env-flags'
import { enforceIpRateLimit, type TokenBucketConfig } from '@/lib/core/rate-limiter'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

export const dynamic = 'force-dynamic'

const logger = createLogger('OAuthTokenEndpoint')
const { POST: betterAuthPOST } = toNextJsHandler(auth.handler)

const TOKEN_RATE_LIMIT: TokenBucketConfig = {
  maxTokens: 20,
  refillRate: 20,
  refillIntervalMs: 60_000,
}

/** The OAuth error codes a delegated code exchange can answer with, as the normalizer maps them. */
const DELEGATED_ERRORS = [
  'invalid_client',
  'invalid_grant',
  'invalid_request',
  'invalid_scope',
  'invalid_target',
  'unauthorized_client',
  'unsupported_grant_type',
] as const

type LoggedOAuthError =
  OAuthProtocolErrorCode | 'invalid_request' | 'unsupported_grant_type' | 'server_error' | 'unknown'

type OAuthTokenRefusalReason =
  | OAuthRefusalReason
  | OAuthFormRefusalReason
  | 'missing_grant_type'
  | 'unsupported_grant'
  | 'invalid_code_verifier'
  | 'missing_client_auth'
  | 'missing_refresh_token'
  | 'invalid_resource'
  | 'code_exchange_refused'
  | 'code_exchange_failed'

/**
 * Records why a token request was refused. Only static codes are logged: never the
 * request body, a token, a secret, or a description that may echo client input.
 */
function logRefusal(
  grantType: string | null,
  error: LoggedOAuthError,
  reason: OAuthTokenRefusalReason
) {
  logger.warn('OAuth token request refused', {
    grantType:
      grantType === null || grantType === 'authorization_code' || grantType === 'refresh_token'
        ? grantType
        : 'unsupported',
    error,
    reason,
  })
}

/** Reads the OAuth error code of a refused delegated exchange without consuming its body. */
async function delegatedErrorCode(response: Response): Promise<LoggedOAuthError> {
  try {
    const payload = (await response.clone().json()) as { error?: unknown } | null
    return DELEGATED_ERRORS.find((code) => code === payload?.error) ?? 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * Delegates authorization-code exchange to Better Auth and owns refresh
 * rotation, whose per-login replay containment requires one PostgreSQL
 * transaction that the provider does not expose as a configuration hook.
 */
export const POST = withRouteHandler(async (request: NextRequest) => {
  if (isAuthDisabled) {
    return NextResponse.json(
      { error: 'OAuth provider is not enabled' },
      { status: 404, headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } }
    )
  }

  let grantType: string | null = null
  try {
    const rateLimited = await enforceIpRateLimit('oauth-provider-token', request, TOKEN_RATE_LIMIT)
    if (rateLimited) {
      rateLimited.headers.set('Cache-Control', 'no-store')
      rateLimited.headers.set('Pragma', 'no-cache')
      return rateLimited
    }
    const parsed = await parseOAuthFormRequest(request)
    if (!parsed.success) {
      logRefusal(null, parsed.error, parsed.reason)
      return parsed.response
    }
    grantType = parsed.value.form.get('grant_type')
    if (!grantType) {
      logRefusal(null, 'invalid_request', 'missing_grant_type')
      return missingOAuthParameterResponse('grant_type')
    }
    if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
      logRefusal(grantType, 'unsupported_grant_type', 'unsupported_grant')
      return unsupportedGrantResponse(grantType)
    }
    const resource = parseOAuthResource(parsed.value.form.get('resource'))?.url ?? null
    if (grantType === 'authorization_code') {
      const codeVerifier = parsed.value.form.get('code_verifier')
      if (codeVerifier !== null && !isValidOAuthCodeVerifier(codeVerifier)) {
        logRefusal(grantType, 'invalid_grant', 'invalid_code_verifier')
        return oauthErrorResponse('invalid_grant', 'Code verifier is invalid.')
      }
      if (!parsed.value.credentials) {
        logRefusal(grantType, 'invalid_client', 'missing_client_auth')
        return oauthErrorResponse('invalid_client', 'Client authentication is required.')
      }
      const authenticated = await validateOAuthClientCredentials(parsed.value.credentials)
      if (!authenticated.success) {
        logRefusal(grantType, authenticated.error, authenticated.reason)
        return oauthProtocolErrorResponse(
          authenticated.error,
          authenticated.description,
          parsed.value.credentials.method
        )
      }
      /** The verified issuance hook owns audience binding for the provider's opaque-token path. */
      const delegatedForm = new URLSearchParams(parsed.value.form)
      delegatedForm.delete('resource')
      const response = await withOAuthResourceIssuance(resource, () =>
        withOAuthProviderIssuanceCompensation(() =>
          betterAuthPOST(
            buildDelegatedOAuthRequest(request, {
              ...parsed.value,
              rawBody: delegatedForm.toString(),
            })
          )
        )
      )
      const normalized = await normalizeDelegatedOAuthTokenResponse(
        response,
        parsed.value.credentials.method
      )
      if (normalized.status >= 500) logRefusal(grantType, 'server_error', 'code_exchange_failed')
      else if (normalized.status >= 400) {
        logRefusal(grantType, await delegatedErrorCode(normalized), 'code_exchange_refused')
      }
      return normalized
    }

    if (!parsed.value.credentials) {
      logRefusal(grantType, 'invalid_client', 'missing_client_auth')
      return oauthErrorResponse('invalid_client', 'Client authentication is required.')
    }
    const refreshToken = parsed.value.form.get('refresh_token')
    if (!refreshToken) {
      logRefusal(grantType, 'invalid_request', 'missing_refresh_token')
      return missingOAuthParameterResponse('refresh_token')
    }

    const result = await rotateOAuthRefreshToken({
      credentials: parsed.value.credentials,
      refreshToken,
      requestedScopes: parseRequestedScopes(parsed.value.form),
      ...(resource !== null && { resource }),
      request,
    })
    if (!result.success) {
      logRefusal(grantType, result.error, result.reason)
      return oauthProtocolErrorResponse(
        result.error,
        result.description,
        parsed.value.credentials.method
      )
    }

    return NextResponse.json(
      {
        access_token: result.value.accessToken,
        expires_in: result.value.expiresIn,
        expires_at: result.value.expiresAt,
        token_type: 'Bearer',
        refresh_token: result.value.refreshToken,
        scope: result.value.scope,
      },
      { headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } }
    )
  } catch (error) {
    if (error instanceof InvalidOAuthResourceError) {
      logRefusal(grantType, 'invalid_target', 'invalid_resource')
      return oauthErrorResponse('invalid_target', error.message)
    }
    logger.error('OAuth token endpoint failed', { error: toError(error) })
    return oauthErrorResponse('server_error', 'Token endpoint failed.', 500)
  }
})
