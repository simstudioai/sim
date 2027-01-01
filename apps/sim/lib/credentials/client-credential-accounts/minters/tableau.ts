import { sha256Hex } from '@sim/security/hash'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { LRUCache } from 'lru-cache'
import type {
  ClientCredentialAccountFields,
  ClientCredentialAccountMintOptions,
  ClientCredentialAccountMintResult,
} from '@/lib/credentials/client-credential-accounts/server'
import { postToConfiguredTokenEndpoint } from '@/lib/credentials/client-credentials-grant'
import {
  invalidateCoordinatedClientToken,
  resolveCoordinatedClientToken,
} from '@/lib/credentials/coordinated-client-token'
import { userPrincipal } from '@/lib/credentials/principal'
import {
  assertCredentialText,
  providerFailureCode,
  type ProviderResponse,
  requireClientSecret,
  throttledRetryAfterMs,
  TokenServiceAccountValidationError,
} from '@/lib/credentials/token-service-accounts/errors'
import {
  normalizeTableauServerUrl,
  normalizeTableauSiteContentUrl,
  TABLEAU_API_VERSION,
} from '@/lib/tableau/server-url'

const STEP = 'tableau_sign_in'
const SESSION_STEP = 'tableau_session_lookup'
/**
 * Tableau Cloud keeps a sign-in token for 120 minutes and Tableau Server for its idle limit (240
 * minutes by default), and sign-in reports no lifetime, so the shared token is replaced well inside
 * the shorter one. A server set to a shorter idle limit answers 401, which expires the token so the
 * next call signs in again.
 *
 * @see https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_ref_authentication.htm
 */
const SESSION_LIFETIME_MS = 90 * 60 * 1000
const MAX_NAME_BYTES = 256
const MAX_SECRET_BYTES = 1024

/**
 * The site LUID each live token was issued for, keyed by a digest of the token. Every REST path
 * names the site LUID; sign-in returns it, and a worker that receives the shared token from
 * another worker's sign-in reads it once from Get Current Server Session.
 */
const siteIdByToken = new LRUCache<string, string>({ max: 1000, ttl: SESSION_LIFETIME_MS })

function invalid(
  code: 'invalid_credentials' | 'site_not_found',
  reason: string
): TokenServiceAccountValidationError {
  return new TokenServiceAccountValidationError(code, 400, { step: STEP, reason })
}

function unavailable(step: string, reason: string): TokenServiceAccountValidationError {
  return new TokenServiceAccountValidationError('provider_unavailable', 502, { step, reason })
}

/**
 * A refused Tableau request. 401 is a wrong token name, secret, or site; 404 and 405 mean the
 * address is not a Tableau REST API (Tableau Cloud answers 405 when the pod is left out).
 */
function refusal(response: ProviderResponse, step: string): TokenServiceAccountValidationError {
  if (response.status === 404 || response.status === 405) {
    return new TokenServiceAccountValidationError('site_not_found', 400, {
      step,
      reason: 'no Tableau REST API at this address',
    })
  }
  return new TokenServiceAccountValidationError(
    providerFailureCode(response.status),
    response.status,
    { step, reason: 'Tableau refused the request' },
    { retryAfterMs: throttledRetryAfterMs(response) }
  )
}

async function readJson(
  response: { json(): Promise<unknown> },
  step: string,
  signal?: AbortSignal
): Promise<Record<string, unknown>> {
  try {
    const body = await response.json()
    if (isRecordLike(body)) return body
  } catch {
    signal?.throwIfAborted()
  }
  throw unavailable(step, 'Tableau returned an unreadable response')
}

interface SignedInSession {
  accessToken: string
  expiresAt: Date
}

/**
 * Signs in with the personal access token and remembers the site LUID the token is for.
 *
 * @see https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_ref_authentication.htm#sign_in
 */
async function signIn(
  serverUrl: string,
  site: string,
  tokenName: string,
  tokenSecret: string,
  signal?: AbortSignal
): Promise<SignedInSession> {
  const startedAt = Date.now()
  const response = await postToConfiguredTokenEndpoint({
    url: `${serverUrl}/api/${TABLEAU_API_VERSION}/auth/signin`,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      credentials: {
        personalAccessTokenName: tokenName,
        personalAccessTokenSecret: tokenSecret,
        site: { contentUrl: site },
      },
    }),
    step: STEP,
    signal,
  })
  if (!response.ok) {
    await response.body?.cancel()
    throw refusal(response, STEP)
  }
  const credentials = toRecord((await readJson(response, STEP, signal)).credentials)
  const accessToken = credentials.token
  const siteId = toRecord(credentials.site).id
  if (typeof accessToken !== 'string' || !accessToken || typeof siteId !== 'string' || !siteId) {
    throw unavailable(STEP, 'Tableau sign-in response is missing the token or site')
  }
  siteIdByToken.set(sha256Hex(accessToken), siteId)
  return { accessToken, expiresAt: new Date(startedAt + SESSION_LIFETIME_MS) }
}

interface CurrentSession {
  siteId: string
  siteName: string | null
  userId: string | null
  userName: string | null
}

