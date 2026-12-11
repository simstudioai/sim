import { AUTODESK_APP_SCOPES } from '@/lib/credentials/client-credential-accounts/descriptors'
import type {
  ClientCredentialAccountFields,
  ClientCredentialAccountMintOptions,
  ClientCredentialAccountMintResult,
} from '@/lib/credentials/client-credential-accounts/server'
import { exchangeClientCredentialsGrant } from '@/lib/credentials/client-credentials-grant'
import {
  assertCredentialText,
  requireClientSecret,
  TokenServiceAccountValidationError,
} from '@/lib/credentials/token-service-accounts/errors'
import {
  AUTODESK_TOKEN_URL,
  DEFAULT_AUTODESK_REGION,
  isAutodeskRegion,
} from '@/tools/autodesk/shared'

const STEP = 'autodesk_token_mint'
const MAX_CREDENTIAL_BYTES = 1_024
/** APS 2-legged tokens last one hour (`expires_in: 3599`). */
const MAX_TOKEN_LIFETIME_SECONDS = 3_600

function invalidCredentials(reason: string): TokenServiceAccountValidationError {
  return new TokenServiceAccountValidationError('invalid_credentials', 400, { step: STEP, reason })
}

/** The requested scopes, each one valid for an app-only token, in the order chosen. */
function appScopes(rawScope: string | undefined): string {
  const scopes = (rawScope ?? '').split(/\s+/).filter(Boolean)
  if (scopes.length === 0) throw invalidCredentials('no permissions selected')
  if (!scopes.every((scope) => AUTODESK_APP_SCOPES.has(scope))) {
    throw invalidCredentials('permissions include a scope app-only tokens cannot request')
  }
  return [...new Set(scopes)].join(' ')
}

/**
 * Mints an Autodesk Platform Services app-only (2-legged) token for a customer's own APS app:
 * `POST https://developer.api.autodesk.com/authentication/v2/token` with
 * `grant_type=client_credentials`, the chosen `scope`, and the client id and secret in the form
 * body (APS discovery lists `client_secret_post`), redirects refused. Tokens last an hour, carry
 * no refresh token, and APS allows several valid at once, so each expiry simply re-mints.
 *
 * The mint itself is the connect-time check: APS answers 401 for a wrong id or secret and 400 for
 * a scope the app may not request. The token acts as the app, so it has no user identity; ACC and
 * BIM 360 data also needs the app provisioned under Custom Integrations, which only a data call
 * can reveal (`formatAutodeskError` adds that hint to such a 403).
 *
 * The saved default region travels as the credential's `domain` and reaches tools as
 * `credentialRegion`; it selects a data center header, never a host.
 *
 * @see https://aps.autodesk.com/en/docs/oauth/v2/reference/http/gettoken-POST/
 */
export async function mintAutodeskServiceAccountToken(
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
): Promise<ClientCredentialAccountMintResult> {
  options?.signal?.throwIfAborted()
  const clientId = fields.clientId.trim()
  const clientSecret = requireClientSecret(fields.clientSecret, STEP, 'Autodesk').trim()
  const limits = { maxBytes: MAX_CREDENTIAL_BYTES, forbidSpaces: true }
  assertCredentialText(clientId, 'client ID', STEP, limits)
  assertCredentialText(clientSecret, 'client secret', STEP, limits)
  const scope = appScopes(fields.scope)
  const region = fields.dataCenter?.trim() || DEFAULT_AUTODESK_REGION
  if (!isAutodeskRegion(region)) throw invalidCredentials('unknown Autodesk region')

  const { accessToken, expiresAt } = await exchangeClientCredentialsGrant({
    url: AUTODESK_TOKEN_URL,
    clientId,
    clientSecret,
    extraFields: { scope },
    step: STEP,
    label: 'Autodesk token response',
    maxLifetimeSeconds: MAX_TOKEN_LIFETIME_SECONDS,
    signal: options?.signal,
  })
  const grantedScopes = scope.split(' ')
  const resolved = {
    accessToken,
    expiresInSeconds: Math.max(1, Math.floor((expiresAt.getTime() - Date.now()) / 1000)),
    domain: region,
    grantedScopes,
  }
  if (options?.skipIdentity) return resolved

  return {
    ...resolved,
    identity: {
      displayName: 'Autodesk app',
      principal: null,
      auditMetadata: { autodeskClientId: clientId, autodeskRegion: region },
      storedMetadata: { grantedScopes: scope, region },
    },
  }
}
