import { randomBytes } from 'node:crypto'
import * as schema from '@sim/db/schema'
import {
  pausedExecutions,
  workflowBlocks,
  workflowCheckpoints,
  workflowDeploymentVersion,
  workflowExecutionSnapshots,
} from '@sim/db/schema'
import { SEALED_JSON_CONTEXT } from '@sim/db/sealed-json'
import { backfillSealedJsonColumn, WORKFLOW_SECRET_TARGETS } from '@sim/db/sealed-json-backfill'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { seal } from '@sim/security/encryption'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres, { type Sql } from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const KEY_HEX = 'f'.repeat(64)
const KEY = Buffer.from(KEY_HEX, 'hex')
const OTHER_KEY = Buffer.from('1'.repeat(64), 'hex')
const TABLES = [
  'workflow_blocks',
  'workflow_deployment_version',
  'workflow_checkpoints',
  'workflow_execution_snapshots',
  'paused_executions',
] as const

const OPENAI_KEY = 'sk-test-backfill-0123456789'
const REDIS_URL = 'redis://default:hunter2@cache.internal:6379'

/**
 * The resumable sealed-JSON backfill (SIM-1390/SIM-1392) against copies of the real tables in an
 * isolated schema, with rows written as earlier releases stored them (plaintext).
 */
