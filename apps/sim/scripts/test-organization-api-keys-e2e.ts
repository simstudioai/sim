import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { makeSignature } from 'better-auth/crypto'
import Redis from 'ioredis'
import postgres from 'postgres'

/**
 * Exercises organization API keys against a running local app, a disposable
 * PostgreSQL database and Redis. SQL seeds organizations and changes state the
 * API cannot (expiry, plan, membership); every key is issued, used and revoked
 * over real HTTP. Run with ORG_API_KEYS_E2E_BASE_URL, _DATABASE_URL, _REDIS_URL,
 * _AUTH_SECRET, and optionally ORG_API_KEYS_E2E_REPORT_PATH.
 */
const logger = createLogger('OrganizationApiKeysE2E')

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('ORG_API_KEYS_E2E_BASE_URL'))
const databaseUrl = new URL(requiredEnvironment('ORG_API_KEYS_E2E_DATABASE_URL'))
const redisUrl = new URL(requiredEnvironment('ORG_API_KEYS_E2E_REDIS_URL'))
const authSecret = requiredEnvironment('ORG_API_KEYS_E2E_AUTH_SECRET')
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]'])
assert(loopbackHosts.has(baseUrl.hostname), 'The app must use a loopback host')
assert(loopbackHosts.has(databaseUrl.hostname), 'The database must use a loopback host')
assert(/test/i.test(databaseUrl.pathname), 'Use a dedicated test database')
assert(loopbackHosts.has(redisUrl.hostname), 'Redis must use a loopback host')

const sql = postgres(databaseUrl.toString(), { max: 2 })
const redis = new Redis(redisUrl.toString(), { maxRetriesPerRequest: 2 })
const fixtures: Fixture[] = []
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const startedAt = new Date().toISOString()
let requestCount = 0
const issuedKeyIds: string[] = []

interface Person {
  userId: string
  cookie: string
}

interface Fixture {
  orgId: string
  workspaceId: string
  domain: string
  owner: Person
}

interface RequestOptions {
  method?: string
  session?: Person
  apiKey?: string
  body?: unknown
  expected?: number
}

function record(value: unknown): Record<string, unknown> {
  assert(isRecordLike(value), 'Expected a JSON object')
  return value
}

function string(value: unknown): string {
  assert.equal(typeof value, 'string', 'Expected a string')
  return value as string
}

async function request(path: string, options: RequestOptions = {}) {
  const headers = new Headers({ 'User-Agent': 'Sim-local-organization-api-keys-E2E' })
  if (options.apiKey) headers.set('X-API-Key', options.apiKey)
  if (options.session) {
    headers.set('Cookie', `better-auth.session_token=${options.session.cookie}`)
    headers.set('Origin', baseUrl.origin)
  }
  if (options.body !== undefined) headers.set('Content-Type', 'application/json')
  const response = await fetch(new URL(path, baseUrl), {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: 'manual',
    signal: AbortSignal.timeout(120_000),
  })
  requestCount++
  const text = await response.text()
  let body: Record<string, unknown> = {}
  if (text) {
    try {
      body = record(JSON.parse(text))
    } catch {
      body = { text: text.slice(0, 200) }
    }
  }
  assert.equal(
    response.status,
    options.expected ?? 200,
    `${options.method ?? 'GET'} ${path}: ${response.status} ${text.slice(0, 300)}`
  )
  return body
}

async function check(name: string, run: () => Promise<void>) {
  const started = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: Math.round(performance.now() - started) })
    logger.info(`PASS ${name}`)
  } catch (error) {
    checks.push({
      name,
      status: 'failed',
      durationMs: Math.round(performance.now() - started),
      error: getErrorMessage(error),
    })
    throw error
  }
}

