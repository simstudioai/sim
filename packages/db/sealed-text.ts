import { createLogger } from '@sim/logger'
import {
  isHexEncryptionKey,
  isSealed,
  seal,
  sealedKeyId,
  sealingKeyId,
  SecretDecryptionError,
  secretDecryptionReason,
  unseal,
} from '@sim/security/encryption'
import { toRecord } from '@sim/utils/object'
import { type AnyPgColumn, customType } from 'drizzle-orm/pg-core'

const logger = createLogger('SealedValue')

/** Operators read the key id and the sealing state from this report, so it logs at any configured level. */
const reportLogger = createLogger('SecretSealing', { enabled: true, logLevel: 'INFO' })

export const UNUSABLE_KEY_REASON = 'ENCRYPTION_KEY is not a 64-character hex key'

let reportedSealing = false

/** The deployment's `ENCRYPTION_KEY`, or null when it is not a 64-character hex string. */
export function readEncryptionKeyOrNull(): Buffer | null {
  const hex = process.env.ENCRYPTION_KEY
  return isHexEncryptionKey(hex) ? Buffer.from(hex, 'hex') : null
}

/** The deployment's `ENCRYPTION_KEY`; throws when it is not a 64-character hex string. */
export function readEncryptionKey(): Buffer {
  const key = readEncryptionKeyOrNull()
  if (!key) throw new Error('ENCRYPTION_KEY must be set to a 64-character hex string (32 bytes)')
  return key
}

/**
 * The key every sealed column seals writes with, or null without a usable `ENCRYPTION_KEY`. Writes
 * are then stored as given, which every process can still read, and the misconfiguration is
 * reported once instead of failing every write.
 */
export function writeSealingKey(): Buffer | null {
  const key = readEncryptionKeyOrNull()
  if (!key) reportSecretSealing()
  return key
}

/**
 * Logs once per process whether writes are sealed and the key id (never the key). An unusable key
 * is a warning: writes are stored as given and sealed values do not open.
 */
export function reportSecretSealing(): void {
  if (reportedSealing) return
  reportedSealing = true
  const key = readEncryptionKeyOrNull()
  if (!key) {
    reportLogger.warn(
      `Secret sealing: disabled (${UNUSABLE_KEY_REASON}); writes are stored as given and sealed values do not open`,
      { keyId: null }
    )
    return
  }
  reportLogger.info('Secret sealing: enabled', { keyId: sealingKeyId(key) })
}

/**
 * The context a sealed-text column authenticates its values with (`account.access_token`), read
 * from the column's own definition rather than rebuilt from its table, so an `alias()` of the
 * table or a later rename never changes it. Drizzle keeps the field config on the column's
 * `config`, which aliased columns share.
 */
export function sealedTextContext(column: AnyPgColumn): string {
  const context = toRecord(toRecord(Reflect.get(column, 'config')).fieldConfig).context
  if (typeof context !== 'string')
    throw new Error(`Column ${column.name} is not a sealed-text column`)
  return context
}

/** Seals `plaintext` for `context` with `ENCRYPTION_KEY`; an already sealed value is returned as is. */
export function sealText(plaintext: string, context: string): string {
  return isSealed(plaintext) ? plaintext : seal(plaintext, readEncryptionKey(), context)
}

/**
 * The key reads open sealed values with. Without a usable one, a read of a sealed value fails like
 * any other value that does not open: the generic {@link SecretDecryptionError}, logged by reason.
 */
export function readOpeningKey(): Buffer {
  const key = readEncryptionKeyOrNull()
  if (key) return key
  logger.error('Sealed value could not be opened', { reason: 'key-unavailable' })
  throw new SecretDecryptionError('key-unavailable')
}

/** Why a sealed value did not open, as safe log fields: the reason and the key id it names, never the value. */
export function unopenedValueDetails(error: unknown, envelope: string) {
  return {
    reason: secretDecryptionReason(error),
    keyId: sealedKeyId(envelope),
  }
}

/**
 * The plaintext of a stored value. A value that is not sealed is returned as stored: one written
 * before its column was sealed that the backfill has not reached, or one written while
 * `ENCRYPTION_KEY` was not a 64-character hex key. A sealed value that does not open throws
 * {@link SecretDecryptionError}, whose message is the same whatever the cause, and logs why.
 */
export function openText(stored: string, context: string): string {
  if (!isSealed(stored)) return stored
  const key = readOpeningKey()
  try {
    return unseal(stored, key, context)
  } catch (error) {
    logger.error('Sealed value could not be opened', {
      ...unopenedValueDetails(error, stored),
      context,
    })
    throw error
  }
}

/**
 * A `text` column whose values are sealed at rest (see `seal` in `@sim/security/encryption`) and
 * bound to `<table>.<column>`, so a sealed value cannot be moved to another column. Drizzle reads
 * return plaintext. Never compare the column in SQL: the same token can be stored in several forms.
 * Select the row under a lock and compare the plaintext (`check:sealed-columns` enforces this).
 */
export function sealedText(table: string, column: string) {
  const context = `${table}.${column}`
  return customType<{ data: string; driverData: string; config: { context: string } }>({
    dataType() {
      return 'text'
    },
    toDriver(value) {
      const key = isSealed(value) ? null : writeSealingKey()
      return key ? seal(value, key, context) : value
    },
    fromDriver(value) {
      return openText(value, context)
    },
  })(column, { context })
}
