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
    expect(result).toMatchObject({ markerRecorded: true, keyId: KEY_ID })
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
    expect(result.markerRecorded).toBe(true)
    expect(await recordedNames()).toEqual([sealIdTokensAndInboxSecretsMigration.name])
    expect(account.tenant_domain).toBe('store.myshopify.com')
    expect(unseal(account.id_token, KEY, 'account.id_token')).toBe('store.myshopify.com')
    expect(unseal(secret.secret, KEY, 'mothership_inbox_webhook.secret')).toBe('whsec_x')
  })

  async function insertWebhooks(count: number) {
    for (let index = 0; index < count; index++) {
      await sql`INSERT INTO webhook (id, workflow_id, path, provider_config)
        VALUES (${generateId()}, 'wf', ${`p${index}-${generateId()}`}, ${JSON.stringify({ botToken: '1:abc' })}::text::json)`
    }
  }

  it('records nothing for a dry run or a pass stopped before its last row', async () => {
    await insertWebhooks(2)

    const dryRun = await run('webhook_configs', { dryRun: true })
    const stopped = await run('webhook_configs', { batchSize: 1, deadline: 0 })
    expect(dryRun.markerRecorded).toBe(false)
    expect(stopped).toMatchObject({ done: false, markerRecorded: false })
    expect(stopped.markerNote).toMatch(/resume from lastId/)
    expect(await recordedNames()).toEqual([])
  })

  it('a resumed pass that finishes records nothing; only a pass from the first row does', async () => {
    await insertWebhooks(3)
    const [first] = await sql<{ id: string }[]>`SELECT id FROM webhook ORDER BY id LIMIT 1`

    const resumed = await run('webhook_configs', { afterId: first.id })

    expect(resumed).toMatchObject({ done: true, markerRecorded: false })
    expect(resumed.markerNote).toMatch(/resumed run/)
    expect(await recordedNames()).toEqual([])
    const [skipped] =
      await sql`SELECT provider_config::text AS config FROM webhook WHERE id = ${first.id}`
    expect(skipped.config).toContain('1:abc')

    const full = await run('webhook_configs')
    expect(full.markerRecorded).toBe(true)
    expect(await recordedNames()).toEqual([sealWebhookConfigsMigration.name])
    const [sealed] =
      await sql`SELECT provider_config::text AS config FROM webhook WHERE id = ${first.id}`
    expect(sealed.config).not.toContain('1:abc')
  })

  it('a dry run may omit the key id and reports it; a write may not', async () => {
    const options = { mode: 'seal' as const, pauseMs: 0 }
    await expect(
      runSealingTarget(sql, 'webhook_configs', { ...options, dryRun: true })
    ).resolves.toMatchObject({
      keyId: KEY_ID,
    })
    await expect(runSealingTarget(sql, 'webhook_configs', options)).rejects.toThrow(/key id/)
  })

  it('an unseal pass clears its migration, so migrate seals again once sealing is back on', async () => {
    await insertWebhooks(1)
    await run('webhook_configs')
    expect(await recordedNames()).toEqual([sealWebhookConfigsMigration.name])
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'false')

    const unsealed = await run('webhook_configs', { mode: 'unseal' })

    expect(unsealed.done).toBe(true)
    expect(await recordedNames()).toEqual([])
    const [row] = await sql`SELECT provider_config::text AS config FROM webhook`
    expect(row.config).toContain('1:abc')
  })

  it('refuses an unseal dry run while this process still seals', async () => {
    await expect(run('webhook_configs', { mode: 'unseal', dryRun: true })).rejects.toThrow(
      /Refusing to unseal/
    )
    await expect(run('deployment_passwords', { mode: 'unseal', dryRun: true })).rejects.toThrow(
      /no unseal mode/
    )
  })

  it('refuses afterId on a target that reruns from the start', async () => {
    await expect(run('id_tokens_and_inbox_secrets', { afterId: 'x' })).rejects.toThrow(
      /takes no afterId/
    )
  })

  describe('under a database role that is not the migrator', () => {
    const roleName = `sealing_app_${generateId().replaceAll('-', '').slice(0, 16)}`
    let restricted: Sql

    beforeAll(async () => {
      await admin.unsafe(`CREATE ROLE "${roleName}" NOLOGIN`)
      await admin.unsafe(`GRANT "${roleName}" TO CURRENT_USER`)
      await admin.unsafe(`GRANT USAGE ON SCHEMA "${schemaName}" TO "${roleName}"`)
      await admin.unsafe(
        `GRANT SELECT, UPDATE ON "${schemaName}".chat, "${schemaName}".public_share TO "${roleName}"`
      )
      restricted = postgres(databaseUrl, {
        max: 1,
        connection: { search_path: schemaName },
        onnotice: () => undefined,
      })
      await restricted.unsafe(`SET ROLE "${roleName}"`)
    })

    afterAll(async () => {
      await restricted?.end()
      await admin.unsafe(`DROP OWNED BY "${roleName}"`)
      await admin.unsafe(`DROP ROLE IF EXISTS "${roleName}"`)
    })

    const runAsApp = () =>
      runSealingTarget(restricted, 'deployment_passwords', {
        mode: 'seal',
        expectedKeyId: KEY_ID,
        pauseMs: 0,
      })

    it('records the marker with INSERT alone, needing no CREATE on the schema', async () => {
      await admin.unsafe(
        `GRANT SELECT, INSERT ON "${schemaName}".script_migrations TO "${roleName}"`
      )

      const result = await runAsApp()

      expect(result.markerRecorded).toBe(true)
      expect(await recordedNames()).toEqual([encryptLegacyDeploymentPasswordsMigration.name])
    })

    it('keeps the committed pass and reports the statement when the role cannot record it', async () => {
      const id = await insertChat('hunter2')

      const result = await runAsApp()

      expect(result.markerRecorded).toBe(false)
      expect(result.markerNote).toContain(
        `INSERT INTO script_migrations (name) VALUES ('${encryptLegacyDeploymentPasswordsMigration.name}') ON CONFLICT (name) DO NOTHING;`
      )
      const [row] = await sql`SELECT password FROM chat WHERE id = ${id}`
      expect((await decrypt(row.password, KEY)).decrypted).toBe('hunter2')
      expect(await recordedNames()).toEqual([])
    })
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
