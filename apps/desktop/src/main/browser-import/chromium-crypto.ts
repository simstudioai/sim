import { execFile } from 'node:child_process'
import { createDecipheriv, createHash, pbkdf2Sync } from 'node:crypto'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import { ImportFailure } from '@/main/browser-import/types'

/**
 * Chrome's macOS value encryption (Chromium's `OSCrypt`, scheme `v10`).
 *
 * The key is derived from a random password Chrome stores in the login
 * Keychain. Sim reads it in-process through the native `keychain` addon, so
 * macOS applies its own Keychain ACL to Sim itself: the user gets the standard
 * "allow access" prompt naming Sim, and "Always Allow" trusts only Sim. A
 * denial is a hard failure here. Nothing in this module weakens or works
 * around that check.
 *
 * On Windows this scheme does not apply: Chrome's App-Bound Encryption is
 * designed to stop other applications decrypting profile data, and the
 * importer deliberately does not attempt it.
 */

const logger = createLogger('DesktopBrowserImportKeychain')

const execFileAsync = promisify(execFile)

/** Fixed Chromium `OSCrypt` parameters for macOS. */
const KEY_SALT = 'saltysalt'
const KEY_ITERATIONS = 1003
const KEY_LENGTH = 16
/** Chromium uses 16 spaces as the IV rather than a per-value nonce. */
const INITIALIZATION_VECTOR = Buffer.alloc(16, 0x20)
const V10_PREFIX = Buffer.from('v10')
const AES_BLOCK_SIZE = 16
/** Length of the SHA-256(domain) modern Chrome prepends to cookie plaintext. */
const DOMAIN_HASH_LENGTH = 32

/**
 * The user could sit on the Keychain prompt for a while, so this is a
 * safety net against a wedged read, not a UI deadline.
 */
const KEYCHAIN_TIMEOUT_MS = 120_000

/** `security` exits with the low byte of `errSecItemNotFound` (-25300). */
const SECURITY_ITEM_NOT_FOUND_EXIT_CODE = 44

type NativeKeychainRead =
  | { status: 'found'; password: string }
  | { status: 'missing' | 'denied' | 'failed'; code: number }

interface NativeKeychainBridge {
  readGenericPassword: (service: string, account: string) => Promise<NativeKeychainRead>
}

interface KeychainRuntime {
  /** Loads the in-process Keychain addon; throws when it is not built. */
  loadNative: () => unknown
  /** Development fallback: resolves `security -w` stdout, rejects with its exit code. */
  readWithSecurityTool: (service: string, account: string) => Promise<string>
}

const nativeRuntime: KeychainRuntime = {
  loadNative: () => require(join(__dirname, 'native', 'keychain.node')),
  readWithSecurityTool: async (service, account) => {
    const { stdout } = await execFileAsync(
      '/usr/bin/security',
      ['find-generic-password', '-w', '-s', service, '-a', account],
      { timeout: KEYCHAIN_TIMEOUT_MS, maxBuffer: 64 * 1024 }
    )
    return stdout
  },
}

function isNativeKeychainBridge(value: unknown): value is NativeKeychainBridge {
  return isRecordLike(value) && typeof value.readGenericPassword === 'function'
}

function loadNativeKeychain(runtime: KeychainRuntime): NativeKeychainBridge | null {
  try {
    const bridge = runtime.loadNative()
    if (isNativeKeychainBridge(bridge)) return bridge
    logger.warn('Native Keychain addon has an invalid interface')
  } catch (error) {
    logger.warn('Native Keychain addon is unavailable', { error: getErrorMessage(error) })
  }
  return null
}

/**
 * Rejects once the read outlives `KEYCHAIN_TIMEOUT_MS`. The native read cannot
 * be cancelled, so a late result is dropped unread.
 */
async function withDeadline<T>(read: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Keychain read timed out')), KEYCHAIN_TIMEOUT_MS)
  })
  try {
    return await Promise.race([read, deadline])
  } finally {
    clearTimeout(timer)
  }
}

function itemMissing(): ImportFailure {
  return new ImportFailure('keychain-item-missing', 'The Safe Storage item does not exist.')
}

function usablePassword(password: string): string | null {
  const trimmed = password.trim()
  return trimmed.length > 0 ? trimmed : null
}

/**
 * The Safe Storage password for one browser's Keychain item, or null when the
 * user refused access. A missing item throws `keychain-item-missing` instead:
 * no prompt will ever grant it, so asking the user to allow one again is wrong.
 *
 * Each browser names its own item (`Arc Safe Storage`, `Brave Safe Storage`,
 * and so on), so the item is passed in rather than guessed at: asking for the
 * wrong one would prompt the user about a browser they did not choose.
 *
 * The `security` tool is only a fallback for when the native addon cannot
 * load (development without a native build). A denial from the addon never
 * falls back: that would prompt again, for a binary every process can run.
 *
 * The return value is a secret. It must never be logged, persisted, or sent
 * anywhere. Callers should derive a key and drop the reference immediately.
 */
