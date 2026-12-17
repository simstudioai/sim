import { workflowSecretSealingDisabledReason } from '@sim/db/sealed-json'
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

/** The digest to store for some data, and the one its other form stores, for lookups to accept. */
export interface StoredDigest {
  /** The digest to write. */
  value: string
  /** The same data's digest in the other form (keyed or unkeyed), or null when there is none. */
  alternate: string | null
}

/**
 * The digest a stored hash over values that may hold a typed secret uses. While workflow secrets
 * are sealed (`ENCRYPT_WORKFLOW_SECRETS`), it is keyed (HMAC-SHA256 under a key derived from
 * `ENCRYPTION_KEY`), since an unkeyed hash of a short secret can be brute-forced from a database
 * read; otherwise it is the unkeyed sha256 earlier releases stored, byte for byte. The other form is
 * returned too, so a lookup matches rows written either way and turning sealing on or off never
 * orphans one. Never throws: without a usable key there is no keyed form.
 */
export function storedDigest(data: string, purpose: KeyedDigestPurpose): StoredDigest {
  const unkeyed = sha256Hex(data)
  const key = readEncryptionKeyOrNull()
  const keyed = key ? keyedDigestHex(data, key, purpose) : null
  if (keyed && workflowSecretSealingDisabledReason() === null) {
    return { value: keyed, alternate: unkeyed }
  }
  return { value: unkeyed, alternate: keyed }
}