/**
 * Reads the site and user a token is signed in as. `undefined` when Tableau no longer accepts
 * the token (another sign-in with the same personal access token ends its session).
 *
 * @see https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_ref_server.htm#get-current-server-session
 */
async function getCurrentSession(
  serverUrl: string,
  accessToken: string,
  signal?: AbortSignal
): Promise<CurrentSession | undefined> {
  const response = await postToConfiguredTokenEndpoint({
    url: `${serverUrl}/api/${TABLEAU_API_VERSION}/sessions/current`,
    method: 'GET',
    headers: { Accept: 'application/json', 'X-Tableau-Auth': accessToken },
    step: SESSION_STEP,
    signal,
  })
  if (response.status === 401) {
    await response.body?.cancel()
    return undefined
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw refusal(response, SESSION_STEP)
  }
  const session = toRecord((await readJson(response, SESSION_STEP, signal)).session)
  const site = toRecord(session.site)
  const user = toRecord(session.user)
  if (typeof site.id !== 'string' || !site.id) {
    throw unavailable(SESSION_STEP, 'Tableau session response is missing the site')
  }
  return {
    siteId: site.id,
    siteName: typeof site.name === 'string' && site.name ? site.name : null,
    userId: typeof user.id === 'string' && user.id ? user.id : null,
    userName: typeof user.name === 'string' && user.name ? user.name : null,
  }
}

/**
 * Signs in to a Tableau Cloud or Tableau Server site with a personal access token (PAT). Tableau
 * ends a PAT's previous session whenever the same PAT signs in again, so every saved credential for
 * one PAT on one site shares a single coordinated session token across workers instead of signing
 * in per worker. The token's site LUID travels as the credential's `providerWorkspaceId` and the
 * server origin as its `instanceUrl`, which every REST path is built from. Requests go only to the
 * normalized HTTPS origin, through the configured-endpoint egress guard, with redirects refused.
 *
 * @see https://help.tableau.com/current/api/rest_api/en-us/REST/rest_api_concepts_auth.htm
 * @see https://help.tableau.com/current/online/en-us/security_personal_access_tokens.htm
 */
export async function mintTableauServiceAccountToken(
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
): Promise<ClientCredentialAccountMintResult> {
  const signal = options?.signal
  signal?.throwIfAborted()
  let serverUrl: string
  try {
    serverUrl = normalizeTableauServerUrl(fields.orgId)
  } catch {
    throw invalid('site_not_found', 'Tableau URL must be an HTTPS address')
  }
  let site: string
  try {
    site = normalizeTableauSiteContentUrl(fields.username)
  } catch {
    throw invalid('site_not_found', 'site name is invalid')
  }
  const tokenName = fields.clientId.trim()
  const tokenSecret = requireClientSecret(fields.clientSecret, STEP, 'Tableau')
  assertCredentialText(tokenName, 'token name', STEP, { maxBytes: MAX_NAME_BYTES })
  assertCredentialText(tokenSecret, 'token secret', STEP, { maxBytes: MAX_SECRET_BYTES })

  // A PAT name is unique only per user, so two users' same-named tokens on one site would
  // otherwise share a chain and sign each other's sessions out; the secret's digest tells them apart.
  const tokenSecretDigest = sha256Hex(tokenSecret)
  const resolveToken = () =>
    resolveCoordinatedClientToken({
      namespace: 'tableau',
      application: [serverUrl, site, tokenName, tokenSecretDigest],
      clientSecret: tokenSecret,
      step: STEP,
      signal,
      exchange: (exchangeSignal) => signIn(serverUrl, site, tokenName, tokenSecret, exchangeSignal),
    })

  let token = await resolveToken()
  let siteId = siteIdByToken.get(sha256Hex(token.accessToken))
  let session: CurrentSession | undefined
  if (!siteId || !options?.skipIdentity) {
    session = await getCurrentSession(serverUrl, token.accessToken, signal)
    if (!session) {
      // The shared token's session was ended elsewhere; expire it and sign in once more.
      await invalidateCoordinatedClientToken(token.accessToken)
      token = await resolveToken()
      session = await getCurrentSession(serverUrl, token.accessToken, signal)
      if (!session) throw invalid('invalid_credentials', 'Tableau refused the new session')
    }
    siteId = session.siteId
    siteIdByToken.set(sha256Hex(token.accessToken), siteId)
  }

  const host = new URL(serverUrl).host
  return {
    accessToken: token.accessToken,
    expiresInSeconds: token.expiresInSeconds,
    instanceUrl: serverUrl,
    providerWorkspaceId: siteId,
    ...(options?.skipIdentity || !session
      ? {}
      : {
          identity: {
            displayName: `Tableau ${session.siteName ?? (site || 'Default')} (${host})`,
            principal: session.userId ? userPrincipal(session.userId, session.userName) : null,
            auditMetadata: {
              tableauUrl: serverUrl,
              tableauSiteId: siteId,
              tableauTokenName: tokenName,
            },
            storedMetadata: { tableauUrl: serverUrl, tableauSiteId: siteId },
          },
        }),
  }
}
