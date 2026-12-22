import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { toNextJsHandler } from 'better-auth/next-js'
import { type NextRequest, NextResponse } from 'next/server'
import { auth } from '@/lib/auth'
import {
  buildDelegatedOAuthRequest,
  DELEGATED_OAUTH_ERROR_CODES,
  describeOAuthRefusal,
  isValidOAuthCodeVerifier,
  missingOAuthParameterResponse,
  normalizeDelegatedOAuthTokenResponse,
  oauthErrorResponse,
  oauthProtocolErrorResponse,
  type OAuthRefusalError,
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

/** Reads the OAuth error code of a refused delegated exchange without consuming its body. */
async function delegatedErrorCode(response: Response): Promise<OAuthRefusalError> {
  try {
    const payload = (await response.clone().json()) as { error?: unknown } | null
    return DELEGATED_OAUTH_ERROR_CODES.find((code) => code === payload?.error) ?? 'unrecognized'
  } catch {
    return 'unrecognized'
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
      return describeOAuthRefusal(parsed.response, {
        grantType: null,
        error: parsed.error,
        reason: parsed.reason,
      })
    }
    grantType = parsed.value.form.get('grant_type')
    if (!grantType) {
      return describeOAuthRefusal(missingOAuthParameterResponse('grant_type'), {
        grantType: null,
        error: 'invalid_request',
        reason: 'missing_grant_type',
      })
    }
    if (grantType !== 'authorization_code' && grantType !== 'refresh_token') {
      return describeOAuthRefusal(unsupportedGrantResponse(grantType), {
        grantType,
        error: 'unsupported_grant_type',
        reason: 'unsupported_grant',
      })
    }
    const resource = parseOAuthResource(parsed.value.form.get('resource'))?.url ?? null
    if (grantType === 'authorization_code') {
      const codeVerifier = parsed.value.form.get('code_verifier')
      if (codeVerifier !== null && !isValidOAuthCodeVerifier(codeVerifier)) {
        return describeOAuthRefusal(
          oauthErrorResponse('invalid_grant', 'Code verifier is invalid.'),
          {
            grantType,
            error: 'invalid_grant',
            reason: 'invalid_code_verifier',
          }
        )
      }
      if (!parsed.value.credentials) {
        return describeOAuthRefusal(
          oauthErrorResponse('invalid_client', 'Client authentication is required.'),
          {
            grantType,
            error: 'invalid_client',
            reason: 'missing_client_auth',
          }
        )
      }
      const authenticated = await validateOAuthClientCredentials(parsed.value.credentials)
      if (!authenticated.success) {
        return describeOAuthRefusal(
          oauthProtocolErrorResponse(
            authenticated.error,
            authenticated.description,
            parsed.value.credentials.method
          ),
          {
            grantType,
            error: authenticated.error,
            reason: authenticated.reason,
          }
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
      if (normalized.status >= 500) {
        describeOAuthRefusal(normalized, {
          grantType,
          error: 'server_error',
          reason: 'code_exchange_failed',
        })
      } else if (normalized.status >= 400) {
        describeOAuthRefusal(normalized, {
          grantType,
          error: await delegatedErrorCode(normalized),
          reason: 'code_exchange_refused',
        })
      }
      return normalized
    }

    if (!parsed.value.credentials) {
      return describeOAuthRefusal(
        oauthErrorResponse('invalid_client', 'Client authentication is required.'),
        { grantType, error: 'invalid_client', reason: 'missing_client_auth' }
      )
    }
    const refreshToken = parsed.value.form.get('refresh_token')
    if (!refreshToken) {
      return describeOAuthRefusal(missingOAuthParameterResponse('refresh_token'), {
        grantType,
        error: 'invalid_request',
        reason: 'missing_refresh_token',
      })
    }

    const result = await rotateOAuthRefreshToken({
      credentials: parsed.value.credentials,
      refreshToken,
      requestedScopes: parseRequestedScopes(parsed.value.form),
      ...(resource !== null && { resource }),
      request,
    })
    if (!result.success) {
      return describeOAuthRefusal(
        oauthProtocolErrorResponse(
          result.error,
          result.description,
          parsed.value.credentials.method
        ),
        { grantType, error: result.error, reason: result.reason }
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
      return describeOAuthRefusal(oauthErrorResponse('invalid_target', error.message), {
        grantType,
        error: 'invalid_target',
        reason: 'invalid_resource',
      })
    }
    logger.error('OAuth token endpoint failed', { error: toError(error) })
    return oauthErrorResponse('server_error', 'Token endpoint failed.', 500)
  }
})
