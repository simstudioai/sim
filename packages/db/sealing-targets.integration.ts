import { sealAccountTokensMigration } from '@sim/db/script-migrations/0037_seal_account_tokens'
import { encryptLegacyDeploymentPasswordsMigration } from '@sim/db/script-migrations/0039_encrypt_legacy_deployment_passwords'
import { sealIdTokensAndInboxSecretsMigration } from '@sim/db/script-migrations/0040_seal_id_tokens_and_inbox_secrets'
import { sealWebhookConfigsMigration } from '@sim/db/script-migrations/0041_seal_webhook_configs'
import { sealMcpHeadersAndSsoConfigsMigration } from '@sim/db/script-migrations/0042_seal_mcp_headers_and_sso_configs'
import { runScriptMigrations } from '@sim/db/script-migrations/index'
import { SEALED_JSON_CONTEXT } from '@sim/db/sealed-json'
import { runSealingTarget } from '@sim/db/sealing-targets'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { decrypt, sealingKeyId, unseal } from '@sim/security/encryption'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import postgres, { type Sql } from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const KEY_HEX = 'c'.repeat(64)
const KEY = Buffer.from(KEY_HEX, 'hex')
const KEY_ID = sealingKeyId(KEY)
const TABLES = [
  'chat',
  'public_share',
  'account',
  'mothership_inbox_webhook',
  'webhook',
  'sso_provider',
  'mcp_servers',
] as const
const KEY_MIGRATIONS = [
  sealAccountTokensMigration,
  encryptLegacyDeploymentPasswordsMigration,
  sealIdTokensAndInboxSecretsMigration,
  sealWebhookConfigsMigration,
  sealMcpHeadersAndSsoConfigsMigration,
]

