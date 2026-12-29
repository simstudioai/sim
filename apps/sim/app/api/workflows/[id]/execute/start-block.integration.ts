/**
 * Who may choose the block a deployed run starts at, against real PostgreSQL through the execute
 * route: the workflow has a normal start and a webhook trigger, and entering at the trigger makes
 * the request body its event. Anonymous callers are refused, everyone else needs the write role,
 * whether they name the block or a trigger type that resolves to it, and a refused request starts
 * no run.
 */
import { db } from '@sim/db'
import {
  apiKey,
  permissions,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)

import { hashApiKey } from '@/lib/api-key/crypto'
import { POST } from '@/app/api/workflows/[id]/execute/route'

const writerId = generateId()
const readerId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const writerKey = `sk-sim-fixture-${generateId()}`
const readerKey = `sk-sim-fixture-${generateId()}`

function block(id: string, type: string, values: Record<string, string> = {}) {
  return {
    id,
    type,
    name: id,
    enabled: true,
    position: { x: 0, y: 0 },
    outputs: {},
    subBlocks: Object.fromEntries(
      Object.entries(values).map(([key, value]) => [key, { id: key, type: 'short-input', value }])
    ),
  }
}

const respond = (id: string, data: string) =>
  block(id, 'response', { dataMode: 'json', data, status: '200' })

const deployedState = {
  blocks: {
    start: block('start', 'start_trigger'),
    normal: respond('normal', '{"enteredAt": "start"}'),
    hook: { ...block('hook', 'generic_webhook'), triggerMode: true },
    hooked: respond('hooked', '{"enteredAt": "hook", "event": <hook>}'),
  },
  edges: [
    { id: 'start-normal', source: 'start', target: 'normal' },
    { id: 'hook-hooked', source: 'hook', target: 'hooked' },
  ],
  loops: {},
  parallels: {},
  variables: {},
}

async function execute(body: Record<string, unknown>, key?: string) {
  const response = await POST(
    new NextRequest(`http://localhost:3000/api/workflows/${workflowId}/execute`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(key ? { 'x-api-key': key } : {}) },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: workflowId }) }
  )
  return { status: response.status, body: await response.json() }
}

/** Runs the deployed workflow as a signed-in member, as the browser would. */
async function executeSignedIn(userId: string, triggerType: string) {
  authMockFns.mockGetSession.mockResolvedValueOnce({
    user: { id: userId, name: 'Start block fixture', email: `${userId}@start-block.test` },
    session: { id: generateId() },
  })
  return execute({ input: { event: 'signed in' }, useDraftState: false, triggerType })
}

async function runCount(): Promise<number> {
  return db.$count(workflowExecutionLogs, eq(workflowExecutionLogs.workflowId, workflowId))
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [writerId, readerId].map((id) => ({
      id,
      name: 'Start block fixture',
      email: `${id}@start-block.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Start block fixture',
    ownerId: writerId,
    billedAccountUserId: writerId,
    allowPersonalApiKeys: true,
  })
  await db.insert(permissions).values([
    {
      id: generateId(),
      userId: writerId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'write',
    },
    {
      id: generateId(),
      userId: readerId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'read',
    },
  ])
  await db.insert(apiKey).values(
    [
      { userId: writerId, key: writerKey },
      { userId: readerId, key: readerKey },
    ].map((row) => ({
      ...row,
      id: generateId(),
      name: 'Start block fixture',
      keyHash: hashApiKey(row.key),
      type: 'personal',
    }))
  )
  await db.insert(workflow).values({
    id: workflowId,
    userId: writerId,
    workspaceId,
    name: 'Start block fixture',
    isDeployed: true,
    isPublicApi: true,
    deployedAt: now,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(workflowDeploymentVersion).values({
    id: generateId(),
    workflowId,
    version: 1,
    state: deployedState,
    isActive: true,
  })
})

afterAll(async () => {
  await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.workflowId, workflowId))
  await db
    .delete(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.workflowId, workflowId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, [writerId, readerId]))
  await db.$client.end()
})

describe('choosing the block a deployed run starts at', () => {
  it.each([
    ['an anonymous caller', undefined],
    ['a read-only member', readerKey],
  ])('leaves a run from the normal start open to %s', async (_caller, key) => {
    expect(await execute({ event: 'plain' }, key)).toEqual({
      status: 200,
      body: { enteredAt: 'start' },
    })
  })

  it.each(['triggerBlockId', 'startBlockId'])(
    'refuses %s from an anonymous caller without starting a run',
    async (field) => {
      const before = await runCount()
      expect(await execute({ event: 'forged', [field]: 'hook' })).toEqual({
        status: 400,
        body: { error: 'Public API callers cannot choose the block a run starts or stops at' },
      })
      expect(await runCount()).toBe(before)
    }
  )

  it.each(['triggerBlockId', 'startBlockId'])(
    'refuses %s from a read-only member without starting a run',
    async (field) => {
      const before = await runCount()
      expect((await execute({ event: 'forged', [field]: 'hook' }, readerKey)).status).toBe(403)
      expect(await runCount()).toBe(before)
    }
  )

  it.each(['webhook', 'schedule', 'manual'])(
    'refuses a %s run from a signed-in read-only member without starting it',
    async (triggerType) => {
      const before = await runCount()
      expect((await executeSignedIn(readerId, triggerType)).status).toBe(403)
      expect(await runCount()).toBe(before)
    }
  )

  it('lets a signed-in read-only member run the deployed workflow from its API start', async () => {
    expect((await executeSignedIn(readerId, 'api')).body).toEqual({ enteredAt: 'start' })
  })

  it('enters at the trigger for a signed-in member with the write role', async () => {
    expect((await executeSignedIn(writerId, 'webhook')).body).toEqual({
      enteredAt: 'hook',
      event: { event: 'signed in' },
    })
  })

  it.each(['triggerBlockId', 'startBlockId'])(
    'starts at the block a member with the write role named in %s, keeping it out of the input',
    async (field) => {
      expect(await execute({ event: 'chosen', [field]: 'hook' }, writerKey)).toEqual({
        status: 200,
        body: { enteredAt: 'hook', event: { event: 'chosen' } },
      })
    }
  )
})
