import { toRecord } from '@sim/utils/object'
import { EgressRefusedError } from '@/lib/core/network/transport.server'
import {
  type SecureFetchResponse,
  secureFetchWithValidation,
} from '@/lib/core/security/input-validation.server'
import type {
  ClientCredentialAccountFields,
  ClientCredentialAccountMintOptions,
  ClientCredentialAccountMintResult,
} from '@/lib/credentials/client-credential-accounts/server'
import {
  assertCredentialText,
  isHostNotFound,
  parseProviderJson,
  requireClientSecret,
  TokenServiceAccountValidationError,
  throwForProviderResponse,
} from '@/lib/credentials/token-service-accounts/errors'
import { normalizeFoundryUrl } from '@/lib/palantir-foundry/instance-url'

const STEP = 'palantir_foundry_token'
const MAX_CREDENTIAL_BYTES = 4_096

function siteNotFound(reason: string): TokenServiceAccountValidationError {
  return new TokenServiceAccountValidationError('site_not_found', 400, { step: STEP, reason })
}

/**
 * Mints a token for a Foundry application's service user through the client
 * credentials grant. No scope is requested, so the token carries the operations the
 * application itself allows, still limited by the service user's own permissions.
 * The response names no identity, so the mint is the connect-time check.
 *
 * @see https://www.palantir.com/docs/foundry/platform-security-third-party/writing-oauth2-clients
 */
export async function mintPalantirFoundryServiceAccountToken(
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
): Promise<ClientCredentialAccountMintResult> {
  let instanceUrl: string
  try {
    instanceUrl = normalizeFoundryUrl(fields.orgId)
  } catch {
    throw siteNotFound('Foundry URL must be an HTTPS address')
  }
  const clientSecret = requireClientSecret(fields.clientSecret, STEP, 'Palantir Foundry')
  assertCredentialText(fields.clientId, 'client ID', STEP, { maxBytes: MAX_CREDENTIAL_BYTES })
  assertCredentialText(clientSecret, 'client secret', STEP, { maxBytes: MAX_CREDENTIAL_BYTES })

  let response: SecureFetchResponse
  try {
    response = await secureFetchWithValidation(`${instanceUrl}/multipass/api/oauth2/token`, {
      profile: 'configuredEndpoint',
      method: 'POST',
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: fields.clientId,
        client_secret: clientSecret,
      }).toString(),
      signal: options?.signal,
      timeout: 10_000,
      maxResponseBytes: 64 * 1024,
      maxRedirects: 0,
      logUrlValidationDetails: false,
    })
  } catch (error) {
    options?.signal?.throwIfAborted()
    if (error instanceof EgressRefusedError) {
      throw siteNotFound('Foundry host is not allowed by the network policy')
    }
    if (isHostNotFound(error)) throw siteNotFound('Foundry host does not resolve')
    throw new TokenServiceAccountValidationError('provider_unavailable', 502, {
      step: STEP,
      reason: 'network error reaching Foundry',
    })
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined)
    throw siteNotFound('no Foundry token endpoint at this address')
  }
  await throwForProviderResponse(response, STEP)

  const token = toRecord(await parseProviderJson<unknown>(response, STEP))
  if (
    typeof token.access_token !== 'string' ||
    !token.access_token.trim() ||
    typeof token.expires_in !== 'number' ||
    !Number.isSafeInteger(token.expires_in) ||
    token.expires_in <= 0
  ) {
    throw new TokenServiceAccountValidationError('provider_unavailable', 502, {
      step: STEP,
      reason: 'token response is missing access_token or expires_in',
    })
  }

  return {
    accessToken: token.access_token,
    expiresInSeconds: token.expires_in,
    instanceUrl,
    identity: {
      displayName: `Palantir Foundry (${new URL(instanceUrl).host})`,
      principal: null,
      auditMetadata: { foundryUrl: instanceUrl, foundryClientId: fields.clientId },
      storedMetadata: { foundryUrl: instanceUrl },
    },
  }
}
