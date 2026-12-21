import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import postgres from 'postgres'

/**
 * Locks what the busiest API paths return, and how many database round trips each one costs,
 * against a separately running local app over real HTTP.
 *
 * Every path is asked by its owner, by a person with no access, with no key, and with bad input
 * where it takes any. Status, content type, cache headers and body must equal
 * `fixtures/api-contract.json`, with ids and times replaced by their order of appearance. A path
 * may cost fewer round trips than the fixture says, never more: a new query on a hot path is a
 * deliberate change to the fixture, not an accident.
 *
 * `API_CONTRACT_E2E_RECORD=true` writes what it saw to the report without comparing, to record
 * the fixture from the code before a change.
 *
 * Requires API_CONTRACT_E2E_BASE_URL, API_CONTRACT_E2E_DATABASE_URL,
 * API_CONTRACT_E2E_ROUND_TRIPS_URL and API_CONTRACT_E2E_REPORT_PATH.
 */
const logger = createLogger('ApiContractE2E')
const FIXTURE_PATH = fileURLToPath(new URL('./fixtures/api-contract.json', import.meta.url))
/** Background work shares the relay, so a path's cost is the least any of its tries took. */
const COUNTED_TRIES = 7
const LOCKED_HEADERS = ['content-type', 'cache-control', 'www-authenticate', 'vary']
const ROW_COUNT = 30

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('API_CONTRACT_E2E_BASE_URL'))
const roundTripsUrl = requiredEnvironment('API_CONTRACT_E2E_ROUND_TRIPS_URL')
const reportPath = requiredEnvironment('API_CONTRACT_E2E_REPORT_PATH')
const recording = process.env.API_CONTRACT_E2E_RECORD === 'true'
const sql = postgres(
  assertDisposableTestDatabaseUrl(requiredEnvironment('API_CONTRACT_E2E_DATABASE_URL')).toString(),
  { max: 1 }
)
assert(new Set(['localhost', '127.0.0.1', '[::1]']).has(baseUrl.hostname), 'Use a loopback app')

interface Person {
  userId: string
  apiKey: string
}

const owner: Person = { userId: generateId(), apiKey: `sk-sim-fixture-${generateId()}` }
const outsider: Person = { userId: generateId(), apiKey: `sk-sim-fixture-${generateId()}` }
const workspaceApiKey = `sk-sim-fixture-${generateId()}`
const workspaceId = generateId()

interface Observation {
  status: number
  headers: Record<string, string>
  body: unknown
  roundTrips?: number
}

interface ApiPath {
  name: string
  method: 'GET' | 'POST' | 'DELETE'
  path: string
  body?: unknown
  /** A request the route must refuse, with the same exact error every time. */
  bad?: { path?: string; body?: unknown }
}

