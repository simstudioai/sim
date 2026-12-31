/**
 * Resume steering end to end, against real PostgreSQL and the real executor: a deployed run that
 * pauses for approval, is resumed by someone, and then reaches an Organization Search block, which
 * acts as the person who started the run. A run another member resumed must refuse there, and keep
 * refusing after a later timer resume, which records no resumer of its own. What the caller or the
 * approver sends is data: it never sets what the run is billed. A resumed run also reads the large
 * values its child workflows stored before the pause.
 */
import { mkdtempSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { db } from '@sim/db'
import {
  chat,
  copilotChats,
  copilotMessages,
  member,
  organization,
  pausedExecutions,
  permissions,
  resumeQueue,
  usageLog,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createBlock } from '@sim/testing/factories/block.factory'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { knowledgeAvailabilityMock } from '@sim/testing/mocks/knowledge-availability.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { setUploadDirServer, uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { clearLargeValueCacheForTests } from '@/lib/execution/payloads/cache'
import { LARGE_VALUE_THRESHOLD_BYTES } from '@/lib/execution/payloads/large-value-ref'
import { executeWorkflowOperation } from '@/lib/workflows/application/execute-workflow'
import { resumeWorkflowRun } from '@/lib/workflows/application/resume-run'
import { getWorkflowExecutionStatus } from '@/lib/workflows/executor/execution-status'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import { loadWorkflowDeploymentSnapshot } from '@/lib/workflows/persistence/utils'
import { POST as sendChatMessage } from '@/app/api/chat/[identifier]/route'
import type { SerializedSnapshot } from '@/executor/types'

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/knowledge/access/availability', () => knowledgeAvailabilityMock)

const uploadDir = mkdtempSync(path.join(tmpdir(), 'sim-resume-steering-'))
const organizationId = generateId()
const starterId = generateId()
const colleagueId = generateId()
const workspaceId = generateId()
const question = (userId: string) => `Question by ${userId}`
const REFUSAL = 'this run was resumed by someone else'

const approval = (id: string) =>
  createBlock({
    id,
    type: 'human_in_the_loop',
    name: 'Approval',
    position: { x: 300, y: 0 },
    subBlocks: {
      inputFormat: {
        id: 'inputFormat',
        type: 'input-format',
        value: [{ id: 'approved', name: 'approved', type: 'boolean', required: true }],
      },
    },
  })

const chatHistory = (id: string) =>
  createBlock({
    id,
    type: 'organization',
    name: 'History',
    position: { x: 900, y: 0 },
    subBlocks: {
      operation: { id: 'operation', type: 'dropdown', value: 'list_my_chat_history' },
    },
  })

const wait = (id: string) =>
  createBlock({
    id,
    type: 'wait',
    name: 'Wait',
    position: { x: 600, y: 0 },
    subBlocks: {
      async: { id: 'async', type: 'switch', value: true },
      timeValue: { id: 'timeValue', type: 'short-input', value: '1' },
      timeUnitLong: { id: 'timeUnitLong', type: 'dropdown', value: 'minutes' },
    },
  })

const code = (id: string, name: string, value: string) =>
  createBlock({
    id,
    type: 'function',
    name,
    position: { x: 600, y: 0 },
    subBlocks: {
      language: { id: 'language', type: 'dropdown', value: 'javascript' },
      code: { id: 'code', type: 'code', value },
    },
  })

const callWorkflow = (id: string, workflowId: string) =>
  createBlock({
    id,
    type: 'workflow',
    name: 'Child',
    position: { x: 300, y: 0 },
    subBlocks: { workflowId: { id: 'workflowId', type: 'workflow-selector', value: workflowId } },
  })

/** Deploys a chain of blocks, each running after the one before. */
async function deployChain(blocks: ReturnType<typeof createBlock>[]): Promise<string> {
  const workflowId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: starterId,
    workspaceId,
    name: `Resume steering ${workflowId}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const saved = await saveWorkflowToNormalizedTables(workflowId, {
    blocks: Object.fromEntries(blocks.map((block) => [block.id, block])),
    edges: blocks.slice(1).map((block, index) => ({
      id: generateId(),
      source: blocks[index].id,
      target: block.id,
    })),
    loops: {},
    parallels: {},
  })
  if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
  const deployed = await loadWorkflowDeploymentSnapshot(workflowId)
  if (!deployed) throw new Error('The seeded draft has no deployment snapshot')
  await db
    .insert(workflowDeploymentVersion)
    .values({ id: generateId(), workflowId, version: 1, state: deployed, isActive: true })
  await db
    .update(workflow)
    .set({ isDeployed: true, deployedAt: now })
    .where(eq(workflow.id, workflowId))
  return workflowId
}

/** Starts the deployed workflow as its starter and waits for its pause to be published. */
async function pausedRun(
  workflowId: string,
  input: Record<string, unknown> = {},
  userId = starterId
) {
  const result = await executeWorkflowOperation.execute({
    principal: createSessionPrincipal({ userId, sessionId: generateId() }),
    input: {
      workflowId,
      requestId: generateId(),
      input,
      mode: 'sync',
      requestHeaders: new Headers(),
    },
  })
  if (!result.ok || !('status' in result) || result.status !== 'paused')
    throw new Error('Expected the run to pause')
  return pausedPoint(result.executionId)
}

async function pausedPoint(executionId: string, kind?: 'time') {
  return vi.waitFor(
    async () => {
      const [row] = await db
        .select()
        .from(pausedExecutions)
        .where(eq(pausedExecutions.executionId, executionId))
      const point = Object.values(
        (row?.pausePoints ?? {}) as Record<string, Record<string, unknown>>
      ).find(
        (candidate) =>
          candidate.resumeStatus === 'paused' && (!kind || candidate.pauseKind === kind)
      )
      if (!row || !point) throw new Error('Pause not yet published')
      return { row, executionId, contextId: String(point.contextId) }
    },
    { timeout: 20_000, interval: 250 }
  )
}

/** Approves the run as `userId`, through the same resume use case the API serves. */
function approveAs(
  userId: string,
  workflowId: string,
  runId: string,
  contextId: string,
  submission: Record<string, unknown> = {}
) {
  return resumeWorkflowRun.execute({
    principal: createPersonalApiKeyPrincipal({ userId, keyId: generateId() }),
    input: {
      workflowId,
      runId,
      contextId,
      resumeInput: { approved: true, ...submission },
      surface: 'v2',
    },
  })
}

/** Fires the run's timer as the resume poller does: no caller, so no resumer recorded. */
async function fireTimer(workflowId: string, executionId: string, userId = starterId) {
  const timer = await pausedPoint(executionId, 'time')
  const started = await PauseResumeManager.enqueueOrStartResume({
    executionId,
    workflowId,
    contextId: timer.contextId,
    resumeInput: {},
    userId,
    allowedPauseKinds: ['time'],
  })
  if (started.status !== 'starting') throw new Error('Expected the timer resume to start')
  return PauseResumeManager.startResumeExecution({
    resumeEntryId: started.resumeEntryId,
    resumeExecutionId: started.resumeExecutionId,
    pausedExecution: started.pausedExecution,
    contextId: started.contextId,
    resumeInput: started.resumeInput,
    userId: started.userId,
  }).catch((error: { executionResult?: unknown }) => error.executionResult ?? error)
}

/** Starts the workflow from its SSO chat, with the colleague signed in, and waits for its pause. */
async function pausedChatRun(workflowId: string) {
  authMockFns.mockGetSession.mockResolvedValue({
    user: {
      id: colleagueId,
      email: `${colleagueId}@resume-steering.invalid`,
      emailVerified: true,
    },
  })
  const identifier = `resume-steering-${generateId()}`
  await db.insert(chat).values({
    id: generateId(),
    workflowId,
    userId: starterId,
    identifier,
    title: 'Resume steering',
    authType: 'sso',
    allowedEmails: ['@resume-steering.invalid'],
  })
  const response = await sendChatMessage(
    new NextRequest(`http://localhost:3000/api/chat/${identifier}`, {
      method: 'POST',
      body: JSON.stringify({ input: 'hello' }),
    }),
    createRouteContext({ identifier })
  )
  expect(response.status).toBe(200)
  await response.text()
  const [run] = await db
    .select({ executionId: pausedExecutions.executionId })
    .from(pausedExecutions)
    .where(eq(pausedExecutions.workflowId, workflowId))
  if (!run) throw new Error('Expected the chat run to pause')
  return pausedPoint(run.executionId)
}

