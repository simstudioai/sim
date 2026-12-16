import { isRecordLike } from '@sim/utils/object'
import {
  CLIENT_CREDENTIALS_AUTH_METHOD,
  TOKEN_SERVICE_ACCOUNT_SECRET_TYPE,
} from '@/lib/credentials/token-service-accounts/descriptors'

/**
 * Shape of the decrypted secret blob persisted for token service accounts.
 * `providerId` is stored inside the blob so a mismatched credential row fails
 * loudly at resolution time instead of returning another provider's token.
 */
export interface TokenServiceAccountSecretBlob {
  type: typeof TOKEN_SERVICE_ACCOUNT_SECRET_TYPE
  providerId: string
  apiToken: string
  domain?: string
  providerWorkspaceId?: string
  metadata?: Record<string, string>
}

/**
 * Secret blob for a token provider's client-credentials mode: the client ID and secret it mints
 * with replace the pasted token. Only providers declaring `clientCredentials` write it.
 */
export interface TokenServiceAccountClientCredentialBlob {
  type: typeof TOKEN_SERVICE_ACCOUNT_SECRET_TYPE
  providerId: string
  authMethod: typeof CLIENT_CREDENTIALS_AUTH_METHOD
  clientId: string
  clientSecret: string
  domain?: string
  metadata?: Record<string, string>
}

/**
 * Parses a pasted-token blob. A client-credentials blob has no token and is refused, so callers
 * that only understand pasted tokens (Snowflake) fail closed on one.
 */
export function parseTokenServiceAccountSecretBlob(
  decrypted: string,
  expectedProviderId: string
): TokenServiceAccountSecretBlob {
  const parsed = parseTokenServiceAccountSecret(decrypted, expectedProviderId)
  if ('authMethod' in parsed) {
    throw new Error('Stored token service-account secret is malformed')
  }
  return parsed
}

/** The credential a stored secret blob holds: a pasted token, or a client-credentials pair. */
type StoredSecretMode =
  | { apiToken: string }
  | { authMethod: typeof CLIENT_CREDENTIALS_AUTH_METHOD; clientId: string; clientSecret: string }

/**
 * Reads which credential a parsed secret blob was saved with: no `authMethod` means a pasted
 * token, and the client-credentials method means a client ID and secret to mint with. Returns
 * `undefined` for a blob missing the fields its mode needs, or naming another method.
 */
export function parseStoredSecretMode(
  parsed: Record<string, unknown>
): StoredSecretMode | undefined {
  if (parsed.authMethod === undefined) {
    return typeof parsed.apiToken === 'string' && parsed.apiToken
      ? { apiToken: parsed.apiToken }
      : undefined
  }
  if (
    parsed.authMethod !== CLIENT_CREDENTIALS_AUTH_METHOD ||
    typeof parsed.clientId !== 'string' ||
    !parsed.clientId ||
    typeof parsed.clientSecret !== 'string' ||
    !parsed.clientSecret
  ) {
    return undefined
  }
  return {
    authMethod: CLIENT_CREDENTIALS_AUTH_METHOD,
    clientId: parsed.clientId,
    clientSecret: parsed.clientSecret,
  }
}

/** Parses either mode of a token provider's secret blob, checking it belongs to the provider. */
export function parseTokenServiceAccountSecret(
  decrypted: string,
  expectedProviderId: string
): TokenServiceAccountSecretBlob | TokenServiceAccountClientCredentialBlob {
  const malformed = new Error('Stored token service-account secret is malformed')
  const parsed: unknown = JSON.parse(decrypted)
  if (
    !isRecordLike(parsed) ||
    parsed.type !== TOKEN_SERVICE_ACCOUNT_SECRET_TYPE ||
    parsed.providerId !== expectedProviderId
  ) {
    throw malformed
  }
  const mode = parseStoredSecretMode(parsed)
  if (!mode) throw malformed
  const optional = {
    ...(typeof parsed.domain === 'string' ? { domain: parsed.domain } : {}),
    ...(isRecordLike(parsed.metadata)
      ? { metadata: parsed.metadata as Record<string, string> }
      : {}),
  }
  const base: Pick<TokenServiceAccountSecretBlob, 'type' | 'providerId'> = {
    type: TOKEN_SERVICE_ACCOUNT_SECRET_TYPE,
    providerId: expectedProviderId,
  }
  if ('authMethod' in mode) return { ...base, ...mode, ...optional }
  return {
    ...base,
    ...mode,
    ...(typeof parsed.providerWorkspaceId === 'string'
      ? { providerWorkspaceId: parsed.providerWorkspaceId }
      : {}),
    ...optional,
  }
}
