import * as schema from '@sim/db/schema'
import {
  pausedExecutions,
  webhook,
  workflowBlocks,
  workflowCheckpoints,
  workflowDeploymentVersion,
  workflowExecutionSnapshots,
} from '@sim/db/schema'
import { openSealedJsonValue, sealBlockSubBlocks, sealWorkflowSecrets } from '@sim/db/sealed-json'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { isSealed, seal } from '@sim/security/encryption'
import { generateId } from '@sim/utils/id'
import { sql as dsql, eq } from 'drizzle-orm'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import postgres, { type Sql } from 'postgres'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseUrl = readTestDatabaseUrl()
const KEY_HEX = 'e'.repeat(64)
const KEY = Buffer.from(KEY_HEX, 'hex')
const TABLES = [
  'workflow_blocks',
  'workflow_deployment_version',
  'workflow_execution_snapshots',
  'paused_executions',
  'workflow_checkpoints',
  'webhook',
] as const

const OPENAI_KEY = 'sk-test-0123456789abcdefghij'
/** Prompt text quoting a real envelope; inside the snapshot string its quotes are escaped. */
const QUOTED_REAL_ENVELOPE = `say "${seal(JSON.stringify('quoted'), Buffer.from('e'.repeat(64), 'hex'), 'workflow-field-secret:v1')}" verbatim`
const REDIS_URL = 'redis://default:hunter2@cache.internal:6379'

/** An agent's draft fields: a literal key, a reference-only key, a tool and a fallback list. */
function agentSubBlocks() {
  return {
    apiKey: { id: 'apiKey', type: 'short-input', value: OPENAI_KEY },
    systemPrompt: { id: 'systemPrompt', type: 'long-input', value: 'Answer briefly.' },
    tools: {
      id: 'tools',
      type: 'tool-input',
      value: [
        { type: 'exa', params: { apiKey: 'exa-literal-key', query: 'news' } },
        { type: 'mcp', params: { serverId: 'server-1', api_key: 'mcp-literal-key' } },
      ],
    },
    'tools-tool-0-apiKey': { id: 'tools-tool-0-apiKey', type: 'short-input', value: 'legacy-key' },
    fallbackModels: {
      id: 'fallbackModels',
      type: 'model-fallback-list',
      value: [
        { model: 'gpt-5', apiKey: '{{OPENAI_KEY}}' },
        { model: 'o3', apiKey: 'raw-key' },
      ],
    },
  }
}

/** Every string in `text` that is an envelope. */
function envelopesIn(text: string): string[] {
  return [...text.matchAll(/enc:v1:[0-9a-f:]+/g)].map((match) => match[0]).filter(isSealed)
}

/**
 * The workflow columns that hold typed secrets, written and read through Drizzle against copies of
 * their real tables in an isolated schema (SIM-1392).
 */
