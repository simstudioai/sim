import type {
  ClientCredentialAccountFields,
  ClientCredentialAccountMintOptions,
  ClientCredentialAccountMintResult,
} from '@/lib/credentials/client-credential-accounts/server'
import {
  postToConfiguredTokenEndpoint,
  readAccessTokenResponse,
} from '@/lib/credentials/client-credentials-grant'
import {
  assertCredentialText,
  requireClientSecret,
  TokenServiceAccountValidationError,
} from '@/lib/credentials/token-service-accounts/errors'
import { normalizeLookerInstanceUrl } from '@/lib/looker/instance-url'

const STEP = 'looker_token_mint'
const MAX_SECRET_BYTES = 8_192
/** Looker reports each token's lifetime in `expires_in`; it is honored up to a day. */
const MAX_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60

/**
 * Logs in to the Looker API with an API key (a client ID and secret) and returns the access token
 * the tools send as `Authorization: token <access_token>`. Requests run as the Looker user or
 * service account that owns the key, with its permissions. The login posts only `client_id` and
 * `client_secret` in a form body, as documented, never in the query string. Looker names no
 * identity in the login response, so the connect-time check is the login itself.
 *
 * @see https://docs.cloud.google.com/looker/docs/reference/looker-api/latest/methods/ApiAuth/login
 * @see https://docs.cloud.google.com/looker/docs/api-auth
 */
export async function mintLookerServiceAccountToken(
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
): Promise<ClientCredentialAccountMintResult> {
  const signal = options?.signal
  signal?.throwIfAborted()
  let instanceUrl: string
  try {
    instanceUrl = normalizeLookerInstanceUrl(fields.orgId)
  } catch {
    throw new TokenServiceAccountValidationError('site_not_found', 400, {
      step: STEP,
      reason: 'Looker URL must be an HTTPS address',
    })
  }
  const clientSecret = requireClientSecret(fields.clientSecret, STEP, 'Looker')
  assertCredentialText(fields.clientId, 'client ID', STEP, { maxBytes: MAX_SECRET_BYTES })
  assertCredentialText(clientSecret, 'client secret', STEP, { maxBytes: MAX_SECRET_BYTES })

  const startedAt = Date.now()
  const response = await postToConfiguredTokenEndpoint({
    url: `${instanceUrl}/api/4.0/login`,
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({
      client_id: fields.clientId,
      client_secret: clientSecret,
    }).toString(),
    step: STEP,
    signal,
  })
  const { accessToken, expiresAt } = await readAccessTokenResponse(response, {
    step: STEP,
    label: 'Looker login response',
    startedAt,
    maxLifetimeSeconds: MAX_TOKEN_LIFETIME_SECONDS,
    signal,
  })

  return {
    accessToken,
    expiresInSeconds: Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
    instanceUrl,
    identity: {
      displayName: `Looker (${new URL(instanceUrl).host})`,
      principal: null,
      auditMetadata: { lookerUrl: instanceUrl, lookerClientId: fields.clientId },
      storedMetadata: { lookerUrl: instanceUrl },
    },
  }
}
