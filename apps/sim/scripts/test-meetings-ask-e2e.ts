import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { toArray, toRecord } from '@sim/utils/object'
import { makeSignature } from 'better-auth/crypto'
import Redis from 'ioredis'
import postgres from 'postgres'

/**
 * Asking about a meeting, and finding meetings in Search, with a running Sim and a running
 * Mothership worker. Only the model is made up: this script is the Anthropic API the worker is
 * pointed at, so it sees every request a model would and answers as scripted.
 *
 * Both databases must be disposable: SQL seeds people and inspects what was kept, and nothing is
 * removed afterwards. `MEETINGS_ASK_E2E_SUITE` names what is running:
 *
 * - `current`: Sim with Meetings on and a worker that knows chat policies.
 * - `flag-off`: the same with Meetings off.
 * - `old-worker`: Sim with Meetings on and a worker from before chat policies.
 * - `old-sim`: Sim from before Meetings, on a database that has meeting chats.
 * - `old-pair`: both from before. Compares its model requests with what `flag-off` saved.
 *
 * `MEETINGS_ASK_E2E_CAPTURE_PATH` holds the model requests of one ordinary conversation, prompts
 * included: keep that file, and the servers' logs, as private as the worker is.
 */
const logger = createLogger('MeetingsAskE2E')
const SUITES = ['current', 'flag-off', 'old-worker', 'old-sim', 'old-pair'] as const
type Suite = (typeof SUITES)[number]

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

function loopback(name: string, protocols: string[]): URL {
  const url = new URL(requiredEnvironment(name))
  assert(['localhost', '127.0.0.1'].includes(url.hostname), `${name} must use a loopback host`)
  assert(protocols.includes(url.protocol), `${name} must be ${protocols.join(' or ')}`)
  return url
}

const suite = requiredEnvironment('MEETINGS_ASK_E2E_SUITE') as Suite
assert(SUITES.includes(suite), `MEETINGS_ASK_E2E_SUITE must be one of ${SUITES.join(', ')}`)
const baseUrl = loopback('MEETINGS_ASK_E2E_BASE_URL', ['http:'])
const redisUrl = loopback('MEETINGS_ASK_E2E_REDIS_URL', ['redis:'])
const providerPort = Number(requiredEnvironment('MEETINGS_ASK_E2E_PROVIDER_PORT'))
const authSecret = requiredEnvironment('MEETINGS_ASK_E2E_AUTH_SECRET')
const internalSecret = requiredEnvironment('MEETINGS_ASK_E2E_INTERNAL_SECRET')
const reportPath = requiredEnvironment('MEETINGS_ASK_E2E_REPORT_PATH')
/** Written by one suite, and compared with by the other. */
const capturePath =
  suite === 'flag-off' || suite === 'old-pair'
    ? requiredEnvironment('MEETINGS_ASK_E2E_CAPTURE_PATH')
    : null
/** The suites that look through the servers' logs for what must not be kept. */
const readsLogs = suite === 'current' || suite === 'old-worker'
/** Comma separated. */
const logPaths = readsLogs
  ? requiredEnvironment('MEETINGS_ASK_E2E_LOG_PATHS')
      .split(',')
      .map((path) => path.trim())
      .filter(Boolean)
  : []
assert(!readsLogs || logPaths.length > 0, 'MEETINGS_ASK_E2E_LOG_PATHS must name a log')

const database = (name: string) =>
  postgres(assertDisposableTestDatabaseUrl(requiredEnvironment(name)).toString(), { max: 2 })
const sql = database('MEETINGS_ASK_E2E_DATABASE_URL')
const workerSql = database('MEETINGS_ASK_E2E_WORKER_DATABASE_URL')

const TURN_TIMEOUT_MS = 90_000
const CHECK_TIMEOUT_MS = 240_000
/** The tools a chat about a meeting may use. */
const ASK_TOOLS = ['search_workspace', 'read_document', 'search_people', 'search_experts']
const NOT_ALLOWED = 'This tool is not available in this chat.'
/** Why a chat about a meeting takes no more than a question. */
const ANSWERS_ONLY = 'This chat only answers questions, without attachments or context.'

const startedAt = new Date().toISOString()
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const observations: Record<string, unknown> = {}

/** A check that outlasts its time ends the run: it may still be changing what later ones read. */
class CheckTimeout extends Error {}

async function check(name: string, run: () => Promise<void>): Promise<void> {
  const started = performance.now()
  const durationMs = () => Math.round(performance.now() - started)
  const timeout = new AbortController()
  try {
    await Promise.race([
      run(),
      sleep(CHECK_TIMEOUT_MS).then(() => {
        if (!timeout.signal.aborted)
          throw new CheckTimeout(`Still running after ${CHECK_TIMEOUT_MS} ms`)
      }),
    ])
    checks.push({ name, status: 'passed', durationMs: durationMs() })
    logger.info(`PASS ${name}`)
  } catch (error) {
    const message = getErrorMessage(error)
    checks.push({ name, status: 'failed', durationMs: durationMs(), error: message })
    logger.error(`FAIL ${name}`, { error: message })
    if (error instanceof CheckTimeout) throw new CheckTimeout(`Stopped after ${name} timed out`)
  } finally {
    timeout.abort()
  }
}

/* The model. */

interface ModelRequest {
  /** The body as it was sent. */
  raw: string
  tools: string[]
  /** What each tool call of the rounds before this one came to, by call ID. */
  results: Map<string, { text: string; isError: boolean }>
  receivedAt: number
}

/** What the model answers one request with; `before` runs first, while the worker waits. */
interface Round {
  text?: string
  tools?: { name: string; input: Record<string, unknown> }[]
  before?: () => Promise<unknown>
}
type ScriptedRound = Round | ((request: ModelRequest) => Round)

interface Script {
  rounds: ScriptedRound[]
  requests: ModelRequest[]
  /** What went wrong in the script itself. */
  failure?: unknown
}

const scripts = new Map<string, Script>()
let modelRequests = 0

