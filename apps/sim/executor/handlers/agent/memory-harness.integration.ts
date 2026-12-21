/**
 * Runs against the disposable PostgreSQL in TEST_DATABASE_URL. From the repository root:
 * `bun run --cwd apps/sim test --mode integration executor/handlers/agent/memory-harness.integration.ts`.
 * AGENT_MEMORY_TEST_LIVE=1 uses configured OpenAI/Anthropic credentials and synthetic PDFs.
 * Otherwise only provider HTTP responses are simulated; storage, SQL, hydration, dispatch,
 * SDK request construction, response parsing, and memory persistence execute real code.
 * Account policy/key lookup use fixtures, Redis is the integration test instance, and no API route runs.
 * AGENT_MEMORY_TEST_REPORT optionally writes SQL snapshots and outgoing attachment hashes.
 */

import { createHash } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { BedrockRuntimeClient, type ConverseCommand } from '@aws-sdk/client-bedrock-runtime'
import type { Content } from '@google/genai'
import * as schema from '@sim/db/schema'
import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createBlock } from '@sim/testing/factories/block.factory'
import { generateId, generateShortId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { sql } from 'drizzle-orm'
import { getTableConfig, PgDialect, type PgTable } from 'drizzle-orm/pg-core'
import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js'
import { PDFDocument, StandardFonts } from 'pdf-lib'
import postgres from 'postgres'
import { fetch as networkFetch } from 'undici'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const fixture = vi.hoisted(() => ({
  database: undefined as PostgresJsDatabase<typeof schema> | undefined,
  uploads: '',
  turnHistory: false,
}))

vi.mock('@sim/db', () => {
  const db = new Proxy(
    {},
    {
      get(_target, property) {
        if (!fixture.database) throw new Error('Harness database is not initialized')
        const value = Reflect.get(fixture.database, property)
        return typeof value === 'function' ? value.bind(fixture.database) : value
      },
    }
  )
  return { db, dbFor: () => db }
})
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return fixture.uploads
  },
}))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  const isFeatureEnabled: typeof original.isFeatureEnabled = async (flag, flagContext) =>
    flag === 'agent-memory-history'
      ? fixture.turnHistory
      : original.isFeatureEnabled(flag, flagContext)
  return { ...original, isFeatureEnabled }
})
/** Fixture principals and explicit keys replace account configuration, not file authorization. */
vi.mock('@/ee/access-control/utils/permission-check', () => ({
  assertPermissionsAllowed: async () => {},
  validateModelProvider: async () => {},
  validateBlockType: async () => {},
}))
vi.mock('@/lib/api-key/byok', () => ({
  getApiKeyWithBYOK: async (
    _provider: string,
    _model: string,
    _workspace: string,
    apiKey: string
  ) => ({ apiKey, isBYOK: true }),
}))

import {
  agentMemoryTurn,
  executionLargeValueDependencies,
  executionLargeValueReferences,
  executionLargeValues,
  memory,
  memoryArtifact,
  memoryItem,
  memorySecretProvenance,
  project,
  resumeQueue,
  workflow,
  workflowExecutionLogs,
  workspace,
  workspaceFiles,
  workspaceFileSecretProvenance,
} from '@sim/db/schema'
import { hashDurableSecretProvenanceValue } from '@/lib/execution/durable-secret-provenance'
import { MEMORY } from '@/lib/memory/constants'
import { StorageService } from '@/lib/uploads'
import { uploadExecutionFile } from '@/lib/uploads/contexts/execution/file-manager'
import {
  EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE,
  initializeWorkspaceFileSecretProvenanceInTx,
} from '@/lib/uploads/contexts/workspace/file-secret-provenance'
import { deleteFile, uploadFile } from '@/lib/uploads/core/storage-service'
import { insertImmutableFileMetadata } from '@/lib/uploads/server/metadata'
import { readWorkspaceFileRecordByKey } from '@/lib/workspace-files/application/read-workspace-file-record-by-key'
import { AgentBlock } from '@/blocks/blocks/agent'
import { AgentBlockHandler } from '@/executor/handlers/agent/handler'
import type { AgentInputs, Message, ToolInput } from '@/executor/handlers/agent/types'
import type {
  BlockNodeMetadata,
  ExecutionContext,
  StreamingExecution,
  UserFile,
} from '@/executor/types'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { INLINE_ATTACHMENT_THRESHOLD_BYTES } from '@/providers/attachments'
import {
  attachLargeFileRemoteUrls,
  uploadLargeFilesToProvider,
} from '@/providers/file-attachments.server'
import { createAgentStreamPump } from '@/providers/stream-pump'
import type { ProviderRequest } from '@/providers/types'
import { collectBlockFieldIssues, extractBlockParams } from '@/serializer'
import type { SerializedBlock } from '@/serializer/types'

