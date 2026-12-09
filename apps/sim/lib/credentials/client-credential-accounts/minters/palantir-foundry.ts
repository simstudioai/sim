import { isRecordLike } from '@sim/utils/object'
import { EgressRefusedError } from '@/lib/core/network/transport.server'
import {
  type SecureFetchResponse,
  secureFetchWithValidation,
} from '@/lib/core/security/input-validation.server'
import { FOUNDRY_AUTH_METHODS } from '@/lib/credentials/client-credential-accounts/descriptors'
import type {
  ClientCredentialAccountFields,
  ClientCredentialAccountMintOptions,
  ClientCredentialAccountMintResult,
} from '@/lib/credentials/client-credential-accounts/server'
import { exchangeClientCredentialsGrant } from '@/lib/credentials/client-credentials-grant'
import {
  assertCredentialText,
  isHostNotFound,
  parseProviderJson,
  providerFailureCode,
  requireClientSecret,
  TokenServiceAccountValidationError,
  throwForProviderResponse,
} from '@/lib/credentials/token-service-accounts/errors'
import { normalizeFoundryUrl } from '@/lib/palantir-foundry/instance-url'

const TOKEN_STEP = 'palantir_foundry_token'
const VERIFY_STEP = 'palantir_foundry_verify'
const MAX_SECRET_BYTES = 8_192
/** Foundry service-user tokens last an hour. */
const MAX_TOKEN_LIFETIME_SECONDS = 3_600
/**
 * A personal token is used as stored. Cached tokens are served until five minutes remain, so a
 * replaced one lingers for at most five.
 */
const USER_TOKEN_CACHE_SECONDS = 10 * 60

function siteNotFound(step: string, reason: string): TokenServiceAccountValidationError {
  return new TokenServiceAccountValidationError('site_not_found', 400, { step, reason })
}

/**
 * Exchanges an application's client credentials for a service-user token. No scope is
 * requested, so the token carries the operations the application itself allows, still
 * limited by the service user's own permissions.
 *
 * @see https://www.palantir.com/docs/foundry/developer-console/application-restrictions/
 */
async function exchangeApplicationCredentials(
  instanceUrl: string,
  fields: ClientCredentialAccountFields,
  signal?: AbortSignal
): Promise<{ accessToken: string; expiresInSeconds: number }> {
  const clientSecret = requireClientSecret(fields.clientSecret, TOKEN_STEP, 'Palantir Foundry')
  const limits = { maxBytes: MAX_SECRET_BYTES }
  assertCredentialText(fields.clientId, 'client ID', TOKEN_STEP, limits)
  assertCredentialText(clientSecret, 'client secret', TOKEN_STEP, limits)
  const { accessToken, expiresAt } = await exchangeClientCredentialsGrant({
    url: `${instanceUrl}/multipass/api/oauth2/token`,
    egress: 'configuredEndpoint',
    clientId: fields.clientId,
    clientSecret,
    step: TOKEN_STEP,
    label: 'Palantir Foundry token response',
    maxLifetimeSeconds: MAX_TOKEN_LIFETIME_SECONDS,
    classifyRefusal: (status, body, retryAfterMs) =>
      status === 404
        ? siteNotFound(TOKEN_STEP, 'no Foundry sign-in service at this address')
        : new TokenServiceAccountValidationError(
            providerFailureCode(status),
            status,
            { step: TOKEN_STEP, body },
            { retryAfterMs }
          ),
    signal,
  })
  return {
    accessToken,
    expiresInSeconds: Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
  }
}

/** Proves a personal token is live, through the identity endpoint Foundry leaves open to every token. */
async function verifyUserToken(
  instanceUrl: string,
  accessToken: string,
  signal?: AbortSignal
): Promise<void> {
  let response: SecureFetchResponse
  try {
    response = await secureFetchWithValidation(`${instanceUrl}/multipass/api/me`, {
      profile: 'configuredEndpoint',
      method: 'GET',
      headers: { Accept: 'application/json', Authorization: `Bearer ${accessToken}` },
      signal,
      timeout: 10_000,
      maxRedirects: 0,
      maxResponseBytes: 1024 * 1024,
      logUrlValidationDetails: false,
    })
  } catch (error) {
    signal?.throwIfAborted()
    if (error instanceof EgressRefusedError) {
      throw new TokenServiceAccountValidationError('host_not_allowed', 400, {
        step: VERIFY_STEP,
        reason: 'Foundry host not allowed',
      })
    }
    if (isHostNotFound(error)) throw siteNotFound(VERIFY_STEP, 'Foundry host does not resolve')
    throw new TokenServiceAccountValidationError('provider_unavailable', 502, {
      step: VERIFY_STEP,
      reason: 'network error reaching Foundry',
    })
  }
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined)
    throw siteNotFound(VERIFY_STEP, 'no Foundry sign-in service at this address')
  }
  await throwForProviderResponse(response, VERIFY_STEP)
  if (!isRecordLike(await parseProviderJson<unknown>(response, VERIFY_STEP))) {
    throw siteNotFound(VERIFY_STEP, 'this address did not answer like Foundry')
  }
}

/**
 * Resolves a Foundry credential to a bearer token. An application mints a short-lived
 * token, and that exchange is its connect-time check. A personal token is used as
 * stored, so connecting checks it once.
 *
 * @see https://www.palantir.com/docs/foundry/platform-security-third-party/writing-oauth2-clients
 * @see https://www.palantir.com/docs/foundry/platform-security-third-party/user-generated-tokens/
 */
export async function mintPalantirFoundryServiceAccountToken(
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
): Promise<ClientCredentialAccountMintResult> {
  options?.signal?.throwIfAborted()
  let instanceUrl: string
  try {
    instanceUrl = normalizeFoundryUrl(fields.orgId)
  } catch {
    throw siteNotFound(TOKEN_STEP, 'Foundry URL must be an HTTPS address')
  }
  const host = new URL(instanceUrl).host

  if (fields.authMethod === FOUNDRY_AUTH_METHODS.userToken) {
    const accessToken = fields.apiToken?.trim() ?? ''
    assertCredentialText(accessToken, 'personal token', VERIFY_STEP, {
      maxBytes: MAX_SECRET_BYTES,
      forbidSpaces: true,
    })
    if (!options?.skipIdentity) await verifyUserToken(instanceUrl, accessToken, options?.signal)
    return {
      accessToken,
      expiresInSeconds: USER_TOKEN_CACHE_SECONDS,
      instanceUrl,
      identity: {
        displayName: `Palantir Foundry personal token (${host})`,
        principal: null,
        auditMetadata: { foundryUrl: instanceUrl },
        storedMetadata: { foundryUrl: instanceUrl },
      },
    }
  }

  return {
    ...(await exchangeApplicationCredentials(instanceUrl, fields, options?.signal)),
    instanceUrl,
    identity: {
      displayName: `Palantir Foundry (${host})`,
      principal: null,
      auditMetadata: { foundryUrl: instanceUrl, foundryClientId: fields.clientId },
      storedMetadata: { foundryUrl: instanceUrl },
    },
  }
}
