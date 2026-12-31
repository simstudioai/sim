import { toRecord } from '@sim/utils/object'
import { requireConfiguredOAuthClient } from '@/lib/core/config/env-capabilities.server'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseJsonWithLimit,
} from '@/lib/core/utils/stream-limits'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { getBambooHRTokenUrl, normalizeBambooHRCompanyDomain } from '@/lib/oauth/bamboohr'
import { TOKEN_REFRESH_TIMEOUT_MS } from '@/lib/oauth/oauth'

export interface BambooHRTokens {
  accessToken: string
  refreshToken: string
  accessTokenExpiresAt: Date
  scope?: string
}

/** The redirect URI registered for Sim's BambooHR app, which every token request repeats. */
export function getBambooHRRedirectUri(): string {
  return `${getBaseUrl()}/api/auth/oauth2/callback/bamboohr`
}

/**
 * Exchanges an authorization code at the company's own token endpoint. Errors carry only the
 * status: BambooHR's response bodies can hold live tokens.
 *
 * @see https://documentation.bamboohr.com/docs/getting-started#oauth-flow
 */
export async function exchangeBambooHRAuthorizationCode(params: {
  code: string
  companyDomain: string
  signal?: AbortSignal
}): Promise<BambooHRTokens> {
  const { values } = requireConfiguredOAuthClient('bamboohr')
  const issuedAt = Date.now()
  const timeout = AbortSignal.timeout(TOKEN_REFRESH_TIMEOUT_MS)
  const signal = params.signal ? AbortSignal.any([params.signal, timeout]) : timeout
  const response = await outboundFetch(getBambooHRTokenUrl(params.companyDomain), {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_id: values.BAMBOOHR_CLIENT_ID,
      client_secret: values.BAMBOOHR_CLIENT_SECRET,
      code: params.code,
      grant_type: 'authorization_code',
      redirect_uri: getBambooHRRedirectUri(),
    }),
    redirect: 'error',
    signal,
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`BambooHR token exchange failed with HTTP ${response.status}`)
  }
  const data = toRecord(
    await readResponseJsonWithLimit(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: 'BambooHR OAuth token response',
      signal,
    })
  )

  const { access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn } = data
  if (
    typeof accessToken !== 'string' ||
    !accessToken ||
    typeof refreshToken !== 'string' ||
    !refreshToken ||
    typeof expiresIn !== 'number' ||
    !Number.isSafeInteger(expiresIn) ||
    expiresIn <= 0
  ) {
    throw new Error('BambooHR returned an invalid token response')
  }
  if (
    typeof data.companyDomain !== 'string' ||
    normalizeBambooHRCompanyDomain(data.companyDomain) !== params.companyDomain
  ) {
    throw new Error('BambooHR issued the token for a different company')
  }
  return {
    accessToken,
    refreshToken,
    accessTokenExpiresAt: new Date(issuedAt + expiresIn * 1000),
    ...(typeof data.scope === 'string' ? { scope: data.scope } : {}),
  }
}