async function seedPerson(fixture: Fixture, label: string, role: string): Promise<Person> {
  const userId = generateId()
  const email = `${label}@${fixture.domain}`
  const token = generateShortId()
  await sql.begin(async (tx) => {
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
      values (${userId}, ${`Org key ${label}`}, ${email}, ${email}, true, now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${userId})`
    await tx`insert into member (id, user_id, organization_id, role)
      values (${generateId()}, ${userId}, ${fixture.orgId}, ${role})`
    await tx`insert into session (id, token, user_id, active_organization_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${token}, ${userId}, ${fixture.orgId}, now() + interval '1 day', now(), now())`
  })
  return {
    userId,
    cookie: encodeURIComponent(`${token}.${await makeSignature(token, authSecret)}`),
  }
}

async function seedFixture(): Promise<Fixture> {
  const suffix = generateId().replaceAll('-', '')
  const fixture: Fixture = {
    orgId: generateId(),
    workspaceId: generateId(),
    domain: `org-keys-e2e-${suffix}.test`,
    owner: { userId: '', cookie: '' },
  }
  fixtures.push(fixture)
  await sql`insert into organization (id, name, slug, created_at)
    values (${fixture.orgId}, 'Org keys E2E', ${`org-keys-e2e-${suffix}`}, now())`
  fixture.owner = await seedPerson(fixture, 'owner', 'owner')
  await sql.begin(async (tx) => {
    await tx`insert into project (id, name, owner_id, organization_id)
      values (${fixture.workspaceId}, 'Org keys E2E', ${fixture.owner.userId}, ${fixture.orgId})`
    await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id, organization_id)
      values (${fixture.workspaceId}, ${fixture.workspaceId}, 'Org keys E2E', ${fixture.owner.userId}, ${fixture.owner.userId}, ${fixture.orgId})`
    await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
      values (${generateId()}, ${fixture.owner.userId}, 'workspace', ${fixture.workspaceId}, 'admin')`
    await tx`insert into subscription (id, plan, reference_id, status, seats, metadata, period_start, period_end)
      values (${generateId()}, 'enterprise', ${fixture.orgId}, 'active', 50,
        ${tx.json({ plan: 'enterprise', referenceId: fixture.orgId, seats: 50, monthlyPrice: 100 })},
        now(), now() + interval '1 month')`
  })
  return fixture
}

function keysPath(fixture: Fixture, suffix = '') {
  return `/api/organizations/${fixture.orgId}/api-keys${suffix}`
}

async function createKey(fixture: Fixture, by: Person, name: string, expected = 200) {
  const body = await request(keysPath(fixture), {
    method: 'POST',
    session: by,
    body: { name, scopes: ['org-members:read'] },
    expected,
  })
  if (isRecordLike(body.key)) issuedKeyIds.push(string(body.key.id))
  return body
}

function listMembers(fixture: Fixture, apiKey: string, expected = 200) {
  return request(`/api/v2/organizations/${fixture.orgId}/members`, { apiKey, expected })
}

async function cleanup() {
  for (const fixture of [...fixtures].reverse()) {
    await sql.begin(async (tx) => {
      const users = await tx`select id from "user" where email like ${`%@${fixture.domain}`}`
      const userIds = users.map((row) => string(row.id))
      const keys =
        await tx`select id from organization_api_key where organization_id = ${fixture.orgId}`
      if (keys.length) {
        await tx`delete from audit_log where resource_id in ${tx(keys.map((row) => string(row.id)))}`
      }
      await tx`delete from permissions where entity_type = 'workspace' and entity_id = ${fixture.workspaceId}`
      await tx`delete from workspace where id = ${fixture.workspaceId}`
      await tx`delete from project where id = ${fixture.workspaceId}`
      await tx`delete from subscription where reference_id = ${fixture.orgId}`
      await tx`delete from organization where id = ${fixture.orgId}`
      if (userIds.length) await tx`delete from "user" where id in ${tx(userIds)}`
    })
  }
  for (const fixture of fixtures) {
    for (const pattern of [
      `*organization:${fixture.orgId}*`,
      ...issuedKeyIds.map((id) => `*org-api-key:${id}*`),
    ]) {
      const keys = await redis.keys(pattern)
      if (keys.length) await redis.del(...keys)
    }
  }
}

async function run() {
  const primary = await seedFixture()
  const other = await seedFixture()
  const admin = await seedPerson(primary, 'admin', 'admin')
  const member = await seedPerson(primary, 'member', 'member')
  let secret = ''
  let keyId = ''

  await check('Members who are not administrators cannot list or create keys', async () => {
    await request(keysPath(primary), { session: member, expected: 403 })
    await createKey(primary, member, 'Not allowed', 403)
  })

  await check('A key cannot be granted a scope no endpoint honors', async () => {
    await request(keysPath(primary), {
      method: 'POST',
      session: admin,
      body: { name: 'Unissuable', scopes: ['workspaces:create'] },
      expected: 400,
    })
  })

  await check(
    'An administrator creates a key whose secret is returned once and never stored',
    async () => {
      const created = record((await createKey(primary, admin, 'IT automation')).key)
      secret = string(created.key)
      keyId = string(created.id)
      assert.match(secret, /^sk-sim-org-/)
      assert.equal(created.displayKey, `sk-sim-org-...${secret.slice(-4)}`)
      const [row] = await sql`select key_hash from organization_api_key where id = ${keyId}`
      assert.equal(row.key_hash, createHash('sha256').update(secret).digest('hex'))
      const stored = JSON.stringify(
        await sql`select * from organization_api_key where id = ${keyId}`
      )
      assert(!stored.includes(secret), 'The secret must not be stored')
      const listed = JSON.stringify(await request(keysPath(primary), { session: admin }))
      assert(!listed.includes(secret), 'The list must not return the secret')
      assert(listed.includes('IT automation'))
    }
  )

  await check('Two concurrent creates with one name yield one key and one conflict', async () => {
    const results = await Promise.allSettled([
      createKey(primary, admin, 'Race'),
      createKey(primary, admin, 'Race'),
    ])
    const rejected = results.filter(
      (result): result is PromiseRejectedResult => result.status === 'rejected'
    )
    assert.equal(rejected.length, 1)
    assert.match(getErrorMessage(rejected[0].reason), /: 409 /)
    const [{ count }] =
      await sql`select count(*)::int as count from organization_api_key where organization_id = ${primary.orgId} and name = 'Race'`
    assert.equal(count, 1)
  })

  await check('The key lists its own organization members', async () => {
    const body = await listMembers(primary, secret)
    assert(Array.isArray(body.data))
    const emails = body.data.map((row) => string(record(row).email))
    assert(emails.includes(`owner@${primary.domain}`))
    assert(emails.includes(`member@${primary.domain}`))
    // Last use is written after the response, so poll for it.
    let lastUsed: unknown = null
    for (let attempt = 0; attempt < 20 && !lastUsed; attempt++) {
      if (attempt) await sleep(250)
      ;[{ last_used: lastUsed }] =
        await sql`select last_used from organization_api_key where id = ${keyId}`
    }
    assert(lastUsed, 'Using the key records its last use')
  })

  await check('The key answers 404 for another organization', async () => {
    await listMembers(other, secret, 404)
  })

  await check(
    'The key answers 404 for operations that do not admit organization keys',
    async () => {
      await request(`/api/v2/organizations/${primary.orgId}/workspaces`, {
        apiKey: secret,
        expected: 404,
      })
      await request('/api/v2/workspaces', { apiKey: secret, expected: 404 })
      await request(`/api/v2/workspaces/${primary.workspaceId}/members`, {
        apiKey: secret,
        expected: 404,
      })
      await request('/api/v2/meta', { apiKey: secret, expected: 404 })
    }
  )

  await check('Surfaces that never admit organization keys treat one as invalid', async () => {
    await request(`/api/mcp/search/organizations/${primary.orgId}`, {
      method: 'POST',
      apiKey: secret,
      body: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      expected: 401,
    })
  })

  await check('A key without the operation scope answers 404', async () => {
    await sql`update organization_api_key set scopes = ${sql.json(['workspaces:create'])} where id = ${keyId}`
    try {
      await listMembers(primary, secret, 404)
    } finally {
      await sql`update organization_api_key set scopes = ${sql.json(['org-members:read'])} where id = ${keyId}`
    }
    await listMembers(primary, secret)
  })

  await check('Deleting the administrator who created the key does not break it', async () => {
    await sql`delete from "user" where id = ${admin.userId}`
    await listMembers(primary, secret)
  })

  await check('A lapsed Enterprise plan stops the key until the plan returns', async () => {
    await sql`update subscription set status = 'canceled' where reference_id = ${primary.orgId}`
    try {
      const refused = await listMembers(primary, secret, 401)
      assert.match(JSON.stringify(refused), /Enterprise plan/)
      await createKey(primary, primary.owner, 'While lapsed', 403)
    } finally {
      await sql`update subscription set status = 'active' where reference_id = ${primary.orgId}`
    }
    await listMembers(primary, secret)
  })

  await check('An expired key answers 401 with the expiry message', async () => {
    await sql`update organization_api_key set expires_at = now() - interval '1 minute' where id = ${keyId}`
    try {
      const refused = await listMembers(primary, secret, 401)
      assert.match(JSON.stringify(refused), /API key has expired/)
    } finally {
      await sql`update organization_api_key set expires_at = null where id = ${keyId}`
    }
  })

  await check('Revoking the key ends its access and is audited', async () => {
    await request(keysPath(primary, `/${keyId}`), { method: 'DELETE', session: primary.owner })
    await listMembers(primary, secret, 401)
    await request(keysPath(primary, `/${keyId}`), {
      method: 'DELETE',
      session: primary.owner,
      expected: 404,
    })
    const audits = await sql`select action, resource_name from audit_log
      where resource_id = ${keyId} order by created_at`
    assert.deepEqual(
      audits.map((row) => row.action),
      ['organization_api_key.created', 'organization_api_key.revoked']
    )
    assert(audits.every((row) => row.resource_name === 'IT automation'))
  })

  await check(
    'An administrator of another organization cannot revoke this one’s keys',
    async () => {
      const created = record((await createKey(primary, primary.owner, 'Kept')).key)
      await request(`/api/organizations/${other.orgId}/api-keys/${string(created.id)}`, {
        method: 'DELETE',
        session: other.owner,
        expected: 404,
      })
      await listMembers(primary, string(created.key))
    }
  )
}

try {
  await run()
} catch (error) {
  logger.error('Organization API keys E2E failed', { error: getErrorMessage(error) })
  process.exitCode = 1
} finally {
  try {
    await cleanup()
  } catch (error) {
    logger.error('Organization API keys E2E cleanup failed', { error: getErrorMessage(error) })
    process.exitCode = 1
  }
  await sql.end()
  redis.disconnect()
  const report = {
    startedAt,
    completedAt: new Date().toISOString(),
    status: process.exitCode ? 'failed' : 'passed',
    transport: 'Real HTTP against a local Next.js app, PostgreSQL, and Redis',
    requestCount,
    checks,
  }
  if (process.env.ORG_API_KEYS_E2E_REPORT_PATH) {
    await writeFile(
      process.env.ORG_API_KEYS_E2E_REPORT_PATH,
      `${JSON.stringify(report, null, 2)}\n`
    )
  }
  logger.info(
    `Organization API keys E2E ${report.status}: ${checks.filter((item) => item.status === 'passed').length}/${checks.length} checks, ${requestCount} HTTP requests`
  )
}
