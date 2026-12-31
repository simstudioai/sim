/**
 * A workflow run whose Organization Search searched nothing, because the person running it has no
 * connected source, still completes. Against real PostgreSQL and Redis, through the v2 execute
 * route as that person's API key, the run says so once in `notices`, whether an Agent's tool calls
 * or the block itself searched, and so does the run read back with its output. Model calls are answered by a simulated Anthropic API.
 */
import { db } from '@sim/db'
import {
  apiKey,
  member,
  organization,
  permissions,
  user,
  userStats,
  workflow,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import type { BlockState, SubBlockState, WorkflowState } from '@sim/workflow-types/workflow'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/knowledge/access/availability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/access/availability')>()),
  requireOrganizationSearchAvailable: async () => {},
}))

import { hashApiKey } from '@/lib/api-key/crypto'
import { closeRedisConnection } from '@/lib/core/config/redis'
import { POST as v2Execute } from '@/app/api/v2/workflows/[workflowId]/execute/route'
import { GET as v2ReadRun } from '@/app/api/v2/workflows/[workflowId]/runs/[runId]/route'

const personId = generateId()
const organizationId = generateId()
const workspaceId = generateId()
const API_KEY = `sk-sim-fixture-${generateId()}`
const workflowIds: string[] = []

function block(name: string, type: string, values: Record<string, unknown> = {}): BlockState {
  return {
    id: generateId(),
    type,
    name,
    position: { x: 0, y: 0 },
    enabled: true,
    outputs: {},
    subBlocks: Object.fromEntries(
      Object.entries(values).map(([key, value]) => [
        key,
        { id: key, type: 'short-input', value: value as SubBlockState['value'] },
      ])
    ),
  }
}

/** Saves start → `step` as the draft of a new workflow, or start alone. */
async function saveWorkflow(step?: BlockState): Promise<string> {
  const start = block('start', 'start_trigger')
  const state: WorkflowState = {
    blocks: { [start.id]: start, ...(step ? { [step.id]: step } : {}) },
    edges: step ? [{ id: generateId(), source: start.id, target: step.id }] : [],
    loops: {},
    parallels: {},
  }
  const id = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id,
    userId: personId,
    workspaceId,
    name: `Run notices ${id}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  workflowIds.push(id)
  const saved = await saveWorkflowToNormalizedTables(id, state)
  expect(saved.success, saved.error).toBe(true)
  return id
}

/**
 * The simulated Anthropic API, as `dry-run.integration.ts` answers it: the first `searches` turns
 * search for `roadmap`, then it answers.
 */
const model = { searches: 0 }

async function answerModel(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init)
  const url = new URL(request.url)
  if (url.hostname !== 'api.anthropic.com') {
    throw new Error(`Unexpected network destination: ${url.hostname}`)
  }
  const body = (await request.json()) as Record<string, unknown>
  const searches = model.searches > 0
  if (searches) model.searches--
  const toolUse = {
    type: 'tool_use',
    id: `toolu_${generateId().replaceAll('-', '')}`,
    name: 'organization_search',
    input: { query: 'roadmap' },
  }
  const stopReason = searches ? 'tool_use' : 'end_turn'
  const message = {
    id: `msg_${generateId()}`,
    type: 'message',
    role: 'assistant',
    model: body.model,
    content: searches ? [toolUse] : [{ type: 'text', text: 'Nothing found' }],
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  }
  if (!body.stream) return Response.json(message)
  const events = [
    { type: 'message_start', message: { ...message, content: [], stop_reason: null } },
    searches
      ? { type: 'content_block_start', index: 0, content_block: { ...toolUse, input: {} } }
      : { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    searches
      ? {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: JSON.stringify(toolUse.input) },
        }
      : {
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Nothing found' },
        },
    { type: 'content_block_stop', index: 0 },
    {
      type: 'message_delta',
      delta: { stop_reason: stopReason, stop_sequence: null },
      usage: { output_tokens: 5 },
    },
    { type: 'message_stop' },
  ]
  return new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''),
    { headers: { 'Content-Type': 'text/event-stream' } }
  )
}

/** Runs the saved draft through the v2 execute route as the person's API key. */
async function execute(workflowId: string) {
  const response = await v2Execute(
    new NextRequest(`http://localhost:3000/api/v2/workflows/${workflowId}/execute`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-api-key': API_KEY,
        'x-forwarded-for': '127.0.0.1',
      },
      body: JSON.stringify({ input: {}, run: { source: 'draft' } }),
    }),
    { params: Promise.resolve({ workflowId }) }
  )
  const body = (await response.json()) as { data: Record<string, unknown> }
  expect(response.status, JSON.stringify(body)).toBe(200)
  expect(body.data.status, JSON.stringify(body.data.error)).toBe('completed')
  return body.data
}