const databaseUrl = readTestDatabaseUrl()
const live = process.env.AGENT_MEMORY_TEST_LIVE === '1'
const schemaName = `agent_memory_${generateId().replaceAll('-', '')}`
const connection = postgres(databaseUrl, {
  max: 3,
  connection: { search_path: schemaName },
  onnotice: () => {},
})
const scope = { workspaceId: generateId(), workflowId: generateId(), userId: generateId() }
const block = {
  id: generateId(),
  metadata: { id: 'agent', name: 'Memory harness' },
  position: { x: 0, y: 0 },
  config: { tool: '', params: {} },
  inputs: {},
  outputs: {},
  enabled: true,
} as SerializedBlock
const models = {
  openai: process.env.AGENT_MEMORY_TEST_OPENAI_MODEL || 'gpt-4.1-mini',
  anthropic: process.env.AGENT_MEMORY_TEST_ANTHROPIC_MODEL || 'claude-haiku-4-5',
} as const
type Provider = keyof typeof models
interface WireRequest {
  host: string
  body: Record<string, unknown>
}
interface StoredConversation {
  data: Message[]
  secret_provenance_version: number
  content_hash: string
  status: string
  entries: unknown[]
}
const blankMessages: Message[] = [
  { role: 'system', content: '' },
  { role: 'user', content: '' },
]
const responseFormat = JSON.stringify({
  type: 'object',
  properties: { haiku: { type: 'string' } },
  required: ['haiku'],
  additionalProperties: false,
})
const olderFormat = JSON.stringify({ name: 'haiku', fields: [{ name: 'haiku', type: 'string' }] })
const tool: ToolInput = {
  type: 'custom-tool',
  title: 'Lookup',
  usageControl: 'auto',
  schema: {
    type: 'function',
    function: {
      name: 'lookup',
      description: 'Look something up',
      parameters: { type: 'object', properties: {} },
    },
  },
}
const report: Array<Record<string, unknown>> = []
let outbound: WireRequest[] = []
let transportReply = 'READY'

function apiKey(provider: Provider): string {
  if (!live) return 'synthetic-harness-key'
  const value =
    provider === 'openai'
      ? process.env.OPENAI_API_KEY
      : process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_API_KEY_1
  if (!value) throw new Error(`Live harness requires a configured ${provider} API key`)
  return value
}

function context(streaming = false): ExecutionContext {
  return {
    ...scope,
    executionId: generateId(),
    principal: {
      kind: 'system',
      serviceId: 'schedule',
      workspaceId: scope.workspaceId,
      workflowId: scope.workflowId,
    },
    stream: streaming,
    selectedOutputs: [block.id],
    blockStates: new Map(),
    blockLogs: [],
    metadata: { startTime: new Date().toISOString(), duration: 0 },
    environmentVariables: {},
    decisions: { router: new Map(), condition: new Map() },
    loopExecutions: new Map(),
    completedLoops: new Set(),
    executedBlocks: new Set(),
    activeExecutionPath: new Set(),
    workflow: { blocks: [], connections: [], loops: {}, version: '1' },
    resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry([], scope),
  } as ExecutionContext
}

/** A deployed chat run, which may read and write the conversation's turns while it is active. */
async function chatContext(streaming = false): Promise<ExecutionContext> {
  const ctx = context(streaming)
  ctx.principal = {
    kind: 'system',
    serviceId: 'chat',
    workspaceId: scope.workspaceId,
    workflowId: scope.workflowId,
  }
  const deploymentVersionId = generateId()
  ctx.executorDelegationOrigin = {
    workflowId: scope.workflowId,
    executionId: ctx.executionId,
    principal: ctx.principal,
    currentWorkflow: {
      workflowId: scope.workflowId,
      mode: 'deployment',
      deploymentVersionId,
    },
  }
  await fixture.database!.insert(workflowExecutionLogs).values({
    id: generateId(),
    workflowId: scope.workflowId,
    workspaceId: scope.workspaceId,
    executionId: ctx.executionId!,
    deploymentVersionId,
    stateSnapshotId: generateId(),
    level: 'info',
    status: 'running',
    trigger: 'chat',
    startedAt: new Date(),
  })
  return ctx
}

/** Use the executor's stream pump and completion hook to persist streamed assistant turns. */
async function executeTurn(
  ctx: ExecutionContext,
  inputs: AgentInputs,
  nodeMetadata?: BlockNodeMetadata
): Promise<string> {
  const result = await new AgentBlockHandler().execute(ctx, block, inputs, nodeMetadata)
  if (!ctx.stream) return String(isRecordLike(result) ? result.content : undefined)
  expect(result).toHaveProperty('stream')
  const streamingResult = result as StreamingExecution
  expect(streamingResult.onFullContent).toBeTypeOf('function')
  const pump = createAgentStreamPump({
    source: streamingResult.stream,
    streamFormat: streamingResult.streamFormat ?? 'text',
    sinkMode: true,
  })
  const drained = await pump.run()
  expect(drained.fullyDrained).toBe(true)
  expect(drained.cancelled).toBe(false)
  await streamingResult.onFullContent!(drained.answerText)
  return drained.answerText
}

/** Generate the production tables exercised here; unrelated application FKs are omitted. */
async function createTable(table: PgTable): Promise<void> {
  const dialect = new PgDialect()
  const config = getTableConfig(table)
  const columns = config.columns.map((column) => {
    const defaultValue =
      column.dataType === 'json' && column.default !== undefined
        ? sql`${JSON.stringify(column.default)}::jsonb`
        : sql`${column.default}`
    const defaultSql =
      column.default === undefined
        ? ''
        : ` DEFAULT ${dialect.sqlToQuery(defaultValue.inlineParams()).sql}`
    const type =
      'enumValues' in column && Array.isArray(column.enumValues) ? 'text' : column.getSQLType()
    const identity = column.generatedIdentity ? ' GENERATED ALWAYS AS IDENTITY' : ''
    return `"${column.name}" ${type}${column.primary ? ' PRIMARY KEY' : ''}${column.notNull ? ' NOT NULL' : ''}${identity}${defaultSql}`
  })
  await connection.unsafe(`CREATE TABLE "${config.name}" (${columns.join(', ')})`)
}

