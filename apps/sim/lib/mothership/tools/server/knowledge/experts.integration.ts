/**
 * The organization Assistant's `search_experts` against real Postgres for the directory and the
 * copilot delegation, with live search stubbed at its use case: a run secret the model put in the
 * arguments reaches neither the connected sources nor the answer.
 */
import { db } from '@sim/db'
import { copilotChats, member, memberProfile, organization, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import type { LiveContributionItem } from '@/lib/sim-search/live/application'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

vi.hoisted(() => vi.stubEnv('PEOPLE', 'true'))

const { sentQueries, liveItems } = vi.hoisted(() => ({
  sentQueries: [] as string[],
  liveItems: { value: [] as unknown[] },
}))
vi.mock('@/lib/sim-search/live/application', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/sim-search/live/application')>()
  return {
    ...actual,
    searchLiveKnowledge: {
      operation: actual.searchLiveKnowledge.operation,
      execute: async ({
        input,
      }: {
        input: { query: string; onContributions?: (items: LiveContributionItem[]) => void }
      }) => {
        sentQueries.push(input.query)
        input.onContributions?.(liveItems.value as LiveContributionItem[])
        return {
          query: input.query,
          results: [],
          retrieval: { status: 'complete', timedOutLegs: [] },
          live: { backend: 'live', accounts: [], guidance: '' },
        }
      },
    },
  }
})

import { searchExpertsServerTool } from '@/lib/mothership/tools/server/knowledge/experts'

const org = generateId()
const readerId = generateId()
const leadId = generateId()
const leadMember = generateId()
const readerChat = generateId()
const team = `Team ${generateId().slice(0, 8)}`

beforeAll(async () => {
  await db
    .insert(organization)
    .values({ id: org, slug: org, name: 'Assistant experts fixture', createdAt: new Date() })
  await db.insert(user).values(
    [
      [readerId, 'Reader Account'],
      [leadId, 'Grace Lead'],
    ].map(([id, name]) => ({
      id,
      name,
      email: `${id}@example.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db.insert(member).values([
    { id: generateId(), organizationId: org, userId: readerId, role: 'member' },
    { id: leadMember, organizationId: org, userId: leadId, role: 'member' },
  ])
  await db.insert(memberProfile).values({ memberId: leadMember, department: team })
  await db
    .insert(copilotChats)
    .values({ id: readerChat, userId: readerId, organizationId: org, type: 'mothership' })
  liveItems.value = [
    {
      provider: 'jira',
      rank: 1,
      contributors: [{ role: 'assignee', email: `${leadId}@example.test` }],
      result: {
        documentId: 'ENG-1',
        knowledgeBaseId: '',
        knowledgeBaseName: 'jira',
        documentName: 'Billing migration',
        sourceUrl: 'https://example.test/ENG-1',
        connectorType: 'jira',
        sourceModifiedAt: null,
        sourceDate: null,
        author: null,
        content: '',
        chunkIndex: 0,
        similarity: 1,
      },
    },
  ]
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, org))
  await db.delete(user).where(inArray(user.id, [readerId, leadId]))
  vi.unstubAllEnvs()
})

it('sends the connected sources only the projected query, and never answers with the secret', async () => {
  const registry = new ResolvedSecretTraceRegistry([
    { name: 'TEAM', plaintext: team, encryptedValue: 'ciphertext' },
  ])
  registry.recordResolved('TEAM', team)
  const result = await searchExpertsServerTool.execute(
    { query: `Who owns ${team}` },
    {
      userId: readerId,
      organizationId: org,
      chatId: readerChat,
      toolCallId: generateId(),
      copilotToolExecution: true,
      requestMode: 'assistant',
      resolvedSecretTraceRegistry: registry,
    }
  )
  expect(result).toMatchObject({
    success: true,
    data: { experts: [expect.objectContaining({ name: 'Grace Lead' })] },
  })
  expect(sentQueries).toEqual(['Who owns {{TEAM}}'])
  expect(JSON.stringify(result)).not.toContain(team)
})

it('refuses a run secret in any text argument rather than sending it to the sources', async () => {
  const start = new Date(Date.now() - 86_400_000).toISOString()
  const registry = new ResolvedSecretTraceRegistry([
    { name: 'SINCE', plaintext: start, encryptedValue: 'ciphertext' },
  ])
  registry.recordResolved('SINCE', start)
  sentQueries.length = 0
  const result = await searchExpertsServerTool.execute(
    { query: 'billing', startDate: start },
    {
      userId: readerId,
      organizationId: org,
      chatId: readerChat,
      toolCallId: generateId(),
      copilotToolExecution: true,
      requestMode: 'assistant',
      resolvedSecretTraceRegistry: registry,
    }
  )
  expect(result).toMatchObject({ success: false, message: expect.stringContaining('protected') })
  expect(sentQueries).toEqual([])
})
