import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  type DecipherGCM,
  hkdfSync,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

/**
 * AES-256-GCM encryption primitive. Produces a self-contained string in the
 * format `iv:ciphertext:authTag` (all hex-encoded) that can be stored and
 * later passed directly to {@link decrypt}.
 *
 * @param plaintext - UTF-8 string to encrypt
 * @param key - 32-byte encryption key
 */
export async function encrypt(
  plaintext: string,
  key: Buffer
): Promise<{ encrypted: string; iv: string }> {
  assertKey(key)

  const iv = randomBytes(16)
  const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
  let encrypted = cipher.update(plaintext, 'utf8', 'hex')
  encrypted += cipher.final('hex')

  const authTag = cipher.getAuthTag()
  const ivHex = iv.toString('hex')

  return {
    encrypted: `${ivHex}:${encrypted}:${authTag.toString('hex')}`,
    iv: ivHex,
  }
}

/** Why a stored secret did not decrypt or open. Safe to log; never part of what users see. */
export type SecretDecryptionFailure = 'malformed' | 'wrong-key' | 'auth-failed' | 'key-unavailable'

/**
 * A stored secret that could not be decrypted or opened. Every cause carries the same message, so
 * a caller that shows, stores or logs `message` reveals nothing about why it failed; `reason` is
 * the safe category for logs. Wrong-key and tampered values both fail GCM authentication in the
 * legacy `iv:ciphertext:authTag` format, so only sealed envelopes, which name their key, report
 * `wrong-key`.
 */
export class SecretDecryptionError extends Error {
  readonly reason: SecretDecryptionFailure

  constructor(reason: SecretDecryptionFailure) {
    super('Stored secret could not be decrypted')
    this.name = 'SecretDecryptionError'
    this.reason = reason
  }
}

/** The safe log reason for a decryption failure; any other error counts as malformed input. */
export function secretDecryptionReason(error: unknown): SecretDecryptionFailure {
  return error instanceof SecretDecryptionError ? error.reason : 'malformed'
}

/**
 * AES-256-GCM decryption primitive. Expects input produced by {@link encrypt}
 * in the format `iv:ciphertext:authTag`. Throws {@link SecretDecryptionError}
 * when the key is unusable, the format is malformed, or the GCM auth tag does
 * not verify (tampered ciphertext, wrong key).
 */
export async function decrypt(encryptedValue: string, key: Buffer): Promise<{ decrypted: string }> {
  if (key.length !== 32) throw new SecretDecryptionError('key-unavailable')

  const parts = encryptedValue.split(':')
  const ivHex = parts[0]
  const authTagHex = parts[parts.length - 1]
  if (parts.length < 3 || !ivHex || !authTagHex) throw new SecretDecryptionError('malformed')
  const encrypted = parts.slice(1, -1).join(':')

  let decipher: DecipherGCM
  try {
    decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(ivHex, 'hex'), {
      authTagLength: 16,
    })
    decipher.setAuthTag(Buffer.from(authTagHex, 'hex'))
  } catch {
    throw new SecretDecryptionError('malformed')
  }

  try {
    return { decrypted: decipher.update(encrypted, 'hex', 'utf8') + decipher.final('utf8') }
  } catch {
    throw new SecretDecryptionError('auth-failed')
  }
}

function assertKey(key: Buffer): void {
  if (key.length !== 32) {
    throw new Error('Encryption key must be 32 bytes (256 bits)')
  }
}

const SEALED_PREFIX = 'enc:v1:'
const SEALED_IV_BYTES = 12
const SEALED_KEY_ID_BYTES = 4
const SEALED_ENVELOPE = /^enc:v1:([0-9a-f]{8}):([0-9a-f]{24}):((?:[0-9a-f]{2})*):([0-9a-f]{32})$/

interface SealingKeys {
  key: Buffer
  keyId: string
  cipherKey: Buffer
}

let cachedSealingKeys: SealingKeys | undefined

function deriveSealingKeys(key: Buffer): SealingKeys {
  const cached = cachedSealingKeys
  if (cached && cached.key.length === key.length && timingSafeEqual(cached.key, key)) return cached
  assertKey(key)
  const derive = (info: string, length: number) =>
    Buffer.from(hkdfSync('sha256', key, Buffer.alloc(0), `sim:sealed:v1:${info}`, length))
  cachedSealingKeys = {
    key: Buffer.from(key),
    keyId: derive('key-id', SEALED_KEY_ID_BYTES).toString('hex'),
    cipherKey: derive('cipher', 32),
  }
  return cachedSealingKeys
}

