/**
 * Organization Search in a deployed chat, from the visitor's message through the chat route and the
 * executor to real PostgreSQL. It acts as the signed-in visitor of an SSO chat, and each refusal is
 * a way a chat could otherwise read as someone who did not ask.
 */
import { db } from '@sim/db'
import {
  chat,
  copilotChats,
  copilotMessages,
  member,
  organization,
  permissions,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { knowledgeAvailabilityMock } from '@sim/testing/mocks/knowledge-availability.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { createDeploymentAuthCookie } from '@/lib/core/security/deployment'
import { encryptSecret } from '@/lib/core/security/encryption'
// Loaded up front so the route's and registry's lazy imports don't count against the first test.
import '@/lib/workflows/executor/execute-workflow'
import '@/lib/workflows/streaming/streaming'
import '@/ee/sim-search/internal/execute-tool'
import { POST } from '@/app/api/chat/[identifier]/route'

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/knowledge/access/availability', () => knowledgeAvailabilityMock)

const organizationId = generateId()
const ownerId = generateId()
const visitorId = generateId()
const outsiderId = generateId()
const people = [ownerId, visitorId, outsiderId]
const workspaceId = generateId()
const workflowId = generateId()
const childWorkflowId = generateId()
const parentWorkflowId = generateId()
const workflowIds = [workflowId, childWorkflowId, parentWorkflowId]
const question = (userId: string) => `Question by ${userId}`

const block = (id: string, type: string, name: string, subBlocks: Record<string, unknown>) => ({
  id,
  type,
  name,
  enabled: true,
  position: { x: 0, y: 0 },
  outputs: {},
  subBlocks,
})

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    people.map((id) => ({
      id,
      name: id,
      email: `${id}@chat-visitor.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Visitor fixture', createdAt: now })
  await db.insert(member).values(
    [ownerId, visitorId].map((userId) => ({
      id: generateId(),
      organizationId,
      userId,
      role: 'member',
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Visitor fixture',
    ownerId,
    billedAccountUserId: ownerId,
    organizationId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: ownerId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  await db.insert(workflow).values(
    workflowIds.map((id) => ({
      id,
      userId: ownerId,
      workspaceId,
      name: `Chat agent ${id}`,
      isDeployed: true,
      deployedAt: now,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  const searchState = {
    blocks: {
      start: block('start', 'start_trigger', 'Start', {}),
      search: block('search', 'organization', 'Search', {
        operation: { id: 'operation', type: 'dropdown', value: 'list_my_chat_history' },
      }),
    },
    edges: [{ id: 'start-search', source: 'start', target: 'search' }],
    loops: {},
    parallels: {},
  }
  /** Runs the search as a child workflow, which must act for the same visitor as its parent. */
  const parentState = {
    blocks: {
      start: block('start', 'start_trigger', 'Start', {}),
      child: block('child', 'workflow_input', 'Child', {
        workflowId: { id: 'workflowId', type: 'workflow-selector', value: childWorkflowId },
        inputMapping: { id: 'inputMapping', type: 'input-mapping', value: {} },
      }),
    },
    edges: [{ id: 'start-child', source: 'start', target: 'child' }],
    loops: {},
    parallels: {},
  }
  await db.insert(workflowDeploymentVersion).values(
    [
      { workflowId, state: searchState },
      { workflowId: childWorkflowId, state: searchState },
      { workflowId: parentWorkflowId, state: parentState },
    ].map((deployment) => ({ ...deployment, id: generateId(), version: 1, isActive: true }))
  )
  for (const userId of people) {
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
}, 30_000)

afterAll(async () => {
  await db.delete(copilotChats).where(inArray(copilotChats.userId, people))
  await db
    .delete(workflowExecutionLogs)
    .where(inArray(workflowExecutionLogs.workflowId, workflowIds))
  await db
    .delete(workflowExecutionSnapshots)
    .where(inArray(workflowExecutionSnapshots.workflowId, workflowIds))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, people))
})

/** Sends a message as someone already let into the chat, and returns everything it streamed back. */
async function ask(
  authType: 'sso' | 'public' | 'password' | 'email',
  visitor = visitorId,
  run: { workflowId: string; output: { blockId: string; path: string } } = {
    workflowId,
    output: { blockId: 'search', path: 'questions' },
  }
) {
  const email = `${visitor}@chat-visitor.test`
  authMockFns.mockGetSession.mockResolvedValue({
    user: { id: visitor, email, emailVerified: true },
  })
  const identifier = `visitor-${generateId()}`
  const resource = {
    id: generateId(),
    authType,
    password: authType === 'password' ? (await encryptSecret('open sesame')).encrypted : null,
    allowedEmails: ['@chat-visitor.test'],
  }
  await db.insert(chat).values({
    ...resource,
    workflowId: run.workflowId,
    userId: ownerId,
    identifier,
    title: 'Chat agent',
    outputConfigs: [run.output],
  })
  const headers = new Headers()
  if (authType === 'password' || authType === 'email') {
    const { name, value } = await createDeploymentAuthCookie({
      cookiePrefix: 'chat',
      resource,
      verifiedEmail: authType === 'email' ? email : undefined,
    })
    headers.set('cookie', `${name}=${value}`)
  }
  const response = await POST(
    new NextRequest(`http://localhost:3000/api/chat/${identifier}`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ input: 'what did I ask?' }),
    }),
    createRouteContext({ identifier })
  )
  expect(response.status).toBe(200)
  return response.text()
}

describe('Organization Search in a deployed chat', () => {
  it('searches as the signed-in visitor of an SSO chat, not the owner the run is billed to', async () => {
    const answer = await ask('sso')
    expect(answer).toContain(question(visitorId))
    expect(answer).not.toContain(question(ownerId))
  })

  it('searches as the visitor in a child workflow the chat runs', async () => {
    const answer = await ask('sso', visitorId, {
      workflowId: parentWorkflowId,
      output: { blockId: 'child', path: 'result' },
    })
    expect(answer).toContain(question(visitorId))
    expect(answer).not.toContain(question(ownerId))
  })

  it.each([
    ['is banned', { banned: true }, 'is blocked or suspended'],
    ['has no verified email', { emailVerified: false }, 'no longer has a verified email'],
  ])('refuses a visitor who %s', async (_case, change, refusal) => {
    await db.update(user).set(change).where(eq(user.id, visitorId))
    try {
      const answer = await ask('sso')
      expect(answer).toContain(refusal)
      expect(answer).not.toContain('Question by')
    } finally {
      await db
        .update(user)
        .set({ banned: false, emailVerified: true })
        .where(eq(user.id, visitorId))
    }
  })

  it('refuses a visitor who is not a member of the organization', async () => {
    const answer = await ask('sso', outsiderId)
    expect(answer).toContain('not a member of the organization')
    expect(answer).not.toContain('Question by')
  })

  it.each(['public', 'password', 'email'] as const)(
    'refuses a chat with %s access even when its visitor is signed in to Sim',
    async (authType) => {
      const answer = await ask(authType)
      expect(answer).toContain('only in chats with SSO access')
      expect(answer).not.toContain('Question by')
    }
  )
})