/** Reads a finished run back through the v2 run route, with its output when `includeOutput`. */
async function readRun(workflowId: string, runId: unknown, includeOutput: boolean) {
  const response = await v2ReadRun(
    new NextRequest(
      `http://localhost:3000/api/v2/workflows/${workflowId}/runs/${runId}?includeOutput=${includeOutput}`,
      { headers: { 'x-api-key': API_KEY, 'x-forwarded-for': '127.0.0.1' } }
    ),
    { params: Promise.resolve({ workflowId, runId: String(runId) }) }
  )
  const body = (await response.json()) as { data: Record<string, unknown> }
  expect(response.status, JSON.stringify(body)).toBe(200)
  return body.data
}

const notConnected = {
  code: 'organization_search_not_connected',
  message: expect.stringContaining('has none connected'),
  connectUrl: expect.stringMatching(new RegExp(`/${organizationId}/integrations$`)),
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: personId,
    name: 'Run notices fixture',
    email: `${personId}@run-notices.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId: personId })
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Run notices', slug: organizationId })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: personId, role: 'member' })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Run notices fixture',
    ownerId: personId,
    billedAccountUserId: personId,
    organizationId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: personId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  await db.insert(apiKey).values({
    id: generateId(),
    userId: personId,
    name: 'Run notices fixture',
    key: API_KEY,
    keyHash: hashApiKey(API_KEY),
    type: 'personal',
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

afterAll(async () => {
  await db
    .delete(workflowExecutionLogs)
    .where(inArray(workflowExecutionLogs.workflowId, workflowIds))
  await db
    .delete(workflowExecutionSnapshots)
    .where(inArray(workflowExecutionSnapshots.workflowId, workflowIds))
  await db.delete(workflow).where(inArray(workflow.id, workflowIds))
  await db.delete(apiKey).where(eq(apiKey.userId, personId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, personId))
  await closeRedisConnection()
  await db.$client.end()
})

describe('a run whose Organization Search had no connected source to search', () => {
  it("names it once in notices, however often an Agent's searches found nothing", async () => {
    const workflowId = await saveWorkflow(
      block('assistant', 'agent', {
        model: 'claude-haiku-4-5',
        apiKey: 'synthetic-anthropic-key',
        messages: [{ role: 'user', content: 'What is on the roadmap?' }],
        tools: [{ type: 'organization', operation: 'search', params: {}, usageControl: 'auto' }],
      })
    )
    model.searches = 2
    vi.stubGlobal('fetch', answerModel)

    const run = await execute(workflowId)

    expect(model.searches).toBe(0)
    expect(run.notices).toEqual([notConnected])
    expect((await readRun(workflowId, run.runId, true)).notices).toEqual([notConnected])
    expect(await readRun(workflowId, run.runId, false)).not.toHaveProperty('notices')
  })

  it('names it when the Organization Search block searched itself', async () => {
    const workflowId = await saveWorkflow(
      block('search', 'organization', { operation: 'search', query: 'roadmap' })
    )

    const run = await execute(workflowId)

    expect(run.notices).toEqual([notConnected])
    expect((await readRun(workflowId, run.runId, true)).notices).toEqual([notConnected])
  })

  it('has no notices when the run never searched', async () => {
    expect(await execute(await saveWorkflow())).not.toHaveProperty('notices')
  })
})
