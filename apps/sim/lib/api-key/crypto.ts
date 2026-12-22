import { createLogger } from '@sim/logger'
import {
  decrypt,
  encrypt,
  isHexEncryptionKey,
  SecretDecryptionError,
} from '@sim/security/encryption'
import { sha256Hex } from '@sim/security/hash'
import { generateSecureToken } from '@sim/security/tokens'
import { OAUTH_ACCESS_TOKEN_PREFIX } from '@/lib/auth/oauth-provider'
import { env } from '@/lib/core/config/env'

const logger = createLogger('ApiKeyCrypto')

function getApiEncryptionKey(): Buffer | null {
  const key = env.API_ENCRYPTION_KEY
  if (!key?.trim()) {
    logger.warn(
      'API_ENCRYPTION_KEY not set - API keys will be stored in plain text. Consider setting this for better security.'
    )
    return null
  }
  if (!isHexEncryptionKey(key)) {
    throw new Error('API_ENCRYPTION_KEY must be a 64-character hex string (32 bytes)')
  }
  return Buffer.from(key, 'hex')
}

/**
 * Encrypts an API key using the dedicated API encryption key. Falls back to
 * returning the plain key when `API_ENCRYPTION_KEY` is unset, for backward
 * compatibility with deployments that predate encryption-at-rest.
 */
export async function encryptApiKey(apiKey: string): Promise<{ encrypted: string; iv: string }> {
  const key = getApiEncryptionKey()
  if (!key) {
    return { encrypted: apiKey, iv: '' }
  }
  return encrypt(apiKey, key)
}

/**
 * Decrypts an API key previously produced by {@link encryptApiKey}. Values
 * that lack the `iv:ciphertext:authTag` shape are assumed to be legacy plain
 * text and returned unchanged.
 */
export async function decryptApiKey(encryptedValue: string): Promise<{ decrypted: string }> {
  const parts = encryptedValue.split(':')
  if (parts.length !== 3) {
    return { decrypted: encryptedValue }
  }

  try {
    const key = getApiEncryptionKey()
    if (!key) return { decrypted: encryptedValue }
    return await decrypt(encryptedValue, key)
  } catch (error) {
    const failure =
      error instanceof SecretDecryptionError ? error : new SecretDecryptionError('key-unavailable')
    logger.error('API key decryption failed', { reason: failure.reason })
    throw failure
  }
}

/**
 * Generates a standardized API key with the 'sim_' prefix (legacy format)
 *
 * Never one starting with the OAuth access-token prefix: base64url can spell
 * `sim_oat_`, and a bearer credential's prefix is what tells an OAuth token
 * from an API key.
 * @returns A new API key string
 */
export function generateApiKey(): string {
  for (;;) {
    const key = `sim_${generateSecureToken(24)}`
    if (!key.startsWith(OAUTH_ACCESS_TOKEN_PREFIX)) return key
  }
}

/**
 * The prefix of an organization API key. It tells v2 authentication which table
 * holds the key, so a personal or workspace key never starts with it.
 */
const ORGANIZATION_API_KEY_PREFIX = 'sk-sim-org-'

/**
 * Generates a new encrypted API key with the 'sk-sim-' prefix, never one that
 * reads as an organization key: base64url can spell `org-`.
 * @returns A new encrypted API key string
 */
export function generateEncryptedApiKey(): string {
  for (;;) {
    const key = `sk-sim-${generateSecureToken(24)}`
    if (!isOrganizationApiKeyFormat(key)) return key
  }
}

export function generateOrganizationApiKey(): string {
  return `${ORGANIZATION_API_KEY_PREFIX}${generateSecureToken(24)}`
}

export function isOrganizationApiKeyFormat(apiKey: string): boolean {
  return apiKey.startsWith(ORGANIZATION_API_KEY_PREFIX)
}

/**
 * Determines if an API key uses the new encrypted format based on prefix
 * @param apiKey - The API key to check
 * @returns true if the key uses the new encrypted format (sk-sim- prefix)
 */
export function isEncryptedApiKeyFormat(apiKey: string): boolean {
  return apiKey.startsWith('sk-sim-')
}

/**
 * Determines if an API key uses the legacy format based on prefix
 * @param apiKey - The API key to check
 * @returns true if the key uses the legacy format (sim_ prefix)
 */
export function isLegacyApiKeyFormat(apiKey: string): boolean {
  return apiKey.startsWith('sim_') && !apiKey.startsWith('sk-sim-')
}

/**
 * Deterministically hashes a plain-text API key for indexed lookup. The hash
 * column has a unique index so authentication can match an incoming key via a
 * single `WHERE key_hash = $hash` lookup instead of scanning and decrypting
 * every stored encrypted key.
 *
 * @param plainKey - The plain-text API key as presented by the client
 * @returns The hex-encoded SHA-256 digest
 */
export function hashApiKey(plainKey: string): string {
  return sha256Hex(plainKey)
}