function readModelRequest(raw: string): ModelRequest {
  const body = toRecord(JSON.parse(raw))
  const results: ModelRequest['results'] = new Map()
  for (const message of toArray(body.messages)) {
    for (const part of toArray(toRecord(message).content)) {
      const block = toRecord(part)
      if (block.type !== 'tool_result') continue
      const text =
        typeof block.content === 'string' ? block.content : JSON.stringify(block.content ?? '')
      results.set(String(block.tool_use_id), { text, isError: block.is_error === true })
    }
  }
  const tools = toArray(body.tools).map((tool) => String(toRecord(tool).name))
  return { raw, tools, results, receivedAt: performance.now() }
}

/** The turn a request belongs to: the latest whose message it holds. Turns never overlap. */
function scriptOf(raw: string): Script | undefined {
  let found: Script | undefined
  for (const [id, script] of scripts) if (raw.includes(id)) found = script
  return found
}

function streamEvents({ text, tools = [] }: Round, round: number) {
  const events: Record<string, unknown>[] = [
    {
      type: 'message_start',
      message: {
        id: `msg_${generateShortId()}`,
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'claude-sonnet-5-5',
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
  ]
  let index = 0
  const block = (content: Record<string, unknown>, delta: Record<string, unknown>) => {
    events.push(
      { type: 'content_block_start', index, content_block: content },
      { type: 'content_block_delta', index, delta },
      { type: 'content_block_stop', index }
    )
    index++
  }
  if (text) block({ type: 'text', text: '' }, { type: 'text_delta', text })
  for (const { name, input } of tools) {
    block(
      { type: 'tool_use', id: `toolu_r${round}i${index}`, name, input: {} },
      { type: 'input_json_delta', partial_json: JSON.stringify(input) }
    )
  }
  events.push(
    {
      type: 'message_delta',
      delta: { stop_reason: tools.length ? 'tool_use' : 'end_turn', stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: 'message_stop' }
  )
  return events
}

async function answerModelRequest(request: IncomingMessage, response: ServerResponse) {
  let raw = ''
  for await (const chunk of request.setEncoding('utf8')) raw += chunk
  const path = new URL(request.url ?? '/', 'http://localhost').pathname
  const json = (body: unknown) => {
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }
  if (path.endsWith('/count_tokens')) return json({ input_tokens: 1_000 })
  if (!path.endsWith('/messages')) {
    response.writeHead(404).end()
    return
  }
  modelRequests++
  const asked = readModelRequest(raw)
  const streaming = toRecord(JSON.parse(raw)).stream === true
  /** A chat's title is asked for without tools. */
  const script = asked.tools.length ? scriptOf(raw) : undefined
  const index = script?.requests.push(asked) ?? 0
  const scripted = script?.rounds[index - 1]
  const round: Round = scripted
    ? typeof scripted === 'function'
      ? scripted(asked)
      : scripted
    : { text: script ? 'Done.' : 'A title' }
  if (script)
    await round.before?.().catch((error) => {
      script.failure = error
    })
  if (!streaming) {
    return json({
      id: `msg_${generateShortId()}`,
      type: 'message',
      role: 'assistant',
      model: 'claude-sonnet-5-5',
      content: [{ type: 'text', text: round.text ?? 'Done.' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 10, output_tokens: 5 },
    })
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' })
  for (const event of streamEvents(round, index))
    response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
  response.end()
}

const provider = createServer((request, response) => {
  answerModelRequest(request, response).catch((error) => {
    logger.error('The model failed to answer', { error: getErrorMessage(error) })
    response.destroy()
  })
})

/* Sim. */

interface Person {
  id: string
  cookie: string
}

async function call(
  person: Person,
  method: string,
  path: string,
  body?: unknown
): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const response = await fetch(new URL(path, baseUrl), {
    method,
    headers: {
      cookie: person.cookie,
      origin: baseUrl.origin,
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
  })
  const text = await response.text()
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    parsed = {}
  }
  return { status: response.status, body: toRecord(parsed), text }
}

async function ok(person: Person, method: string, path: string, body?: unknown) {
  const response = await call(person, method, path, body)
  assert(
    response.status >= 200 && response.status < 300,
    `${method} ${path}: ${response.status} ${response.text.slice(0, 300)}`
  )
  return response.body
}

/** A request as the worker makes it. */
async function asWorker(
  path: string,
  identity: { userId: string; organizationId: string; chatId: string },
  body: unknown
) {
  const response = await fetch(new URL(path, baseUrl), {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': internalSecret,
      'x-mothership-user-id': identity.userId,
      'x-mothership-organization-id': identity.organizationId,
      'x-mothership-chat-id': identity.chatId,
    },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
  })
  return { status: response.status, text: await response.text() }
}

const cookieOf = async (userId: string) => {
  const token = generateShortId()
  await sql`insert into session (id, token, user_id, expires_at, created_at, updated_at)
    values (${generateId()}, ${token}, ${userId}, now() + interval '1 day', now(), now())`
  const signed = encodeURIComponent(`${token}.${await makeSignature(token, authSecret)}`)
  return `better-auth.session_token=${signed}`
}

async function seedOrganization() {
  const id = generateId()
  await sql`insert into organization (id, name, slug, created_at)
    values (${id}, 'Meetings E2E', ${id}, now())`
  return {
    id,
    async person(name: string, role: 'owner' | 'member' = 'member'): Promise<Person> {
      const userId = generateId()
      const email = `${userId}@meetings-e2e.test`
      await sql`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
        values (${userId}, ${name}, ${email}, ${email}, true, now(), now())`
      await sql`insert into user_stats (id, user_id) values (${generateId()}, ${userId})`
      await sql`insert into member (id, user_id, organization_id, role)
        values (${generateId()}, ${userId}, ${id}, ${role})`
      return { id: userId, cookie: await cookieOf(userId) }
    },
    async workspace(owner: Person): Promise<string> {
      const workspaceId = generateId()
      await sql`insert into project (id, name, owner_id, organization_id)
        values (${workspaceId}, 'E2E Project', ${owner.id}, ${id})`
      await sql`insert into workspace (id, project_id, name, owner_id, billed_account_user_id, organization_id)
        values (${workspaceId}, ${workspaceId}, 'E2E Workspace', ${owner.id}, ${owner.id}, ${id})`
      await sql`insert into permissions (id, user_id, entity_type, entity_id, permission_type)
        values (${generateId()}, ${owner.id}, 'workspace', ${workspaceId}, 'admin')`
      return workspaceId
    },
    chat: async (person: Person, mode: 'assistant' | 'agent' = 'assistant') =>
      String((await ok(person, 'POST', '/api/mothership/chats', { organizationId: id, mode })).id),
  }
}
type Organization = Awaited<ReturnType<typeof seedOrganization>>

/** A word nothing else contains, one token to a search and to a text index. */
const marker = (name: string) => `zq${name}${generateId().replaceAll('-', '').slice(0, 12)}`

interface Meeting {
  id: string
  title: string
  said: string
  summary: string
  notes: string
  invite: string
}

/**
 * A meeting recorded through the recorder's own routes. SQL adds what they cannot, and ends it:
 * stopping it would ask a model Sim calls itself for a summary.
 */
async function recordMeeting(organization: Organization, owner: Person): Promise<Meeting> {
  const meeting = await startMeeting(organization, owner)
  await endMeeting(meeting)
  return meeting
}

const endMeeting = ({ id }: Meeting) =>
  sql`update meeting set status = 'ready', ended_at = started_at, ended_by = 'owner' where id = ${id}`

async function startMeeting(organization: Organization, owner: Person): Promise<Meeting> {
  const meeting: Meeting = {
    id: generateId(),
    title: `Planning ${marker('title')}`,
    said: marker('said'),
    summary: marker('summary'),
    notes: marker('notes'),
    invite: marker('invite'),
  }
  const path = `/api/organizations/${organization.id}/meetings`
  await ok(owner, 'POST', path, {
    id: meeting.id,
    title: meeting.title,
    timeZone: 'UTC',
    deviceId: generateId(),
    takeover: false,
  })
  await say(organization, owner, meeting.id, 0, `we agreed that ${meeting.said} ships on Friday`)
  await sql`insert into meeting_note (meeting_id, content) values (${meeting.id}, ${meeting.notes})`
  await sql`insert into meeting_summary (meeting_id, gist, body, model, generated_at)
    values (${meeting.id}, ${meeting.summary}, 'The body.', 'test', now())`
  const event = {
    provider: 'google',
    calendarId: 'c',
    eventId: 'e',
    scheduledStart: startedAt,
    scheduledEnd: startedAt,
    description: meeting.invite,
  }
  await sql`update meeting set calendar_event = ${sql.json(event)} where id = ${meeting.id}`
  return meeting
}

const say = (organization: Organization, owner: Person, id: string, seq: number, text: string) =>
  ok(owner, 'POST', `/api/organizations/${organization.id}/meetings/${id}/segments`, {
    lines: [
      {
        seq,
        capture: 1,
        kind: 'speech',
        track: 'me',
        text,
        startMs: seq * 1_000,
        endMs: seq * 1_000,
      },
    ],
  })

const openChat = async (organization: Organization, person: Person, meetingId: string) =>
  String(
    (await ok(person, 'POST', `/api/organizations/${organization.id}/meetings/${meetingId}/chat`))
      .chatId
  )

interface Turn {
  id: string
  status: number
  /** Why Sim did not start it. */
  refusal: string
  /** The Assistant's words, as the browser received them. */
  text: string
  /** How it ended, as the browser was told. */
  ending: string | undefined
  errors: string[]
  firstTextMs: number | undefined
  firstRequestMs: number | undefined
  requests: ModelRequest[]
}

interface TurnOptions {
  organization: Organization
  person: Person
  chatId: string
  rounds: ScriptedRound[]
  mode?: 'assistant' | 'agent'
  extra?: Record<string, unknown>
}

/** Sends one message, as the app does, and reads the answer to its end. */
async function send({
  organization,
  person,
  chatId,
  rounds,
  mode = 'assistant',
  extra,
}: TurnOptions): Promise<Turn> {
  const id = generateId()
  const script: Script = { rounds, requests: [] }
  scripts.set(id, script)
  const started = performance.now()
  const response = await fetch(new URL('/api/mothership/chat', baseUrl), {
    method: 'POST',
    headers: {
      cookie: person.cookie,
      origin: baseUrl.origin,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      message: `What was decided? (${id})`,
      userMessageId: id,
      chatId,
      organizationId: organization.id,
      mode,
      ...extra,
    }),
    signal: AbortSignal.timeout(TURN_TIMEOUT_MS),
  })
  const turn: Turn = {
    id,
    status: response.status,
    refusal: '',
    text: '',
    ending: undefined,
    errors: [],
    firstTextMs: undefined,
    firstRequestMs: undefined,
    requests: script.requests,
  }
  if (!response.headers.get('content-type')?.includes('text/event-stream') || !response.body) {
    turn.refusal = await response.text()
    return turn
  }
  let buffered = ''
  const decoder = new TextDecoder()
  for await (const chunk of response.body) {
    buffered += decoder.decode(chunk, { stream: true })
    const lines = buffered.split('\n')
    buffered = lines.pop() ?? ''
    for (const line of lines) {
      if (!line.startsWith('data: {')) continue
      const event = toRecord(JSON.parse(line.slice('data: '.length)))
      const payload = toRecord(event.payload)
      if (event.type === 'text' && payload.channel === 'assistant') {
        turn.firstTextMs ??= performance.now() - started
        turn.text += String(payload.text)
      }
      if (event.type === 'error') turn.errors.push(JSON.stringify(payload))
      if (event.type === 'complete') turn.ending = String(payload.status)
    }
  }
  if (script.failure) throw script.failure
  const [first] = script.requests
  if (first) turn.firstRequestMs = first.receivedAt - started
  return turn
}

/** {@link send}, for a turn that should go well. */
async function ask(options: TurnOptions): Promise<Turn> {
  const turn = await send(options)
  assert.equal(
    turn.ending,
    'complete',
    `The turn did not complete: ${turn.status} ${turn.refusal.slice(0, 300)} ${turn.errors.join(' ')}`
  )
  return turn
}

function requestOf(turn: Turn, index: number): ModelRequest {
  const request = turn.requests[index]
  assert(request, `The model got ${turn.requests.length} requests, not ${index + 1}`)
  return request
}

const holds = (request: ModelRequest, words: string, what: string) =>
  assert(request.raw.includes(words), `The model request lacks ${what}`)
const lacks = (request: ModelRequest, words: string, what: string) =>
  assert(!request.raw.includes(words), `The model request holds ${what}`)

const resultOf = (request: ModelRequest, id: string) => {
  const result = request.results.get(id)
  assert(result, `No result for tool call ${id}; there are ${[...request.results.keys()].join()}`)
  return result
}

/* What was kept. */

async function tablesHolding(client: typeof sql, words: string): Promise<string[]> {
  const tables = await client<{ name: string }[]>`
    select quote_ident(table_schema) || '.' || quote_ident(table_name) as name
    from information_schema.tables
    where table_type = 'BASE TABLE' and table_schema not in ('pg_catalog', 'information_schema')`
  const holding: string[] = []
  for (const { name } of tables) {
    /** A row's text shows `bytea` in hex. */
    const [row] = await client.unsafe(
      `select 1 from ${name} held where held::text ilike $1 or held::text like $2 limit 1`,
      [`%${words}%`, `%${Buffer.from(words).toString('hex')}%`]
    )
    if (row) holding.push(name)
  }
  return holding.sort()
}

async function redisText(client: Redis, key: string): Promise<string> {
  switch (await client.type(key)) {
    case 'string':
      return (await client.get(key)) ?? ''
    case 'hash':
      return JSON.stringify(await client.hgetall(key))
    case 'list':
      return JSON.stringify(await client.lrange(key, 0, -1))
    case 'set':
      return JSON.stringify(await client.smembers(key))
    case 'zset':
      return JSON.stringify(await client.zrange(key, 0, -1))
    case 'stream':
      return JSON.stringify(await client.xrange(key, '-', '+'))
    default:
      return ''
  }
}

async function redisKeysHolding(words: string): Promise<string[]> {
  const holding: string[] = []
  for (let db = 0; db < 16; db++) {
    const client = new Redis(new URL(`/${db}`, redisUrl).toString(), { maxRetriesPerRequest: 2 })
    try {
      for (const key of await client.keys('*'))
        if (`${key}${await redisText(client, key)}`.includes(words)) holding.push(`${db}:${key}`)
    } finally {
      client.disconnect()
    }
  }
  return holding
}

async function logsHolding(words: string): Promise<string[]> {
  const holding: string[] = []
  for (const path of logPaths)
    if ((await readFile(path, 'utf8')).includes(words)) holding.push(path)
  return holding
}

/** Everywhere outside the model that holds `words` now. */
async function keptIn(words: string) {
  const [inSim, inWorker, inRedis, inLogs] = [
    await tablesHolding(sql, words),
    await tablesHolding(workerSql, words),
    await redisKeysHolding(words),
    await logsHolding(words),
  ]
  return { inSim, inWorker, inRedis, inLogs }
}

const MEETING_TABLES = [
  'meeting',
  'meeting_note',
  'meeting_passage',
  'meeting_segment',
  'meeting_summary',
]

async function keptOnlyWithTheMeeting(words: string): Promise<void> {
  const { inSim, ...elsewhere } = await keptIn(words)
  assert.deepEqual(
    {
      inSim: inSim.filter((name) => !MEETING_TABLES.includes(name.replace('public.', ''))),
      ...elsewhere,
    },
    { inSim: [], inWorker: [], inRedis: [], inLogs: [] }
  )
}

/* The scenarios. */

async function askScenarios(): Promise<void> {
  const organization = await seedOrganization()
  const owner = await organization.person('Ada Owner', 'owner')
  const recipient = await organization.person('Ben Recipient')
  const other = await organization.person('Cy Other')
  const meeting = await recordMeeting(organization, owner)
  const shares = `/api/organizations/${organization.id}/meetings/${meeting.id}/shares`
  const share = (person: Person) => ok(owner, 'POST', shares, { userIds: [person.id] })

  await check(
    '1. The owner’s question reaches the model with the meeting, and the answer comes back',
    async () => {
      const chatId = await openChat(organization, owner, meeting.id)
      const answer = marker('answer')
      const turn = await ask({
        organization,
        person: owner,
        chatId,
        rounds: [{ text: `It ships on Friday ${answer}` }],
      })
      const request = requestOf(turn, 0)
      holds(request, meeting.title, 'the title')
      holds(request, meeting.said, 'the transcript')
      holds(request, meeting.summary, 'the summary')
      holds(request, meeting.notes, 'the owner’s notes')
      holds(request, meeting.invite, 'the owner’s invite')
      assert(turn.text.includes(answer), 'The browser did not receive the answer')
      const chat = await ok(owner, 'GET', `/api/mothership/chats/${chatId}`)
      assert(JSON.stringify(chat).includes(answer), 'The chat does not hold the answer')
      /** What finds the answer would find the meeting. */
      const kept = await keptIn(answer)
      assert(
        kept.inSim.includes('public.copilot_messages'),
        `The answer is in ${kept.inSim.join()}`
      )
      assert(kept.inWorker.length > 0, 'The worker’s log does not hold the answer')
    }
  )

  await check('1. Nothing but the meeting’s own tables keeps any of it', async () => {
    for (const words of [meeting.said, meeting.notes, meeting.invite, meeting.summary])
      await keptOnlyWithTheMeeting(words)
    assert(
      (await tablesHolding(sql, meeting.said)).includes('public.meeting_segment'),
      'The search for leftovers does not find the transcript itself'
    )
    const named = new Set(
      (await Promise.all([organization.id, owner.id, ...scripts.keys()].map(logsHolding))).flat()
    )
    assert.deepEqual([...named].sort(), [...logPaths].sort(), 'A log says nothing of this run')
  })

  await check('2. A line uploaded during a turn is in its next model request', async () => {
    const live = await startMeeting(organization, owner)
    try {
      const chatId = await openChat(organization, owner, live.id)
      const late = marker('late')
      const turn = await ask({
        organization,
        person: owner,
        chatId,
        rounds: [
          {
            tools: [{ name: 'search_workspace', input: { query: 'unrelated' } }],
            before: () => say(organization, owner, live.id, 1, `and then ${late}`),
          },
          { text: 'Noted.' },
        ],
      })
      lacks(requestOf(turn, 0), late, 'a line that had not been said')
      holds(requestOf(turn, 1), late, 'the line said during the turn')
      await keptOnlyWithTheMeeting(late)
    } finally {
      await endMeeting(live)
    }
  })

  await check(
    '3. A recipient gets the transcript and summary, and never the notes or invite',
    async () => {
      const before = await call(
        recipient,
        'POST',
        `/api/organizations/${organization.id}/meetings/${meeting.id}/chat`
      )
      assert.equal(before.status, 404, 'A meeting that is not shared can be asked about')
      await share(recipient)
      const chatId = await openChat(organization, recipient, meeting.id)
      const turn = await ask({
        organization,
        person: recipient,
        chatId,
        rounds: [{ text: 'Yes.' }],
      })
      const request = requestOf(turn, 0)
      holds(request, meeting.said, 'the transcript')
      holds(request, meeting.summary, 'the summary')
      lacks(request, meeting.notes, 'the owner’s notes')
      lacks(request, meeting.invite, 'the owner’s invite')
    }
  )

  await check(
    '3. Unsharing during a turn takes the meeting out of its next model request',
    async () => {
      const chatId = await openChat(organization, recipient, meeting.id)
      const turn = await ask({
        organization,
        person: recipient,
        chatId,
        rounds: [
          {
            tools: [{ name: 'search_workspace', input: { query: meeting.said } }],
            before: () => ok(owner, 'DELETE', `${shares}/${recipient.id}`),
          },
          { text: 'I can no longer read it.' },
        ],
      })
      holds(requestOf(turn, 0), meeting.summary, 'the summary')
      lacks(requestOf(turn, 1), meeting.summary, 'a meeting that is no longer shared')
      /** The search itself repeats the word, so the transcript is told by the words around it. */
      lacks(requestOf(turn, 1), 'ships on Friday', 'a transcript that is no longer shared')
    }
  )

  await check(
    '3. Deleting the meeting during a turn takes it out of the next model request',
    async () => {
      const doomed = await recordMeeting(organization, owner)
      const chatId = await openChat(organization, owner, doomed.id)
      const turn = await ask({
        organization,
        person: owner,
        chatId,
        rounds: [
          {
            tools: [{ name: 'search_workspace', input: { query: 'unrelated' } }],
            before: () =>
              ok(owner, 'DELETE', `/api/organizations/${organization.id}/meetings/${doomed.id}`),
          },
          { text: 'It is gone.' },
        ],
      })
      holds(requestOf(turn, 0), doomed.said, 'the transcript')
      for (const words of [doomed.said, doomed.summary, doomed.notes])
        lacks(requestOf(turn, 1), words, 'a deleted meeting')
    }
  )

  await check('3. Someone who leaves during a turn gets no more of the meeting', async () => {
    const leaver = await organization.person('Dee Leaver')
    await share(leaver)
    const chatId = await openChat(organization, leaver, meeting.id)
    const turn = await send({
      organization,
      person: leaver,
      chatId,
      rounds: [
        {
          tools: [{ name: 'search_workspace', input: { query: 'unrelated' } }],
          before: () =>
            ok(owner, 'DELETE', `/api/organizations/${organization.id}/members/${leaver.id}`),
        },
        { text: 'Done.' },
      ],
    })
    holds(requestOf(turn, 0), meeting.said, 'the transcript')
    for (const request of turn.requests.slice(1))
      lacks(request, meeting.said, 'a meeting of an organization its reader left')
    observations.modelRequestsAfterLeaving = turn.requests.length - 1
    observations.endingAfterLeaving = turn.ending ?? turn.errors
  })

  /** Every tool an Assistant or an agent has that this chat does not, as the model would call it. */
  const forbidden: { name: string; input: Record<string, unknown> }[] = [
    { name: 'run_code', input: { code: 'print(1)', language: 'python' } },
    { name: 'run_function', input: { code: 'return 1' } },
    { name: 'web_search', input: { query: 'x' } },
    { name: 'web_fetch', input: { url: 'https://example.com' } },
    { name: 'search_integration_tools', input: { query: 'mail' } },
    { name: 'call_integration_tool', input: { toolId: 'gmail_send', arguments: {} } },
    { name: 'oauth_get_auth_link', input: { providerName: 'google-email' } },
    { name: 'memory', input: { action: 'save', content: 'x' } },
    { name: 'sim_cli', input: { args: ['secrets', 'list'] } },
    { name: 'task', input: { task: 'x' } },
    { name: 'remember', input: { content: 'x' } },
    { name: 'watch', input: {} },
    { name: 'open_resource', input: { type: 'workflow', id: 'x' } },
    { name: 'load_skill', input: { name: 'meeting-notes' } },
    { name: 'list_my_chat_history', input: {} },
    { name: 'list_my_activity', input: {} },
    { name: 'terminal', input: { command: 'ls' } },
  ]
  await check(
    '4. The model can reach only the search tools; the worker refuses every other',
    async () => {
      const chatId = await openChat(organization, owner, meeting.id)
      const turn = await ask({
        organization,
        person: owner,
        chatId,
        rounds: [{ tools: forbidden }, { text: 'I cannot do that.' }],
      })
      const offered = requestOf(turn, 0).tools
      assert.deepEqual(
        offered.filter((name) => !ASK_TOOLS.includes(name)),
        [],
        'The model is offered more than search'
      )
      assert(offered.includes('search_workspace'), 'The model is not offered search')
      const ordinary = await ask({
        organization,
        person: owner,
        chatId: await organization.chat(owner),
        rounds: [{ text: 'Hello.' }],
      })
      assert(
        requestOf(ordinary, 0).tools.some((name) => !ASK_TOOLS.includes(name)),
        'An ordinary chat is offered no more, so nothing was held back'
      )
      const next = requestOf(turn, 1)
      for (const [index, { name }] of forbidden.entries()) {
        const result = resultOf(next, `toolu_r1i${index}`)
        assert(result.isError, `${name} was not refused: ${result.text.slice(0, 200)}`)
      }
      const ran = await sql`select tool_name from copilot_async_tool_calls calls
      join copilot_runs runs on runs.id = calls.run_id where runs.chat_id = ${chatId}`
      assert.deepEqual(
        ran.map((row) => row.tool_name).filter((name) => !ASK_TOOLS.includes(name)),
        [],
        'A refused tool reached Sim'
      )
    }
  )

  await check('4. Sim refuses every other tool itself, whatever the worker asks', async () => {
    const chatId = await openChat(organization, owner, meeting.id)
    const identity = { userId: owner.id, organizationId: organization.id, chatId }
    const execute = (name: string, params: Record<string, unknown>) =>
      asWorker('/api/copilot/tools/execute', identity, {
        ...identity,
        toolCallId: generateId(),
        toolName: name,
        params,
        messageId: generateId(),
        requestMode: 'assistant',
      })
    for (const { name, input } of forbidden) {
      const { text } = await execute(name, input)
      assert(text.includes(NOT_ALLOWED), `${name}: ${text.slice(0, 200)}`)
    }
    const { text } = await execute('search_workspace', { query: meeting.said })
    assert.equal(toRecord(JSON.parse(text)).success, true, text.slice(0, 200))
  })

  await check('4. Search works in a chat about a meeting, and finds the others', async () => {
    const second = await recordMeeting(organization, owner)
    const chatId = await openChat(organization, owner, meeting.id)
    const turn = await ask({
      organization,
      person: owner,
      chatId,
      rounds: [
        { tools: [{ name: 'search_workspace', input: { query: second.said } }] },
        { text: 'Found.' },
      ],
    })
    const result = resultOf(requestOf(turn, 1), 'toolu_r1i0')
    assert(!result.isError && result.text.includes(second.title), result.text.slice(0, 300))
  })

  await check('5. The chat stays what it is: no fork, agent, attachment or workspace', async () => {
    const chatId = await openChat(organization, owner, meeting.id)
    const workspaceId = await organization.workspace(owner)
    const asked = modelRequests
    const [last] = await sql`select message_id from copilot_messages
      where chat_id = ${chatId} and role = 'assistant' order by seq desc limit 1`
    const fork = await call(owner, 'POST', `/api/mothership/chats/${chatId}/fork`, {
      upToMessageId: last?.message_id,
    })
    assert.equal(fork.status, 404, `Fork: ${fork.text.slice(0, 200)}`)
    const refuse = async (what: string, extra: Record<string, unknown>, reason = '') => {
      const turn = await send({ organization, person: owner, chatId, rounds: [], extra })
      assert([400, 403, 404].includes(turn.status), `${what}: ${turn.status} ${turn.ending}`)
      assert(turn.refusal.includes(reason), `${what}: ${turn.refusal.slice(0, 200)}`)
    }
    await refuse('Agent mode', { mode: 'agent' })
    await refuse('A file', {
      fileAttachments: [
        { id: 'f', key: 'f', filename: 'a.txt', media_type: 'text/plain', size: 1 },
      ],
    })
    await refuse(
      'A resource',
      { resourceAttachments: [{ type: 'workflow', id: generateId(), title: 'x', active: true }] },
      ANSWERS_ONLY
    )
    /** One that any other Assistant chat takes. */
    const quote = {
      kind: 'chat_quote',
      label: 'Quote',
      text: 'x',
      sourceMessageId: generateId(),
      sourceRole: 'user',
    }
    await refuse('A context', { contexts: [quote] }, ANSWERS_ONLY)
    for (const mode of ['assistant', 'agent'])
      await refuse(`A workspace, as ${mode}`, { organizationId: undefined, workspaceId, mode })
    assert.equal(modelRequests, asked, 'A refused message reached the model')
  })

  await check('5. The chat is in no list, recall or history', async () => {
    const chatId = await openChat(organization, owner, meeting.id)
    const ordinary = await organization.chat(owner)
    await ask({ organization, person: owner, chatId: ordinary, rounds: [{ text: 'Ordinary.' }] })
    for (const path of [
      `/api/mothership/chats?organizationId=${organization.id}`,
      '/api/copilot/chats',
    ]) {
      const list = JSON.stringify(await ok(owner, 'GET', path))
      assert(list.includes(ordinary), `${path} does not list an ordinary chat`)
      assert(!list.includes(chatId), `${path} lists a chat about a meeting`)
    }
    const agentChat = await organization.chat(owner, 'agent')
    const recall = await asWorker(
      '/api/mothership/chats/recall',
      { userId: owner.id, organizationId: organization.id, chatId: agentChat },
      { chatId: agentChat, limit: 50 }
    )
    assert.equal(recall.status, 200, recall.text.slice(0, 200))
    assert(recall.text.includes(ordinary), 'Recall does not list an ordinary chat')
    assert(!recall.text.includes(chatId), 'Recall lists a chat about a meeting')
    const history = await ask({
      organization,
      person: owner,
      chatId: ordinary,
      rounds: [{ tools: [{ name: 'list_my_chat_history', input: {} }] }, { text: 'Listed.' }],
    })
    const listed = resultOf(requestOf(history, 1), 'toolu_r1i0').text
    assert(listed.includes(ordinary), `History lacks an ordinary chat: ${listed.slice(0, 200)}`)
    assert(!listed.includes(chatId), 'History lists a chat about a meeting')
  })

  await check('6. An ordinary chat finds a meeting by search and opens it', async () => {
    const found = await searchFor(organization, owner, meeting.said)
    assert(found.text.includes(meeting.title), found.text.slice(0, 300))
    assert(found.opened.includes(meeting.said), found.opened.slice(0, 300))
    const missed = await searchFor(organization, other, meeting.said)
    assert(!missed.text.includes(meeting.title), 'Someone finds a meeting they may not open')
  })

  await check('9. Time to the first word of an answer', async () => {
    const chatIds = {
      ask: await openChat(organization, owner, meeting.id),
      ordinary: await organization.chat(owner),
    }
    /** An hour and more of talk. */
    await sql`insert into meeting_segment (meeting_id, seq, capture, kind, track, text, start_ms, end_ms)
      select ${meeting.id}, seq, 1, 'speech', 'others',
        'and so the plan for the quarter is what we said it was when we last spoke about it, ' ||
        'with the two changes that everyone has now seen', seq * 1000, seq * 1000 + 900
      from generate_series(1000, 1999) seq`
    interface Timing {
      toModelMs: number
      toFirstTextMs: number
    }
    const timings: Record<keyof typeof chatIds, Timing[]> = { ask: [], ordinary: [] }
    for (let run = 0; run < 12; run++) {
      for (const kind of ['ask', 'ordinary'] as const) {
        const turn = await ask({
          organization,
          person: owner,
          chatId: chatIds[kind],
          rounds: [{ text: 'An answer.' }],
        })
        const { firstRequestMs: toModelMs, firstTextMs: toFirstTextMs } = turn
        assert(toModelMs !== undefined, `${kind}: the model was never asked`)
        assert(toFirstTextMs !== undefined, `${kind}: no words came`)
        /** The first two warm the servers up. */
        if (run > 1) timings[kind].push({ toModelMs, toFirstTextMs })
      }
    }
    const median = (values: number[]) => {
      const sorted = [...values].sort((a, b) => a - b)
      return Math.round(sorted[Math.floor(sorted.length / 2)] ?? 0)
    }
    const summarize = (turns: Timing[]) => ({
      turns: turns.length,
      medianToModelMs: median(turns.map(({ toModelMs }) => toModelMs)),
      medianToFirstTextMs: median(turns.map(({ toFirstTextMs }) => toFirstTextMs)),
      slowestToFirstTextMs: Math.round(
        Math.max(...turns.map(({ toFirstTextMs }) => toFirstTextMs))
      ),
    })
    observations.firstText = {
      ask: summarize(timings.ask),
      ordinary: summarize(timings.ordinary),
      transcriptLines: 1_001,
    }
  })
}

/** Searches in a new ordinary chat, and opens the first result. */
async function searchFor(organization: Organization, person: Person, query: string) {
  const chatId = await organization.chat(person)
  const turn = await ask({
    organization,
    person,
    chatId,
    rounds: [
      { tools: [{ name: 'search_workspace', input: { query } }] },
      (request) => {
        const documentId = /"documentId":\s*"([^"]+)"/.exec(searchResult(request))?.[1]
        return documentId
          ? { tools: [{ name: 'read_document', input: { documentId } }] }
          : { text: 'Nothing found.' }
      },
      { text: 'Read.' },
    ],
  })
  const { isError, text } = resultOf(requestOf(turn, 1), 'toolu_r1i0')
  assert(!isError, `The search failed: ${text.slice(0, 300)}`)
  return {
    first: requestOf(turn, 0),
    text: searchResult(requestOf(turn, 1)),
    opened: turn.requests[2]?.results.get('toolu_r2i0')?.text ?? '',
  }
}