describe('sealing typed secrets in workflow columns', () => {
  let sql: Sql
  let admin: Sql
  let db: PostgresJsDatabase<typeof schema>
  const schemaName = `sealed_workflow_${generateId().replaceAll('-', '')}`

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
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
    await sql.unsafe(`TRUNCATE ${TABLES.join(', ')}`)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  async function insertBlock(subBlocks: unknown, type = 'agent') {
    const id = generateId()
    await db.insert(workflowBlocks).values({
      id,
      workflowId: 'wf',
      type,
      name: 'Block',
      positionX: '0',
      positionY: '0',
      subBlocks,
    })
    return id
  }

  async function storedText(table: string, column: string, id: string): Promise<string> {
    const [row] = await sql.unsafe(
      `SELECT "${column}"::text AS text FROM "${table}" WHERE id = $1`,
      [id]
    )
    return row.text as string
  }

  describe('workflow_blocks.sub_blocks', () => {
    it('stores every literal secret sealed and reads the draft back as written', async () => {
      const id = await insertBlock(agentSubBlocks())

      const stored = await storedText('workflow_blocks', 'sub_blocks', id)
      const [row] = await db
        .select({ subBlocks: workflowBlocks.subBlocks })
        .from(workflowBlocks)
        .where(eq(workflowBlocks.id, id))

      for (const secret of [
        OPENAI_KEY,
        'exa-literal-key',
        'mcp-literal-key',
        'raw-key',
        'legacy-key',
      ]) {
        expect(stored).not.toContain(secret)
      }
      expect(stored).toContain('{{OPENAI_KEY}}')
      expect(stored).toContain('server-1')
      expect(stored).toContain('Answer briefly.')
      expect(envelopesIn(stored)).toHaveLength(5)
      expect(row.subBlocks).toEqual(agentSubBlocks())
    })

    it('seals a secret shaped like a reference and keeps env-only text readable', async () => {
      const id = await insertBlock(
        {
          apiKey: { id: 'apiKey', type: 'short-input', value: '<S3cr3t>' },
          password: { id: 'password', type: 'short-input', value: ' {{DB_PASSWORD}} ' },
        },
        'openai'
      )

      const stored = await storedText('workflow_blocks', 'sub_blocks', id)
      expect(stored).not.toContain('S3cr3t')
      expect(stored).toContain('{{DB_PASSWORD}}')
    })

    it('seals the secrets of a legacy triggerConfig field and of an unregistered tool', async () => {
      const id = await insertBlock(
        {
          triggerConfig: {
            id: 'triggerConfig',
            type: 'trigger-config',
            value: {
              botToken: 'xoxb-legacy-token',
              signingSecret: 'legacy-signing',
              eventType: 'message',
            },
          },
          tools: {
            id: 'tools',
            type: 'tool-input',
            value: [{ type: 'removed_tool', params: { botToken: 'removed-tool-key', limit: 5 } }],
          },
        },
        'slack'
      )

      const stored = await storedText('workflow_blocks', 'sub_blocks', id)
      for (const secret of ['xoxb-legacy-token', 'legacy-signing', 'removed-tool-key']) {
        expect(stored).not.toContain(secret)
      }
      expect(stored).toContain('"eventType": "message"')
    })

    it("seals a secret that only has an envelope's shape instead of trusting the shape", async () => {
      const lookalike = `enc:v1:00000000:${'0'.repeat(24)}::${'0'.repeat(32)}`
      const foreign = seal(JSON.stringify('x'), KEY, 'account.access_token')
      const draft = {
        apiKey: { id: 'apiKey', type: 'short-input', value: lookalike },
        botToken: { id: 'botToken', type: 'short-input', value: foreign },
      }
      const id = await insertBlock(draft, 'openai')

      const stored = await storedText('workflow_blocks', 'sub_blocks', id)
      const [row] = await db.select().from(workflowBlocks).where(eq(workflowBlocks.id, id))
      expect(stored).not.toContain(lookalike)
      expect(stored).not.toContain(foreign)
      expect(row.subBlocks).toEqual(draft)
    })

    it('seals an id that is a secret only in some blocks when the writer names the block type', async () => {
      const draft = { url: { id: 'url', type: 'short-input', value: REDIS_URL } }
      const unnamed = await insertBlock(draft, 'redis')
      const named = await insertBlock(sealBlockSubBlocks('redis', draft), 'redis')
      const httpUrl = await insertBlock(
        { url: { id: 'url', type: 'short-input', value: 'https://example.com/a' } },
        'api'
      )

      expect(await storedText('workflow_blocks', 'sub_blocks', unnamed)).toContain(REDIS_URL)
      expect(await storedText('workflow_blocks', 'sub_blocks', named)).not.toContain(REDIS_URL)
      expect(await storedText('workflow_blocks', 'sub_blocks', httpUrl)).toContain(
        'https://example.com/a'
      )
      const rows = await db.select().from(workflowBlocks)
      expect(rows.find((row) => row.id === named)?.subBlocks).toEqual(draft)
    })

    it('writes exactly what it is given while sealing is off, so merging changes no bytes', async () => {
      vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', undefined)
      const id = await insertBlock(sealBlockSubBlocks('agent', agentSubBlocks()))

      const stored = await storedText('workflow_blocks', 'sub_blocks', id)
      expect(stored).toContain(OPENAI_KEY)
      expect(envelopesIn(stored)).toHaveLength(0)
    })

    it('keeps one envelope across a read-modify-write of a sibling field', async () => {
      const id = await insertBlock(agentSubBlocks())
      const [read] = await db.select().from(workflowBlocks).where(eq(workflowBlocks.id, id))
      const edited = {
        ...(read.subBlocks as Record<string, unknown>),
        systemPrompt: { id: 'systemPrompt', type: 'long-input', value: 'Changed.' },
      }
      await db
        .update(workflowBlocks)
        .set({ subBlocks: sealBlockSubBlocks('agent', edited) })
        .where(eq(workflowBlocks.id, id))

      const stored = await storedText('workflow_blocks', 'sub_blocks', id)
      const [after] = await db.select().from(workflowBlocks).where(eq(workflowBlocks.id, id))
      expect(stored).not.toContain(OPENAI_KEY)
      expect(after.subBlocks).toEqual(edited)
    })

    it('keeps the SQL a structural read uses (conditions) unsealed', async () => {
      const id = await insertBlock(
        { conditions: { id: 'conditions', type: 'condition-input', value: 'x > 1' } },
        'condition'
      )
      const [row] =
        await sql`SELECT sub_blocks->'conditions'->>'value' AS v FROM workflow_blocks WHERE id = ${id}`
      expect(row.v).toBe('x > 1')
    })

    it('does not open an envelope sealed for another context', async () => {
      const foreign = seal(JSON.stringify('x'), KEY, 'account.access_token')
      const id = generateId()
      await sql`INSERT INTO workflow_blocks (id, workflow_id, type, name, position_x, position_y, sub_blocks)
        VALUES (${id}, 'wf', 'agent', 'Block', 0, 0, ${JSON.stringify({ apiKey: { id: 'apiKey', value: foreign } })}::jsonb)`

      const [row] = await db.select().from(workflowBlocks).where(eq(workflowBlocks.id, id))
      expect(row.subBlocks).toEqual({ apiKey: { id: 'apiKey', value: foreign } })
    })
  })

  describe('whole-workflow states', () => {
    const state = () => ({
      blocks: {
        a: { id: 'a', type: 'agent', subBlocks: agentSubBlocks() },
        r: { id: 'r', type: 'redis', subBlocks: { url: { id: 'url', value: REDIS_URL } } },
        h: { id: 'h', type: 'api', subBlocks: { url: { id: 'url', value: 'https://x.test' } } },
        c: { id: 'c', type: 'constructor', subBlocks: { tools: { id: 'tools', value: [] } } },
      },
      edges: [],
      loops: {},
      parallels: {},
    })

    it('seals by each block type in a deployment version (json) and reads it back', async () => {
      const id = generateId()
      await db.insert(workflowDeploymentVersion).values({
        id,
        workflowId: 'wf',
        version: 1,
        state: state(),
        createdAt: new Date(),
      })

      const stored = await storedText('workflow_deployment_version', 'state', id)
      const [kind] =
        await sql`SELECT json_typeof(state) AS kind FROM workflow_deployment_version WHERE id = ${id}`
      const [row] = await db
        .select()
        .from(workflowDeploymentVersion)
        .where(eq(workflowDeploymentVersion.id, id))

      expect(kind.kind).toBe('object')
      expect(stored).not.toContain(OPENAI_KEY)
      expect(stored).not.toContain(REDIS_URL)
      expect(stored).toContain('https://x.test')
      expect(row.state).toEqual(state())
    })

    it('decodes a JSON path a query selects through mapWith', async () => {
      const id = generateId()
      await db.insert(workflowExecutionSnapshots).values({
        id,
        workflowId: 'wf',
        stateHash: 'h',
        stateData: state(),
      })
      const [raw] = await db
        .select({ blocks: dsql`${workflowExecutionSnapshots.stateData} -> 'blocks'` })
        .from(workflowExecutionSnapshots)
      const [decoded] = await db
        .select({
          blocks: dsql`${workflowExecutionSnapshots.stateData} -> 'blocks'`.mapWith(
            openSealedJsonValue
          ),
        })
        .from(workflowExecutionSnapshots)

      expect(JSON.stringify(raw.blocks)).not.toContain(OPENAI_KEY)
      expect(decoded.blocks).toEqual(state().blocks)
    })

    it('seals a checkpoint state the same way', async () => {
      const id = generateId()
      await db.insert(workflowCheckpoints).values({
        id,
        userId: 'u',
        workflowId: 'wf',
        chatId: generateId(),
        workflowState: state(),
      })

      expect(await storedText('workflow_checkpoints', 'workflow_state', id)).not.toContain(
        OPENAI_KEY
      )
      const [row] = await db.select().from(workflowCheckpoints)
      expect(row.workflowState).toEqual(state())
    })
  })

  describe('paused_executions.execution_snapshot', () => {
    const seed = () => ({
      triggerIds: ['t1'],
      snapshot: JSON.stringify({
        metadata: { workflowId: 'wf' },
        workflow: {
          blocks: [
            {
              id: 'a',
              metadata: { id: 'agent' },
              config: {
                tool: 'agent',
                params: { apiKey: OPENAI_KEY, model: 'gpt-5', systemPrompt: QUOTED_REAL_ENVELOPE },
              },
            },
            {
              id: 'r',
              metadata: { id: 'redis' },
              config: { tool: 'redis', params: { url: REDIS_URL } },
            },
          ],
        },
      }),
    })

    it('seals inside the snapshot string, keeps triggerIds readable by SQL, and reads back the same string', async () => {
      const id = generateId()
      await db.insert(pausedExecutions).values({
        id,
        workflowId: 'wf',
        executionId: 'e',
        executionSnapshot: seed(),
        pausePoints: {},
        totalPauseCount: 1,
      })

      const stored = await storedText('paused_executions', 'execution_snapshot', id)
      const [trigger] =
        await sql`SELECT execution_snapshot->'triggerIds' AS ids FROM paused_executions WHERE id = ${id}`
      const [row] = await db.select().from(pausedExecutions).where(eq(pausedExecutions.id, id))

      expect(stored).not.toContain(OPENAI_KEY)
      expect(stored).not.toContain('hunter2')
      expect(trigger.ids).toEqual(['t1'])
      expect(row.executionSnapshot).toEqual(seed())
    })
  })

  it('reads a paused snapshot whose text only mentions an envelope without a usable key', async () => {
    const id = generateId()
    const mention = {
      triggerIds: [],
      snapshot: JSON.stringify({ state: { output: 'logs said "enc:v1:" here' } }),
    }
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', undefined)
    await db.insert(pausedExecutions).values({
      id,
      workflowId: 'wf',
      executionId: 'e',
      executionSnapshot: mention,
      pausePoints: {},
      totalPauseCount: 1,
    })
    vi.stubEnv('ENCRYPTION_KEY', undefined)

    const [row] = await db.select().from(pausedExecutions).where(eq(pausedExecutions.id, id))
    expect(row.executionSnapshot).toEqual(mention)
  })

  describe('webhook.provider_config', () => {
    const config = () => ({
      botToken: '123456:AAbbCCdd',
      secretToken: 'generated-secret',
      externalId: 'ext-1',
      eventType: 'message',
      credentialId: 'cred-1',
      triggerId: 'telegram_webhook',
    })

    it('seals secret keys only, leaving keys SQL reads by path in place', async () => {
      const id = generateId()
      await db
        .insert(webhook)
        .values({ id, workflowId: 'wf', path: `p-${id}`, providerConfig: config() })

      const stored = await storedText('webhook', 'provider_config', id)
      const [paths] = await sql`SELECT provider_config->>'externalId' AS external,
        provider_config->>'eventType' AS event, provider_config->>'credentialId' AS credential
        FROM webhook WHERE id = ${id}`
      const [row] = await db.select().from(webhook).where(eq(webhook.id, id))

      expect(stored).not.toContain('AAbbCCdd')
      expect(stored).not.toContain('generated-secret')
      expect(paths).toEqual({ external: 'ext-1', event: 'message', credential: 'cred-1' })
      expect(row.providerConfig).toEqual(config())
    })

    it('seals the secrets of the replaced config it keeps, leaving its provider readable', async () => {
      const id = generateId()
      const providerConfig = {
        previousSubscription: {
          provider: 'telegram',
          providerConfig: { botToken: '654321:ZZyyXX', externalId: 'old-ext' },
        },
      }
      await db.insert(webhook).values({ id, workflowId: 'wf', path: `p-${id}`, providerConfig })

      const stored = await storedText('webhook', 'provider_config', id)
      const [path] =
        await sql`SELECT provider_config->'previousSubscription'->>'provider' AS provider
        FROM webhook WHERE id = ${id}`
      const [row] = await db.select().from(webhook).where(eq(webhook.id, id))
      expect(stored).not.toContain('ZZyyXX')
      expect(path.provider).toBe('telegram')
      expect(row.providerConfig).toEqual(providerConfig)
    })

    it('keeps a secret sealed through a SQL merge of sealed updates', async () => {
      const id = generateId()
      await db.insert(webhook).values({ id, workflowId: 'wf', path: `p-${id}`, providerConfig: {} })
      const updates = sealWorkflowSecrets(
        { webhookSecret: 'whsec_abc', externalId: 'e2' },
        'webhookConfig'
      )
      await db
        .update(webhook)
        .set({
          providerConfig: dsql`(COALESCE(${webhook.providerConfig}::jsonb, '{}'::jsonb) || ${JSON.stringify(updates)}::jsonb)::json`,
        })
        .where(eq(webhook.id, id))

      expect(await storedText('webhook', 'provider_config', id)).not.toContain('whsec_abc')
      const [row] = await db.select().from(webhook).where(eq(webhook.id, id))
      expect(row.providerConfig).toEqual({ webhookSecret: 'whsec_abc', externalId: 'e2' })
    })
  })
})
