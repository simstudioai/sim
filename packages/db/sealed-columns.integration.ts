import * as schema from '@sim/db/schema'
import { account, mcpServers, mothershipInboxWebhook, ssoProvider, webhook } from '@sim/db/schema'
import { SEALED_JSON_CONTEXT, sealedJson } from '@sim/db/sealed-json'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { seal, unseal } from '@sim/security/encryption'
import { generateId } from '@sim/utils/id'
import { eq, sql as dsql } from 'drizzle-orm'
import { pgTable, text } from 'drizzle-orm/pg-core'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres, { type Sql } from 'postgres'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const KEY_HEX = 'd'.repeat(64)
const KEY = Buffer.from(KEY_HEX, 'hex')
const TABLES = [
  'account',
  'webhook',
  'mothership_inbox_webhook',
  'mcp_servers',
  'sso_provider',
] as const

/**
 * The sealed columns added after account tokens (SIM-1390), read and written through Drizzle against
 * copies of their real tables in an isolated schema.
 */
describe('sealed id tokens, inbox secrets and JSON columns', () => {
  let sql: Sql
  let admin: Sql
  let db: PostgresJsDatabase<typeof schema>
  const schemaName = `sealed_readers_${generateId().replaceAll('-', '')}`

  beforeAll(async () => {
    vi.stubEnv('ENCRYPTION_KEY', KEY_HEX)
    admin = postgres(databaseUrl, { max: 1, onnotice: () => undefined })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    for (const table of TABLES) {
      await admin.unsafe(
        `CREATE TABLE "${schemaName}"."${table}" (LIKE public."${table}" INCLUDING DEFAULTS)`
      )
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
    db = drizzle(sql, { schema })
  })

  afterAll(async () => {
    vi.unstubAllEnvs()
    await sql?.end()
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end()
    }
  })

  beforeEach(async () => {
    await sql`TRUNCATE account, webhook, mothership_inbox_webhook, mcp_servers, sso_provider`
  })

  describe('account.id_token', () => {
    it('stores a written id token sealed for its column and reads it back', async () => {
      const id = generateId()
      await db.insert(account).values({
        id,
        accountId: 'subject',
        providerId: 'google',
        userId: 'user',
        idToken: 'header.claims.signature',
        accessToken: 'at',
        createdAt: new Date(),
        updatedAt: new Date(),
      })

      const [stored] = await sql`SELECT id_token FROM account WHERE id = ${id}`
      const [read] = await db
        .select({ idToken: account.idToken })
        .from(account)
        .where(eq(account.id, id))
      expect(stored.id_token).toMatch(/^enc:v1:/)
      expect(unseal(stored.id_token, KEY, 'account.id_token')).toBe('header.claims.signature')
      expect(read.idToken).toBe('header.claims.signature')
    })

    it('opens an id token a later release sealed, through select and the query API', async () => {
      const id = generateId()
      const sealed = seal('header.claims.signature', KEY, 'account.id_token')
      await sql`INSERT INTO account (id, id_token) VALUES (${id}, ${sealed})`

      const [selected] = await db
        .select({ idToken: account.idToken })
        .from(account)
        .where(eq(account.id, id))
      const queried = await db.query.account.findFirst({ where: eq(account.id, id) })

      expect(selected.idToken).toBe('header.claims.signature')
      expect(queried?.idToken).toBe('header.claims.signature')
    })

    it('refuses an envelope sealed for another column', async () => {
      const id = generateId()
      const moved = seal('access-token', KEY, 'account.access_token')
      await sql`INSERT INTO account (id, id_token) VALUES (${id}, ${moved})`

      await expect(
        db.select({ idToken: account.idToken }).from(account).where(eq(account.id, id))
      ).rejects.toThrow()
    })
  })

  describe('mcp_servers.headers', () => {
    const headers = { Authorization: 'Bearer header-secret', 'X-Env': '{{KEY}}', 'X-Empty': '' }

    it('seals each written header value except env-reference-only and empty ones', async () => {
      const id = generateId()
      await db
        .insert(mcpServers)
        .values({ id, workspaceId: 'workspace', name: 'server', transport: 'http', headers })

      const [stored] = await sql`SELECT headers::text AS text FROM mcp_servers WHERE id = ${id}`
      const storedHeaders = JSON.parse(stored.text)
      const [read] = await db
        .select({ headers: mcpServers.headers })
        .from(mcpServers)
        .where(eq(mcpServers.id, id))

      expect(stored.text).not.toContain('header-secret')
      expect(unseal(storedHeaders.Authorization, KEY, SEALED_JSON_CONTEXT)).toBe(
        JSON.stringify(headers.Authorization)
      )
      expect(storedHeaders['X-Env']).toBe('{{KEY}}')
      expect(storedHeaders['X-Empty']).toBe('')
      expect(read.headers).toEqual(headers)
    })

    it('still reads headers stored in plaintext before writes sealed', async () => {
      const id = generateId()
      await sql`INSERT INTO mcp_servers (id, headers) VALUES (${id}, ${JSON.stringify(headers)}::json)`

      const [read] = await db
        .select({ headers: mcpServers.headers })
        .from(mcpServers)
        .where(eq(mcpServers.id, id))
      expect(read.headers).toEqual(headers)
    })
  })

  describe('sso_provider.oidc_config', () => {
    const oidcConfig = JSON.stringify({ clientId: 'client', clientSecret: 'oidc-secret' })

    it('seals a written OIDC config for its column and reads it back', async () => {
      const id = generateId()
      await db.insert(ssoProvider).values({
        id,
        issuer: 'https://idp.test',
        domain: 'idp.test',
        providerId: 'idp',
        userId: 'user',
        oidcConfig,
      })

      const [stored] = await sql`SELECT oidc_config FROM sso_provider WHERE id = ${id}`
      const read = await db.query.ssoProvider.findFirst({ where: eq(ssoProvider.id, id) })
      expect(unseal(stored.oidc_config, KEY, 'sso_provider.oidc_config')).toBe(oidcConfig)
      expect(read?.oidcConfig).toBe(oidcConfig)
    })

    it('still reads an OIDC config stored in plaintext before writes sealed', async () => {
      const id = generateId()
      await sql`INSERT INTO sso_provider (id, oidc_config) VALUES (${id}, ${oidcConfig})`

      const read = await db.query.ssoProvider.findFirst({ where: eq(ssoProvider.id, id) })
      expect(read?.oidcConfig).toBe(oidcConfig)
    })
  })

  describe('mothership_inbox_webhook.secret', () => {
    it('stores a written secret sealed and still opens one stored in plaintext', async () => {
      const plainId = generateId()
      const sealedId = generateId()
      await sql`INSERT INTO mothership_inbox_webhook (id, secret) VALUES (${plainId}, 'whsec_plain')`
      await db.insert(mothershipInboxWebhook).values({
        id: sealedId,
        workspaceId: 'workspace',
        webhookId: 'hook',
        secret: 'whsec_sealed',
      })

      const [stored] = await sql`SELECT secret FROM mothership_inbox_webhook WHERE id = ${sealedId}`
      const rows = await db
        .select({ id: mothershipInboxWebhook.id, secret: mothershipInboxWebhook.secret })
        .from(mothershipInboxWebhook)

      expect(stored.secret).toMatch(/^enc:v1:/)
      expect(Object.fromEntries(rows.map((row) => [row.id, row.secret]))).toEqual({
        [plainId]: 'whsec_plain',
        [sealedId]: 'whsec_sealed',
      })
    })
  })

  describe('sealed JSON columns', () => {
    const sealLeaf = (value: unknown) => seal(JSON.stringify(value), KEY, SEALED_JSON_CONTEXT)
    const jsonbTable = pgTable('sealed_jsonb_probe', {
      id: text('id').primaryKey(),
      payload: sealedJson('payload', { dataType: 'jsonb', shape: 'webhookConfig' }),
    })
    const legacy = {
      botToken: 'plain-token',
      nested: { list: [{ secret: 'kept' }, 2, null] },
      count: 2,
      enabled: true,
      lookalike: 'enc:v1:not-an-envelope',
    }

    beforeAll(async () => {
      await sql`CREATE TABLE IF NOT EXISTS sealed_jsonb_probe (id text PRIMARY KEY, payload jsonb)`
    })

    beforeEach(async () => {
      await sql`TRUNCATE sealed_jsonb_probe`
    })

    async function insertRawConfig(config: unknown) {
      const id = generateId()
      await sql`INSERT INTO webhook (id, provider_config) VALUES (${id}, ${JSON.stringify(config)}::json)`
      return id
    }

    async function readConfig(id: string) {
      const [row] = await db
        .select({ providerConfig: webhook.providerConfig })
        .from(webhook)
        .where(eq(webhook.id, id))
      return row.providerConfig
    }

    it('writes and reads a json config without double-encoding, sealing only its secret keys', async () => {
      const id = generateId()
      await db.insert(webhook).values({
        id,
        workflowId: 'workflow',
        path: `path-${id}`,
        providerConfig: legacy,
      })

      const [stored] = await sql`SELECT json_typeof(provider_config) AS kind,
        provider_config::text AS text FROM webhook WHERE id = ${id}`
      const { botToken, ...rest } = JSON.parse(stored.text)
      expect(stored.kind).toBe('object')
      expect(unseal(botToken, KEY, SEALED_JSON_CONTEXT)).toBe(JSON.stringify(legacy.botToken))
      expect({ ...rest, botToken: legacy.botToken }).toEqual(legacy)
      expect(await readConfig(id)).toEqual(legacy)
    })

    it('writes and reads a jsonb column the same way', async () => {
      const id = generateId()
      await db.insert(jsonbTable).values({ id, payload: legacy })
      const sealedId = generateId()
      await sql`INSERT INTO sealed_jsonb_probe (id, payload)
        VALUES (${sealedId}, ${JSON.stringify({ deep: [{ key: sealLeaf('k-1') }] })}::jsonb)`

      const [stored] =
        await sql`SELECT jsonb_typeof(payload) AS kind FROM sealed_jsonb_probe WHERE id = ${id}`
      const rows = await db.select().from(jsonbTable)

      expect(stored.kind).toBe('object')
      expect(Object.fromEntries(rows.map((row) => [row.id, row.payload]))).toEqual({
        [id]: legacy,
        [sealedId]: { deep: [{ key: 'k-1' }] },
      })
    })

    it('opens sealed leaves at any depth through select, the query API and returning', async () => {
      const id = await insertRawConfig({
        botToken: sealLeaf('bot-123'),
        eventType: 'message',
        headers: [{ name: 'X-Key', value: sealLeaf('header-secret') }],
        nested: { port: sealLeaf(993), flag: true },
      })
      const expected = {
        botToken: 'bot-123',
        eventType: 'message',
        headers: [{ name: 'X-Key', value: 'header-secret' }],
        nested: { port: 993, flag: true },
      }

      const queried = await db.query.webhook.findFirst({ where: eq(webhook.id, id) })
      const [returned] = await db
        .update(webhook)
        .set({ provider: 'slack' })
        .where(eq(webhook.id, id))
        .returning({ providerConfig: webhook.providerConfig })

      expect(await readConfig(id)).toEqual(expected)
      expect(queried?.providerConfig).toEqual(expected)
      expect(returned.providerConfig).toEqual(expected)
    })

    it('keeps sealed leaves through a SQL merge of other fields', async () => {
      const id = await insertRawConfig({ botToken: sealLeaf('bot-123') })

      await db
        .update(webhook)
        .set({
          providerConfig: dsql`(COALESCE(${webhook.providerConfig}::jsonb, '{}'::jsonb) || ${JSON.stringify({ eventType: 'no_activity' })}::jsonb)::json`,
        })
        .where(eq(webhook.id, id))

      expect(await readConfig(id)).toEqual({ botToken: 'bot-123', eventType: 'no_activity' })
    })

    it('reads a leaf sealed for an account column as stored, never as its plaintext', async () => {
      const foreign = seal('"x"', KEY, 'account.access_token')
      const id = await insertRawConfig({ botToken: foreign })

      expect(await readConfig(id)).toEqual({ botToken: foreign })
    })

    it('reads a typed envelope lookalike as stored without failing the other rows', async () => {
      const lookalike = `enc:v1:00000000:${'0'.repeat(24)}::${'0'.repeat(32)}`
      const plantedId = await insertRawConfig({ password: lookalike })
      const sealedId = await insertRawConfig({ botToken: sealLeaf('bot-123') })

      const rows = await db
        .select({ id: webhook.id, providerConfig: webhook.providerConfig })
        .from(webhook)
        .where(dsql`${webhook.id} IN (${plantedId}, ${sealedId})`)

      expect(Object.fromEntries(rows.map((row) => [row.id, row.providerConfig]))).toEqual({
        [plantedId]: { password: lookalike },
        [sealedId]: { botToken: 'bot-123' },
      })
    })

    it.each([
      { name: 'null', config: null },
      { name: 'an array', config: ['x', 1] },
      { name: 'a string', config: 'text' },
    ])('returns a legacy config that is $name as stored', async ({ config }) => {
      const id = await insertRawConfig(config)

      expect(await readConfig(id)).toEqual(config)
    })
  })
})