/** The first round's result, as JSON whatever the worker wrapped it in. */
function searchResult(request: ModelRequest): string {
  const { text } = resultOf(request, 'toolu_r1i0')
  return text.replaceAll('\\"', '"')
}

/** A meeting and a chat about it, as a Sim with Meetings on would have left them. */
async function seedMeetingChat(organization: Organization, owner: Person) {
  const meetingId = generateId()
  const said = marker('said')
  const title = `Planning ${marker('title')}`
  await sql`insert into meeting (id, owner_user_id, organization_id, title, status, started_at,
      last_heartbeat_at, time_zone, recorder_device_id, stt_model)
    values (${meetingId}, ${owner.id}, ${organization.id}, ${title}, 'ready', now(), now(), 'UTC',
      ${generateId()}, 'test')`
  await sql`insert into meeting_segment (meeting_id, seq, capture, kind, track, text, start_ms, end_ms)
    values (${meetingId}, 0, 1, 'speech', 'me', ${said}, 0, 1)`
  await sql`insert into meeting_passage (meeting_id, passage, search)
    values (${meetingId}, 0, to_tsvector('simple', ${said}))`
  const chatId = generateId()
  const config = { conversationMode: 'assistant', meeting: { id: meetingId } }
  await sql`insert into copilot_chats (id, user_id, organization_id, type, title, config)
    values (${chatId}, ${owner.id}, ${organization.id}, 'meeting', ${title}, ${sql.json(config)})`
  await sql`insert into meeting_chat (meeting_id, user_id, chat_id)
    values (${meetingId}, ${owner.id}, ${chatId})`
  return { meetingId, chatId, said, title }
}

