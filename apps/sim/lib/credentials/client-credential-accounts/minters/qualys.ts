import { isRecordLike } from '@sim/utils/object'
import { readResponseTextWithLimit } from '@/lib/core/utils/stream-limits'
import {
  QUALYS_AUTH_METHODS,
  resolveQualysAuthMethod,
} from '@/lib/credentials/client-credential-accounts/descriptors'
import type {
  ClientCredentialAccountFields,
  ClientCredentialAccountMintOptions,
  ClientCredentialAccountMintResult,
} from '@/lib/credentials/client-credential-accounts/server'
import { resolveCoordinatedClientToken } from '@/lib/credentials/coordinated-client-token'
import { userPrincipal } from '@/lib/credentials/principal'
import {
  assertCredentialText,
  fetchProvider,
  providerFailureCode,
  requireClientSecret,
  TokenServiceAccountValidationError,
  throttledRetryAfterMs,
} from '@/lib/credentials/token-service-accounts/errors'
import { findQualysPlatform, type QualysPlatform } from '@/tools/qualys/platforms'

const STEP = 'qualys_token_mint'
/** Qualys documents a four-hour lifetime for every gateway token. */
const TOKEN_LIFETIME_MS = 4 * 60 * 60 * 1000
/** The documented sample token is about 2.5 KB; anything near this cap is not a token. */
const MAX_TOKEN_RESPONSE_BYTES = 32 * 1024
const JWT_PATTERN = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/

function invalidCredentials(reason: string): TokenServiceAccountValidationError {
  return new TokenServiceAccountValidationError('invalid_credentials', 400, { step: STEP, reason })
}

function unavailable(reason: string): TokenServiceAccountValidationError {
  return new TokenServiceAccountValidationError('provider_unavailable', 502, { step: STEP, reason })
}

/** The token's `exp` claim in seconds, or `undefined` when the payload cannot be read. */
function readExpiryClaim(token: string): number | undefined {
  try {
    const payload: unknown = JSON.parse(
      Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')
    )
    const exp = isRecordLike(payload) ? payload.exp : undefined
    return typeof exp === 'number' && Number.isFinite(exp) ? exp : undefined
  } catch {
    return undefined
  }
}

/**
 * The documented four hours, or sooner when the token's `exp` claim says so. A claim at or before
 * the request (clock skew) leaves the documented lifetime.
 */
function tokenExpiresAt(token: string, startedAt: number): Date {
  const latest = startedAt + TOKEN_LIFETIME_MS
  const exp = readExpiryClaim(token)
  return new Date(
    exp !== undefined && exp * 1000 > startedAt ? Math.min(exp * 1000, latest) : latest
  )
}

interface QualysTokenRequest {
  url: string
  init: RequestInit
}

/**
 * The gateway's two documented token requests. An API client posts its id and secret as headers
 * with an empty body; a username sign-in posts a form with `token=true`, and the Patch Management
 * guide also requires `permissions=true`. Both answer with the bare JWT as text, not JSON.
 *
 * @see https://docs.qualys.com/en/pm/api/mergedProjects/oauth_idp/oauth_ui/generate_authentication_token.htm
 * @see https://docs.qualys.com/en/pm/api/get_started/generating_jwt_token.htm
 */
function tokenRequest(
  platform: QualysPlatform,
  authMethod: string,
  principal: string,
  secret: string
): QualysTokenRequest {
  if (authMethod === QUALYS_AUTH_METHODS.password) {
    return {
      url: `https://${platform.gateway}/auth`,
      init: {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          username: principal,
          password: secret,
          token: 'true',
          permissions: 'true',
        }).toString(),
      },
    }
  }
  return {
    url: `https://${platform.gateway}/auth/oidc`,
    init: { method: 'POST', headers: { clientId: principal, clientSecret: secret }, body: '' },
  }
}

async function exchangeToken(
  request: QualysTokenRequest,
  signal?: AbortSignal
): Promise<{ accessToken: string; expiresAt: Date }> {
  const startedAt = Date.now()
  const response = await fetchProvider(
    request.url,
    { ...request.init, redirect: 'error', cache: 'no-store', signal },
    STEP
  )
  if (!response.ok) {
    await response.body?.cancel()
    throw new TokenServiceAccountValidationError(
      providerFailureCode(response.status),
      response.status,
      { step: STEP, reason: 'provider rejected token request' },
      { retryAfterMs: throttledRetryAfterMs(response) }
    )
  }
  let body: string
  try {
    body = await readResponseTextWithLimit(response, {
      maxBytes: MAX_TOKEN_RESPONSE_BYTES,
      label: 'Qualys token response',
      signal,
    })
  } catch {
    signal?.throwIfAborted()
    throw unavailable('provider token response could not be read')
  }
  const accessToken = body.trim()
  if (!JWT_PATTERN.test(accessToken))
    throw unavailable('provider returned an invalid token response')
  return { accessToken, expiresAt: tokenExpiresAt(accessToken, startedAt) }
}

/**
 * Mints a Qualys gateway token (JWT) for one Qualys user, either through a user-level API client
 * (`/auth/oidc`) or with the user's username and password (`/auth`). The platform comes only from
 * the fixed list of public platforms, and the request never follows a redirect, so the secret
 * reaches no other host. Qualys does not say whether a new token revokes the last one, so every
 * saved credential for one user on one platform shares one coordinated token, refreshed shortly
 * before its four hours run out. The gateway, VMDR and CSAM all accept the same token.
 */
export async function mintQualysServiceAccountToken(
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
): Promise<ClientCredentialAccountMintResult> {
  options?.signal?.throwIfAborted()
  const platform = findQualysPlatform(fields.dataCenter)
  if (!platform) throw invalidCredentials('unknown Qualys platform')
  const authMethod = resolveQualysAuthMethod(fields.authMethod)
  const secret = requireClientSecret(fields.clientSecret, STEP, 'Qualys')
  const usesPassword = authMethod === QUALYS_AUTH_METHODS.password
  const principal = (usesPassword ? fields.username : fields.clientId)?.trim() ?? ''
  assertCredentialText(principal, usesPassword ? 'username' : 'client ID', STEP, {
    maxBytes: 256,
    forbidSpaces: !usesPassword,
  })
  assertCredentialText(secret, usesPassword ? 'password' : 'client secret', STEP, {
    maxBytes: 1024,
  })

  const request = tokenRequest(platform, authMethod, principal, secret)
  const token = await resolveCoordinatedClientToken({
    namespace: 'qualys',
    application: [platform.gateway, authMethod, principal],
    clientSecret: secret,
    step: STEP,
    signal: options?.signal,
    exchange: (signal) => exchangeToken(request, signal),
  })

  return {
    ...token,
    domain: platform.id,
    ...(options?.skipIdentity
      ? {}
      : {
          identity: {
            displayName: usesPassword
              ? `Qualys ${platform.label} (${principal})`
              : `Qualys ${platform.label} API client`,
            principal: usesPassword ? userPrincipal(principal, principal) : null,
            auditMetadata: {
              qualysPlatform: platform.id,
              qualysAuthMethod: authMethod,
              ...(usesPassword ? {} : { qualysClientId: principal }),
            },
            storedMetadata: { platform: platform.id },
          },
        }),
  }
}
