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
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { POST } from '@/app/api/chat/[identifier]/route'
import { executeOrganizationSearchTool } from '@/ee/sim-search/internal/execute-tool'
import type { ExecutorDelegationOrigin } from '@/executor/types'

const { visitor } = vi.hoisted(() => ({ visitor: { id: '' } }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({
    user: { id: visitor.id, email: `${visitor.id}@chat-visitor.test`, emailVerified: true },
  }),
}))
vi.mock('@/lib/knowledge/access/availability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/access/availability')>()),
  requireOrganizationSearchAvailable: async () => undefined,
}))

const organizationId = generateId()
const ownerId = generateId()
const visitorId = generateId()
const outsiderId = generateId()
const people = [ownerId, visitorId, outsiderId]
const workspaceId = generateId()
const workflowId = generateId()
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
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'Chat agent',
    isDeployed: true,
    deployedAt: now,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(workflowDeploymentVersion).values({
    id: generateId(),
    workflowId,
    version: 1,
    isActive: true,
    state: {
      blocks: {
        start: block('start', 'start_trigger', 'Start', {}),
        search: block('search', 'organization', 'Search', {
          operation: { id: 'operation', type: 'dropdown', value: 'list_my_chat_history' },
        }),
      },
      edges: [{ id: 'start-search', source: 'start', target: 'search' }],
      loops: {},
      parallels: {},
    },
  })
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

beforeEach(() => {
  visitor.id = visitorId
})

afterAll(async () => {
  await db.delete(copilotChats).where(inArray(copilotChats.userId, people))
  await db.delete(workflowExecutionLogs).where(eq(workflowExecutionLogs.workflowId, workflowId))
  await db
    .delete(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.workflowId, workflowId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, people))
})

/** Sends a message to a chat with the given access and returns everything it streamed back. */
async function ask(authType: 'sso' | 'public') {
  const identifier = `visitor-${generateId()}`
  await db.insert(chat).values({
    id: generateId(),
    workflowId,
    userId: ownerId,
    identifier,
    title: 'Chat agent',
    authType,
    allowedEmails: ['@chat-visitor.test'],
    outputConfigs: [{ blockId: 'search', path: 'questions' }],
  })
  const response = await POST(
    new NextRequest(`http://localhost:3000/api/chat/${identifier}`, {
      method: 'POST',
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

  it('refuses a visitor who is not a member of the organization', async () => {
    visitor.id = outsiderId
    const answer = await ask('sso')
    expect(answer).toContain('not a member of the organization')
    expect(answer).not.toContain('Question by')
  })

  it('refuses a public chat even when its visitor is signed in to Sim', async () => {
    const answer = await ask('public')
    expect(answer).toContain('only in chats with SSO access')
    expect(answer).not.toContain('Question by')
  })

  it.each([
    ['the visitor', visitorId],
    ['another member', ownerId],
    ['a workspace API key', null],
  ])('refuses a run resumed by %s', async (_resumer, subjectUserId) => {
    const executorDelegationOrigin: ExecutorDelegationOrigin = {
      workflowId,
      principal: { kind: 'system', serviceId: 'chat', workspaceId, workflowId },
      chatVisitorUserId: visitorId,
      resumedBy: { subjectUserId },
    }
    const response = await executeOrganizationSearchTool({
      toolId: 'organization_list_my_chat_history',
      input: {},
      headers: new Headers(),
      context: { workflowId, workspaceId, userId: ownerId, executorDelegationOrigin },
      requestId: generateId(),
    })
    expect(response.status).toBe(403)
    expect((await response.json()).error).toContain('resumed by someone else')
  })
})