async function flagOffScenarios(): Promise<void> {
  const organization = await seedOrganization()
  const owner = await organization.person('Ada Owner', 'owner')
  const { meetingId, said, title } = await seedMeetingChat(organization, owner)

  await check(
    '6. With Meetings off, search finds no meeting and the prompt never mentions them',
    async () => {
      const found = await searchFor(organization, owner, said)
      assert(!found.text.includes(title), 'Search finds a meeting')
      assert(!/sim.?meetings/i.test(found.first.raw), 'The prompt mentions Sim Meetings')
      const opened = await call(
        owner,
        'POST',
        `/api/organizations/${organization.id}/meetings/${meetingId}/chat`
      )
      assert(opened.status >= 400, `A meeting chat opened: ${opened.status}`)
    }
  )
  await ordinaryConversation()
}

async function oldWorkerScenarios(): Promise<void> {
  const organization = await seedOrganization()
  const owner = await organization.person('Ada Owner', 'owner')
  const meeting = await recordMeeting(organization, owner)

  await check('7. A worker from before chat policies fails an Ask turn cleanly', async () => {
    const chatId = await openChat(organization, owner, meeting.id)
    for (const attempt of [1, 2]) {
      const turn = await send({ organization, person: owner, chatId, rounds: [{ text: 'No.' }] })
      assert.equal(turn.requests.length, 0, `Attempt ${attempt} reached the model`)
      assert(
        turn.status >= 400 || turn.errors.length > 0 || turn.ending === 'error',
        `Attempt ${attempt} said nothing was wrong: ${turn.status} ${turn.ending}`
      )
      observations.askOnOldWorker = turn.errors[0] ?? turn.refusal
    }
    await keptOnlyWithTheMeeting(meeting.said)
  })
  await ordinaryConversation()
}

