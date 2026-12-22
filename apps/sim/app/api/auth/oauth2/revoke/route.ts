import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import {
  describeOAuthRefusal,
  oauthErrorResponse,
  oauthProtocolErrorResponse,
  oauthRevocationSuccessResponse,
  parseOAuthFormRequest,
} from '@/lib/auth/oauth-protocol-request'
import { revokeOAuthToken } from '@/lib/auth/oauth-token-family'
import { isAuthDisabled } from '@/lib/core/config/env-flags'
import { enforceIpRateLimit, type TokenBucketConfig } from '@/lib/core/rate-limiter'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

export const dynamic = 'force-dynamic'

const logger = createLogger('OAuthRevocationEndpoint')

const REVOKE_RATE_LIMIT: TokenBucketConfig = {
  maxTokens: 30,
  refillRate: 30,
  refillIntervalMs: 60_000,
}

/** Revokes one opaque access token or the complete family named by a refresh token. */
export const POST = withRouteHandler(async (request: NextRequest) => {
  if (isAuthDisabled) {
    return NextResponse.json(
      { error: 'OAuth provider is not enabled' },
      { status: 404, headers: { 'Cache-Control': 'no-store', Pragma: 'no-cache' } }
    )
  }

  try {
    const rateLimited = await enforceIpRateLimit(
      'oauth-provider-revoke',
      request,
      REVOKE_RATE_LIMIT
    )
    if (rateLimited) {
      rateLimited.headers.set('Cache-Control', 'no-store')
      rateLimited.headers.set('Pragma', 'no-cache')
      return rateLimited
    }
    const parsed = await parseOAuthFormRequest(request)
    if (!parsed.success) {
      return describeOAuthRefusal(parsed.response, { error: parsed.error, reason: parsed.reason })
    }

    if (!parsed.value.credentials) {
      return describeOAuthRefusal(
        oauthErrorResponse('invalid_client', 'Client authentication is required.'),
        { error: 'invalid_client', reason: 'missing_client_auth' }
      )
    }
    const token = parsed.value.form.get('token')
    if (!token) {
      return describeOAuthRefusal(oauthErrorResponse('invalid_request', 'Token is required.'), {
        error: 'invalid_request',
        reason: 'missing_token',
      })
    }

    const result = await revokeOAuthToken({
      credentials: parsed.value.credentials,
      token,
      request,
    })
    if (!result.success) {
      return describeOAuthRefusal(
        oauthProtocolErrorResponse(
          result.error,
          result.description,
          parsed.value.credentials.method
        ),
        { error: result.error, reason: result.reason }
      )
    }
    return oauthRevocationSuccessResponse()
  } catch (error) {
    logger.error('OAuth revocation endpoint failed', { error: toError(error) })
    return oauthErrorResponse('server_error', 'Revocation endpoint failed.', 500)
  }
})
