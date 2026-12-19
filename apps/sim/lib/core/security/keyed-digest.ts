import { readEncryptionKeyOrNull } from '@sim/db/sealed-text'
import { keyedDigestHex } from '@sim/security/encryption'
import { sha256Hex } from '@sim/security/hash'

/**
 * Digest purposes. Each derives its own key from `ENCRYPTION_KEY`, so a digest from one use never
 * matches another's.
 */
export type KeyedDigestPurpose =
  | 'webhook-registration'
  | 'execution-snapshot'
  | 'deployment-request'
  | 'workspace-operation'

/** The digest to store for some data, and the one older rows store, for lookups to accept. */
export interface StoredDigest {
  /** The digest to write. */
  value: string
  /** The unkeyed sha256 rows written before digests were keyed store, or null when that is `value`. */
  alternate: string | null
}

/**
 * The digest a stored hash over values that may hold a typed secret uses: keyed (HMAC-SHA256 under
 * a key derived from `ENCRYPTION_KEY`), since an unkeyed hash of a short secret can be brute-forced
 * from a database read. The unkeyed sha256 earlier releases stored is returned too, so a lookup
 * still matches their rows. Never throws: without a usable key the digest is the unkeyed one.
 */
export function storedDigest(data: string, purpose: KeyedDigestPurpose): StoredDigest {
  const unkeyed = sha256Hex(data)
  const key = readEncryptionKeyOrNull()
  return key
    ? { value: keyedDigestHex(data, key, purpose), alternate: unkeyed }
    : { value: unkeyed, alternate: null }
}