async function oldSimScenarios(): Promise<void> {
  const organization = await seedOrganization()
  const owner = await organization.person('Ada Owner', 'owner')
  const { chatId, title } = await seedMeetingChat(organization, owner)

  await check(
    '7. Sim from before Meetings refuses a chat about one, and does not list it',
    async () => {
      const asked = modelRequests
      for (const mode of ['assistant', 'agent'] as const) {
        const turn = await send({ organization, person: owner, chatId, mode, rounds: [] })
        assert.equal(turn.status, 404, `${mode}: ${turn.status} ${turn.refusal.slice(0, 200)}`)
      }
      const fork = await call(owner, 'POST', `/api/mothership/chats/${chatId}/fork`, {
        upToMessageId: generateId(),
      })
      assert.equal(fork.status, 404, fork.text.slice(0, 200))
      assert.equal(modelRequests, asked, 'It reached the model')
      const list = await ok(owner, 'GET', `/api/mothership/chats?organizationId=${organization.id}`)
      assert(!JSON.stringify(list).includes(chatId), 'It is listed')
      /** This list never looked at what a chat is; it shows its owner their own chat's title. */
      const tray = JSON.stringify(await ok(owner, 'GET', '/api/copilot/chats'))
      observations.trayOfOldSimShowsTitle = tray.includes(title)
    }
  )
  await ordinaryConversation()
}

