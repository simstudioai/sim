import { sealIdTokensAndInboxSecretsMigration } from '@sim/db/script-migrations/0040_seal_id_tokens_and_inbox_secrets'
import { sealWebhookConfigsMigration } from '@sim/db/script-migrations/0041_seal_webhook_configs'
import { runScriptMigrations } from '@sim/db/script-migrations/index'
import { SEALED_READER_RELEASE_MIGRATION } from '@sim/db/script-migrations/sealing'
import { backfillSealedTextColumn, ID_TOKEN_COLUMN } from '@sim/db/sealed-text-backfill'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { seal, unseal } from '@sim/security/encryption'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql } from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const KEY_HEX = 'a'.repeat(64)
const KEY = Buffer.from(KEY_HEX, 'hex')
const OTHER_KEY = Buffer.from('2'.repeat(64), 'hex')
const TABLES = ['account', 'mothership_inbox_webhook', 'webhook'] as const

/** The id token, inbox secret and webhook config backfills against an isolated schema copy. */
describe('sealing id tokens, inbox secrets and webhook configs during migrate', () => {
  let sql: Sql
  let admin: Sql
  const schemaName = `sealed_migrate_${generateId().replaceAll('-', '')}`

  beforeAll(async () => {
    admin = postgres(databaseUrl, { max: 1, onnotice: () => undefined })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    for (const table of TABLES) {
      await admin.unsafe(
        `CREATE TABLE "${schemaName}"."${table}" (LIKE public."${table}" INCLUDING DEFAULTS)`
      )
      const required = await admin<{ column_name: string }[]>`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = ${schemaName} AND table_name = ${table}
          AND is_nullable = 'NO' AND column_default IS NULL AND column_name <> 'id'`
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
    vi.stubEnv('ENCRYPTION_KEY', KEY_HEX)
    vi.stubEnv('ENCRYPT_ACCOUNT_TOKENS', undefined)
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', undefined)
    await sql.unsafe(`TRUNCATE ${TABLES.join(', ')}`)
    await sql`DROP TABLE IF EXISTS script_migrations`
    await sql`CREATE TABLE script_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  /** Records the reader release's migration as applied `age` ago. */
  async function readerReleaseMigrated(age: string) {
    await sql`INSERT INTO script_migrations (name, applied_at)
      VALUES (${SEALED_READER_RELEASE_MIGRATION}, now() - ${age}::interval)`
  }

  async function insertAccount(providerId: string, idToken: string | null) {
    const id = generateId()
    await sql`INSERT INTO account (id, account_id, provider_id, user_id, id_token, created_at, updated_at)
      VALUES (${id}, 'a', ${providerId}, 'u', ${idToken}, now(), now())`
    return id
  }

  async function accountRow(id: string) {
    const [row] = await sql<{ id_token: string | null; tenant_domain: string | null }[]>`
      SELECT id_token, tenant_domain FROM account WHERE id = ${id}`
    return row
  }

  async function recorded(name: string) {
    return (await sql`SELECT 1 FROM script_migrations WHERE name = ${name}`).length > 0
  }

  it('records Shopify domains and seals id tokens and inbox secrets after the reader rollout', async () => {
    await readerReleaseMigrated('2 hours')
    const shop = await insertAccount('shopify', 'My-Shop.myshopify.com')
    const google = await insertAccount('google', 'header.claims.signature')
    const inbox = generateId()
    await sql`INSERT INTO mothership_inbox_webhook (id, secret) VALUES (${inbox}, 'whsec_plain')`

    await runScriptMigrations(sql, [sealIdTokensAndInboxSecretsMigration])

    const shopRow = await accountRow(shop)
    const googleRow = await accountRow(google)
    const [inboxRow] = await sql`SELECT secret FROM mothership_inbox_webhook WHERE id = ${inbox}`
    expect(shopRow.tenant_domain).toBe('my-shop.myshopify.com')
    expect(unseal(shopRow.id_token as string, KEY, 'account.id_token')).toBe(
      'My-Shop.myshopify.com'
    )
    expect(unseal(googleRow.id_token as string, KEY, 'account.id_token')).toBe(
      'header.claims.signature'
    )
    expect(unseal(inboxRow.secret, KEY, 'mothership_inbox_webhook.secret')).toBe('whsec_plain')
    expect(await recorded(sealIdTokensAndInboxSecretsMigration.name)).toBe(true)
  })

  it('records Shopify domains but stays pending within the reader rollout grace', async () => {
    await readerReleaseMigrated('5 minutes')
    const shop = await insertAccount('shopify', 'shop.myshopify.com')

    await runScriptMigrations(sql, [sealIdTokensAndInboxSecretsMigration])

    expect(await accountRow(shop)).toEqual({
      id_token: 'shop.myshopify.com',
      tenant_domain: 'shop.myshopify.com',
    })
    expect(await recorded(sealIdTokensAndInboxSecretsMigration.name)).toBe(false)
  })

  it('stays pending while the reader release has not migrated here at all', async () => {
    const id = await insertAccount('google', 'header.claims.signature')

    await runScriptMigrations(sql, [sealIdTokensAndInboxSecretsMigration])

    expect((await accountRow(id)).id_token).toBe('header.claims.signature')
    expect(await recorded(sealIdTokensAndInboxSecretsMigration.name)).toBe(false)
  })

  it('stops a text pass at its deadline without finishing', async () => {
    await insertAccount('google', 'token-x')
    await insertAccount('google', 'token-y')

    const result = await backfillSealedTextColumn(sql, ID_TOKEN_COLUMN, {
      mode: 'seal',
      key: KEY,
      batchSize: 1,
      deadline: 0,
    })

    expect(result).toMatchObject({ scanned: 1, done: false })
  })

  it('stays pending without sealing while ENCRYPT_ACCOUNT_TOKENS opts out', async () => {
    await readerReleaseMigrated('2 hours')
    vi.stubEnv('ENCRYPT_ACCOUNT_TOKENS', 'false')
    const id = await insertAccount('google', 'header.claims.signature')

    await runScriptMigrations(sql, [sealIdTokensAndInboxSecretsMigration])

    expect((await accountRow(id)).id_token).toBe('header.claims.signature')
    expect(await recorded(sealIdTokensAndInboxSecretsMigration.name)).toBe(false)
  })

  it('unseals id tokens back to plaintext, skips another key, and lets a concurrent writer win', async () => {
    const sealedHere = await insertAccount('google', 'token-a')
    const foreign = seal('token-b', OTHER_KEY, 'account.id_token')
    const sealedElsewhere = await insertAccount('google', foreign)
    await backfillSealedTextColumn(sql, ID_TOKEN_COLUMN, { mode: 'seal', key: KEY })

    const unsealed = await backfillSealedTextColumn(sql, ID_TOKEN_COLUMN, {
      mode: 'unseal',
      key: KEY,
    })
    expect(unsealed).toMatchObject({ updated: 1, foreignKey: 1 })
    expect((await accountRow(sealedHere)).id_token).toBe('token-a')
    expect((await accountRow(sealedElsewhere)).id_token).toBe(foreign)

    const racing = new Proxy(sql, {
      get(target, property, receiver) {
        if (property !== 'begin') return Reflect.get(target, property, receiver)
        return async (...args: Parameters<Sql['begin']>) => {
          await target`UPDATE account SET id_token = 'rotated' WHERE id = ${sealedHere}`
          return Reflect.apply(target.begin, target, args)
        }
      },
    })
    const raced = await backfillSealedTextColumn(racing, ID_TOKEN_COLUMN, {
      mode: 'seal',
      key: KEY,
    })
    expect(raced.updated).toBe(0)
    expect((await accountRow(sealedHere)).id_token).toBe('rotated')
  })

  it('seals an envelope that does not open for its column instead of keeping it', async () => {
    const moved = seal('access-token', KEY, 'account.access_token')
    const id = await insertAccount('google', moved)

    await backfillSealedTextColumn(sql, ID_TOKEN_COLUMN, { mode: 'seal', key: KEY })

    const stored = (await accountRow(id)).id_token as string
    expect(stored).not.toBe(moved)
    expect(unseal(stored, KEY, 'account.id_token')).toBe(moved)
  })

  it('stays pending when the Shopify domain update waits out its lock timeout', async () => {
    await readerReleaseMigrated('2 hours')
    const shop = await insertAccount('shopify', 'locked.myshopify.com')
    const holder = postgres(databaseUrl, {
      max: 1,
      connection: { search_path: schemaName },
      onnotice: () => undefined,
    })
    const locked = createDeferred<void>()
    const released = createDeferred<void>()
    const holding = holder.begin(async (tx) => {
      await tx`SELECT 1 FROM account WHERE id = ${shop} FOR UPDATE`
      locked.resolve()
      await released.promise
    })
    try {
      await locked.promise
      await runScriptMigrations(sql, [sealIdTokensAndInboxSecretsMigration])
      expect(await recorded(sealIdTokensAndInboxSecretsMigration.name)).toBe(false)
    } finally {
      released.resolve()
      await holding
      await holder.end()
    }

    await runScriptMigrations(sql, [sealIdTokensAndInboxSecretsMigration])
    expect((await accountRow(shop)).tenant_domain).toBe('locked.myshopify.com')
    expect(await recorded(sealIdTokensAndInboxSecretsMigration.name)).toBe(true)
  }, 20_000)

  it('stays pending when an id token batch waits out its lock timeout, and finishes next run', async () => {
    await readerReleaseMigrated('2 hours')
    const id = await insertAccount('google', 'header.claims.locked')
    const holder = postgres(databaseUrl, {
      max: 1,
      connection: { search_path: schemaName },
      onnotice: () => undefined,
    })
    const locked = createDeferred<void>()
    const released = createDeferred<void>()
    const holding = holder.begin(async (tx) => {
      await tx`SELECT 1 FROM account WHERE id = ${id} FOR UPDATE`
      locked.resolve()
      await released.promise
    })
    try {
      await locked.promise
      await runScriptMigrations(sql, [sealIdTokensAndInboxSecretsMigration])
      expect(await recorded(sealIdTokensAndInboxSecretsMigration.name)).toBe(false)
      expect((await accountRow(id)).id_token).toBe('header.claims.locked')
    } finally {
      released.resolve()
      await holding
      await holder.end()
    }

    await runScriptMigrations(sql, [sealIdTokensAndInboxSecretsMigration])
    expect(unseal((await accountRow(id)).id_token as string, KEY, 'account.id_token')).toBe(
      'header.claims.locked'
    )
    expect(await recorded(sealIdTokensAndInboxSecretsMigration.name)).toBe(true)
  }, 20_000)

  describe('webhook configs', () => {
    async function insertWebhook(providerConfig: unknown) {
      const id = generateId()
      await sql`INSERT INTO webhook (id, workflow_id, path, provider_config)
        VALUES (${id}, 'wf', ${`p-${id}`}, ${JSON.stringify(providerConfig)}::text::json)`
      return id
    }

    async function storedConfig(id: string) {
      const [row] = await sql`SELECT provider_config::text AS text FROM webhook WHERE id = ${id}`
      return row.text as string
    }

    it('seals secret keys of stored configs after the reader rollout', async () => {
      await readerReleaseMigrated('2 hours')
      const id = await insertWebhook({ botToken: '123:ABCdef', externalId: 'ext-1' })

      await runScriptMigrations(sql, [sealWebhookConfigsMigration])

      const stored = await storedConfig(id)
      expect(stored).not.toContain('ABCdef')
      expect(JSON.parse(stored).externalId).toBe('ext-1')
      expect(await recorded(sealWebhookConfigsMigration.name)).toBe(true)
    })

    it('stays pending while ENCRYPT_WORKFLOW_SECRETS opts out', async () => {
      await readerReleaseMigrated('2 hours')
      vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'false')
      const id = await insertWebhook({ botToken: '123:ABCdef' })

      await runScriptMigrations(sql, [sealWebhookConfigsMigration])

      expect(await storedConfig(id)).toContain('ABCdef')
      expect(await recorded(sealWebhookConfigsMigration.name)).toBe(false)
    })
  })
})