beforeAll(async () => {
  setUploadDirServer(uploadDir)
  const now = new Date()
  await db.insert(user).values(
    [starterId, colleagueId].map((id) => ({
      id,
      name: 'Resume steering fixture',
      email: `${id}@resume-steering.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Resume steering', createdAt: now })
  await db.insert(member).values(
    [starterId, colleagueId].map((userId) => ({
      id: generateId(),
      organizationId,
      userId,
      role: 'member',
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Resume steering fixture',
    ownerId: starterId,
    billedAccountUserId: starterId,
    organizationId,
  })
  await db.insert(permissions).values(
    [starterId, colleagueId].map((userId) => ({
      id: generateId(),
      userId,
      entityType: 'workspace' as const,
      entityId: workspaceId,
      permissionType: 'admin' as const,
    }))
  )
  for (const userId of [starterId, colleagueId]) {
    const chatId = generateId()
    await db
      .insert(copilotChats)
      .values({ id: chatId, userId, organizationId, type: 'mothership', title: question(userId) })
    await db.insert(copilotMessages).values({
      chatId,
      messageId: generateId(),
      role: 'user',
      content: { id: generateId(), role: 'user', content: question(userId) },
      seq: 0,
    })
  }
})

afterAll(async () => {
  await db.delete(copilotChats).where(inArray(copilotChats.userId, [starterId, colleagueId]))
  const workflows = await db
    .select({ id: workflow.id })
    .from(workflow)
    .where(eq(workflow.workspaceId, workspaceId))
  const ids = workflows.map(({ id }) => id)
  if (ids.length) {
    const paused = await db
      .select({ executionId: pausedExecutions.executionId })
      .from(pausedExecutions)
      .where(inArray(pausedExecutions.workflowId, ids))
    for (const { executionId } of paused)
      await db.delete(resumeQueue).where(eq(resumeQueue.parentExecutionId, executionId))
    await db.delete(pausedExecutions).where(inArray(pausedExecutions.workflowId, ids))
    await db.delete(workflowExecutionLogs).where(inArray(workflowExecutionLogs.workflowId, ids))
    await db
      .delete(workflowExecutionSnapshots)
      .where(inArray(workflowExecutionSnapshots.workflowId, ids))
  }
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [starterId, colleagueId]))
  await rm(uploadDir, { recursive: true, force: true })
  await db.$client.end()
})

it('lets the organization block act as the starter when the starter resumes the run', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    approval(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId, contextId } = await pausedRun(workflowId)
  const resumed = await approveAs(starterId, workflowId, executionId, contextId)
  expect(resumed).toMatchObject({ kind: 'sync', success: true })
})

it('refuses the organization block in a run another member resumed', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    approval(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId, contextId } = await pausedRun(workflowId)
  const resumed = await approveAs(colleagueId, workflowId, executionId, contextId)
  expect(resumed).toMatchObject({ kind: 'sync', success: false })
  expect(JSON.stringify(resumed)).toContain(REFUSAL)
})

it('keeps refusing after a later timer resume, which records no resumer of its own', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    approval(generateId()),
    wait(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId, contextId } = await pausedRun(workflowId)
  const approved = await approveAs(colleagueId, workflowId, executionId, contextId)
  expect(approved).toMatchObject({ kind: 'sync', success: true, status: 'paused' })

  const result = await fireTimer(workflowId, executionId)
  expect(JSON.stringify(result)).toContain(REFUSAL)
})

it('still acts as the chat visitor after a timer resumes the run', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    wait(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId } = await pausedChatRun(workflowId)
  const result = await fireTimer(workflowId, executionId)
  expect(result).toMatchObject({ success: true })
  expect(JSON.stringify(result)).toContain(question(colleagueId))
  expect(JSON.stringify(result)).not.toContain(question(starterId))
})

it('acts as the visitor of a chat run paused before its claim was stored as personClaim', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    wait(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId, row } = await pausedChatRun(workflowId)
  const stored = row.executionSnapshot as SerializedSnapshot
  const snapshot = JSON.parse(stored.snapshot)
  const { personClaim, ...metadata } = snapshot.metadata
  expect(personClaim).toEqual({ proof: 'chat_sso', userId: colleagueId })
  snapshot.metadata = { ...metadata, chatVisitorUserId: colleagueId }
  await db
    .update(pausedExecutions)
    .set({ executionSnapshot: { ...stored, snapshot: JSON.stringify(snapshot) } })
    .where(eq(pausedExecutions.executionId, executionId))

  const result = await fireTimer(workflowId, executionId)
  expect(result).toMatchObject({ success: true })
  expect(JSON.stringify(result)).toContain(question(colleagueId))
  expect(JSON.stringify(result)).not.toContain(question(starterId))
})

it('refuses to resume a run whose own person was banned during the pause', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    wait(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId } = await pausedRun(workflowId, {}, colleagueId)
  await db.update(user).set({ banned: true }).where(eq(user.id, colleagueId))
  try {
    const result = await fireTimer(workflowId, executionId, colleagueId)
    expect(result).toMatchObject({ message: 'Account suspended' })
    expect(JSON.stringify(result)).not.toContain(question(colleagueId))
  } finally {
    await db.update(user).set({ banned: false }).where(eq(user.id, colleagueId))
  }
})

it.each([
  ['was suspended', { suspendedAt: new Date() }, 'is blocked or suspended'],
  ['lost their verified email', { emailVerified: false }, 'no longer has a verified email'],
])('stops acting as a chat visitor who %s during the pause', async (_case, change, refusal) => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    wait(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId } = await pausedChatRun(workflowId)
  await db.update(user).set(change).where(eq(user.id, colleagueId))
  try {
    expect(JSON.stringify(await fireTimer(workflowId, executionId))).toContain(refusal)
  } finally {
    await db
      .update(user)
      .set({ suspendedAt: null, emailVerified: true })
      .where(eq(user.id, colleagueId))
  }
})

it('refuses a chat run resumed by hand, even by its own visitor', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    approval(generateId()),
    chatHistory(generateId()),
  ])
  const { executionId, contextId } = await pausedChatRun(workflowId)
  await approveAs(colleagueId, workflowId, executionId, contextId)
  await vi.waitFor(
    async () => {
      const run = await getWorkflowExecutionStatus({
        workflowId,
        executionId,
        includeOutput: false,
        selectedOutputs: [],
        workspaceId,
        viewer: { userId: starterId, grants: true },
      })
      expect(run).toMatchObject({
        status: 'failed',
        error: expect.stringContaining('after someone resumes the run by hand'),
      })
    },
    { timeout: 20_000, interval: 250 }
  )
})

it('bills only the execution fee when the caller and the approver both send a cost', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    approval(generateId()),
  ])
  const forged = { model: 'gpt-4o', cost: { input: 0, output: 5000, total: 5000 } }
  const { executionId, contextId } = await pausedRun(workflowId, forged)
  const resumed = await approveAs(starterId, workflowId, executionId, contextId, forged)
  expect(resumed).toMatchObject({ kind: 'sync', success: true })

  await vi.waitFor(
    async () => {
      const [log] = await db
        .select({ status: workflowExecutionLogs.status })
        .from(workflowExecutionLogs)
        .where(eq(workflowExecutionLogs.executionId, executionId))
      expect(log?.status).toBe('completed')
    },
    { timeout: 20_000, interval: 250 }
  )
  const billed = await db
    .select({ category: usageLog.category, description: usageLog.description })
    .from(usageLog)
    .where(eq(usageLog.workflowId, workflowId))
  expect(billed).toEqual([{ category: 'fixed', description: 'execution_fee' }])
})

const LARGE_OUTPUT_CHARS = LARGE_VALUE_THRESHOLD_BYTES + 1

const deployLargeOutputChild = () =>
  deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    code(generateId(), 'Big', `return 'x'.repeat(${LARGE_OUTPUT_CHARS})`),
  ])

it('resumes a run holding a large value its child workflow stored', async () => {
  const childWorkflowId = await deployLargeOutputChild()
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    callWorkflow(generateId(), childWorkflowId),
    approval(generateId()),
    code(generateId(), 'Tail', 'return <child.result.result>.length'),
  ])
  const { executionId, contextId, row } = await pausedRun(workflowId)
  const { snapshot } = row.executionSnapshot as SerializedSnapshot
  expect(snapshot).toContain(`execution/${workspaceId}/${childWorkflowId}/${executionId}/`)

  /** The resume then reads storage, as one in another process would. */
  clearLargeValueCacheForTests()
  const resumed = await approveAs(starterId, workflowId, executionId, contextId)
  expect(resumed).toMatchObject({
    kind: 'sync',
    success: true,
    output: { result: LARGE_OUTPUT_CHARS },
  })
})

it('streams a large value a child workflow stores after the resume', async () => {
  const workflowId = await deployChain([
    createBlock({ id: generateId(), type: 'start_trigger', name: 'Start' }),
    approval(generateId()),
    callWorkflow(generateId(), await deployLargeOutputChild()),
  ])
  const started = await executeWorkflowOperation.execute({
    principal: createSessionPrincipal({ userId: starterId, sessionId: generateId() }),
    input: {
      workflowId,
      requestId: generateId(),
      input: {},
      mode: 'stream',
      selectedOutputs: ['child.result.result'],
      requestHeaders: new Headers(),
    },
  })
  if (!started.ok || !('stream' in started)) throw new Error('Expected the run to stream')
  await started.stream.text()
  const { executionId, contextId } = await pausedPoint(started.executionId)

  const resumed = await resumeWorkflowRun.execute({
    principal: createPersonalApiKeyPrincipal({ userId: starterId, keyId: generateId() }),
    input: {
      workflowId,
      runId: executionId,
      contextId,
      resumeInput: { approved: true },
      surface: 'legacy',
    },
    request: new NextRequest('http://localhost:3000/api/resume', { method: 'POST' }),
  })
  if (resumed.kind !== 'stream') throw new Error('Expected the resume to stream')
  const frames = await new Response(resumed.stream).text()
  expect(frames.match(/"event":"error".{0,200}/)?.[0]).toBeUndefined()
  expect(frames.length).toBeGreaterThan(LARGE_OUTPUT_CHARS)
})