/**
 * The hosted path for backfills that need `ENCRYPTION_KEY` (SIM-1390): hosted `migrate` runs
 * without the key, so these script migrations defer there, and the task's passes do their work.
 * Against an isolated schema copy of the real tables.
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
    runSealingTarget(sql, target, { expectedKeyId: KEY_ID, pauseMs: 0, ...overrides })

  it('encrypts legacy passwords, counting them first in a dry run and none after', async () => {
    const id = await insertChat('hunter2')

    const before = await run('deployment_passwords', { dryRun: true })
    const result = await run('deployment_passwords')
    const after = await run('deployment_passwords', { dryRun: true })

    const [row] = await sql`SELECT password FROM chat WHERE id = ${id}`
    expect(before).toMatchObject({ pending: 1, keyId: KEY_ID })
    expect(result).toMatchObject({ done: true, pending: 1 })
    expect(after.pending).toBe(0)
    expect((await decrypt(row.password, KEY)).decrypted).toBe('hunter2')
  })

  it('records Shopify domains, then seals id tokens and inbox secrets', async () => {
    const shop = generateId()
    await sql`INSERT INTO account (id, account_id, provider_id, user_id, id_token, created_at, updated_at)
      VALUES (${shop}, '1', 'shopify', 'u', 'store.myshopify.com', now(), now())`
    const inbox = generateId()
    await sql`INSERT INTO mothership_inbox_webhook (id, secret) VALUES (${inbox}, 'whsec_x')`

    const dryRun = await run('id_tokens_and_inbox_secrets', { dryRun: true })
    const result = await run('id_tokens_and_inbox_secrets')

    const [account] = await sql`SELECT id_token, tenant_domain FROM account WHERE id = ${shop}`
    const [secret] = await sql`SELECT secret FROM mothership_inbox_webhook WHERE id = ${inbox}`
    expect(dryRun).toMatchObject({ pending: 2, counts: { shopifyDomains: 1 } })
    expect(result).toMatchObject({ done: true, pending: 2 })
    expect(account.tenant_domain).toBe('store.myshopify.com')
    expect(unseal(account.id_token, KEY, 'account.id_token')).toBe('store.myshopify.com')
    expect(unseal(secret.secret, KEY, 'mothership_inbox_webhook.secret')).toBe('whsec_x')
    expect((await run('id_tokens_and_inbox_secrets', { dryRun: true })).pending).toBe(0)
  })

  it('stops, resumable, when the Shopify domain update waits out its lock timeout', async () => {
    const shop = generateId()
    await sql`INSERT INTO account (id, account_id, provider_id, user_id, id_token, created_at, updated_at)
      VALUES (${shop}, '1', 'shopify', 'u', 'held.myshopify.com', now(), now())`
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
      const stopped = await run('id_tokens_and_inbox_secrets', { stopOnTimeout: true })
      expect(stopped).toMatchObject({ done: false, stoppedBy: 'lock_timeout' })
    } finally {
      released.resolve()
      await holding
      await holder.end()
    }
    expect((await run('id_tokens_and_inbox_secrets', { stopOnTimeout: true })).done).toBe(true)
  }, 20_000)

  it('a dry run may omit the key id and reports it; a write needs the right one', async () => {
    const options = { pauseMs: 0 }
    await expect(
      runSealingTarget(sql, 'webhook_configs', { ...options, dryRun: true })
    ).resolves.toMatchObject({ keyId: KEY_ID })
    await expect(runSealingTarget(sql, 'webhook_configs', options)).rejects.toThrow(/key id/)
    await expect(
      runSealingTarget(sql, 'webhook_configs', { ...options, expectedKeyId: 'ffffffff' })
    ).rejects.toThrow(/key id/)
  })

  it('seals account tokens, counting them first in a dry run that writes nothing', async () => {
    const id = generateId()
    await sql`INSERT INTO account (id, account_id, provider_id, user_id, access_token, refresh_token, created_at, updated_at)
      VALUES (${id}, '1', 'google', 'u', 'plain-access', 'plain-refresh', now(), now())`
    const storedTokens = async () => {
      const [row] = await sql<{ access_token: string; refresh_token: string }[]>`
        SELECT access_token, refresh_token FROM account WHERE id = ${id}`
      return row
    }

    const dryRun = await run('account_tokens', { dryRun: true })
    expect(dryRun).toMatchObject({ done: true, pending: 1 })
    expect(await storedTokens()).toEqual({
      access_token: 'plain-access',
      refresh_token: 'plain-refresh',
    })

    expect(await run('account_tokens')).toMatchObject({ done: true, pending: 1 })
    const sealed = await storedTokens()
    expect(unseal(sealed.access_token, KEY, 'account.access_token')).toBe('plain-access')
    expect(unseal(sealed.refresh_token, KEY, 'account.refresh_token')).toBe('plain-refresh')
    expect((await run('account_tokens')).pending).toBe(0)
  })

  it('seals SSO OIDC configs, counting them first in a dry run that writes nothing', async () => {
    const id = generateId()
    const oidcConfig = JSON.stringify({ clientId: 'client', clientSecret: 'oidc-secret' })
    await sql`INSERT INTO sso_provider (id, oidc_config) VALUES (${id}, ${oidcConfig})`
    const storedConfig = async () => {
      const [row] = await sql<{ oidc_config: string }[]>`
        SELECT oidc_config FROM sso_provider WHERE id = ${id}`
      return row.oidc_config
    }

    expect(await run('sso_oidc_configs', { dryRun: true })).toMatchObject({
      done: true,
      pending: 1,
    })
    expect(await storedConfig()).toBe(oidcConfig)

    expect(await run('sso_oidc_configs')).toMatchObject({ done: true, pending: 1 })
    expect(unseal(await storedConfig(), KEY, 'sso_provider.oidc_config')).toBe(oidcConfig)
    expect((await run('sso_oidc_configs')).pending).toBe(0)
  })

  it('seals literal MCP header values, leaving env-reference-only ones as written', async () => {
    const id = generateId()
    const headers = { Authorization: 'Bearer abc', 'X-Env': '{{MY_KEY}}' }
    await sql`INSERT INTO mcp_servers (id, headers) VALUES (${id}, ${JSON.stringify(headers)}::text::json)`
    const storedHeaders = async () => {
      const [row] = await sql<{ text: string }[]>`
        SELECT headers::text AS text FROM mcp_servers WHERE id = ${id}`
      return JSON.parse(row.text)
    }

    expect(await run('mcp_headers', { dryRun: true })).toMatchObject({ done: true, pending: 1 })
    expect(await storedHeaders()).toEqual(headers)

    expect(await run('mcp_headers')).toMatchObject({ done: true, pending: 1 })
    const sealed = await storedHeaders()
    expect(unseal(sealed.Authorization, KEY, SEALED_JSON_CONTEXT)).toBe(
      JSON.stringify('Bearer abc')
    )
    expect(sealed['X-Env']).toBe('{{MY_KEY}}')
    expect((await run('mcp_headers')).pending).toBe(0)
  })

  it.each(['id_tokens_and_inbox_secrets', 'account_tokens', 'sso_oidc_configs'] as const)(
    'refuses afterId on %s, which reruns from the start',
    async (target) => {
      await expect(run(target, { afterId: 'x' })).rejects.toThrow(/takes no afterId/)
    }
  )

  it('migrate without ENCRYPTION_KEY neither blocks nor fails, and leaves values as stored', async () => {
    const chat = await insertChat('plain-pass')
    vi.stubEnv('ENCRYPTION_KEY', undefined)

    await expect(runScriptMigrations(sql, KEY_MIGRATIONS)).resolves.toBeUndefined()

    const [row] = await sql`SELECT password FROM chat WHERE id = ${chat}`
    expect(row.password).toBe('plain-pass')
    expect(await recordedNames()).toEqual([])
  })
})
