/**
 * A personal API key reaching a workflow through the routes that authorize outside the workspace
 * funnel, against real PostgreSQL (SIM-1786). Each must refuse a key the workspace setting or the
 * caller's permission group refuses, as the funnel does, and keep serving a key both allow.
 */
import { db } from '@sim/db'
import {
  apiKey,
  asyncJobs,
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  user,
  workflow,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/** Job status reads come from the database queue, whatever backend the environment configures. */
vi.mock('@/lib/core/async-jobs', async (importOriginal) => {
  const { DatabaseJobQueue } = await import('@/lib/core/async-jobs/backends/database')
  const queue = new DatabaseJobQueue()
  return {
    ...(await importOriginal<typeof import('@/lib/core/async-jobs')>()),
    getJobQueue: async () => queue,
  }
})

import { hashApiKey } from '@/lib/api-key/crypto'
import { PERSONAL_KEY_DENIED } from '@/lib/api-key/policy-messages'
import { GET as readJob } from '@/app/api/jobs/[jobId]/route'
import { POST as executeWorkflow } from '@/app/api/workflows/[id]/execute/route'
import { GET as readExecution } from '@/app/api/workflows/[id]/executions/[executionId]/route'
import { GET as listPausedExecutions } from '@/app/api/workflows/[id]/paused/route'

const organizationId = generateId()
const ownerId = generateId()
const personId = generateId()
const personalKey = `sk-sim-fixture-${generateId()}`

/** Governed by the default group, which withholds personal API keys. */
const governedWorkspaceId = generateId()
/** Governed by a workspace group that withholds nothing. */
const openWorkspaceId = generateId()
/** Governed by a group that withholds nothing, but the workspace setting turns personal keys off. */
const keysOffWorkspaceId = generateId()
const workspaceIds = [governedWorkspaceId, openWorkspaceId, keysOffWorkspaceId]
const workflowIn = new Map(workspaceIds.map((id) => [id, generateId()]))
const jobIn = new Map(workspaceIds.map((id) => [id, `run_${generateId()}`]))

/** The body every refusal here answers with: the workspace setting and the group share one code. */
const REFUSED = {
  status: 403,
  body: expect.objectContaining({ error: PERSONAL_KEY_DENIED }),
}

function headers() {
  return { 'x-api-key': personalKey, 'x-forwarded-for': '127.0.0.1' }
}

function workflowRequest(workspaceId: string, path: string, init?: { method: string }) {
  const workflowId = workflowIn.get(workspaceId) ?? ''
  const request = new NextRequest(`http://localhost:3000/api/workflows/${workflowId}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', ...headers() },
    ...(init?.method === 'POST' ? { body: JSON.stringify({}) } : {}),
  })
  return { request, context: { params: Promise.resolve({ id: workflowId }) } }
}

async function listPaused(workspaceId: string) {
  const { request, context } = workflowRequest(workspaceId, '/paused')
  const response = await listPausedExecutions(request, context)
  return { status: response.status, body: await response.json() }
}

async function readExecutionOf(workspaceId: string) {
  const workflowId = workflowIn.get(workspaceId) ?? ''
  const executionId = generateId()
  const response = await readExecution(
    new NextRequest(`http://localhost:3000/api/workflows/${workflowId}/executions/${executionId}`, {
      headers: headers(),
    }),
    { params: Promise.resolve({ id: workflowId, executionId }) }
  )
  return { status: response.status, body: await response.json() }
}

async function readJobIn(workspaceId: string) {
  const jobId = jobIn.get(workspaceId) ?? ''
  const response = await readJob(
    new NextRequest(`http://localhost:3000/api/jobs/${jobId}`, { headers: headers() }),
    { params: Promise.resolve({ jobId }) }
  )
  return { status: response.status, body: await response.json() }
}

