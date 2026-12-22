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
import { getTableColumns, type SQL, sql } from 'drizzle-orm'
import { type AnyPgColumn, customType, type PgTable } from 'drizzle-orm/pg-core'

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

function readContext(column: unknown): string | null {
  const { context } = toRecord(toRecord(toRecord(column).config).fieldConfig)
  return typeof context === 'string' ? context : null
}

/**
 * The context a sealed-text column authenticates its values with (`account.access_token`), read
 * from the column's own definition rather than rebuilt from its table, so an `alias()` of the
 * table or a later rename never changes it. Drizzle keeps the field config on the column's
 * `config`, which aliased columns share.
 */
export function sealedTextContext(column: AnyPgColumn): string {
  const context = readContext(column)
  if (context === null) throw new Error(`Column ${column.name} is not a sealed-text column`)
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

function openSealedText(stored: string, context: string): string {
  if (!isSealed(stored)) return stored
  const key = readEncryptionKeyOrNull()
  if (!key) throw new SecretDecryptionError('key-unavailable')
  return unseal(stored, key, context)
}

/**
 * The plaintext of a stored value, which is either sealed or written before sealing was enabled. A
 * sealed value that does not open throws {@link SecretDecryptionError}, whose message is the same
 * whatever the cause, and logs why.
 */
export function openText(stored: string, context: string): string {
  try {
    return openSealedText(stored, context)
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

/**
 * What {@link readableText} reads a stored value that does not open as. A symbol, so it can never
 * be sent as a token, stored back over the value, or mistaken for an absent one.
 */
export const UNREADABLE_TEXT: unique symbol = Symbol('unreadable sealed text')

export type ReadableText = string | typeof UNREADABLE_TEXT | null

/** `open`'s result, or `replacement` for a value that does not open. */
function openOr<T>(open: () => string, replacement: T): string | T {
  try {
    return open()
  } catch (error) {
    if (error instanceof SecretDecryptionError) return replacement
    throw error
  }
}

/**
 * Selects a sealed-text column so that a value that does not open reads as {@link UNREADABLE_TEXT}
 * instead of failing the whole query. Selecting the column itself throws, which is right wherever
 * the caller has no answer for an unreadable value. Each one is logged as {@link openText} does,
 * unless a read over many rows passes `log: false` to log its own summary.
 */
export function readableText(column: AnyPgColumn, { log = true } = {}): SQL<ReadableText> {
  const open = log ? openText : openSealedText
  return sql<ReadableText>`${column}`.mapWith((stored: string) =>
    openOr(() => open(stored, sealedTextContext(column)), UNREADABLE_TEXT)
  )
}

/**
 * `table` with its sealed-text columns reading a value that does not open as null (still logged),
 * for a library that runs its own selects and knows only text or null. Covers whole-row reads,
 * `returning()`, single columns taken from the result, and its aliases; not `db.query`, which reads
 * through the client's own schema. Writes are unchanged, so the stored value survives until a
 * caller replaces it: never write a row read here back whole.
 */
export function withUnreadableAsNull<T extends PgTable>(table: T): T {
  const columns = Object.fromEntries(
    Object.entries<AnyPgColumn>(getTableColumns(table)).map(([name, column]) => {
      const context = readContext(column)
      if (context === null) return [name, column]
      const mapFromDriverValue = (stored: string) => openOr(() => openText(stored, context), null)
      return [name, Object.assign(Object.create(column), { mapFromDriverValue })]
    })
  )
  return Object.assign(Object.create(table), columns, { [Symbol.for('drizzle:Columns')]: columns })
}