export async function readSafeStoragePassword(
  item: { service: string; account: string },
  runtime: KeychainRuntime = nativeRuntime
): Promise<string | null> {
  const bridge = loadNativeKeychain(runtime)
  if (bridge) {
    let read: NativeKeychainRead
    try {
      read = await withDeadline(bridge.readGenericPassword(item.service, item.account))
    } catch (error) {
      logger.warn('Native Keychain read failed', { error: getErrorMessage(error) })
      return null
    }
    if (read.status === 'found') return usablePassword(read.password)
    if (read.status === 'missing') throw itemMissing()
    if (read.status === 'failed') logger.warn('Keychain read failed', { status: read.code })
    return null
  }
  try {
    return usablePassword(await runtime.readWithSecurityTool(item.service, item.account))
  } catch (error) {
    if (isRecordLike(error) && error.code === SECURITY_ITEM_NOT_FOUND_EXIT_CODE) {
      throw itemMissing()
    }
    // Access denied, or the read failed. Fail closed.
    return null
  }
}

/** Derives the AES-128 key. The result is key material — zero it after use. */
export function deriveEncryptionKey(safeStoragePassword: string): Buffer {
  return pbkdf2Sync(safeStoragePassword, KEY_SALT, KEY_ITERATIONS, KEY_LENGTH, 'sha1')
}

/**
 * Strips Chromium's PKCS#7 padding, tolerating values that carry none.
 *
 * A wrong key usually surfaces here or as mojibake rather than as a thrown
 * error, which is why the caller treats an implausible result as a failed
 * decrypt rather than trusting it.
 */
function stripPkcs7Padding(plaintext: Buffer): Buffer {
  const padding = plaintext.at(-1)
  if (padding === undefined || padding === 0 || padding > AES_BLOCK_SIZE) return plaintext
  if (padding > plaintext.length) return plaintext
  return plaintext.subarray(0, plaintext.length - padding)
}

/**
 * Removes the SHA-256(domain) prefix modern Chrome binds to cookie plaintext,
 * but only after confirming the prefix really is that hash.
 *
 * Verifying rather than blindly dropping 32 bytes is what makes this work
 * across Chrome versions: profiles written before domain binding have no
 * prefix, and cutting one off them would silently corrupt every value.
 */
function stripVerifiedDomainHash(plaintext: Buffer, hostKey: string): Buffer {
  if (plaintext.length < DOMAIN_HASH_LENGTH) return plaintext
  const prefix = plaintext.subarray(0, DOMAIN_HASH_LENGTH)
  const bareHost = hostKey.replace(/^\./, '')
  for (const candidate of [hostKey, bareHost, `.${bareHost}`]) {
    if (createHash('sha256').update(candidate).digest().equals(prefix)) {
      return plaintext.subarray(DOMAIN_HASH_LENGTH)
    }
  }
  return plaintext
}

export interface DecryptOptions {
  /**
   * The row's `host_key`. Supply it for cookies so a domain-bound prefix can
   * be recognised and removed; omit it for values that carry no prefix.
   */
  domain?: string
}

/**
 * Decrypts one `v10` value, or returns null when the blob is not a supported
 * scheme or does not decrypt to usable text.
 *
 * Never throws: a single unreadable row must not abort an import, and the
 * caller counts failures instead. A null is also how a `v20`/app-bound value
 * surfaces, which is the signal that this profile needs a different path
 * rather than a weaker one.
 */
export function decryptChromiumValue(
  encrypted: Buffer,
  key: Buffer,
  { domain }: DecryptOptions = {}
): string | null {
  const body = encrypted.subarray(V10_PREFIX.length)
  if (
    encrypted.length <= V10_PREFIX.length ||
    !encrypted.subarray(0, V10_PREFIX.length).equals(V10_PREFIX) ||
    body.length % AES_BLOCK_SIZE !== 0
  ) {
    return null
  }
  try {
    const decipher = createDecipheriv('aes-128-cbc', key, INITIALIZATION_VECTOR)
    decipher.setAutoPadding(false)
    let plaintext = stripPkcs7Padding(Buffer.concat([decipher.update(body), decipher.final()]))
    if (domain !== undefined) {
      plaintext = stripVerifiedDomainHash(plaintext, domain)
    }
    const value = plaintext.toString('utf8')
    // A wrong key decrypts to bytes that are not a cookie value. Rejecting
    // replacement characters and control bytes keeps that garbage out of the
    // browser profile instead of storing it as a live cookie.
    return value.includes('\uFFFD') || /[\u0000-\u001F\u007F]/.test(value) ? null : value
  } catch {
    return null
  }
}