async function seed() {
  await sql.begin(async (tx) => {
    for (const [name, person] of [
      ['Contract owner', owner],
      ['Contract outsider', outsider],
    ] as const) {
      const email = `${person.userId}@api-contract.test`
      await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
        values (${person.userId}, ${name}, ${email}, ${email}, true, now(), now())`
      await tx`insert into user_stats (id, user_id) values (${generateId()}, ${person.userId})`
      await tx`insert into api_key (id, user_id, name, key, key_hash, type)
        values (${generateId()}, ${person.userId}, ${name}, ${person.apiKey}, ${sha256Hex(person.apiKey)}, 'personal')`
    }
    await tx`insert into project (id, name, owner_id)
      values (${workspaceId}, 'Contract project', ${owner.userId})`
    await tx`insert into workspace (id, project_id, name, owner_id, billed_account_user_id)
      values (${workspaceId}, ${workspaceId}, 'Contract workspace', ${owner.userId}, ${owner.userId})`
    await tx`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
      values (${generateId()}, ${owner.userId}, 'workspace', ${workspaceId}, 'admin')`
    await tx`insert into api_key (id, user_id, workspace_id, created_by, name, key, key_hash, type)
      values (${generateId()}, ${owner.userId}, ${workspaceId}, ${owner.userId}, 'Contract workspace key',
        ${workspaceApiKey}, ${sha256Hex(workspaceApiKey)}, 'workspace')`
  })
}

async function cleanup() {
  await sql.begin(async (tx) => {
    await tx`delete from workspace where id = ${workspaceId}`
    await tx`delete from project where id = ${workspaceId}`
    await tx`delete from "user" where id in (${owner.userId}, ${outsider.userId})`
  })
}

/** Replaces ids and times with labels numbered by first appearance, so equal values stay equal. */
function createNormalizer() {
  const labels = new Map<string, string>()
  const label = (kind: string, value: string) => {
    if (!labels.has(value)) labels.set(value, `<${kind}-${labels.size + 1}>`)
    return labels.get(value) ?? value
  }
  const text = (value: string) =>
    value
      .replaceAll(/\d{4}-\d{2}-\d{2}T[\d:.]+Z/g, '<time>')
      .replaceAll(
        /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|(?:tbl|row|col)_[0-9a-zA-Z]{8,}/g,
        (id) => label('id', id)
      )
  const normalize = (value: unknown, key = ''): unknown => {
    if (key === 'requestId' || key === 'nextCursor') return value === null ? null : `<${key}>`
    if (typeof value === 'string') return text(value)
    if (Array.isArray(value)) return value.map((item) => normalize(item))
    if (!isRecordLike(value)) return value
    return Object.fromEntries(
      Object.entries(value).map(([name, item]) => [text(name), normalize(item, name)])
    )
  }
  return normalize
}

async function send(
  target: ApiPath,
  apiKey: string | null,
  body = target.body,
  path = target.path
) {
  // boundary-raw-fetch: protocol E2E exercises a separately running local app over real HTTP
  return fetch(new URL(path, baseUrl), {
    method: target.method,
    headers: {
      ...(apiKey ? { 'x-api-key': apiKey } : {}),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(60_000),
  })
}

async function observe(response: Response): Promise<Observation> {
  const raw = await response.text()
  let body: unknown = raw
  try {
    body = JSON.parse(raw)
  } catch {
    // Not JSON: locked as text.
  }
  const headers = Object.fromEntries(
    LOCKED_HEADERS.flatMap((name) => {
      const value = response.headers.get(name)
      return value === null ? [] : [[name, value]]
    })
  )
  return { status: response.status, headers, body: createNormalizer()(body) }
}

async function readRoundTrips(): Promise<number> {
  // boundary-raw-fetch: reads the local round-trip relay's counter
  const payload: unknown = await (await fetch(roundTripsUrl)).json()
  assert(isRecordLike(payload) && typeof payload.roundTrips === 'number', 'No round-trip count')
  return payload.roundTrips
}

async function countRoundTrips(request: () => Promise<Response>): Promise<number> {
  let least = Number.POSITIVE_INFINITY
  for (let attempt = 0; attempt < COUNTED_TRIES; attempt++) {
    const before = await readRoundTrips()
    await (await request()).text()
    // Writes left running after the response (an audit row, a key's last use) land in this wait,
    // so they are always counted rather than sometimes.
    await sleep(150)
    least = Math.min(least, (await readRoundTrips()) - before)
  }
  return least
}

async function created(target: ApiPath): Promise<Record<string, unknown>> {
  const response = await send(target, owner.apiKey)
  const payload: unknown = await response.json()
  assert(response.ok, `${target.name} failed with ${response.status}: ${JSON.stringify(payload)}`)
  assert(isRecordLike(payload) && isRecordLike(payload.data), `${target.name} returned no data`)
  return payload.data
}

async function buildPaths(): Promise<ApiPath[]> {
  const table = await created({
    name: 'create table',
    method: 'POST',
    path: '/api/v2/tables',
    body: {
      workspaceId,
      name: 'contract_people',
      schema: {
        columns: [
          { name: 'email', type: 'string', required: true, unique: true },
          { name: 'age', type: 'number' },
          { name: 'active', type: 'boolean' },
        ],
      },
    },
  })
  const tableId = isRecordLike(table.table) ? table.table.id : table.id
  assert(typeof tableId === 'string', 'The new table names itself')
  const tablePath = `/api/v2/tables/${tableId}`
  await created({
    name: 'insert rows',
    method: 'POST',
    path: `${tablePath}/rows`,
    body: {
      workspaceId,
      rows: Array.from({ length: ROW_COUNT }, (_, index) => ({
        email: `person-${index}@example.com`,
        age: 20 + index,
        active: index % 2 === 0,
      })),
    },
  })
  const query = `?workspaceId=${workspaceId}`
  return [
    {
      name: 'list tables',
      method: 'GET',
      path: `/api/v2/tables${query}`,
      bad: { path: `/api/v2/tables${query}&limit=not-a-number` },
    },
    {
      name: 'list tables in a missing folder',
      method: 'GET',
      path: `/api/v2/tables${query}&folderPath=${encodeURIComponent('/missing')}`,
    },
    {
      name: 'query rows',
      method: 'POST',
      path: `${tablePath}/query`,
      body: { workspaceId, limit: 5 },
      bad: { body: { workspaceId, limit: 'five' } },
    },
    { name: 'list rows', method: 'GET', path: `${tablePath}/rows${query}&limit=5` },
    {
      name: 'upsert an existing row',
      method: 'POST',
      path: `${tablePath}/rows/upsert`,
      body: { workspaceId, data: { email: 'person-1@example.com', age: 40, active: true } },
      bad: { body: { workspaceId, data: { age: 'old' } } },
    },
    {
      name: 'read a missing row',
      method: 'GET',
      path: `${tablePath}/rows/row_missing${query}`,
    },
    {
      name: 'list workflows',
      method: 'GET',
      path: `/api/v2/workflows${query}`,
      bad: { path: '/api/v2/workflows' },
    },
    { name: 'list logs', method: 'GET', path: `/api/v2/logs${query}` },
    { name: 'read a missing log', method: 'GET', path: '/api/v2/logs/missing-run' },
    { name: 'list files', method: 'GET', path: `/api/v2/files${query}` },
    { name: 'list knowledge bases', method: 'GET', path: `/api/v2/knowledge${query}` },
  ]
}

const observed: Record<string, Record<string, Observation>> = {}
const failures: string[] = []

async function run() {
  const paths = await buildPaths()
  for (const target of paths) {
    const cases: Record<string, Observation> = {
      owner: await observe(await send(target, owner.apiKey)),
      workspaceKey: await observe(await send(target, workspaceApiKey)),
      outsider: await observe(await send(target, outsider.apiKey)),
      signedOut: await observe(await send(target, null)),
    }
    if (target.bad) {
      cases.badInput = await observe(
        await send(target, owner.apiKey, target.bad.body ?? target.body, target.bad.path)
      )
    }
    cases.workspaceKey.roundTrips = await countRoundTrips(() => send(target, workspaceApiKey))
    cases.owner.roundTrips = await countRoundTrips(() => send(target, owner.apiKey))
    observed[target.name] = cases
  }
  if (recording) return

  const fixture: unknown = JSON.parse(await readFile(FIXTURE_PATH, 'utf8'))
  assert(isRecordLike(fixture), 'The contract fixture is an object')
  assert.deepEqual(Object.keys(observed).sort(), Object.keys(fixture).sort(), 'Paths differ')
  for (const [name, cases] of Object.entries(observed)) {
    const expectedCases: unknown = fixture[name]
    assert(isRecordLike(expectedCases))
    for (const [caller, { roundTrips, ...answer }] of Object.entries(cases)) {
      const expected: unknown = expectedCases[caller]
      assert(isRecordLike(expected), `${name} as ${caller} is not in the fixture`)
      const { roundTrips: allowed, ...expectedAnswer } = expected
      try {
        assert.deepEqual(answer, expectedAnswer)
      } catch (error) {
        failures.push(`${name} as ${caller} answers differently: ${getErrorMessage(error)}`)
      }
      if (roundTrips !== undefined && typeof allowed === 'number' && roundTrips > allowed) {
        failures.push(`${name} as ${caller} costs ${roundTrips} round trips, up from ${allowed}`)
      }
    }
  }
}

try {
  await seed()
  await run()
} catch (error) {
  failures.push(getErrorMessage(error))
} finally {
  await cleanup().catch((error) => failures.push(`Cleanup failed: ${getErrorMessage(error)}`))
  await sql.end()
  await mkdir(dirname(resolve(reportPath)), { recursive: true })
  await writeFile(reportPath, `${JSON.stringify({ failures, observed }, null, 2)}\n`)
}
for (const failure of failures) logger.error(failure)
if (failures.length > 0) process.exit(1)
logger.info('API contract holds', { paths: Object.keys(observed).length, recording })
