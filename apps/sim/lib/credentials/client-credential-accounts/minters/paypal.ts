import type {
  ClientCredentialAccountFields,
  ClientCredentialAccountMintOptions,
  ClientCredentialAccountMintResult,
} from '@/lib/credentials/client-credential-accounts/server'
import { readAccessTokenResponse } from '@/lib/credentials/client-credentials-grant'
import {
  assertCredentialText,
  fetchProvider,
  requireClientSecret,
  TokenServiceAccountValidationError,
} from '@/lib/credentials/token-service-accounts/errors'
import {
  isPaypalEnvironment,
  PAYPAL_ENVIRONMENTS,
  paypalApiOrigin,
} from '@/tools/paypal/environments'

const STEP = 'paypal_token_mint'
const MAX_CREDENTIAL_BYTES = 1_024
/** PayPal reports each token's lifetime (about nine hours); it is never kept longer than this. */
const MAX_TOKEN_LIFETIME_SECONDS = 9 * 60 * 60

/**
 * Exchanges a PayPal REST app's client ID and secret for an access token in the environment the
 * credential was saved with: `POST /v1/oauth2/token` with `grant_type=client_credentials` and the
 * ID and secret in HTTP Basic auth, redirects refused, on the environment's fixed API host. The
 * token acts as the app's own PayPal account; its lifetime comes from `expires_in`. Live and
 * sandbox apps have separate credentials, so a sandbox app's secret is refused in live and the
 * other way round.
 *
 * The connect-time check is the token exchange itself, so connecting moves no money and reads no
 * account data.
 *
 * @see https://developer.paypal.com/api/rest/authentication/
 */
export async function mintPaypalServiceAccountToken(
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
): Promise<ClientCredentialAccountMintResult> {
  options?.signal?.throwIfAborted()
  const clientSecret = requireClientSecret(fields.clientSecret, STEP, 'PayPal')
  const environment = fields.dataCenter?.trim()
  if (!isPaypalEnvironment(environment)) {
    throw new TokenServiceAccountValidationError('invalid_credentials', 400, {
      step: STEP,
      reason: 'unknown PayPal environment',
    })
  }
  assertCredentialText(fields.clientId, 'client ID', STEP, {
    maxBytes: MAX_CREDENTIAL_BYTES,
    forbidSpaces: true,
  })
  // A colon would end the Basic auth user and shift the rest into the password.
  if (fields.clientId.includes(':')) {
    throw new TokenServiceAccountValidationError('invalid_credentials', 400, {
      step: STEP,
      reason: 'client ID is invalid',
    })
  }
  assertCredentialText(clientSecret, 'client secret', STEP, { maxBytes: MAX_CREDENTIAL_BYTES })

  const startedAt = Date.now()
  const response = await fetchProvider(
    `${paypalApiOrigin(environment)}/v1/oauth2/token`,
    {
      method: 'POST',
      cache: 'no-store',
      signal: options?.signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Basic ${Buffer.from(`${fields.clientId}:${clientSecret}`).toString('base64')}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ grant_type: 'client_credentials' }).toString(),
    },
    STEP
  )
  const minted = await readAccessTokenResponse(response, {
    step: STEP,
    label: 'PayPal token response',
    startedAt,
    maxLifetimeSeconds: MAX_TOKEN_LIFETIME_SECONDS,
    signal: options?.signal,
  })
  const label = PAYPAL_ENVIRONMENTS[environment].label
  return {
    accessToken: minted.accessToken,
    expiresInSeconds: Math.max(1, Math.floor((minted.expiresAt.getTime() - Date.now()) / 1000)),
    domain: environment,
    identity: {
      displayName: `PayPal ${label} app`,
      principal: null,
      auditMetadata: { paypalClientId: fields.clientId, paypalEnvironment: environment },
      storedMetadata: { environment },
    },
  }
}