async function execute(workspaceId: string) {
  const { request, context } = workflowRequest(workspaceId, '/execute', { method: 'POST' })
  const response = await executeWorkflow(request, context)
  return { status: response.status, body: await response.json() }
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [ownerId, personId].map((id) => ({
      id,
      name: `Personal key policy ${id.slice(0, 4)}`,
      email: `${id}@personal-key-policy.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: organizationId,
    name: 'Personal key policy fixture',
    slug: organizationId,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(member).values(
    [ownerId, personId].map((userId) => ({
      id: generateId(),
      userId,
      organizationId,
      role: userId === ownerId ? 'owner' : 'member',
      createdAt: now,
    }))
  )
  await insertWorkspaceFixture(
    db,
    workspaceIds.map((id) => ({
      id,
      name: 'Personal key policy fixture',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      workspaceMode: 'organization' as const,
      allowPersonalApiKeys: id !== keysOffWorkspaceId,
    }))
  )
  await db.insert(permissions).values(
    workspaceIds.map((entityId) => ({
      id: generateId(),
      userId: personId,
      entityType: 'workspace',
      entityId,
      permissionType: 'write' as const,
    }))
  )
  const openGroupId = generateId()
  await db.insert(permissionGroup).values([
    {
      id: generateId(),
      organizationId,
      name: 'Default',
      createdBy: ownerId,
      isDefault: true,
      config: { disablePersonalApiKeys: true },
    },
    { id: openGroupId, organizationId, name: 'Open', createdBy: ownerId, config: {} },
  ])
  await db.insert(permissionGroupWorkspace).values(
    [openWorkspaceId, keysOffWorkspaceId].map((workspaceId) => ({
      id: generateId(),
      permissionGroupId: openGroupId,
      workspaceId,
      organizationId,
    }))
  )
  await db.insert(workflow).values(
    workspaceIds.map((workspaceId) => ({
      id: workflowIn.get(workspaceId) ?? '',
      userId: ownerId,
      workspaceId,
      name: 'Personal key policy fixture',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(asyncJobs).values(
    workspaceIds.map((workspaceId) => ({
      id: jobIn.get(workspaceId) ?? '',
      type: 'workflow-execution',
      payload: {},
      status: 'pending',
      metadata: { workflowId: workflowIn.get(workspaceId) },
    }))
  )
  await db.insert(apiKey).values({
    id: generateId(),
    userId: personId,
    name: 'Personal key policy fixture',
    key: personalKey,
    keyHash: hashApiKey(personalKey),
    type: 'personal',
  })
})

afterAll(async () => {
  try {
    await db.delete(apiKey).where(eq(apiKey.userId, personId))
    await db.delete(asyncJobs).where(inArray(asyncJobs.id, [...jobIn.values()]))
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, [ownerId, personId]))
  } finally {
    await db.$client.end()
  }
})

describe('a personal API key on routes outside the workspace funnel', () => {
  it('reads a workflow where the workspace and the group both allow the key', async () => {
    expect(await listPaused(openWorkspaceId)).toMatchObject({ status: 200 })
  })

  it('refuses reading a workflow where the group withholds personal keys', async () => {
    expect(await listPaused(governedWorkspaceId)).toEqual(REFUSED)
  })

  it('refuses reading a workflow where the workspace turned personal keys off', async () => {
    expect(await listPaused(keysOffWorkspaceId)).toEqual(REFUSED)
  })

  it('refuses reading a run and a job where the group withholds personal keys', async () => {
    expect(await readExecutionOf(governedWorkspaceId)).toEqual(REFUSED)
    expect(await readJobIn(governedWorkspaceId)).toEqual(REFUSED)
  })

  it('looks a run up and reads a job where the workspace and the group allow the key', async () => {
    expect(await readExecutionOf(openWorkspaceId)).toEqual({
      status: 404,
      body: { error: 'Execution not found' },
    })
    expect(await readJobIn(openWorkspaceId)).toMatchObject({ status: 200 })
  })

  it('refuses reading a job where the workspace turned personal keys off', async () => {
    expect(await readJobIn(keysOffWorkspaceId)).toEqual(REFUSED)
  })

  it('refuses running a workflow where the group withholds personal keys', async () => {
    expect(await execute(governedWorkspaceId)).toEqual(REFUSED)
  })

  it('refuses running a workflow where the workspace turned personal keys off', async () => {
    expect(await execute(keysOffWorkspaceId)).toEqual(REFUSED)
  })
})
