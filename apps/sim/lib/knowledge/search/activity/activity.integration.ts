import { db } from '@sim/db'
import {
  copilotChats,
  copilotMessages,
  member,
  organization,
  organizationSearchMcpInvocation,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { requireOrganizationSearchAvailable } from '@/lib/knowledge/access/availability'
import { readSearchActivity } from '@/lib/knowledge/application/search-activity'

vi.mock('@/lib/knowledge/access/availability', () => ({
  requireOrganizationSearchAvailable: vi.fn(),
}))

const [viewerId, colleagueId, outsiderId] = [generateId(), generateId(), generateId()]
const [organizationId, otherOrganizationId] = [generateId(), generateId()]
const viewer = { kind: 'session', userId: viewerId, sessionId: 'search-activity' } as const

type McpInvocation = typeof organizationSearchMcpInvocation.$inferInsert

interface McpCallOptions {
  toolName?: McpInvocation['toolName']
  outcome?: McpInvocation['outcome']
  inOrganization?: string
}

async function chat(userId: string, mode?: 'agent' | 'assistant', inOrganization = organizationId) {
  const id = generateId()
  await db.insert(copilotChats).values({
    id,
    userId,
    organizationId: inOrganization,
    type: 'mothership',
    config: mode ? { conversationMode: mode } : null,
  })
  return id
}

function turn(chatId: string, at: string, fields: Record<string, unknown> = {}, role = 'user') {
  const messageId = generateId()
  return {
    chatId,
    messageId,
    role,
    content: {
      id: messageId,
      role,
      content: 'Where is the launch plan?',
      timestamp: at,
      ...fields,
    },
    createdAt: new Date(at),
  }
}

function mcpCall(
  userId: string,
  at: string,
  { toolName = 'search', outcome = 'success', inOrganization = organizationId }: McpCallOptions = {}
): McpInvocation {
  return {
    id: generateId(),
    organizationId: inOrganization,
    userId,
    authKind: 'personal_api_key' as const,
    toolName,
    outcome,
    durationMs: 120,
    createdAt: new Date(at),
  }
}

function read(range: { startDate: string; endDate: string; timezone?: string }) {
  return readSearchActivity.execute({
    principal: viewer,
    input: { organizationId, timezone: 'UTC', ...range },
  })
}

beforeAll(async () => {
  await db.insert(user).values(
    [viewerId, colleagueId, outsiderId].map((id) => ({
      id,
      name: 'Search activity fixture',
      email: `${id}@fixture.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db
    .insert(organization)
    .values(
      [organizationId, otherOrganizationId].map((id) => ({ id, name: 'Search activity', slug: id }))
    )
  await db.insert(member).values(
    [viewerId, colleagueId].map((userId) => ({
      id: generateId(),
      organizationId,
      userId,
      role: 'member',
    }))
  )
})
beforeEach(async () => {
  await db.delete(copilotChats).where(inArray(copilotChats.userId, [viewerId, colleagueId]))
  await db
    .delete(organizationSearchMcpInvocation)
    .where(
      inArray(organizationSearchMcpInvocation.organizationId, [organizationId, otherOrganizationId])
    )
})
afterAll(async () => {
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, otherOrganizationId]))
  await db.delete(user).where(inArray(user.id, [viewerId, colleagueId, outsiderId]))
})

describe('the viewer’s Sim Search activity', () => {
  it('counts only the viewer’s own Assistant questions and successful MCP searches', async () => {
    const at = '2026-04-01T12:00:00.000Z'
    const assistant = await chat(viewerId, 'assistant')
    const agent = await chat(viewerId, 'agent')
    const savedBeforeModes = await chat(viewerId)
    const colleagues = await chat(colleagueId, 'assistant')
    const elsewhere = await chat(viewerId, 'assistant', otherOrganizationId)
    await db
      .insert(copilotMessages)
      .values([
        turn(assistant, at, { requestMode: 'assistant' }),
        turn(assistant, at, {}, 'assistant'),
        turn(assistant, at, { requestMode: 'assistant', steering: { streamId: 'running-turn' } }),
        turn(assistant, at, { requestMode: 'assistant', origin: 'task' }),
        { ...turn(assistant, at, { requestMode: 'assistant' }), deletedAt: new Date(at) },
        turn(agent, at, { requestMode: 'agent' }),
        turn(agent, at),
        turn(agent, at, { requestMode: 'assistant' }),
        turn(savedBeforeModes, at),
        turn(colleagues, at, { requestMode: 'assistant' }),
        turn(elsewhere, at, { requestMode: 'assistant' }),
      ])
    await db
      .insert(organizationSearchMcpInvocation)
      .values([
        mcpCall(viewerId, at),
        mcpCall(viewerId, at, { outcome: 'rate_limited' }),
        mcpCall(viewerId, at, { outcome: 'error' }),
        mcpCall(viewerId, at, { toolName: 'read_document' }),
        mcpCall(viewerId, at, { toolName: 'chat' }),
        mcpCall(viewerId, at, { inOrganization: otherOrganizationId }),
        mcpCall(colleagueId, at),
      ])

    expect(await read({ startDate: '2026-04-01', endDate: '2026-04-01' })).toEqual({
      series: [{ date: '2026-04-01', searches: 4 }],
    })
  })

  it('buckets each search on the viewer’s calendar day and leaves out days outside the range', async () => {
    const assistant = await chat(viewerId, 'assistant')
    const asked = (at: string) => turn(assistant, at, { requestMode: 'assistant' })
    await db
      .insert(copilotMessages)
      .values([
        asked('2026-03-09T06:30:00.000Z'),
        asked('2026-03-10T03:30:00.000Z'),
        asked('2026-03-11T06:30:00.000Z'),
      ])
    await db
      .insert(organizationSearchMcpInvocation)
      .values([
        mcpCall(viewerId, '2026-03-10T05:00:00.000Z'),
        mcpCall(viewerId, '2026-03-12T06:30:00.000Z'),
        mcpCall(viewerId, '2026-03-12T07:30:00.000Z'),
      ])
    const range = { startDate: '2026-03-09', endDate: '2026-03-11' }

    expect(await read({ ...range, timezone: 'America/Los_Angeles' })).toEqual({
      series: [
        { date: '2026-03-09', searches: 2 },
        { date: '2026-03-10', searches: 1 },
        { date: '2026-03-11', searches: 1 },
      ],
    })
    expect(await read(range)).toEqual({
      series: [
        { date: '2026-03-09', searches: 1 },
        { date: '2026-03-10', searches: 2 },
        { date: '2026-03-11', searches: 1 },
      ],
    })
  })

  it('refuses a viewer outside the organization, and every viewer while Search is off', async () => {
    const range = { startDate: '2026-04-01', endDate: '2026-04-01', timezone: 'UTC' }
    await expect(
      readSearchActivity.execute({
        principal: { ...viewer, userId: outsiderId },
        input: { organizationId, ...range },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    vi.mocked(requireOrganizationSearchAvailable).mockRejectedValueOnce(
      new OrchestrationError('forbidden', 'Search is not enabled for this organization')
    )
    await expect(read(range)).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('serves at most 92 days and refuses a range that runs backwards or past them', async () => {
    expect((await read({ startDate: '2026-01-01', endDate: '2026-04-02' })).series).toHaveLength(92)
    await expect(read({ startDate: '2026-01-01', endDate: '2026-04-03' })).rejects.toMatchObject({
      code: 'validation',
    })
    await expect(read({ startDate: '2026-04-02', endDate: '2026-04-01' })).rejects.toMatchObject({
      code: 'validation',
    })
  })
})
