import { isHexEncryptionKey, keyedDigestHex } from '@sim/security/encryption'
import { env } from '@/lib/core/config/env'

/**
 * Digest purposes. Each derives its own key from `ENCRYPTION_KEY`, so a digest from one use never
 * matches another's.
 */
export type KeyedDigestPurpose =
  | 'webhook-registration'
  | 'execution-snapshot'
  | 'deployment-request'

/**
 * A keyed digest (HMAC-SHA256, hex) of `data` for `purpose`, for a stored hash over values that may
 * hold a typed secret: an unkeyed hash of a short secret can be brute-forced offline from a
 * database read, a keyed one cannot without `ENCRYPTION_KEY`.
 */
export function keyedDigest(data: string, purpose: KeyedDigestPurpose): string {
  const hex = env.ENCRYPTION_KEY
  if (!isHexEncryptionKey(hex)) {
    throw new Error('ENCRYPTION_KEY must be set to a 64-character hex string (32 bytes)')
  }
  return keyedDigestHex(data, Buffer.from(hex, 'hex'), purpose)
}