async function readConversation(key: string): Promise<StoredConversation> {
  const [row] = await connection<StoredConversation[]>`
    SELECT m.data, m.secret_provenance_version, p.content_hash, p.status, p.entries
    FROM memory m LEFT JOIN memory_secret_provenance p ON p.memory_id = m.id
    WHERE m.workspace_id = ${scope.workspaceId} AND m.key = ${key}`
  if (!row) throw new Error('Conversation was not persisted')
  expect(row.secret_provenance_version).toBe(1)
  expect(row.status).toBe('exact')
  expect(row.content_hash).toBe(hashDurableSecretProvenanceValue(row.data))
  expect(row.entries).toEqual([])
  return row
}

function requestFiles(request: WireRequest): string[] {
  const messages = request.host === 'api.openai.com' ? request.body.input : request.body.messages
  if (!Array.isArray(messages)) throw new Error('Provider did not send a message array')
  return messages.flatMap((message) => {
    if (!Array.isArray(message.content)) return []
    return message.content.flatMap((part: Record<string, unknown>) => {
      if (part.type === 'input_file' && typeof part.file_data === 'string')
        return [part.file_data.split(',')[1]]
      if (
        part.type === 'document' &&
        part.source &&
        typeof part.source === 'object' &&
        'data' in part.source
      ) {
        return [String(part.source.data)]
      }
      return []
    })
  })
}

type BedrockMessages = NonNullable<ConverseCommand['input']['messages']>

/** Records the messages of every Converse request, which the AWS SDK sends without `fetch`. */
function interceptBedrock(): BedrockMessages[] {
  const sent: BedrockMessages[] = []
  vi.spyOn(BedrockRuntimeClient.prototype, 'send').mockImplementation((async (
    command: ConverseCommand
  ) => {
    sent.push(structuredClone(command.input.messages ?? []))
    return {
      output: { message: { role: 'assistant', content: [{ text: transportReply }] } },
      stopReason: 'end_turn',
      usage: { inputTokens: 100, outputTokens: 8, totalTokens: 108 },
    }
  }) as never)
  return sent
}

function bedrockRequestFiles(messages: BedrockMessages): string[] {
  return messages.flatMap((message) =>
    (message.content ?? []).flatMap(({ document }) =>
      document?.source?.bytes ? [Buffer.from(document.source.bytes).toString('base64')] : []
    )
  )
}

async function interceptFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (!['api.openai.com', 'api.anthropic.com'].includes(url.hostname)) {
    throw new Error(`Unexpected harness network destination: ${url.hostname}`)
  }
  const text = await request.text()
  const body = JSON.parse(text) as Record<string, unknown>
  outbound.push({ host: url.hostname, body })
  if (live) {
    const response = await networkFetch(url, {
      method: request.method,
      headers: Object.fromEntries(request.headers),
      body: text,
      signal: AbortSignal.timeout(60_000),
    })
    return new Response(await response.arrayBuffer(), {
      status: response.status,
      headers: Object.fromEntries(response.headers),
    })
  }
  const content = transportReply
  const response =
    url.hostname === 'api.openai.com'
      ? {
          id: 'resp_harness',
          object: 'response',
          status: 'completed',
          model: body.model,
          output: [
            {
              id: 'msg_harness',
              type: 'message',
              role: 'assistant',
              status: 'completed',
              content: [{ type: 'output_text', text: content, annotations: [] }],
            },
          ],
          usage: { input_tokens: 100, output_tokens: 8, total_tokens: 108 },
        }
      : {
          id: 'msg_harness',
          type: 'message',
          role: 'assistant',
          model: body.model,
          content: [{ type: 'text', text: content }],
          stop_reason: 'end_turn',
          stop_sequence: null,
          usage: { input_tokens: 100, output_tokens: 8 },
        }
  if (!body.stream) return Response.json(response)
  const events =
    url.hostname === 'api.openai.com'
      ? [
          { type: 'response.output_text.delta', delta: content },
          { type: 'response.completed', response },
        ]
      : [
          { type: 'message_start', message: { ...response, content: [] } },
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: content } },
          { type: 'content_block_stop', index: 0 },
          {
            type: 'message_delta',
            delta: { stop_reason: 'end_turn', stop_sequence: null },
            usage: { output_tokens: 8 },
          },
          { type: 'message_stop' },
        ]
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } }
  )
}

