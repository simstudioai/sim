import { type ScriptMigration, ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import { createLogger } from '@sim/logger'
import { decrypt, encrypt, isHexEncryptionKey } from '@sim/security/encryption'
import { getPostgresCancellationReason } from '@sim/utils/errors'
import type { Sql } from 'postgres'

const logger = createLogger('DeploymentPasswordEncryption', { enabled: true, logLevel: 'INFO' })

/** Tables whose `password` column the app reads with `decryptSecret`. */
export const PASSWORD_TABLES = ['chat', 'public_share'] as const

type PasswordTable = (typeof PASSWORD_TABLES)[number]

/**
 * The envelope `encrypt` writes: a 16-byte IV, the ciphertext and a 16-byte GCM tag, all hex. One
 * that does not open under this deployment's key was encrypted under another, never typed by a
 * person; any other value is a plaintext password.
 */
const ENVELOPE_SHAPE = /^[0-9a-f]{32}:(?:[0-9a-f]{2})*:[0-9a-f]{32}$/

interface PasswordEncryptionResult {
  scanned: number
  encrypted: number
  /** Envelopes that do not open under this deployment's key, left as they are. */
  foreignKey: number
}

interface StoredPassword {
  id: string
  password: string
}

async function isOwnEnvelope(stored: string, key: Buffer): Promise<boolean> {
  try {
    await decrypt(stored, key)
    return true
  } catch {
    return false
  }
}

/**
 * Encrypts the deployment passwords one table still holds in plaintext, written before passwords
 * were encrypted on save. The app opens every stored password with `decryptSecret`, so a plaintext
 * one fails every unlock; encrypting it restores the password its owner set. A value that opens
 * under `key` is left alone; one shaped like an envelope that does not open (encrypted under another
 * key) is counted and skipped, never encrypted a second time. Idempotent, and each row is rewritten
 * only while it still holds the value this pass read, so a concurrent password change wins. A dry
 * run counts what it would encrypt (`encrypted`) without writing.
 */
export async function encryptLegacyPasswords(
  sql: Sql,
  table: PasswordTable,
  key: Buffer,
  { batchSize = 200, dryRun = false }: { batchSize?: number; dryRun?: boolean } = {}
): Promise<PasswordEncryptionResult> {
  const result: PasswordEncryptionResult = { scanned: 0, encrypted: 0, foreignKey: 0 }
  let afterId = ''

  for (;;) {
    const rows = await sql<StoredPassword[]>`
      SELECT id, password FROM ${sql(table)}
      WHERE id > ${afterId} AND password IS NOT NULL
      ORDER BY id LIMIT ${batchSize}
    `
    if (rows.length === 0) break
    afterId = rows[rows.length - 1].id
    result.scanned += rows.length

    const changes: { id: string; stored: string; encrypted: string }[] = []
    for (const row of rows) {
      if (await isOwnEnvelope(row.password, key)) continue
      if (ENVELOPE_SHAPE.test(row.password)) {
        result.foreignKey += 1
        continue
      }
      const { encrypted } = await encrypt(row.password, key)
      changes.push({ id: row.id, stored: row.password, encrypted })
    }

    if (dryRun) {
      result.encrypted += changes.length
    } else if (changes.length > 0) {
      const updated = await sql.begin(async (tx) => {
        await tx`SELECT set_config('lock_timeout', '5s', true),
          set_config('statement_timeout', '30s', true)`
        return tx<{ id: string }[]>`
          UPDATE ${tx(table)} AS target
          SET password = change.encrypted
          FROM unnest(
            ${changes.map((change) => change.id)}::text[],
            ${changes.map((change) => change.stored)}::text[],
            ${changes.map((change) => change.encrypted)}::text[]
          ) AS change(id, stored, encrypted)
          WHERE target.id = change.id AND target.password = change.stored
          RETURNING target.id
        `
      })
      result.encrypted += updated.length
    }
  }

  return result
}

/** The lock and statement timeouts a batch sets on itself; either leaves the rest for the next run. */
const BATCH_TIMEOUTS = new Set(['lock_timeout', 'statement_timeout'])

/**
 * Encrypts legacy plaintext chat and public-share passwords during `migrate`. Defers, leaving itself
 * unrecorded, while the migrations container has no usable `ENCRYPTION_KEY` (the app cannot open
 * any password without one either) and when a batch times out on a lock, so a busy row never holds
 * up the upgrade; the next run finishes what this one left.
 */
export const encryptLegacyDeploymentPasswordsMigration: ScriptMigration = {
  name: '0039_encrypt_legacy_deployment_passwords',
  async up(sql) {
    const hex = process.env.ENCRYPTION_KEY
    if (!isHexEncryptionKey(hex)) {
      throw new ScriptMigrationDeferred('ENCRYPTION_KEY is not a 64-character hex key')
    }
    const key = Buffer.from(hex, 'hex')
    for (const table of PASSWORD_TABLES) {
      let result: PasswordEncryptionResult
      try {
        result = await encryptLegacyPasswords(sql, table, key)
      } catch (error) {
        const reason = getPostgresCancellationReason(error)
        if (!reason || !BATCH_TIMEOUTS.has(reason)) throw error
        throw new ScriptMigrationDeferred(`a ${table} password batch hit its ${reason}`)
      }
      if (result.foreignKey > 0) {
        logger.warn('Passwords encrypted under another key were left as they are', {
          table,
          ...result,
        })
      }
      logger.info('Legacy password encryption finished', { table, ...result })
    }
  },
}