describe('backfilling sealed JSON columns', () => {
  let sql: Sql
  let admin: Sql
  let db: PostgresJsDatabase<typeof schema>
  const schemaName = `sealed_backfill_${generateId().replaceAll('-', '')}`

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
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  const agentDraft = () => ({
    apiKey: { id: 'apiKey', type: 'short-input', value: OPENAI_KEY },
    systemPrompt: { id: 'systemPrompt', type: 'long-input', value: 'Be brief.' },
  })
  const redisDraft = () => ({ url: { id: 'url', type: 'short-input', value: REDIS_URL } })

  /** Writes a draft block as an earlier release stored it, past the column codec. */
  async function insertLegacyBlock(type: string, subBlocks: unknown) {
    const id = generateId()
    await sql`INSERT INTO workflow_blocks (id, workflow_id, type, name, position_x, position_y, sub_blocks)
      VALUES (${id}, 'wf', ${type}, 'Block', 0, 0, ${JSON.stringify(subBlocks)}::jsonb)`
    return id
  }

  async function storedBlock(id: string) {
    const [row] = await sql<
      { text: string }[]
    >`SELECT sub_blocks::text AS text FROM workflow_blocks WHERE id = ${id}`
    return row.text
  }

  async function readBlock(id: string) {
    const [row] = await db.select().from(workflowBlocks).where(eq(workflowBlocks.id, id))
    return row.subBlocks
  }

  const sealBlocks = (overrides = {}) =>
    backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.workflow_blocks, {
      key: KEY,
      pauseMs: 0,
      ...overrides,
    })

  it('seals every legacy row by its block type across batches, and readers see what was typed', async () => {
    const agent = await insertLegacyBlock('agent', agentDraft())
    const redis = await insertLegacyBlock('redis', redisDraft())
    const http = await insertLegacyBlock('api', {
      url: { id: 'url', type: 'short-input', value: 'https://example.com' },
    })

    const result = await sealBlocks({ batchSize: 1 })

    expect(result).toMatchObject({ scanned: 3, pending: 2, updated: 2, foreignKey: 0, done: true })
    expect(await storedBlock(agent)).not.toContain(OPENAI_KEY)
    expect(await storedBlock(redis)).not.toContain('hunter2')
    expect(await storedBlock(http)).toContain('https://example.com')
    expect(await readBlock(agent)).toEqual(agentDraft())
    expect(await readBlock(redis)).toEqual(redisDraft())
  })

  it('rewrites nothing on a rerun, and nothing in a dry run', async () => {
    const id = await insertLegacyBlock('agent', agentDraft())
    const dryRun = await sealBlocks({ dryRun: true })
    expect(dryRun).toMatchObject({ pending: 1, updated: 0 })
    expect(await storedBlock(id)).toContain(OPENAI_KEY)

    await sealBlocks()
    const sealed = await storedBlock(id)
    const rerun = await sealBlocks()

    expect(rerun).toMatchObject({ pending: 0, updated: 0 })
    expect(await storedBlock(id)).toBe(sealed)
  })

  it('does not overwrite a row a concurrent writer changed after the pass read it', async () => {
    const id = await insertLegacyBlock('agent', agentDraft())
    const edited = { ...agentDraft(), systemPrompt: { id: 'systemPrompt', value: 'Edited.' } }
    // A batch opens one transaction to read and a second to write; the edit lands between them.
    let transactions = 0
    const racing = new Proxy(sql, {
      get(target, property, receiver) {
        if (property !== 'begin') return Reflect.get(target, property, receiver)
        return async (...args: Parameters<Sql['begin']>) => {
          transactions += 1
          if (transactions === 2) {
            await target`UPDATE workflow_blocks SET sub_blocks = ${JSON.stringify(edited)}::jsonb WHERE id = ${id}`
          }
          return Reflect.apply(target.begin, target, args)
        }
      },
    })

    const result = await backfillSealedJsonColumn(racing, WORKFLOW_SECRET_TARGETS.workflow_blocks, {
      key: KEY,
      pauseMs: 0,
    })

    expect(result).toMatchObject({ pending: 1, updated: 0 })
    expect(JSON.parse(await storedBlock(id))).toEqual(edited)
  })

  it('leaves a value sealed under another key and seals the rest of its row', async () => {
    const foreign = seal(JSON.stringify('k'), OTHER_KEY, SEALED_JSON_CONTEXT)
    const id = await insertLegacyBlock('agent', {
      ...agentDraft(),
      botToken: { id: 'botToken', value: foreign },
    })

    const result = await sealBlocks()

    const stored = await storedBlock(id)
    expect(result).toMatchObject({ foreignKey: 1, updated: 1 })
    expect(stored).not.toContain(OPENAI_KEY)
    expect(JSON.parse(stored).botToken.value).toBe(foreign)
  })

  it('stops at its deadline and resumes after the id it returned', async () => {
    const ids = [
      await insertLegacyBlock('agent', agentDraft()),
      await insertLegacyBlock('agent', agentDraft()),
    ].sort()

    const first = await sealBlocks({ batchSize: 1, deadline: 0 })
    expect(first).toMatchObject({ done: false, scanned: 1, lastId: ids[0] })
    expect(await storedBlock(ids[1])).toContain(OPENAI_KEY)

    const second = await sealBlocks({ afterId: first.lastId })
    expect(second).toMatchObject({ done: true, updated: 1 })
    expect(await storedBlock(ids[1])).not.toContain(OPENAI_KEY)
  })

  it('seals a deployment version state (json) by each block type', async () => {
    const id = generateId()
    const state = {
      blocks: {
        a: { id: 'a', type: 'agent', subBlocks: agentDraft() },
        r: { id: 'r', type: 'redis', subBlocks: redisDraft() },
      },
      edges: [],
    }
    await sql`INSERT INTO workflow_deployment_version (id, workflow_id, version, state)
      VALUES (${id}, 'wf', 1, ${JSON.stringify(state)}::text::json)`

    await backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.deployment_versions, {
      key: KEY,
      pauseMs: 0,
    })

    const [stored] =
      await sql`SELECT state::text AS text FROM workflow_deployment_version WHERE id = ${id}`
    const [row] = await db
      .select()
      .from(workflowDeploymentVersion)
      .where(eq(workflowDeploymentVersion.id, id))
    expect(stored.text).not.toContain(OPENAI_KEY)
    expect(stored.text).not.toContain('hunter2')
    expect(row.state).toEqual(state)
  })

  it('seals live paused runs first, leaving finished ones for the full pass', async () => {
    const snapshot = (key: string) => ({
      triggerIds: ['t'],
      snapshot: JSON.stringify({
        workflow: {
          blocks: [{ id: 'a', metadata: { id: 'agent' }, config: { params: { apiKey: key } } }],
        },
      }),
    })
    const insert = async (status: string, key: string) => {
      const id = generateId()
      await sql`INSERT INTO paused_executions (id, workflow_id, execution_id, execution_snapshot,
        pause_points, total_pause_count, status)
        VALUES (${id}, 'wf', ${generateId()}, ${JSON.stringify(snapshot(key))}::jsonb, '{}'::jsonb, 1, ${status})`
      return id
    }
    const live = await insert('paused', 'live-key-123')
    const done = await insert('fully_resumed', 'done-key-456')
    const stored = async (id: string) =>
      (
        await sql`SELECT execution_snapshot::text AS text FROM paused_executions WHERE id = ${id}`
      )[0].text as string

    await backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.live_paused_executions, {
      key: KEY,
      pauseMs: 0,
    })
    expect(await stored(live)).not.toContain('live-key-123')
    expect(await stored(done)).toContain('done-key-456')

    await backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.paused_executions, {
      key: KEY,
      pauseMs: 0,
    })
    const [row] = await db.select().from(pausedExecutions).where(eq(pausedExecutions.id, done))
    expect(await stored(done)).not.toContain('done-key-456')
    expect(row.executionSnapshot).toEqual(snapshot('done-key-456'))
  })

  it('pages a uuid-keyed table (checkpoints) and seals it', async () => {
    const state = { blocks: { a: { id: 'a', type: 'agent', subBlocks: agentDraft() } } }
    const ids: string[] = []
    for (let index = 0; index < 3; index += 1) {
      const [row] = await sql<{ id: string }[]>`INSERT INTO workflow_checkpoints
        (user_id, workflow_id, chat_id, workflow_state)
        VALUES ('u', 'wf', gen_random_uuid(), ${JSON.stringify(state)}::text::json) RETURNING id`
      ids.push(row.id)
    }

    const result = await backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.checkpoints, {
      key: KEY,
      pauseMs: 0,
      batchSize: 2,
    })

    const rows = await db.select().from(workflowCheckpoints)
    const [stored] =
      await sql`SELECT workflow_state::text AS text FROM workflow_checkpoints LIMIT 1`
    expect(result).toMatchObject({ scanned: 3, updated: 3, done: true })
    expect(stored.text).not.toContain(OPENAI_KEY)
    expect(rows.map((row) => row.workflowState)).toEqual([state, state, state])
  })

  it('reads a row larger than the byte cap alone', async () => {
    const big = await insertLegacyBlock('agent', {
      ...agentDraft(),
      notes: { id: 'notes', value: randomBytes(1536 * 1024).toString('hex') },
    })
    const small = await insertLegacyBlock('agent', agentDraft())
    const [first, second] = [big, small].sort()

    const firstBatch = await sealBlocks({ maxBatchBytes: 1024 * 1024, deadline: 0 })
    expect(firstBatch).toMatchObject({ scanned: 1, lastId: first, done: false })

    const rest = await sealBlocks({ maxBatchBytes: 1024 * 1024, afterId: firstBatch.lastId })
    expect(rest).toMatchObject({ scanned: 1, done: true })
    expect(await storedBlock(second)).not.toContain(OPENAI_KEY)
    expect(await readBlock(big)).toMatchObject(agentDraft())
  })

  it('stops at a lock timeout with the last finished id, and resumes from it', async () => {
    const id = await insertLegacyBlock('agent', agentDraft())
    const holder = postgres(databaseUrl, {
      max: 1,
      connection: { search_path: schemaName },
      onnotice: () => undefined,
    })
    const locked = createDeferred<void>()
    const released = createDeferred<void>()
    const holding = holder.begin(async (tx) => {
      await tx`SELECT 1 FROM workflow_blocks WHERE id = ${id} FOR UPDATE`
      locked.resolve()
      await released.promise
    })
    let stopped: Awaited<ReturnType<typeof sealBlocks>>
    try {
      await locked.promise
      stopped = await sealBlocks({ lockTimeout: '200ms', stopOnTimeout: true })
    } finally {
      released.resolve()
      await holding
      await holder.end()
    }

    expect(stopped).toMatchObject({
      done: false,
      stoppedBy: 'lock_timeout',
      updated: 0,
      lastId: '',
    })
    const resumed = await sealBlocks({ afterId: stopped.lastId })
    expect(resumed).toMatchObject({ updated: 1, done: true })
    expect(await storedBlock(id)).not.toContain(OPENAI_KEY)
  })

  it('stops at a read that outlasts the statement timeout, and resumes from it', async () => {
    const id = await insertLegacyBlock('agent', agentDraft())
    const holder = postgres(databaseUrl, {
      max: 1,
      connection: { search_path: schemaName },
      onnotice: () => undefined,
    })
    const locked = createDeferred<void>()
    const released = createDeferred<void>()
    const holding = holder.begin(async (tx) => {
      await tx`LOCK TABLE workflow_blocks IN ACCESS EXCLUSIVE MODE`
      locked.resolve()
      await released.promise
    })
    let stopped: Awaited<ReturnType<typeof sealBlocks>>
    try {
      await locked.promise
      stopped = await sealBlocks({ statementTimeout: '200ms', stopOnTimeout: true })
    } finally {
      released.resolve()
      await holding
      await holder.end()
    }

    expect(stopped).toMatchObject({
      done: false,
      stoppedBy: 'statement_timeout',
      scanned: 0,
      lastId: '',
    })
    const resumed = await sealBlocks({ afterId: stopped.lastId })
    expect(resumed).toMatchObject({ updated: 1, done: true })
    expect(await storedBlock(id)).not.toContain(OPENAI_KEY)
  })

  it('seals an execution snapshot state by each block type', async () => {
    const id = generateId()
    const state = { blocks: { r: { id: 'r', type: 'redis', subBlocks: redisDraft() } } }
    await sql`INSERT INTO workflow_execution_snapshots (id, workflow_id, state_hash, state_data)
      VALUES (${id}, 'wf', 'h', ${JSON.stringify(state)}::text::jsonb)`

    await backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.execution_snapshots, {
      key: KEY,
      pauseMs: 0,
    })

    const [stored] =
      await sql`SELECT state_data::text AS text FROM workflow_execution_snapshots WHERE id = ${id}`
    const [row] = await db
      .select()
      .from(workflowExecutionSnapshots)
      .where(eq(workflowExecutionSnapshots.id, id))
    expect(stored.text).not.toContain('hunter2')
    expect(row.stateData).toEqual(state)
  })
})
