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
 * `fixtures/api-contract.json`, with ids replaced by their order of appearance and times and
 * cursors by a placeholder. A path may cost fewer round trips than the fixture says, never more: a
 * new query on a hot path is a deliberate change to the fixture, not an accident.
 *
 * When a change is meant to alter an answer or a count, copy the path's new value from `observed`
 * in the report (the `e2e-reports-cli` artifact in CI) into the fixture.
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
const workflowId = generateId()
const folderId = generateId()
const runId = generateId()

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
    await tx`insert into folder (id, resource_type, name, user_id, workspace_id)
      values (${folderId}, 'table', 'Contacts', ${owner.userId}, ${workspaceId})`
    await tx`insert into workflow (id, user_id, workspace_id, name, last_synced, created_at, updated_at)
      values (${workflowId}, ${owner.userId}, ${workspaceId}, 'Contract workflow', now(), now(), now())`
    await tx`insert into workflow_blocks (id, workflow_id, type, name, position_x, position_y, sub_blocks)
      values (${generateId()}, ${workflowId}, 'start_trigger', 'Start', 0, 0,
        ${JSON.stringify({ inputFormat: { id: 'inputFormat', type: 'input-format', value: [] } })}::text::jsonb)`
    const snapshotId = generateId()
    await tx`insert into workflow_execution_snapshots (id, workflow_id, state_hash, state_data)
      values (${snapshotId}, ${workflowId}, 'contract',
        ${JSON.stringify({ blocks: {}, edges: [], loops: {}, parallels: {} })}::text::jsonb)`
    await tx`insert into workflow_execution_logs (id, workflow_id, workspace_id, execution_id,
        state_snapshot_id, level, status, trigger, started_at, ended_at, total_duration_ms,
        execution_data, cost_total)
      values (${generateId()}, ${workflowId}, ${workspaceId}, ${runId}, ${snapshotId}, 'info',
        'completed', 'api', now() - interval '1 minute', now() - interval '59 seconds', 1000,
        ${JSON.stringify({ finalOutput: { answer: 42 }, traceSpans: [] })}::text::jsonb, 0.005)`
    await tx`insert into usage_log (id, user_id, category, source, description, cost, workspace_id, workflow_id, execution_id)
      values (${generateId()}, ${owner.userId}, 'fixed', 'workflow', 'execution_fee', 0.005,
        ${workspaceId}, ${workflowId}, ${runId})`
  })
}

async function cleanup() {
  // Snapshots outlive their workflow, so they go first, after the logs that reference them.
  await sql`delete from usage_log where execution_id = ${runId}`
  await sql`delete from workflow_execution_logs where workflow_id = ${workflowId}`
  await sql`delete from workflow_execution_snapshots where workflow_id = ${workflowId}`
  await sql.begin(async (tx) => {
    await tx`delete from workspace where id = ${workspaceId}`
    await tx`delete from project where id = ${workspaceId}`
    await tx`delete from "user" where id in (${owner.userId}, ${outsider.userId})`
  })
}

/**
 * Labels ids by first appearance, so equal ids stay equal, and masks what differs on every run:
 * times, request ids, cursors and the app's own address.
 */