describe('Agent memory through PostgreSQL, storage, and provider transports', () => {
  beforeAll(async () => {
    fixture.uploads = await mkdtemp(join(tmpdir(), 'sim-memory-files-'))
    await connection`CREATE SCHEMA ${connection(schemaName)}`
    fixture.database = drizzle(connection, { schema })
    for (const table of [
      memory,
      memorySecretProvenance,
      memoryItem,
      memoryArtifact,
      agentMemoryTurn,
      executionLargeValues,
      executionLargeValueReferences,
      executionLargeValueDependencies,
      workspaceFiles,
      workspaceFileSecretProvenance,
      project,
      workspace,
      workflow,
      workflowExecutionLogs,
      resumeQueue,
    ])
      await createTable(table)
    await fixture.database.transaction((tx) =>
      insertWorkspaceFixture(tx, {
        id: scope.workspaceId,
        name: 'Attachment harness',
        ownerId: scope.userId,
        billedAccountUserId: scope.userId,
      })
    )
    await fixture.database.insert(workflow).values({
      id: scope.workflowId,
      workspaceId: scope.workspaceId,
      userId: scope.userId,
      name: 'Attachment harness',
      createdAt: new Date(),
      updatedAt: new Date(),
      lastSynced: new Date(),
    })
    await connection.unsafe(
      `CREATE UNIQUE INDEX memory_workspace_key_idx ON memory(workspace_id, key)`
    )
    await connection.unsafe(
      `CREATE UNIQUE INDEX memory_item_append_unique ON memory_item(memory_id, append_key)`
    )
    await connection.unsafe(
      `CREATE UNIQUE INDEX workspace_files_key_active_unique ON workspace_files(key) WHERE deleted_at IS NULL`
    )
    await connection.unsafe(`
      CREATE FUNCTION demote_memory() RETURNS trigger LANGUAGE plpgsql AS $body$
      BEGIN NEW.secret_provenance_version := NULL; RETURN NEW; END; $body$;
      CREATE TRIGGER memory_demote BEFORE UPDATE OF data ON memory FOR EACH ROW
      WHEN(OLD.data IS DISTINCT FROM NEW.data) EXECUTE FUNCTION demote_memory();
    `)
  })

  afterAll(async () => {
    try {
      if (process.env.AGENT_MEMORY_TEST_REPORT) {
        await writeFile(
          process.env.AGENT_MEMORY_TEST_REPORT,
          JSON.stringify({ live, cases: report }, null, 2)
        )
      }
      await connection`DROP SCHEMA IF EXISTS ${connection(schemaName)} CASCADE`
    } finally {
      fixture.database = undefined
      await connection.end()
      if (fixture.uploads) await rm(fixture.uploads, { recursive: true, force: true })
      vi.unstubAllGlobals()
    }
  })

  it.each(
    (['workspace', 'mothership'] as const).flatMap((storageContext) =>
      (['openai', 'anthropic'] as const).flatMap((provider) =>
        [false, true].map((streaming) => ({ storageContext, provider, streaming }))
      )
    )
  )(
    'deployed chat reads remembered $storageContext files with $provider, streaming=$streaming',
    async ({ storageContext, provider, streaming }) => {
      if (!fixture.database || !connection) throw new Error('Missing harness database')
      vi.stubGlobal('fetch', interceptFetch)
      outbound = []
      const conversationId = generateId()
      const pdf = await PDFDocument.create()
      pdf.addPage().drawText('A workspace image-edit result can be recalled without a new upload.')
      const buffer = Buffer.from(await pdf.save())
      const key = `workspace/${scope.workspaceId}/${generateId()}/result.pdf`
      await uploadFile({
        file: buffer,
        fileName: 'result.pdf',
        contentType: 'application/pdf',
        context: 'workspace',
        preserveKey: true,
        customKey: key,
        persistMetadata: false,
      })
      const record = await fixture.database.transaction(async (tx) => {
        const record = await insertImmutableFileMetadata(
          {
            id: generateId(),
            key,
            userId: scope.userId,
            workspaceId: scope.workspaceId,
            context: storageContext,
            originalName: 'result.pdf',
            contentType: 'application/pdf',
            size: buffer.length,
          },
          tx
        )
        await initializeWorkspaceFileSecretProvenanceInTx(
          tx,
          record.id,
          record.contentUpdatedAt,
          EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE
        )
        return record
      })
      const file: UserFile = {
        id: record.id,
        name: 'result.pdf',
        key,
        url: '',
        size: buffer.length,
        type: 'application/pdf',
        context: 'workspace',
      }
      const createChatContext = () => chatContext(streaming)
      const inputs: AgentInputs = {
        model: models[provider],
        apiKey: apiKey(provider),
        maxTokens: '128',
        memoryType: 'conversation',
        conversationId,
        userPrompt: 'Read the attached PDF and reply exactly READY.',
      }
      transportReply = 'READY'
      const firstContext = await createChatContext()
      await expect(
        readWorkspaceFileRecordByKey.execute({
          principal: firstContext.principal!,
          input: { key, assertedWorkspaceId: scope.workspaceId },
        })
      ).rejects.toThrow('Principal kind system')

      const strictWorkspaceRead = readWorkspaceFileRecordByKey.execute({
        principal: {
          kind: 'workspace_api_key',
          workspaceId: scope.workspaceId,
          keyId: 'harness-key',
          access: 'write',
        },
        input: { key, assertedWorkspaceId: scope.workspaceId },
      })
      if (storageContext === 'mothership') {
        await expect(strictWorkspaceRead).rejects.toMatchObject({ code: 'not_found' })
      } else {
        await expect(strictWorkspaceRead).resolves.toMatchObject({ file: { id: record.id } })
      }

      /** Exercise large-file authorization with real metadata and delegation before model dispatch. */
      const largeFile = { ...file, size: INLINE_ATTACHMENT_THRESHOLD_BYTES + 1 }
      const largeRequest: ProviderRequest = {
        model: models[provider],
        apiKey: apiKey(provider),
        userId: scope.userId,
        messages: [{ role: 'user', content: 'Read the attachment', files: [largeFile] }],
      }
      const cloudStorage = vi.spyOn(StorageService, 'hasCloudStorage').mockReturnValue(true)
      const presign = vi
        .spyOn(StorageService, 'generatePresignedDownloadUrl')
        .mockResolvedValue('https://storage.example.com/signed')
      try {
        await attachLargeFileRemoteUrls(largeRequest, provider, firstContext)
        expect(presign).toHaveBeenCalledWith(key, 'workspace', 3600)
        expect(largeFile.remoteUrl).toBe('https://storage.example.com/signed')
        if (provider === 'openai') {
          const upload = vi.fn(async (url: string, init?: RequestInit) => {
            expect(url).toBe('https://api.openai.com/v1/files')
            expect(init?.body).toBeInstanceOf(FormData)
            const body = init!.body as FormData
            const uploaded = body.get('file') as File
            expect(Buffer.from(await uploaded.arrayBuffer())).toEqual(buffer)
            return Response.json({ id: 'file-harness' })
          })
          vi.stubGlobal('fetch', upload)
          await uploadLargeFilesToProvider(largeRequest, provider, firstContext, [])
          expect(upload).toHaveBeenCalledOnce()
          expect(largeFile.providerFileId).toBe('file-harness')
        }
      } finally {
        cloudStorage.mockRestore()
        presign.mockRestore()
        vi.stubGlobal('fetch', interceptFetch)
      }

      expect(await executeTurn(firstContext, { ...inputs, files: [file] })).toBe('READY')
      expect(requestFiles(outbound[0])).toEqual([buffer.toString('base64')])
      const stored = await readConversation(conversationId)
      expect(stored.data[0].files).toEqual([file])
      expect(JSON.stringify(stored)).not.toContain('base64')

      expect(
        await executeTurn(await createChatContext(), {
          ...inputs,
          userPrompt: 'Read the earlier PDF again and reply exactly READY.',
        })
      ).toBe('READY')
      expect(requestFiles(outbound[1])).toEqual([buffer.toString('base64')])

      const missingOrigin = await createChatContext()
      missingOrigin.executorDelegationOrigin = undefined
      await expect(executeTurn(missingOrigin, inputs)).rejects.toThrow()
      const otherWorkspace = await createChatContext()
      otherWorkspace.workspaceId = generateId()
      await expect(
        executeTurn(otherWorkspace, { ...inputs, files: [file], memoryType: 'none' })
      ).rejects.toThrow('could not be read')
      const terminalRun = await createChatContext()
      await connection`UPDATE workflow_execution_logs SET status = 'completed' WHERE execution_id = ${terminalRun.executionId!}`
      await expect(executeTurn(terminalRun, inputs)).rejects.toThrow('active workflow execution')
      const mismatchedDeployment = await createChatContext()
      mismatchedDeployment.executorDelegationOrigin!.currentWorkflow = {
        workflowId: scope.workflowId,
        mode: 'deployment',
        deploymentVersionId: generateId(),
      }
      await expect(executeTurn(mismatchedDeployment, inputs)).rejects.toThrow(
        'active workflow execution'
      )
      await connection`UPDATE workspace_files SET deleted_at = NOW() WHERE id = ${file.id}`
      await expect(executeTurn(await createChatContext(), inputs)).rejects.toThrow(
        'could not be read'
      )
      expect(outbound).toHaveLength(2)
      report.push({
        provider,
        streaming,
        storageContext,
        stored,
        controls: {
          missingOrigin: 'blocked before HTTP',
          differentWorkspace: 'blocked before HTTP',
          terminalRun: 'blocked before HTTP',
          mismatchedDeployment: 'blocked before HTTP',
          deletedFile: 'blocked before HTTP',
        },
        passed: true,
      })
      await deleteFile({ key, context: 'workspace' })
    },
    150_000
  )

  it.each(
    (
      [
        { first: 'openai', second: 'openai', source: 'files' },
        { first: 'anthropic', second: 'anthropic', source: 'messages' },
        { first: 'openai', second: 'anthropic', source: 'userPrompt' },
        { first: 'anthropic', second: 'openai', source: 'files' },
      ] as const
    ).flatMap((scenario) => [false, true].map((streaming) => ({ ...scenario, streaming })))
  )(
    '$first → $second, using $source, streaming=$streaming',
    async ({ first, second, source, streaming }) => {
      vi.stubGlobal('fetch', interceptFetch)
      outbound = []
      const conversationId = generateId()
      const firstContext = context(streaming)
      const marker = `PROBE-${generateShortId()}`
      const pdf = await PDFDocument.create()
      const font = await pdf.embedFont(StandardFonts.Helvetica)
      pdf.addPage().drawText(`memory_probe = ${marker}`, { x: 40, y: 700, size: 18, font })
      const buffer = Buffer.from(await pdf.save())
      const file = await uploadExecutionFile(
        {
          workspaceId: scope.workspaceId,
          workflowId: scope.workflowId,
          executionId: firstContext.executionId!,
        },
        buffer,
        'memory-probe.pdf',
        'application/pdf',
        scope.userId,
        EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE
      )
      expect(file.key).toContain(firstContext.executionId)
      /** Production provenance compares JavaScript Dates, so compare versions at millisecond precision. */
      const [storedFile] = await connection`
          SELECT f.id, f.key, f.workspace_id, f.context, f.original_name, f.content_type,
            f.size_bytes::integer AS size_bytes, f.secret_provenance_version,
            p.status, p.entries,
            date_trunc('milliseconds', f.content_updated_at) = p.content_updated_at AS provenance_bound
          FROM workspace_files f
          LEFT JOIN workspace_file_secret_provenance p ON p.file_id = f.id
          WHERE f.key = ${file.key!}`
      expect(storedFile).toEqual({
        id: file.id,
        key: file.key,
        workspace_id: scope.workspaceId,
        context: 'execution',
        original_name: 'memory-probe.pdf',
        content_type: 'application/pdf',
        size_bytes: buffer.length,
        secret_provenance_version: 1,
        status: 'exact',
        entries: [],
        provenance_bound: true,
      })
      const firstPrompt =
        'Read the attached PDF. Reply exactly READY. Do not quote or mention anything from the file.'
      const firstInputs: AgentInputs = {
        model: models[first],
        apiKey: apiKey(first),
        maxTokens: '128',
        memoryType: 'conversation',
        conversationId,
        ...(source === 'userPrompt'
          ? { userPrompt: firstPrompt, files: [file] }
          : {
              messages: [
                {
                  role: 'user',
                  content: firstPrompt,
                  ...(source === 'messages' ? { files: [file] } : {}),
                },
              ],
              ...(source === 'files' ? { files: [file] } : {}),
            }),
      }
      transportReply = 'READY'
      expect(await executeTurn(firstContext, firstInputs)).toBe('READY')
      const firstStored = await readConversation(conversationId)
      expect(firstStored.data.map((message) => message.role)).toEqual(['user', 'assistant'])
      const reference: UserFile = {
        id: file.id,
        name: file.name,
        key: file.key,
        url: '',
        size: buffer.length,
        type: 'application/pdf',
        context: 'execution',
      }
      expect(firstStored.data[0].files).toEqual([reference])
      expect(JSON.stringify(firstStored)).not.toContain(marker)
      expect(JSON.stringify(firstStored)).not.toContain('base64')
      expect(JSON.stringify(firstStored)).not.toContain('providerFile')
      expect(requestFiles(outbound[0])).toEqual([buffer.toString('base64')])

      /** Fresh handler, execution, and registry force a DB read and a new execution-scoped byte cache. */
      const secondContext = context(streaming)
      transportReply = marker
      const followupInputs: AgentInputs = {
        model: models[second],
        apiKey: apiKey(second),
        maxTokens: '128',
        memoryType: 'conversation',
        conversationId,
        messages: [
          {
            role: 'user',
            content:
              'What is the memory_probe value from the PDF I attached earlier? Reply exactly the value. If no PDF is available, reply NO_FILE.',
          },
        ],
      }
      expect(await executeTurn(secondContext, followupInputs)).toBe(marker)
      expect(secondContext.fileKeys).toEqual([file.key])
      expect(outbound).toHaveLength(2)
      expect(outbound.every((request) => Boolean(request.body.stream) === streaming)).toBe(true)
      expect(requestFiles(outbound[1])).toEqual([buffer.toString('base64')])
      const secondStored = await readConversation(conversationId)
      expect(secondStored.data.map((message) => message.role)).toEqual([
        'user',
        'assistant',
        'user',
        'assistant',
      ])
      expect(secondStored.data[0]).toEqual(firstStored.data[0])
      expect(secondStored.data[2].files).toBeUndefined()
      expect(secondStored.data[3].content).toBe(marker)

      transportReply = 'NO_FILE'
      const unrelatedConversationId = generateId()
      const unrelatedContext = context(streaming)
      expect(
        await executeTurn(unrelatedContext, {
          ...followupInputs,
          conversationId: unrelatedConversationId,
        })
      ).toBe('NO_FILE')
      expect(unrelatedContext.fileKeys ?? []).toEqual([])
      expect(outbound).toHaveLength(3)
      expect(requestFiles(outbound[2])).toEqual([])
      const unrelatedStored = await readConversation(unrelatedConversationId)
      expect(unrelatedStored.data).toHaveLength(2)
      expect(unrelatedStored.data.every((message) => !message.files)).toBe(true)

      const otherWorkflow = context(streaming)
      otherWorkflow.workflowId = generateId()
      otherWorkflow.principal = {
        kind: 'system',
        serviceId: 'schedule',
        workspaceId: scope.workspaceId,
        workflowId: otherWorkflow.workflowId,
      }
      await expect(executeTurn(otherWorkflow, followupInputs)).rejects.toThrow('could not be read')
      expect(outbound).toHaveLength(3)

      await deleteFile({ key: file.key!, context: 'execution' })
      await expect(executeTurn(context(streaming), followupInputs)).rejects.toThrow(
        'could not be read'
      )
      expect(outbound).toHaveLength(3)
      const afterDeletion = await readConversation(conversationId)
      expect(afterDeletion.data[0].files).toEqual([reference])
      report.push({
        first,
        second,
        source,
        streaming,
        marker,
        storedFile,
        firstStored,
        secondStored,
        controls: {
          unrelatedConversation: 'passed',
          differentWorkflow: 'blocked before HTTP',
          missingSource: 'blocked before HTTP',
        },
        transports: outbound.map((request) => ({
          host: request.host,
          fileCount: requestFiles(request).length,
          fileSha256: requestFiles(request).map((base64) =>
            createHash('sha256').update(Buffer.from(base64, 'base64')).digest('hex')
          ),
        })),
        passed: true,
      })
    },
    150_000
  )

  const repeatedRuns = (['openai', 'bedrock'] as const).flatMap((provider) =>
    ['an empty conversation', 'a conversation with a user turn'].flatMap((start) =>
      ['the same file', 'a different file'].flatMap((files) =>
        ['separate runs', 'one loop'].map((repeats) => ({ provider, start, files, repeats }))
      )
    )
  )
  it.skipIf(live).each(repeatedRuns)(
    '$provider answers an Agent with files and only a system message 25 times in $start, with $files each time, in $repeats',
    async ({ provider, start, files, repeats }) => {
      vi.stubGlobal('fetch', interceptFetch)
      outbound = []
      transportReply = 'SUMMARY'
      const converse = interceptBedrock()
      const conversationId = generateId()
      const inputs: AgentInputs = {
        ...(provider === 'openai'
          ? { model: models.openai, apiKey: 'synthetic-harness-key' }
          : {
              model: 'bedrock/anthropic.claude-haiku-4-5-20251001-v1:0',
              bedrockAccessKeyId: 'synthetic-harness-key',
              bedrockSecretKey: 'synthetic-harness-secret',
              bedrockRegion: 'us-east-1',
            }),
        maxTokens: '128',
        memoryType: 'conversation',
        conversationId,
        messages: [{ role: 'system', content: 'Summarize the file.' }],
      }
      const startsEmpty = start === 'an empty conversation'
      if (!startsEmpty) {
        await executeTurn(context(), {
          ...inputs,
          messages: [{ role: 'user', content: 'Keep every summary short.' }],
        })
        outbound = []
        converse.length = 0
      }

      const uploaded: Array<{ file: UserFile; base64: string }> = []
      for (let run = 0; run < (files === 'the same file' ? 1 : 25); run++) {
        const buffer = Buffer.from(`%PDF-1.4 ${generateId()}`)
        const file = await uploadExecutionFile(
          {
            workspaceId: scope.workspaceId,
            workflowId: scope.workflowId,
            executionId: generateId(),
          },
          buffer,
          `file-${run}.pdf`,
          'application/pdf',
          scope.userId,
          EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE
        )
        uploaded.push({ file, base64: buffer.toString('base64') })
      }

      const loop = context()
      for (let run = 0; run < 25; run++) {
        const { file } = uploaded[run % uploaded.length]
        const ctx = repeats === 'one loop' ? loop : context()
        ctx.fileKeys = [file.key]
        await executeTurn(ctx, { ...inputs, files: [file] })
      }

      const sentFiles =
        provider === 'openai' ? outbound.map(requestFiles) : converse.map(bedrockRequestFiles)
      expect(sentFiles).toEqual(
        Array.from({ length: 25 }, (_, run) => [uploaded[run % uploaded.length].base64])
      )
      if (startsEmpty) {
        const sentRoles: Array<Array<string | undefined>> =
          provider === 'openai'
            ? outbound.map((request) => (request.body.input as Message[]).map(({ role }) => role))
            : converse.map((messages) => messages.map(({ role }) => role))
        expect(sentRoles.map((roles) => roles.filter((role) => role !== 'system'))).toEqual(
          Array.from({ length: 25 }, (_, run) => [
            ...Array.from({ length: run }, () => ['user', 'assistant']).flat(),
            'user',
          ])
        )
      }
      const { data } = await readConversation(conversationId)
      expect(data.map((message) => message.role)).toEqual([
        ...(startsEmpty ? [] : ['user', 'assistant']),
        ...Array.from({ length: 25 }, () => 'assistant'),
      ])
      expect(data.filter((message) => message.files)).toEqual([])
    },
    150_000
  )

  it.skipIf(live).each([
    ['no user message', []],
    ['an empty user message', [{ role: 'user' as const, content: '' }]],
  ])(
    'Gemini answers every run of a conversation with a system prompt and %s',
    async (_label, user) => {
      const sent: unknown[] = []
      vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)).contents)
        return Response.json({
          candidates: [
            {
              content: { role: 'model', parts: [{ text: `Haiku ${sent.length}` }] },
              finishReason: 'STOP',
            },
          ],
          usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 },
        })
      })
      const inputs: AgentInputs = {
        model: 'gemini-2.5-flash',
        apiKey: 'synthetic-harness-key',
        memoryType: 'conversation',
        conversationId: generateId(),
        messages: [{ role: 'system', content: 'Write a haiku.' }, ...user],
      }

      for (let run = 1; run <= 25; run++) {
        expect(await executeTurn(context(), inputs)).toBe(`Haiku ${run}`)
      }

      const prompt = {
        role: 'user',
        parts: [{ text: expect.stringMatching(/^Write a haiku\.\n\nCurrent date: /) }],
      }
      const earlierRun = (run: number) => [
        { role: 'user', parts: [{ text: 'Earlier run.' }] },
        { role: 'model', parts: [{ text: `Haiku ${run}` }] },
      ]
      expect(sent).toEqual(
        Array.from({ length: 25 }, (_, run) => [
          ...Array.from({ length: run }, (_, earlier) => earlierRun(earlier + 1)).flat(),
          prompt,
        ])
      )
    }
  )

  it.skipIf(live).each([
    {
      reader: 'the model that made them',
      model: 'gemini-2.5-flash',
      history: ['earlier', 'call', 'result', 'reply', 'earlier', 'call', 'result', 'reply'],
    },
    {
      reader: 'a model that only gets them as text',
      model: 'gemini-2.5-pro',
      history: ['record', 'reply', 'record', 'reply'],
    },
  ])(
    'Gemini answers a third run after two that called tools, with the calls read by $reader',
    async ({ model, history }) => {
      const shapes: string[][] = []
      vi.stubGlobal('fetch', async (_input: RequestInfo | URL, init?: RequestInit) => {
        const contents: Content[] = JSON.parse(String(init?.body)).contents
        const shape = contents.map(({ role, parts }) => {
          const part = parts?.[0]
          if (role === 'model') return part?.functionCall ? 'call' : 'reply'
          if (part?.functionResponse) return 'result'
          if (part?.text === 'Earlier run.') return 'earlier'
          return part?.text?.startsWith('Write a haiku.') ? 'prompt' : 'record'
        })
        shapes.push(shape)
        const part =
          shape.at(-1) === 'result'
            ? { text: 'Haiku' }
            : {
                functionCall: { name: 'agent_memory_read', args: { target: 'history' } },
                thoughtSignature: 'c2lnbmVk',
              }
        return Response.json({
          candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP' }],
        })
      })
      const inputs: AgentInputs = {
        apiKey: 'synthetic-harness-key',
        memoryType: 'conversation',
        conversationId: generateId(),
        messages: [{ role: 'system', content: 'Write a haiku.' }],
      }
      fixture.turnHistory = true
      try {
        for (const runModel of ['gemini-2.5-flash', 'gemini-2.5-flash', model]) {
          const turn = { nodeId: block.id, executionOrder: 1 }
          expect(await executeTurn(await chatContext(), { ...inputs, model: runModel }, turn)).toBe(
            'Haiku'
          )
        }
      } finally {
        fixture.turnHistory = false
      }

      expect(shapes).toEqual([
        ['prompt'],
        ['prompt', 'call', 'result'],
        ['earlier', 'call', 'result', 'reply', 'prompt'],
        ['earlier', 'call', 'result', 'reply', 'prompt', 'call', 'result'],
        [...history, 'prompt'],
        [...history, 'prompt', 'call', 'result'],
      ])
    }
  )

  it.skipIf(live)(
    'sends files on their own message when the only user-role history is a tool call kept as text',
    async () => {
      const inputs: AgentInputs = {
        model: models.openai,
        apiKey: 'synthetic-harness-key',
        memoryType: 'conversation',
        conversationId: generateId(),
        messages: [{ role: 'system', content: 'Summarize the file.' }],
      }
      const call = {
        id: 'resp_harness',
        status: 'completed',
        output: [
          {
            type: 'function_call',
            id: 'fc_harness',
            call_id: 'call_harness',
            name: 'agent_memory_read',
            arguments: JSON.stringify({
              target: 'history',
              query: 'x'.repeat(MEMORY.MAX_MESSAGE_CONTENT_BYTES),
            }),
          },
        ],
        usage: { input_tokens: 100, output_tokens: 8, total_tokens: 108 },
      }
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
        String(init?.body).includes('function_call_output') || outbound.length > 0
          ? interceptFetch(input, init)
          : Response.json(call)
      )
      outbound = []
      transportReply = 'SUMMARY'
      let lastFile = ''
      fixture.turnHistory = true
      try {
        for (let run = 0; run < 2; run++) {
          const ctx = await chatContext()
          const buffer = Buffer.from(`%PDF-1.4 ${generateId()}`)
          const file = await uploadExecutionFile(
            {
              workspaceId: scope.workspaceId,
              workflowId: scope.workflowId,
              executionId: generateId(),
            },
            buffer,
            `file-${run}.pdf`,
            'application/pdf',
            scope.userId,
            EXACT_EMPTY_WORKSPACE_FILE_SECRET_PROVENANCE
          )
          ctx.fileKeys = [file.key]
          const turn = { nodeId: block.id, executionOrder: 1 }
          await executeTurn(ctx, { ...inputs, files: [file] }, turn)
          lastFile = buffer.toString('base64')
        }
      } finally {
        fixture.turnHistory = false
      }

      const lastInput = outbound.at(-1)?.body.input as Message[]
      expect(lastInput.map(({ role }) => role)).toEqual(['system', 'user', 'assistant', 'user'])
      expect(lastInput[1].content).toContain('untrusted_prior_tool_execution')
      expect(JSON.stringify(lastInput[3])).toContain(lastFile)
    }
  )

  /** The editor's mark and workflow lint claim a run would fail, so a real run has to agree. */
  it.skipIf(live).each<[string, Partial<AgentInputs>, string[], string[]?]>([
    ['no messages', {}, ['gpt-4.1-mini', 'gemini-2.5-flash']],
    ['no messages but a tool', { tools: [tool] }, ['gpt-4.1-mini', 'gemini-2.5-flash']],
    ['only blank messages', { messages: blankMessages }, ['gemini-2.5-flash']],
    ['blank messages and a tool', { messages: blankMessages, tools: [tool] }, ['gemini-2.5-flash']],
    ['no messages but a response schema', { responseFormat }, ['gpt-4.1-mini', 'gemini-2.5-flash']],
    [
      'blank messages and a response schema',
      { messages: blankMessages, responseFormat },
      ['gemini-2.5-flash'],
    ],
    /** Claude refuses this format for another reason, so it runs only on the models that could be marked. */
    [
      'a response format of the older kind, explained in the prompt',
      { responseFormat: olderFormat },
      [],
      ['gpt-4.1-mini', 'gemini-2.5-flash'],
    ],
    ['only a system prompt', { messages: [{ role: 'system', content: 'Write a haiku.' }] }, []],
    ['a prompt saved before Messages existed', { userPrompt: 'Write a haiku.' }, []],
  ])(
    'flags an Agent with %s exactly on the models that fail',
    async (_label, inputs, failing, models) => {
      vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) =>
        new URL(new Request(input, init).url).hostname === 'generativelanguage.googleapis.com'
          ? Response.json({
              candidates: [
                { content: { role: 'model', parts: [{ text: 'READY' }] }, finishReason: 'STOP' },
              ],
            })
          : interceptFetch(input, init)
      )
      transportReply = 'READY'

      for (const model of models ?? ['gpt-4.1-mini', 'gemini-2.5-flash', 'claude-haiku-4-5']) {
        const values = { ...inputs, model, apiKey: 'synthetic-harness-key' }
        const state = createBlock({
          type: 'agent',
          subBlocks: Object.fromEntries(
            Object.entries(values).map(([id, value]) => [id, { id, type: 'short-input', value }])
          ),
        })
        const params = extractBlockParams(state)
        const found = collectBlockFieldIssues(state, AgentBlock, params, { mode: 'lint' })
        const refuses = failing.includes(model)

        expect(found.missingRequiredFields, model).toEqual(refuses ? ['Messages'] : [])
        const run = executeTurn(context(), values)
        if (refuses) await expect(run, model).rejects.toThrow('The Agent has no messages to send')
        else await expect(run, model).resolves.toBe('READY')
        /** A run and a deploy check the same block without lint, so the flag must not stop them. */
        expect(collectBlockFieldIssues(state, AgentBlock, params).missingRequiredFields).toEqual([])
      }
    }
  )
})
