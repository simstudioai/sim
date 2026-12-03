/**
 * `list_my_activity` for the organization Assistant against real Postgres: the copilot delegation
 * bound to the member's own chat, the organization's source approvals and the member's own
 * connections decide which sources are read and which the member is asked to connect.
 */
import { db } from '@sim/db'
import {
  copilotChats,
  member,
  organization,
  organizationSearchIntegration,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { listMyActivityServerTool } from '@/lib/mothership/tools/server/knowledge/my-activity'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

/** The `my-activity` flag as a test sets it; every other flag resolves as configured. */
const myActivity = vi.hoisted(() => ({ enabled: true }))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  return {
    ...actual,
    isFeatureEnabled: (...args: Parameters<typeof actual.isFeatureEnabled>) =>
      args[0] === 'my-activity'
        ? Promise.resolve(myActivity.enabled)
        : actual.isFeatureEnabled(...args),
  }
})

const org = generateId()
const readerId = generateId()
const otherId = generateId()
const readerChat = generateId()
const otherChat = generateId()

function turn(userId: string, chatId: string) {
  return {
    userId,
    organizationId: org,
    chatId,
    toolCallId: generateId(),
    copilotToolExecution: true,
    requestMode: 'assistant',
    resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry(),
  }
}

beforeAll(async () => {
  await db.insert(organization).values({
    id: org,
    slug: org,
    name: 'Assistant activity fixture',
    createdAt: new Date(),
  })
  await db.insert(user).values(
    [readerId, otherId].map((id) => ({
      id,
      name: 'Activity reader',
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db.insert(member).values([
    { id: generateId(), organizationId: org, userId: readerId, role: 'member' },
    { id: generateId(), organizationId: org, userId: otherId, role: 'member' },
  ])
  await db.insert(copilotChats).values([
    { id: readerChat, userId: readerId, organizationId: org, type: 'mothership' },
    { id: otherChat, userId: otherId, organizationId: org, type: 'mothership' },
  ])
  await db.insert(organizationSearchIntegration).values([
    { organizationId: org, connectorType: 'slack', approved: true },
    { organizationId: org, connectorType: 'gmail', approved: true },
    { organizationId: org, connectorType: 'jira', approved: false },
    { organizationId: org, connectorType: 'notion', approved: true },
  ])
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, org))
  await db.delete(user).where(inArray(user.id, [readerId, otherId]))
})

it('asks the member to connect each approved source that reports activity, and only those', async () => {
  const result = await listMyActivityServerTool.execute({}, turn(readerId, readerChat))
  expect(result).toMatchObject({
    success: true,
    data: { items: [], coverage: 'complete' },
  })
  const data = (result as { data: { sources: Record<string, unknown>[] } }).data
  expect(data.sources.map((source) => [source.source, source.status])).toEqual([
    ['gmail', 'not_connected'],
    ['slack', 'not_connected'],
  ])
  expect(data.sources[0]).toMatchObject({
    connect: { providerId: 'google-email', url: expect.stringContaining(`/${org}/`) },
  })
  expect((result as { message: string }).message).toContain('oauth_get_auth_link')
})

it('refuses a delegation naming another member’s chat', async () => {
  const result = await listMyActivityServerTool.execute({}, turn(readerId, otherChat))
  expect(result).toMatchObject({ success: false, message: 'Conversation not found' })
})

it('refuses a window longer than a quarter and a cursor it did not mint', async () => {
  expect(
    await listMyActivityServerTool.execute(
      { startDate: '2026-01-01T00:00:00Z', endDate: '2026-06-01T00:00:00Z' },
      turn(readerId, readerChat)
    )
  ).toMatchObject({ success: false, message: expect.stringContaining('92 days') })
  expect(
    await listMyActivityServerTool.execute({ cursor: 'not-a-cursor' }, turn(readerId, readerChat))
  ).toMatchObject({ success: false, message: expect.stringContaining('Invalid cursor') })
})

it('refuses to list activity for an organization where the feature is off', async () => {
  myActivity.enabled = false
  try {
    expect(await listMyActivityServerTool.execute({}, turn(readerId, readerChat))).toMatchObject({
      success: false,
      message: expect.stringContaining('Activity listing is not enabled'),
    })
  } finally {
    myActivity.enabled = true
  }
})
