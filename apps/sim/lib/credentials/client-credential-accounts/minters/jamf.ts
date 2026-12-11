import type {
  ClientCredentialAccountFields,
  ClientCredentialAccountMintOptions,
  ClientCredentialAccountMintResult,
} from '@/lib/credentials/client-credential-accounts/server'
import { exchangeClientCredentialsGrant } from '@/lib/credentials/client-credentials-grant'
import {
  assertCredentialText,
  providerFailureCode,
  requireClientSecret,
  TokenServiceAccountValidationError,
} from '@/lib/credentials/token-service-accounts/errors'
import { normalizeJamfInstanceUrl } from '@/lib/jamf/instance-url'

const STEP = 'jamf_token_mint'
const MAX_SECRET_BYTES = 8_192
/** An admin sets each API client's token lifetime, so the reported one is honored up to a day. */
const MAX_TOKEN_LIFETIME_SECONDS = 24 * 60 * 60

function siteNotFound(reason: string): TokenServiceAccountValidationError {
  return new TokenServiceAccountValidationError('site_not_found', 400, { step: STEP, reason })
}

/**
 * Mints a Jamf Pro access token for an API client. The token works on both the Jamf Pro
 * API and the Classic API, with the privileges of the client's API roles. Jamf names no
 * identity for the client, so the connect-time check is the mint itself.
 *
 * @see https://developer.jamf.com/jamf-pro/docs/client-credentials
 * @see https://developer.jamf.com/jamf-pro/reference/postoauthtoken
 */
export async function mintJamfServiceAccountToken(
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
): Promise<ClientCredentialAccountMintResult> {
  options?.signal?.throwIfAborted()
  let instanceUrl: string
  try {
    instanceUrl = normalizeJamfInstanceUrl(fields.orgId)
  } catch {
    throw siteNotFound('Jamf Pro URL must be an HTTPS address')
  }
  const clientSecret = requireClientSecret(fields.clientSecret, STEP, 'Jamf Pro')
  assertCredentialText(fields.clientId, 'client ID', STEP, { maxBytes: MAX_SECRET_BYTES })
  assertCredentialText(clientSecret, 'client secret', STEP, { maxBytes: MAX_SECRET_BYTES })

  const { accessToken, expiresAt } = await exchangeClientCredentialsGrant({
    url: `${instanceUrl}/api/v1/oauth/token`,
    egress: 'configuredEndpoint',
    clientId: fields.clientId,
    clientSecret,
    step: STEP,
    label: 'Jamf Pro token response',
    maxLifetimeSeconds: MAX_TOKEN_LIFETIME_SECONDS,
    classifyRefusal: (status, _body, retryAfterMs) =>
      status === 404
        ? siteNotFound('no Jamf Pro API at this address')
        : new TokenServiceAccountValidationError(
            providerFailureCode(status),
            status,
            { step: STEP },
            { retryAfterMs }
          ),
    signal: options?.signal,
  })

  return {
    accessToken,
    expiresInSeconds: Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
    instanceUrl,
    identity: {
      displayName: `Jamf Pro (${new URL(instanceUrl).host})`,
      principal: null,
      auditMetadata: { jamfUrl: instanceUrl, jamfClientId: fields.clientId },
      storedMetadata: { jamfUrl: instanceUrl },
    },
  }
}
