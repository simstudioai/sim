import * as schema from '@sim/db/schema'
import { mcpServers, ssoProvider } from '@sim/db/schema'
import { sealMcpHeadersAndSsoConfigsMigration } from '@sim/db/script-migrations/0042_seal_mcp_headers_and_sso_configs'
import { runScriptMigrations } from '@sim/db/script-migrations/index'
import { SEALED_JSON_CONTEXT } from '@sim/db/sealed-json'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { seal, unseal } from '@sim/security/encryption'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres, { type Sql } from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const KEY_HEX = 'a'.repeat(64)
const KEY = Buffer.from(KEY_HEX, 'hex')
const OTHER_KEY = Buffer.from('2'.repeat(64), 'hex')
const TABLES = ['sso_provider', 'mcp_servers'] as const
const OIDC_CONTEXT = 'sso_provider.oidc_config'
/** Recorded by the first release whose processes read sealed MCP headers and OIDC configs. */
const READER_MIGRATION = '0041_seal_webhook_configs'
const MIGRATION = sealMcpHeadersAndSsoConfigsMigration.name

/** The MCP header and SSO OIDC config backfill against an isolated schema copy. */
describe('sealing MCP headers and SSO OIDC configs during migrate', () => {
  let sql: Sql
  let admin: Sql
  let db: PostgresJsDatabase<typeof schema>
  const schemaName = `sealed_mcp_sso_${generateId().replaceAll('-', '')}`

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
    db = drizzle(sql, { schema })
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

  /** Records the reader release's migration as applied `age` ago. */
  async function readerReleaseMigrated(age: string) {
    await sql`INSERT INTO script_migrations (name, applied_at)
      VALUES (${READER_MIGRATION}, now() - ${age}::interval)
      ON CONFLICT (name) DO UPDATE SET applied_at = EXCLUDED.applied_at`
  }

  async function insertOidcConfig(oidcConfig: string) {
    const id = generateId()
    await sql`INSERT INTO sso_provider (id, oidc_config) VALUES (${id}, ${oidcConfig})`
    return id
  }

  async function insertHeaders(headers: Record<string, string>) {
    const id = generateId()
    await sql`INSERT INTO mcp_servers (id, headers) VALUES (${id}, ${JSON.stringify(headers)}::text::json)`
    return id
  }

  async function storedOidcConfig(id: string) {
    const [row] = await sql<{ oidc_config: string }[]>`
      SELECT oidc_config FROM sso_provider WHERE id = ${id}`
    return row.oidc_config
  }

  async function storedHeaders(id: string): Promise<Record<string, string>> {
    const [row] = await sql<{ text: string }[]>`
      SELECT headers::text AS text FROM mcp_servers WHERE id = ${id}`
    return JSON.parse(row.text)
  }

  async function migrate() {
    await runScriptMigrations(sql, [sealMcpHeadersAndSsoConfigsMigration])
  }

  async function isRecorded() {
    return (await sql`SELECT 1 FROM script_migrations WHERE name = ${MIGRATION}`).length > 0
  }

  const oidcConfig = JSON.stringify({ clientId: 'client', clientSecret: 'oidc-secret' })
  const headers = { Authorization: 'Bearer abc', 'X-Key': '{{MY_KEY}}' }

  it('seals stored OIDC configs and literal header values, and readers still see plaintext', async () => {
    await readerReleaseMigrated('2 hours')
    const provider = await insertOidcConfig(oidcConfig)
    const server = await insertHeaders(headers)

    await migrate()

    const sealedHeaders = await storedHeaders(server)
    expect(unseal(await storedOidcConfig(provider), KEY, OIDC_CONTEXT)).toBe(oidcConfig)
    expect(unseal(sealedHeaders.Authorization, KEY, SEALED_JSON_CONTEXT)).toBe(
      JSON.stringify('Bearer abc')
    )
    expect(sealedHeaders['X-Key']).toBe('{{MY_KEY}}')
    const readProvider = await db.query.ssoProvider.findFirst({
      where: eq(ssoProvider.id, provider),
    })
    const [readServer] = await db
      .select({ headers: mcpServers.headers })
      .from(mcpServers)
      .where(eq(mcpServers.id, server))
    expect(readProvider?.oidcConfig).toBe(oidcConfig)
    expect(readServer.headers).toEqual(headers)
    expect(await isRecorded()).toBe(true)
  })

  it('stays pending without touching a value while ENCRYPTION_KEY is not usable', async () => {
    await readerReleaseMigrated('2 hours')
    const provider = await insertOidcConfig(oidcConfig)
    const server = await insertHeaders(headers)
    vi.stubEnv('ENCRYPTION_KEY', 'z'.repeat(64))

    await migrate()

    expect(await storedOidcConfig(provider)).toBe(oidcConfig)
    expect(await storedHeaders(server)).toEqual(headers)
    expect(await isRecorded()).toBe(false)
  })

  it('stays pending while the reader release has not migrated here at all', async () => {
    const server = await insertHeaders(headers)

    await migrate()

    expect(await storedHeaders(server)).toEqual(headers)
    expect(await isRecorded()).toBe(false)
  })

  it('waits out the rollout after an upgrade from a release that cannot read the sealed values', async () => {
    await readerReleaseMigrated('5 minutes')
    const provider = await insertOidcConfig(oidcConfig)

    await migrate()

    expect(await storedOidcConfig(provider)).toBe(oidcConfig)
    expect(await isRecorded()).toBe(false)

    await readerReleaseMigrated('2 hours')
    await migrate()

    expect(unseal(await storedOidcConfig(provider), KEY, OIDC_CONTEXT)).toBe(oidcConfig)
    expect(await isRecorded()).toBe(true)
  })

  it('leaves values sealed under another key as they are and seals the rest', async () => {
    await readerReleaseMigrated('2 hours')
    const foreignConfig = seal(oidcConfig, OTHER_KEY, OIDC_CONTEXT)
    const foreignHeader = seal(JSON.stringify('Bearer other'), OTHER_KEY, SEALED_JSON_CONTEXT)
    const provider = await insertOidcConfig(foreignConfig)
    const server = await insertHeaders({ Authorization: foreignHeader, 'X-Api-Key': 'plain-key' })

    await migrate()

    const stored = await storedHeaders(server)
    expect(await storedOidcConfig(provider)).toBe(foreignConfig)
    expect(stored.Authorization).toBe(foreignHeader)
    expect(unseal(stored['X-Api-Key'], KEY, SEALED_JSON_CONTEXT)).toBe(JSON.stringify('plain-key'))
    expect(await isRecorded()).toBe(true)
  })
})
