import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import type { OAuth2Tokens, OAuth2UserInfo } from 'better-auth/oauth2'
import { decodeJwt } from 'jose'
import { syntheticConnectorEmail } from '@/lib/auth/connector-email'
import { outboundFetch } from '@/lib/core/network/outbound-fetch.server'
import { isUnavailableFailure } from '@/lib/core/orchestration/types'
import {
  DEFAULT_MAX_ERROR_BODY_BYTES,
  readResponseJsonWithLimit,
  readResponseTextWithLimit,
} from '@/lib/core/utils/stream-limits'
import { AUTODESK_USERINFO_URL } from '@/tools/autodesk/shared'

const logger = createLogger('AutodeskOAuth')

const USERINFO_TIMEOUT_MS = 15_000

type AutodeskUserInfo = OAuth2UserInfo & { createdAt: Date; updatedAt: Date }

interface AutodeskIdentityClaims {
  subject: string
  email?: string
  name?: string
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

/** Reads `sub`/`email`/`name` (or `given_name` + `family_name`) from a userinfo body or ID token. */
function identityFromClaims(
  claims: unknown,
  subjectClaim: 'sub' | 'userid'
): AutodeskIdentityClaims | null {
  if (!isRecordLike(claims)) return null
  const subject = trimmedString(claims[subjectClaim])
  if (!subject) return null
  const fullName =
    trimmedString(claims.name) ||
    [trimmedString(claims.given_name), trimmedString(claims.family_name)]
      .filter((part): part is string => Boolean(part))
      .join(' ')
  return {
    subject,
    email: trimmedString(claims.email),
    name: fullName || undefined,
  }
}

function identityFromJwt(
  token: string | undefined,
  subjectClaim: 'sub' | 'userid'
): AutodeskIdentityClaims | null {
  if (!token) return null
  try {
    return identityFromClaims(decodeJwt(token), subjectClaim)
  } catch {
    return null
  }
}

async function fetchUserInfoIdentity(accessToken: string): Promise<AutodeskIdentityClaims | null> {
  const signal = AbortSignal.timeout(USERINFO_TIMEOUT_MS)
  const response = await outboundFetch(AUTODESK_USERINFO_URL, {
    headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' },
    redirect: 'error',
    signal,
  })
  if (!response.ok) {
    await readResponseTextWithLimit(response, {
      maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
      label: 'Autodesk OAuth user error response',
      signal,
    }).catch(() => {})
    logger.warn('Autodesk userinfo request failed', { status: response.status })
    return null
  }
  const body = await readResponseJsonWithLimit<unknown>(response, {
    maxBytes: DEFAULT_MAX_ERROR_BODY_BYTES,
    label: 'Autodesk OAuth user response',
    signal,
  })
  return identityFromClaims(body, 'sub')
}

/**
 * Resolves the Autodesk account behind a 3-legged token. The OIDC userinfo endpoint is the
 * primary source (it needs `openid`); when it fails, the `id_token` the token endpoint returned
 * for `openid`, and finally the access token's documented `userid` claim, still identify the
 * account. Both tokens come straight from the APS token endpoint over TLS with client
 * authentication, so their claims are read without signature verification, only to label the
 * connection.
 */
export async function getAutodeskUserInfo(tokens: OAuth2Tokens): Promise<AutodeskUserInfo | null> {
  if (!tokens.accessToken) return null

  let userInfoError: unknown
  let identity: AutodeskIdentityClaims | null = null
  try {
    identity = await fetchUserInfoIdentity(tokens.accessToken)
  } catch (error) {
    userInfoError = error
    logger.warn('Autodesk userinfo request threw', { errorType: toError(error).name })
  }

  const idTokenIdentity = identityFromJwt(tokens.idToken, 'sub')
  identity ??= idTokenIdentity ?? identityFromJwt(tokens.accessToken, 'userid')
  if (!identity) {
    logger.error('Could not resolve the Autodesk account identity')
    if (userInfoError && isUnavailableFailure(userInfoError)) throw userInfoError
    return null
  }

  const now = new Date()
  return {
    id: `${identity.subject}-${generateId()}`,
    name: identity.name || idTokenIdentity?.name || 'Autodesk User',
    email:
      identity.email ||
      idTokenIdentity?.email ||
      syntheticConnectorEmail('autodesk', identity.subject),
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
  }
}
