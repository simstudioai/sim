import {
  encryptLegacyDeploymentPasswordsMigration,
  encryptLegacyPasswords,
} from '@sim/db/script-migrations/0039_encrypt_legacy_deployment_passwords'
import { runScriptMigrations } from '@sim/db/script-migrations/index'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { decrypt, encrypt } from '@sim/security/encryption'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql } from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const KEY_HEX = 'b'.repeat(64)
const KEY = Buffer.from(KEY_HEX, 'hex')
const OTHER_KEY = Buffer.from('c'.repeat(64), 'hex')

interface StoredRow {
  id: string
  password: string | null
}

/** Copies the chat and public_share tables into an isolated disposable schema. */
describe('encrypting legacy deployment passwords in PostgreSQL', () => {
  let sql: Sql
  let admin: Sql
  const schemaName = `password_encryption_${generateId().replaceAll('-', '')}`

  beforeAll(async () => {
    admin = postgres(databaseUrl, { max: 1, onnotice: () => undefined })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    for (const table of ['chat', 'public_share']) {
      await admin.unsafe(`CREATE TABLE "${schemaName}"."${table}" (LIKE public."${table}")`)
      const required = await admin<{ column_name: string }[]>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = ${schemaName} AND table_name = ${table}
          AND is_nullable = 'NO' AND column_name <> 'id'`
      for (const { column_name } of required) {
        await admin.unsafe(
          `ALTER TABLE "${schemaName}"."${table}" ALTER COLUMN "${column_name}" DROP NOT NULL`
        )
      }
    }
    sql = postgres(databaseUrl, {
      max: 2,
      connection: { search_path: schemaName },
      onnotice: () => undefined,
    })
  })

  afterAll(async () => {
    await sql?.end()
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end()
    }
  })

  beforeEach(async () => {
    await sql`TRUNCATE chat, public_share`
  })

  async function insertChat(password: string | null, authType = 'password') {
    const id = generateId()
    await sql`INSERT INTO chat (id, auth_type, password) VALUES (${id}, ${authType}, ${password})`
    return id
  }

  async function storedPassword(table: 'chat' | 'public_share', id: string) {
    const [row] = await sql<StoredRow[]>`SELECT id, password FROM ${sql(table)} WHERE id = ${id}`
    return row.password
  }

  async function opened(stored: string | null) {
    if (stored === null) return null
    return (await decrypt(stored, KEY)).decrypted
  }

  it('encrypts plaintext passwords across batches so the reader opens what was typed', async () => {
    const passwords = ['hunter2', 'abc12', 'dead:beef:cafebabe', 'x'.repeat(40), 'ünïcødé']
    const ids = await Promise.all(passwords.map((password) => insertChat(password)))
    const leftover = await insertChat('left-on-a-public-chat', 'public')

    const result = await encryptLegacyPasswords(sql, 'chat', KEY, { batchSize: 2 })

    expect(result).toEqual({ scanned: 6, encrypted: 6, foreignKey: 0 })
    for (const [index, id] of ids.entries()) {
      expect(await opened(await storedPassword('chat', id))).toBe(passwords[index])
    }
    expect(await opened(await storedPassword('chat', leftover))).toBe('left-on-a-public-chat')
  })

  it('leaves passwords already encrypted under the key exactly as stored, so a rerun is a no-op', async () => {
    const { encrypted } = await encrypt('already-safe', KEY)
    const presealed = await insertChat(encrypted)
    const plain = await insertChat('plain')
    const noPassword = await insertChat(null, 'public')

    await encryptLegacyPasswords(sql, 'chat', KEY)
    const afterFirst = await storedPassword('chat', plain)
    const rerun = await encryptLegacyPasswords(sql, 'chat', KEY)

    expect(await storedPassword('chat', presealed)).toBe(encrypted)
    expect(await storedPassword('chat', plain)).toBe(afterFirst)
    expect(await storedPassword('chat', noPassword)).toBeNull()
    expect(rerun).toEqual({ scanned: 2, encrypted: 0, foreignKey: 0 })
  })

  it('counts and skips a password encrypted under another key instead of encrypting it again', async () => {
    const { encrypted: foreign } = await encrypt('other-deployment', OTHER_KEY)
    const id = await insertChat(foreign)

    const result = await encryptLegacyPasswords(sql, 'chat', KEY)

    expect(result).toEqual({ scanned: 1, encrypted: 0, foreignKey: 1 })
    expect(await storedPassword('chat', id)).toBe(foreign)
  })

  it('does not overwrite a password changed after the pass read it', async () => {
    const id = await insertChat('stale')
    const { encrypted: replacement } = await encrypt('set-meanwhile', KEY)
    /** Changes the row between the pass's read and its write, as a concurrent save would. */
    const racing = new Proxy(sql, {
      get(target, property, receiver) {
        if (property !== 'begin') return Reflect.get(target, property, receiver)
        return async (...args: Parameters<Sql['begin']>) => {
          await target`UPDATE chat SET password = ${replacement} WHERE id = ${id}`
          return Reflect.apply(target.begin, target, args)
        }
      },
    })

    const result = await encryptLegacyPasswords(racing, 'chat', KEY)

    expect(result.encrypted).toBe(0)
    expect(await storedPassword('chat', id)).toBe(replacement)
  })

  describe('during migrate', () => {
    const MIGRATION = encryptLegacyDeploymentPasswordsMigration.name

    beforeEach(async () => {
      await sql`DROP TABLE IF EXISTS script_migrations`
      await sql`CREATE TABLE script_migrations (
        name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`
    })

    afterEach(() => {
      vi.unstubAllEnvs()
    })

    async function migrate() {
      await runScriptMigrations(sql, [encryptLegacyDeploymentPasswordsMigration])
    }

    async function isRecorded() {
      const rows = await sql`SELECT 1 FROM script_migrations WHERE name = ${MIGRATION}`
      return rows.length > 0
    }

    it('encrypts chat and public share passwords, then records itself', async () => {
      vi.stubEnv('ENCRYPTION_KEY', KEY_HEX)
      const chatId = await insertChat('chat-secret')
      const shareId = generateId()
      await sql`INSERT INTO public_share (id, auth_type, password)
        VALUES (${shareId}, 'password', 'share-secret')`

      await migrate()

      expect(await opened(await storedPassword('chat', chatId))).toBe('chat-secret')
      expect(await opened(await storedPassword('public_share', shareId))).toBe('share-secret')
      expect(await isRecorded()).toBe(true)
    })

    it('stays pending when a batch waits out its lock timeout, and finishes on the next run', async () => {
      vi.stubEnv('ENCRYPTION_KEY', KEY_HEX)
      const id = await insertChat('locked-by-a-save')
      const holder = postgres(databaseUrl, {
        max: 1,
        connection: { search_path: schemaName },
        onnotice: () => undefined,
      })
      const released = createDeferred<void>()
      const locked = createDeferred<void>()
      const holding = holder.begin(async (tx) => {
        await tx`SELECT 1 FROM chat WHERE id = ${id} FOR UPDATE`
        locked.resolve()
        await released.promise
      })
      try {
        await locked.promise
        await migrate()

        expect(await storedPassword('chat', id)).toBe('locked-by-a-save')
        expect(await isRecorded()).toBe(false)
      } finally {
        released.resolve()
        await holding
        await holder.end()
      }

      await migrate()

      expect(await opened(await storedPassword('chat', id))).toBe('locked-by-a-save')
      expect(await isRecorded()).toBe(true)
    })

    it.each([
      { name: 'unset', value: undefined },
      { name: 'not hex', value: 'z'.repeat(64) },
    ])(
      'stays pending without touching a password while ENCRYPTION_KEY is $name',
      async ({ value }) => {
        vi.stubEnv('ENCRYPTION_KEY', value)
        const id = await insertChat('still-plain')

        await migrate()

        expect(await storedPassword('chat', id)).toBe('still-plain')
        expect(await isRecorded()).toBe(false)

        vi.stubEnv('ENCRYPTION_KEY', KEY_HEX)
        await migrate()

        expect(await opened(await storedPassword('chat', id))).toBe('still-plain')
        expect(await isRecorded()).toBe(true)
      }
    )
  })
})