function createNormalizer() {
  const labels = new Map<string, string>()
  const label = (kind: string, value: string) => {
    if (!labels.has(value)) labels.set(value, `<${kind}-${labels.size + 1}>`)
    return labels.get(value) ?? value
  }
  const text = (value: string) =>
    value
      .replaceAll(baseUrl.origin, '<app>')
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
  assert.notEqual(response.status, 429, 'The suite was rate limited, so nothing it saw counts')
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

async function countRoundTrips(
  request: () => Promise<Response>,
  expectedStatus: number
): Promise<number> {
  let least = Number.POSITIVE_INFINITY
  for (let attempt = 0; attempt < COUNTED_TRIES; attempt++) {
    const before = await readRoundTrips()
    const response = await request()
    await response.text()
    assert.notEqual(response.status, 429, 'The suite was rate limited, so nothing it saw counts')
    // An early refusal costs less than the real answer, so it must never become the count.
    assert.equal(response.status, expectedStatus, 'A counted request answered differently')
    // Writes left running after the response (an audit row, a key's last use) land in this wait,
    // so they are always counted rather than sometimes.
    await sleep(150)
    least = Math.min(least, (await readRoundTrips()) - before)
  }
  assert(least > 0, 'No round trips were counted: the app is not using the relay')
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
  await created({
    name: 'create table in a folder',
    method: 'POST',
    path: '/api/v2/tables',
    body: {
      workspaceId,
      name: 'contract_notes',
      folderPath: '/Contacts',
      schema: { columns: [{ name: 'note', type: 'string' }] },
    },
  })
  await created({
    name: 'deploy workflow',
    method: 'POST',
    path: `/api/v2/workflows/${workflowId}/deploy`,
    body: {},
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
    { name: 'read a log', method: 'GET', path: `/api/v2/logs/${runId}` },
    {
      name: 'list tables in a folder',
      method: 'GET',
      path: `/api/v2/tables${query}&folderPath=${encodeURIComponent('/Contacts')}`,
    },
    {
      name: 'read a deployment',
      method: 'GET',
      path: `/api/v2/workflows/${workflowId}/deployment`,
    },
    { name: 'read a missing log', method: 'GET', path: '/api/v2/logs/missing-run' },
    { name: 'list files', method: 'GET', path: `/api/v2/files${query}` },
    { name: 'list knowledge bases', method: 'GET', path: `/api/v2/knowledge${query}` },
  ]
}

const observed: Record<string, Record<string, Observation>> = {}
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []

async function check(name: string, run: () => Promise<void>) {
  const started = performance.now()
  const durationMs = () => Math.round(performance.now() - started)
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: durationMs() })
  } catch (error) {
    checks.push({ name, status: 'failed', durationMs: durationMs(), error: getErrorMessage(error) })
    logger.error(`FAIL ${name}`, { error: getErrorMessage(error) })
  }
}

async function observePath(target: ApiPath): Promise<Record<string, Observation>> {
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
  for (const [caller, apiKey] of [
    ['workspaceKey', workspaceApiKey],
    ['owner', owner.apiKey],
  ] as const) {
    cases[caller].roundTrips = await countRoundTrips(
      () => send(target, apiKey),
      cases[caller].status
    )
  }
  return cases
}

function assertUnchanged(name: string, cases: Record<string, Observation>, expectedCases: unknown) {
  assert(isRecordLike(expectedCases), 'The fixture does not have this path')
  assert.deepEqual(Object.keys(cases).sort(), Object.keys(expectedCases).sort(), 'Callers differ')
  for (const [caller, { roundTrips, ...answer }] of Object.entries(cases)) {
    const expected: unknown = expectedCases[caller]
    assert(isRecordLike(expected))
    const { roundTrips: allowed, ...expectedAnswer } = expected
    assert.deepEqual(answer, expectedAnswer, `${caller} gets a different answer`)
    if (roundTrips === undefined) continue
    assert(typeof allowed === 'number', `${caller} has no recorded round trips`)
    assert(roundTrips <= allowed, `${caller} costs ${roundTrips} round trips, up from ${allowed}`)
    if (roundTrips < allowed) {
      logger.warn('A path got cheaper: lower its round trips in the fixture to keep the gain', {
        path: name,
        caller,
        roundTrips,
        allowed,
      })
    }
  }
}

async function run() {
  await seed()
  const paths = await buildPaths()
  const fixture: unknown = recording ? {} : JSON.parse(await readFile(FIXTURE_PATH, 'utf8'))
  assert(isRecordLike(fixture), 'The contract fixture is an object')
  for (const target of paths) {
    await check(target.name, async () => {
      const cases = await observePath(target)
      observed[target.name] = cases
      if (!recording) assertUnchanged(target.name, cases, fixture[target.name])
    })
  }
  if (recording) return
  await check('the fixture has no path the suite no longer asks', async () => {
    assert.deepEqual(Object.keys(fixture).sort(), paths.map(({ name }) => name).sort())
  })
}

try {
  await check('the suite ran', run)
} finally {
  await check('fixtures are removed', cleanup)
  await sql.end()
  await mkdir(dirname(resolve(reportPath)), { recursive: true })
  await writeFile(reportPath, `${JSON.stringify({ checks, observed }, null, 2)}\n`)
}
if (checks.some(({ status }) => status === 'failed')) {
  logger.error(
    'If this change is intended, copy the new values from `observed` in the report into scripts/fixtures/api-contract.json',
    { reportPath }
  )
  process.exit(1)
}
logger.info('API contract holds', { paths: Object.keys(observed).length, recording })
