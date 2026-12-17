import {
  createCipheriv,
  createDecipheriv,
  createHmac,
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

/**
 * AES-256-GCM decryption primitive. Expects input produced by {@link encrypt}
 * in the format `iv:ciphertext:authTag`. Throws when the format is malformed
 * or when the GCM auth tag does not verify (tampered ciphertext, wrong key).
 */
export async function decrypt(encryptedValue: string, key: Buffer): Promise<{ decrypted: string }> {
  assertKey(key)

  const parts = encryptedValue.split(':')
  if (parts.length < 3) {
    throw new Error('Invalid encrypted value format. Expected "iv:encrypted:authTag"')
  }

  const ivHex = parts[0]
  const authTagHex = parts[parts.length - 1]
  const encrypted = parts.slice(1, -1).join(':')

  if (!ivHex || !authTagHex) {
    throw new Error('Invalid encrypted value format. Expected "iv:encrypted:authTag"')
  }

  const iv = Buffer.from(ivHex, 'hex')
  const authTag = Buffer.from(authTagHex, 'hex')

  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 })
  decipher.setAuthTag(authTag)

  let decrypted = decipher.update(encrypted, 'hex', 'utf8')
  decrypted += decipher.final('utf8')

  return { decrypted }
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
 * Opens an envelope produced by {@link seal}. Throws when the value is not a well-formed envelope,
 * was sealed under a different key or context, or fails GCM authentication.
 */
export function unseal(value: string, key: Buffer, context: string): string {
  const match = SEALED_ENVELOPE.exec(value)
  if (!match) throw new Error('Value is not a sealed envelope')
  const [, keyId, ivHex, ciphertextHex, authTagHex] = match
  const keys = deriveSealingKeys(key)
  if (keyId !== keys.keyId) throw new Error('Sealed envelope was sealed under a different key')
  const decipher = createDecipheriv('aes-256-gcm', keys.cipherKey, Buffer.from(ivHex, 'hex'), {
    authTagLength: 16,
  })
  decipher.setAAD(Buffer.from(context, 'utf8'))
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'))
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextHex, 'hex')),
    decipher.final(),
  ]).toString('utf8')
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