/* An ordinary conversation, and how its model requests compare across versions. */

/** A model request with what differs between any two runs, IDs and times, named by order. */
function comparable(raw: string): string {
  const names = new Map<string, string>()
  const name = (kind: string) => (value: string) => {
    const known = names.get(value) ?? `<${kind} ${names.size}>`
    names.set(value, known)
    return known
  }
  return raw
    .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})?/g, '<time>')
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, name('id'))
    .replace(/\d{4}-\d{2}-\d{2}/g, '<date>')
    .replace(/\d{1,2}:\d{2}(:\d{2})?( ?[AP]M)?/g, '<clock>')
}

async function ordinaryConversation(): Promise<void> {
  await check('7. An ordinary chat works, as an Assistant and as an agent', async () => {
    const organization = await seedOrganization()
    const owner = await organization.person('Ada Owner', 'owner')
    const requests: string[] = []
    for (const mode of ['assistant', 'agent'] as const) {
      const chatId = await organization.chat(owner, mode)
      const turn = (rounds: ScriptedRound[]) =>
        ask({ organization, person: owner, chatId, mode, rounds })
      const first = await turn([{ text: 'Hello.' }])
      const second = await turn([
        { tools: [{ name: 'search_workspace', input: { query: 'quarterly plan' } }] },
        { text: 'Nothing found.' },
      ])
      assert.equal(first.text, 'Hello.')
      assert.equal(second.requests.length, 2)
      requests.push(...[...first.requests, ...second.requests].map(({ raw }) => comparable(raw)))
    }
    if (!capturePath) return
    if (suite === 'flag-off') await writeFile(capturePath, JSON.stringify(requests))
    if (suite !== 'old-pair') return
    await check(
      '8. Its model requests are the same as before, apart from ids and times',
      async () => {
        const current: unknown = JSON.parse(await readFile(capturePath, 'utf8'))
        assert(Array.isArray(current))
        assert.equal(current.length, requests.length, 'The number of model requests differs')
        for (const [index, before] of requests.entries()) {
          const now = String(current[index])
          if (now === before) continue
          let at = 0
          while (before[at] === now[at]) at++
          const around = (text: string) => text.slice(Math.max(0, at - 80), at + 160)
          throw new Error(
            `Request ${index + 1} differs at ${at}: ${around(before)} => ${around(now)}`
          )
        }
        observations.comparedRequests = requests.map(({ length }) => length)
      }
    )
  })
}

