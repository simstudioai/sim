import type {
  ClientCredentialAccountFields,
  ClientCredentialAccountMintOptions,
  ClientCredentialAccountMintResult,
} from '@/lib/credentials/client-credential-accounts/server'
import {
  requireClientSecret,
  TokenServiceAccountValidationError,
} from '@/lib/credentials/token-service-accounts/errors'
import { verifyOracleP6Connection } from '@/lib/internal/oracle-p6/client'
import {
  normalizeOracleP6BaseUrl,
  normalizeOracleP6DatabaseName,
} from '@/lib/internal/oracle-p6/destination'
import { OracleP6Error } from '@/lib/internal/oracle-p6/errors'

const STEP = 'oracle_p6_sign_in'
/** The token is the encoded password itself, so the cache only bounds how long a rotated password lingers. */
const CREDENTIAL_CACHE_TTL_SECONDS = 5 * 60
const MAX_USERNAME_LENGTH = 255
const MAX_PASSWORD_LENGTH = 1024
const CONTROL_CHARACTER = /[\u0000-\u001f\u007f]/

function invalid(code: 'invalid_credentials' | 'site_not_found', reason: string) {
  return new TokenServiceAccountValidationError(code, 400, { step: STEP, reason })
}

/**
 * Builds the Base64 `username:password` value P6 reads from its `authToken` header
 * and binds it to one web services URL and database. Connecting signs in once to
 * prove all four are accepted; execution reuses the result without a network call.
 */
export async function mintOracleP6ServiceAccountToken(
  fields: ClientCredentialAccountFields,
  options?: ClientCredentialAccountMintOptions
): Promise<ClientCredentialAccountMintResult> {
  let instanceUrl: string
  let databaseName: string
  try {
    instanceUrl = normalizeOracleP6BaseUrl(fields.orgId)
  } catch {
    throw invalid('site_not_found', 'P6 web services URL must be an HTTPS URL')
  }
  try {
    databaseName = normalizeOracleP6DatabaseName(fields.clientId)
  } catch {
    throw invalid('invalid_credentials', 'database name is invalid')
  }

  const username = fields.username?.trim() ?? ''
  if (
    !username ||
    username.includes(':') ||
    username.length > MAX_USERNAME_LENGTH ||
    CONTROL_CHARACTER.test(username)
  ) {
    throw invalid('invalid_credentials', 'username is invalid')
  }
  const password = requireClientSecret(fields.clientSecret, STEP, 'Oracle Primavera P6')
  if (password.length > MAX_PASSWORD_LENGTH || CONTROL_CHARACTER.test(password)) {
    throw invalid('invalid_credentials', 'password is invalid')
  }

  const accessToken = Buffer.from(`${username}:${password}`, 'utf8').toString('base64')
  if (options?.skipIdentity) {
    return {
      accessToken,
      instanceUrl,
      providerWorkspaceId: databaseName,
      expiresInSeconds: CREDENTIAL_CACHE_TTL_SECONDS,
    }
  }

  try {
    await verifyOracleP6Connection({ accessToken, instanceUrl, databaseName }, options?.signal)
  } catch (error) {
    options?.signal?.throwIfAborted()
    if (error instanceof OracleP6Error && error.status === 401) {
      throw invalid('invalid_credentials', error.message)
    }
    if (error instanceof OracleP6Error && error.status < 500) {
      throw new TokenServiceAccountValidationError('site_not_found', 400, {
        step: STEP,
        reason: error.message,
      })
    }
    throw new TokenServiceAccountValidationError('provider_unavailable', 502, {
      step: STEP,
      reason: error instanceof OracleP6Error ? error.message : 'Oracle P6 could not be reached',
    })
  }

  const host = new URL(instanceUrl).host
  return {
    accessToken,
    instanceUrl,
    providerWorkspaceId: databaseName,
    expiresInSeconds: CREDENTIAL_CACHE_TTL_SECONDS,
    identity: {
      displayName: `Oracle P6 ${databaseName} (${host})`,
      principal: null,
      auditMetadata: { p6Url: instanceUrl, p6Database: databaseName },
      storedMetadata: { p6Url: instanceUrl, p6Database: databaseName },
    },
  }
}
