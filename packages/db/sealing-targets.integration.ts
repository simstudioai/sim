import { encryptLegacyDeploymentPasswordsMigration } from '@sim/db/script-migrations/0039_encrypt_legacy_deployment_passwords'
import { sealIdTokensAndInboxSecretsMigration } from '@sim/db/script-migrations/0040_seal_id_tokens_and_inbox_secrets'
import { sealWebhookConfigsMigration } from '@sim/db/script-migrations/0041_seal_webhook_configs'
import { runScriptMigrations } from '@sim/db/script-migrations/index'
import { runSealingTarget } from '@sim/db/sealing-targets'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { decrypt, sealingKeyId, unseal } from '@sim/security/encryption'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql } from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const KEY_HEX = 'c'.repeat(64)
const KEY = Buffer.from(KEY_HEX, 'hex')
const KEY_ID = sealingKeyId(KEY)
const TABLES = ['chat', 'public_share', 'account', 'mothership_inbox_webhook', 'webhook'] as const
const KEY_MIGRATIONS = [
  encryptLegacyDeploymentPasswordsMigration,
  sealIdTokensAndInboxSecretsMigration,
  sealWebhookConfigsMigration,
]

/**
 * The hosted path for backfills that need `ENCRYPTION_KEY` (SIM-1390): hosted `migrate` runs
 * without the key, so these script migrations defer there, and the task's passes do their work
 * and record them instead. Against an isolated schema copy of the real tables.
 */
describe('sealing targets standing in for key-requiring script migrations', () => {
  let sql: Sql
  let admin: Sql
  const schemaName = `sealing_targets_${generateId().replaceAll('-', '')}`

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

  async function recordedNames() {
    const rows = await sql<{ name: string }[]>`SELECT name FROM script_migrations ORDER BY name`
    return rows.map((row) => row.name)
  }

  async function insertChat(password: string) {
    const id = generateId()
    await sql`INSERT INTO chat (id, auth_type, password) VALUES (${id}, 'password', ${password})`
    return id
  }

  const run = (target: Parameters<typeof runSealingTarget>[1], overrides = {}) =>
    runSealingTarget(sql, target, { mode: 'seal', expectedKeyId: KEY_ID, pauseMs: 0, ...overrides })

  it('encrypts legacy passwords, records 0039, and a later migrate no longer runs it', async () => {
    const id = await insertChat('hunter2')

    const result = await run('deployment_passwords')

    const [row] = await sql`SELECT password FROM chat WHERE id = ${id}`
    expect(result.recorded).toBe(encryptLegacyDeploymentPasswordsMigration.name)
    expect((await decrypt(row.password, KEY)).decrypted).toBe('hunter2')
    expect(await recordedNames()).toEqual([encryptLegacyDeploymentPasswordsMigration.name])

    vi.stubEnv('ENCRYPTION_KEY', undefined)
    const up = vi.fn()
    await runScriptMigrations(sql, [{ ...encryptLegacyDeploymentPasswordsMigration, up }])
    expect(up).not.toHaveBeenCalled()
  })

  it('records Shopify domains, seals id tokens and inbox secrets, and records 0040', async () => {
    const shop = generateId()
    await sql`INSERT INTO account (id, account_id, provider_id, user_id, id_token, created_at, updated_at)
      VALUES (${shop}, '1', 'shopify', 'u', 'store.myshopify.com', now(), now())`
    const inbox = generateId()
    await sql`INSERT INTO mothership_inbox_webhook (id, secret) VALUES (${inbox}, 'whsec_x')`

    const result = await run('id_tokens_and_inbox_secrets')

    const [account] = await sql`SELECT id_token, tenant_domain FROM account WHERE id = ${shop}`
    const [secret] = await sql`SELECT secret FROM mothership_inbox_webhook WHERE id = ${inbox}`
    expect(result.recorded).toBe(sealIdTokensAndInboxSecretsMigration.name)
    expect(account.tenant_domain).toBe('store.myshopify.com')
    expect(unseal(account.id_token, KEY, 'account.id_token')).toBe('store.myshopify.com')
    expect(unseal(secret.secret, KEY, 'mothership_inbox_webhook.secret')).toBe('whsec_x')
  })

  it('records nothing for a dry run or a pass stopped before its last row', async () => {
    for (const path of ['a', 'b']) {
      await sql`INSERT INTO webhook (id, workflow_id, path, provider_config)
        VALUES (${generateId()}, 'wf', ${`${path}-${generateId()}`}, ${JSON.stringify({ botToken: '1:abc' })}::text::json)`
    }

    const dryRun = await run('webhook_configs', { dryRun: true })
    const stopped = await run('webhook_configs', { batchSize: 1, deadline: 0 })
    expect(dryRun.recorded).toBeUndefined()
    expect(stopped).toMatchObject({ done: false })
    expect(stopped.recorded).toBeUndefined()
    expect(await recordedNames()).toEqual([])

    const finished = await run('webhook_configs', { afterId: stopped.lastId })
    expect(finished.recorded).toBe(sealWebhookConfigsMigration.name)
  })

  it('refuses to seal id tokens while ENCRYPT_ACCOUNT_TOKENS opts out', async () => {
    vi.stubEnv('ENCRYPT_ACCOUNT_TOKENS', 'false')
    await expect(run('id_tokens_and_inbox_secrets')).rejects.toThrow(/Refusing to seal/)
    expect(await recordedNames()).toEqual([])
  })

  it('migrate without ENCRYPTION_KEY neither blocks nor fails, and leaves values as stored', async () => {
    const chat = await insertChat('plain-pass')
    vi.stubEnv('ENCRYPTION_KEY', undefined)

    await expect(runScriptMigrations(sql, KEY_MIGRATIONS)).resolves.toBeUndefined()

    const [row] = await sql`SELECT password FROM chat WHERE id = ${chat}`
    expect(row.password).toBe('plain-pass')
    expect(await recordedNames()).toEqual([])
  })
})