const SCENARIOS: Record<Suite, () => Promise<void>> = {
  current: async () => {
    await askScenarios()
    await ordinaryConversation()
  },
  'flag-off': flagOffScenarios,
  'old-worker': oldWorkerScenarios,
  'old-sim': oldSimScenarios,
  'old-pair': oldSimScenarios,
}

try {
  await new Promise<void>((resolve, reject) => {
    provider.once('error', reject)
    provider.listen(providerPort, '127.0.0.1', resolve)
  })
  await SCENARIOS[suite]()
} catch (error) {
  checks.push({ name: 'Run', status: 'failed', durationMs: 0, error: getErrorMessage(error) })
} finally {
  provider.closeAllConnections()
  provider.close()
  await Promise.all([sql.end({ timeout: 5 }), workerSql.end({ timeout: 5 })])
  const passed = checks.filter(({ status }) => status === 'passed').length
  const status = checks.length > 0 && passed === checks.length ? 'passed' : 'failed'
  const report = {
    suite,
    status,
    startedAt,
    completedAt: new Date().toISOString(),
    transport: 'Real Sim and Mothership worker over HTTP, PostgreSQL and Redis; a scripted model',
    modelRequests,
    checks,
    observations,
  }
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`)
  logger.info(`Meetings Ask E2E ${suite} ${status}: ${passed}/${checks.length} checks`)
  process.exit(status === 'passed' ? 0 : 1)
}