/**
 * Whether `value` is a 32-byte AES key written as 64 hex characters, the only format
 * `ENCRYPTION_KEY` and `API_ENCRYPTION_KEY` work in: decoding anything else as hex yields a
 * shorter key, which AES-256 rejects.
 */
export function isHexEncryptionKey(value: string | undefined): value is string {
  return value !== undefined && /^[0-9a-f]{64}$/i.test(value)
}

/** The non-secret id that envelopes sealed under `key` carry; safe to log. */
export function sealingKeyId(key: Buffer): string {
  return deriveSealingKeys(key).keyId
}

/** Whether `value` is an envelope produced by {@link seal}. */
export function isSealed(value: string): boolean {
  return SEALED_ENVELOPE.test(value)
}

/** The id of the key `value` was sealed under, or null when it is not an envelope. */
export function sealedKeyId(value: string): string | null {
  return SEALED_ENVELOPE.exec(value)?.[1] ?? null
}

/**
 * AES-256-GCM envelope, `enc:v1:<keyId>:<iv>:<ciphertext>:<authTag>` (hex). The IV is random, so
 * sealing the same plaintext twice gives different envelopes: compare opened values, never stored
 * ones. `context` is authenticated, so an envelope opens only under the context it was sealed for
 * (e.g. the column that stores it).
 */
export function seal(plaintext: string, key: Buffer, context: string): string {
  const { keyId, cipherKey } = deriveSealingKeys(key)
  const iv = randomBytes(SEALED_IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', cipherKey, iv, { authTagLength: 16 })
  cipher.setAAD(Buffer.from(context, 'utf8'))
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return `${SEALED_PREFIX}${keyId}:${iv.toString('hex')}:${ciphertext.toString('hex')}:${cipher.getAuthTag().toString('hex')}`
}

/**
 * Opens an envelope produced by {@link seal}. Throws {@link SecretDecryptionError} when the key is
 * unusable, the value is not a well-formed envelope, it was sealed under a different key, or it
 * fails GCM authentication (tampered, or sealed for another context).
 */
export function unseal(value: string, key: Buffer, context: string): string {
  if (key.length !== 32) throw new SecretDecryptionError('key-unavailable')
  const match = SEALED_ENVELOPE.exec(value)
  if (!match) throw new SecretDecryptionError('malformed')
  const [, keyId, ivHex, ciphertextHex, authTagHex] = match
  const keys = deriveSealingKeys(key)
  if (keyId !== keys.keyId) throw new SecretDecryptionError('wrong-key')
  const decipher = createDecipheriv('aes-256-gcm', keys.cipherKey, Buffer.from(ivHex, 'hex'), {
    authTagLength: 16,
  })
  decipher.setAAD(Buffer.from(context, 'utf8'))
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'))
  try {
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertextHex, 'hex')),
      decipher.final(),
    ]).toString('utf8')
  } catch {
    throw new SecretDecryptionError('auth-failed')
  }
}

/**
 * Whether `value` is an envelope that opens under `key` for `context`. A string with only an
 * envelope's shape (typed by someone, or sealed for another context or key) is not.
 */
export function isSealedFor(value: string, key: Buffer, context: string): boolean {
  if (!isSealed(value)) return false
  try {
    unseal(value, key, context)
    return true
  } catch {
    return false
  }
}

/**
 * A keyed digest of `data` (HMAC-SHA256, hex) under a key derived from `key` for `purpose`. Use it
 * where a stored hash covers values that may hold secrets: an unkeyed hash of a short secret can
 * be brute-forced offline by anyone who reads the database, a keyed one cannot without the key.
 * Each purpose derives its own key, so digests from different uses never match each other.
 */
export function keyedDigestHex(data: string, key: Buffer, purpose: string): string {
  return createHmac('sha256', digestKeyFor(key, purpose)).update(data, 'utf8').digest('hex')
}

/** Derived digest keys by purpose, for the one deployment key a process holds. */
const cachedDigestKeys = new Map<string, { key: Buffer; digestKey: Buffer }>()

function digestKeyFor(key: Buffer, purpose: string): Buffer {
  const cached = cachedDigestKeys.get(purpose)
  if (cached && cached.key.length === key.length && timingSafeEqual(cached.key, key)) {
    return cached.digestKey
  }
  assertKey(key)
  const digestKey = Buffer.from(
    hkdfSync('sha256', key, Buffer.alloc(0), `sim:digest:v1:${purpose}`, 32)
  )
  cachedDigestKeys.set(purpose, { key: Buffer.from(key), digestKey })
  return digestKey
}
