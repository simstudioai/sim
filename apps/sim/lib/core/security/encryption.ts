import { createLogger } from '@sim/logger'
import {
  decrypt,
  encrypt,
  isHexEncryptionKey,
  SecretDecryptionError,
  secretDecryptionReason,
} from '@sim/security/encryption'
import { randomInt } from '@sim/utils/random'
import { env } from '@/lib/core/config/env'

const logger = createLogger('Encryption')

function readEncryptionKeyOrNull(): Buffer | null {
  const key = env.ENCRYPTION_KEY
  return isHexEncryptionKey(key) ? Buffer.from(key, 'hex') : null
}

/**
 * Encrypts a secret using AES-256-GCM with the app's `ENCRYPTION_KEY`.
 * @param secret - The secret to encrypt
 * @returns A promise resolving to the encrypted value (`iv:ciphertext:authTag`) and the IV.
 */
export async function encryptSecret(secret: string): Promise<{ encrypted: string; iv: string }> {
  const key = readEncryptionKeyOrNull()
  if (!key) throw new Error('ENCRYPTION_KEY must be set to a 64-character hex string (32 bytes)')
  return encrypt(secret, key)
}

/**
 * Decrypts a secret previously produced by {@link encryptSecret}. Any failure (unusable key,
 * malformed value, wrong key, tampering) throws {@link SecretDecryptionError}, whose message is the
 * same whatever the cause, so it is safe to show or store; the reason is logged unless
 * `logFailure` is false.
 */
export async function decryptSecret(
  encryptedValue: string,
  options: { logFailure?: boolean } = {}
): Promise<{ decrypted: string }> {
  try {
    const key = readEncryptionKeyOrNull()
    if (!key) throw new SecretDecryptionError('key-unavailable')
    return await decrypt(encryptedValue, key)
  } catch (error) {
    if (options.logFailure !== false) logDecryptionFailure(error)
    throw error
  }
}

/**
 * Decrypts a secret stored as JSON text. A value that is not JSON fails like any other unreadable
 * secret, so the error never quotes it (`JSON.parse` puts the start of its input in its message).
 */
export async function decryptSecretJson(
  encryptedValue: string,
  options: { logFailure?: boolean } = {}
): Promise<unknown> {
  const { decrypted } = await decryptSecret(encryptedValue, options)
  return parseSecretJson(decrypted, options)
}

/**
 * Parses an already-decrypted secret's JSON text, for callers that also need the text itself.
 * Non-JSON throws {@link SecretDecryptionError} (`malformed`), never `JSON.parse`'s error, which
 * quotes the start of its input.
 */
export function parseSecretJson(
  decrypted: string,
  options: { logFailure?: boolean } = {}
): unknown {
  try {
    return JSON.parse(decrypted)
  } catch {
    const error = new SecretDecryptionError('malformed')
    if (options.logFailure !== false) logDecryptionFailure(error)
    throw error
  }
}

function logDecryptionFailure(error: unknown): void {
  logger.error('Secret decryption failed', { reason: secretDecryptionReason(error) })
}

/**
 * Generates a secure random password
 * @param length - The length of the password (default: 24)
 * @returns A new secure password string
 */
export function generatePassword(length = 24): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789!@#$%^&*()_-+='
  let result = ''

  for (let i = 0; i < length; i++) {
    result += chars.charAt(randomInt(0, chars.length))
  }

  return result
}
