/**
 * Expert search against real PostgreSQL for the directory and authorization, with the live
 * search stubbed at its use case: the items it hands back are the only evidence, people resolve
 * to the directory by email, Slack account or an unambiguous name, and the directory's own access
 * rules decide whether profiles appear.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  organizationSearchIntegration,
  peopleDirectoryEntry,
  peopleDirectorySync,
  peopleSlackIdentity,
  user,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import type { LiveContributionItem } from '@/lib/sim-search/live/application'

const { liveItems, peopleOpen, directoryWithheld, nothingSearched } = vi.hoisted(() => ({
  directoryWithheld: { value: false },
  /** A search that reached no account, as live search reports one. */
  nothingSearched: { value: false },
  liveItems: { value: [] as unknown[] },
  peopleOpen: { value: true },
}))
vi.hoisted(() => vi.stubEnv('PEOPLE', 'true'))
vi.mock('@/lib/sim-search/live/application', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/sim-search/live/application')>()),
  searchLiveKnowledge: {
    execute: async ({
      input,
    }: {
      input: { onContributions?: (items: LiveContributionItem[]) => void }
    }) => {
      input.onContributions?.(liveItems.value as LiveContributionItem[])
      if (nothingSearched.value)
        return {
          query: 'billing',
          results: [],
          retrieval: { status: 'partial', timedOutLegs: [] },
          live: { backend: 'live', accounts: [], guidance: 'Nothing was searched.' },
        }
      return {
        query: 'billing',
        results: [],
        retrieval: { status: 'complete', timedOutLegs: [] },
        live: {
          backend: 'live',
          accounts: [
            { accountId: 'a1', provider: 'jira', displayName: 'Jira', status: 'ok' },
            { accountId: 'a2', provider: 'slack', displayName: 'Slack', status: 'ok' },
            {
              accountId: 'a3',
              provider: 'gmail',
              displayName: 'Gmail',
              status: 'rate_limited',
              retryAfterSeconds: 30,
            },
          ],
          guidance: '',
        },
      }
    },
  },
}))
vi.mock('@/lib/permission-groups/capability-assertions', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('@/lib/permission-groups/capability-assertions')>()
  return {
    ...actual,
    isOrganizationCapabilityWithheld: async (
      ...args: Parameters<typeof actual.isOrganizationCapabilityWithheld>
    ) =>
      (directoryWithheld.value && args[1] === 'organization.member_directory') ||
      actual.isOrganizationCapabilityWithheld(...args),
  }
})
vi.mock('@/lib/people/feature-flag', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/people/feature-flag')>()),
  requirePeopleEnabled: async () => {
    if (!peopleOpen.value) throw new Error('People is not enabled for this organization')
  },
}))

import { searchExperts } from '@/lib/knowledge/application/experts'

const organizationId = generateId()
const adminId = generateId()
const readerId = generateId()
const principal = createSessionPrincipal({ userId: adminId })
/** A plain member, whom a withheld member directory keeps out of People. */
const reader = createSessionPrincipal({ userId: readerId })
const email = (name: string) => `${name}-${organizationId}@example.test`
const [billingLead, billingDev, namesake] = [generateId(), generateId(), generateId()]
const now = new Date().toISOString()

function item(
  provider: string,
  documentId: string,
  contributors: LiveContributionItem['contributors'],
  rank = 1
): LiveContributionItem {
  return {
    provider,
    rank,
    contributors,
    result: {
      documentId,
      knowledgeBaseId: '',
      knowledgeBaseName: provider,
      documentName: `Item ${documentId}`,
      sourceUrl: `https://example.test/${documentId}`,
      connectorType: provider,
      sourceModifiedAt: now,
      sourceDate: now,
      author: null,
      content: '',
      chunkIndex: 0,
      similarity: 1,
    },
  }
}

function search(extra: { department?: string } = {}, as = principal) {
  return searchExperts.execute({
    principal: as,
    input: { query: 'billing', topK: 10, organizationId, surface: 'mcp', ...extra },
  })
}

beforeAll(async () => {
  await db.insert(user).values(
    [
      [adminId, 'Administrator'],
      [readerId, 'Reader'],
    ].map(([id, name]) => ({
      id,
      name,
      email: email(id),
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db
    .insert(organization)
    .values({ id: organizationId, slug: organizationId, name: 'Experts', createdAt: new Date() })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: adminId, role: 'owner' },
    { id: generateId(), organizationId, userId: readerId, role: 'member' },
  ])
  await db.insert(organizationSearchIntegration).values([
    { organizationId, connectorType: 'slack', approved: true },
    { organizationId, connectorType: 'linear', approved: true },
    { organizationId, connectorType: 'github', approved: false },
  ])
  await db
    .insert(peopleDirectorySync)
    .values({ organizationId, source: 'okta', sourceTarget: 'example.okta.com' })
  const entry = (id: string, name: string, department: string) => ({
    id,
    organizationId,
    source: 'okta' as const,
    externalId: id,
    email: email(id),
    name,
    department,
    title: 'Engineer',
  })
  await db.insert(peopleDirectoryEntry).values([
    {
      ...entry(billingLead, 'Billing Lead', 'Payments'),
      managerExternalId: billingLead,
      costCenter: 'CC-100',
      employeeType: 'Employee',
    },
    { ...entry(billingDev, 'Pat Developer', 'Platform'), managerExternalId: billingLead },
    entry(namesake, 'Sam Same', 'Payments'),
    { ...entry(generateId(), 'Sam Same', 'Design') },
  ])
  await db.insert(peopleSlackIdentity).values({
    organizationId,
    slackTeamId: 'T1',
    email: email(billingLead),
    slackUserId: 'U-LEAD',
  })
})

beforeEach(() => {
  peopleOpen.value = true
  nothingSearched.value = false
  directoryWithheld.value = false
  liveItems.value = [
    item('jira', 'ENG-1', [
      { role: 'assignee', email: email(billingLead), name: 'Billing Lead' },
      { role: 'reporter', email: email(billingDev) },
    ]),
    item('jira', 'ENG-2', [{ role: 'assignee', email: email(billingLead) }], 2),
    item('slack', 'msg-1', [{ role: 'author', providerUserId: 'U-LEAD', name: 'lead' }]),
    item('confluence', 'page-1', [{ role: 'author', name: 'Sam Same' }]),
  ]
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [adminId, readerId]))
  vi.unstubAllEnvs()
})

it('ranks people by their contributions across sources, with profiles and evidence', async () => {
  const result = await search()
  expect(result.experts.map((expert) => expert.personId)).toEqual([billingLead, billingDev])
  expect(result.experts[0]).toMatchObject({
    name: 'Billing Lead',
    department: 'Payments',
    costCenter: 'CC-100',
    employeeType: 'Employee',
    slackUserId: 'U-LEAD',
    score: 100,
    contributions: expect.arrayContaining([
      { source: 'jira', role: 'assignee', count: 2 },
      { source: 'slack', role: 'author', count: 1 },
    ]),
  })
  expect(result.experts[0]?.evidence.map((e) => e.documentId).sort()).toEqual([
    'ENG-1',
    'ENG-2',
    'msg-1',
  ])
  expect(result.sources).toEqual([
    expect.objectContaining({ source: 'jira', status: 'ok' }),
    expect.objectContaining({ source: 'slack', status: 'ok' }),
    expect.objectContaining({
      source: 'gmail',
      status: 'failed',
      reason: 'rate_limited',
      retryAfterSeconds: 30,
    }),
    {
      source: 'linear',
      status: 'not_connected',
      message: expect.any(String),
      connect: {
        providerId: 'linear',
        url: expect.stringContaining(`/${organizationId}/`),
      },
    },
  ])
  expect(result.coverage).toBe('partial')
  expect(result).not.toHaveProperty('retrieval')
})

it('names each expert’s direct manager, but never a person as their own', async () => {
  const result = await search()
  const [lead, dev] = result.experts
  expect(dev).toMatchObject({
    personId: billingDev,
    manager: 'Billing Lead',
    managerPersonId: billingLead,
    managerEmail: email(billingLead),
  })
  expect(lead).not.toHaveProperty('manager')
  expect(lead).not.toHaveProperty('managerPersonId')
})

it('limits the sources it asks to connect to the source filter', async () => {
  const result = await searchExperts.execute({
    principal,
    input: { query: 'billing', topK: 10, organizationId, surface: 'mcp', source: 'jira' },
  })
  expect(result.sources.map((source) => source.status)).not.toContain('not_connected')
})

it('keeps a name two directory people share out of the ranking, as an outside contributor', async () => {
  const result = await search()
  expect(result.experts.map((expert) => expert.personId)).not.toContain(namesake)
  expect(result.otherContributors).toEqual([
    expect.objectContaining({
      name: 'Sam Same',
      evidence: [expect.objectContaining({ documentId: 'page-1' })],
    }),
  ])
})

it('narrows to a department', async () => {
  const result = await search({ department: 'platform' })
  expect(result.experts.map((expert) => expert.personId)).toEqual([billingDev])
  expect(result.otherContributors).toBeUndefined()
})

it.each([
  [
    'People is off for the organization',
    (): void => {
      peopleOpen.value = false
    },
    principal,
  ],
  [
    'the member directory is withheld from members',
    (): void => {
      directoryWithheld.value = true
    },
    reader,
  ],
] as const)('names experts without profiles when %s', async (_closed, close, as) => {
  close()
  const result = await search({}, as)
  expect(result.experts).toEqual([])
  expect(result.otherContributors?.[0]).toMatchObject({ email: email(billingLead) })
  expect(result.otherContributors?.[0]).not.toHaveProperty('personId')
  expect(result.otherContributors?.[0]).not.toHaveProperty('department')
  expect(result.note).toMatch(/People directory is not available/)
})

it('counts an item once per person at their strongest role, and caps chat messages per source', async () => {
  liveItems.value = [
    item('jira', 'ENG-7', [
      { role: 'reporter', email: email(billingDev) },
      { role: 'assignee', email: email(billingDev) },
    ]),
    ...Array.from({ length: 8 }, (_, index) =>
      item('slack', `chat-${index}`, [{ role: 'author', email: email(billingLead) }])
    ),
  ]
  const result = await search()
  const contributions = Object.fromEntries(
    result.experts.map((expert) => [expert.personId, expert.contributions])
  )
  expect(contributions[billingDev]).toEqual([{ source: 'jira', role: 'assignee', count: 1 }])
  expect(contributions[billingLead]).toEqual([{ source: 'slack', role: 'author', count: 5 }])
})

it("adds up one person's work however each source names them", async () => {
  liveItems.value = [
    item('jira', 'ENG-8', [{ role: 'assignee', email: email(billingLead) }]),
    item('slack', 'msg-8', [{ role: 'author', providerUserId: 'U-LEAD', name: 'lead' }]),
  ]
  const result = await search()
  expect(result.experts.map((expert) => expert.personId)).toEqual([billingLead])
  expect(result.experts[0]?.contributions).toEqual(
    expect.arrayContaining([
      { source: 'jira', role: 'assignee', count: 1 },
      { source: 'slack', role: 'author', count: 1 },
    ])
  )
})

it('never credits a directory person by a name anyone can write, such as a commit author', async () => {
  liveItems.value = [
    item('gitlab', 'commit-1', [{ role: 'author', name: 'Pat Developer' }]),
    item('slack', 'msg-ext', [
      { role: 'author', providerUserId: 'U-EXTERNAL', name: 'Pat Developer' },
    ]),
  ]
  const result = await search()
  expect(result.experts).toEqual([])
  expect(result.otherContributors).toEqual([expect.objectContaining({ name: 'Pat Developer' })])
  expect(result.otherContributors?.[0]).not.toHaveProperty('personId')
})

it('counts an item two connected accounts both return once', async () => {
  liveItems.value = [
    item('jira', 'ENG-9', [{ role: 'assignee', email: email(billingDev) }]),
    item('jira', 'ENG-9', [{ role: 'assignee', email: email(billingDev) }]),
  ]
  const result = await search()
  expect(result.experts[0]?.contributions).toEqual([{ source: 'jira', role: 'assignee', count: 1 }])
  expect(result.experts[0]?.evidence).toHaveLength(1)
})

it('still names contributors when the directory is closed and a department is asked for', async () => {
  directoryWithheld.value = true
  const result = await search({ department: 'platform' }, reader)
  expect(result.experts).toEqual([])
  expect(result.otherContributors?.length).toBeGreaterThan(0)
  expect(result.note).toMatch(/department and location filters were not applied/)
})

it('matches no one by an email two directory people share, or a Slack ID two workspaces give different people', async () => {
  const [first, second] = [generateId(), generateId()]
  await db.insert(peopleDirectoryEntry).values(
    [
      [first, 'Shared Inbox One'],
      [second, 'Shared Inbox Two'],
    ].map(([id, name]) => ({
      id,
      organizationId,
      source: 'okta' as const,
      externalId: id,
      email: email('shared'),
      name,
    }))
  )
  await db.insert(peopleSlackIdentity).values([
    { organizationId, slackTeamId: 'T2', email: email(billingDev), slackUserId: 'U-DUP' },
    { organizationId, slackTeamId: 'T3', email: email(namesake), slackUserId: 'U-DUP' },
  ])
  liveItems.value = [
    item('jira', 'ENG-10', [{ role: 'assignee', email: email('shared') }]),
    item('slack', 'msg-10', [{ role: 'author', providerUserId: 'U-DUP', name: 'dup' }]),
  ]
  try {
    const result = await search()
    expect(result.experts).toEqual([])
    expect(result.otherContributors?.map((other) => other.email ?? other.name)).toEqual([
      email('shared'),
      'dup',
    ])
  } finally {
    await db.delete(peopleDirectoryEntry).where(inArray(peopleDirectoryEntry.id, [first, second]))
    await db.delete(peopleSlackIdentity).where(eq(peopleSlackIdentity.slackUserId, 'U-DUP'))
  }
})

it('names a Slack author no directory person matches by name only, never by the email Slack mapped', async () => {
  const hiddenEmail = email('slack-hidden')
  await db
    .insert(peopleSlackIdentity)
    .values({ organizationId, slackTeamId: 'T1', email: hiddenEmail, slackUserId: 'U-HIDDEN' })
  liveItems.value = [
    item('slack', 'msg-hidden', [{ role: 'author', providerUserId: 'U-HIDDEN', name: 'quiet' }]),
  ]
  try {
    const result = await search()
    expect(result.otherContributors).toEqual([expect.objectContaining({ name: 'quiet' })])
    expect(JSON.stringify(result)).not.toContain(hiddenEmail)
  } finally {
    await db.delete(peopleSlackIdentity).where(eq(peopleSlackIdentity.slackUserId, 'U-HIDDEN'))
  }
})

it('says the filter, not the topic, left no one when a department matches no contributor', async () => {
  const result = await search({ department: 'no such department' })
  expect(result.experts).toEqual([])
  expect(result.note).toMatch(/no one in the directory matches the department or location filter/)
})

it('ranks the person who wrote about a topic above one who only posted files about it', async () => {
  liveItems.value = [
    ...[1, 2, 3].map((rank) =>
      item('slack', `file-${rank}`, [{ role: 'sharer', providerUserId: 'U-LEAD' }], rank)
    ),
    item('gmail', 'mail-1', [{ role: 'author', email: email(billingDev) }], 4),
  ]
  const result = await search()
  expect(result.experts.map((expert) => expert.personId)).toEqual([billingDev, billingLead])
})

it('counts a chat message after shared files, which neither are chat nor fill its cap', async () => {
  liveItems.value = [
    ...[1, 2, 3, 4, 5, 6].map((rank) =>
      item('slack', `file-${rank}`, [{ role: 'sharer', providerUserId: 'U-LEAD' }], rank)
    ),
    item('slack', 'message-1', [{ role: 'author', providerUserId: 'U-LEAD' }], 7),
  ]
  const result = await search()
  expect(result.experts[0]?.contributions).toEqual(
    expect.arrayContaining([{ source: 'slack', role: 'author', count: 1 }])
  )
})

it("credits the caller's own connected account to the caller's profile, and no one else's name", async () => {
  liveItems.value = [
    ...[1, 2].map((rank) =>
      item(
        'github',
        `pr-${rank}`,
        [{ role: 'author', providerUserId: 'octo', name: 'octo', self: true }],
        rank
      )
    ),
    item(
      'github',
      'pr-3',
      [{ role: 'author', providerUserId: 'someone', name: 'Pat Developer' }],
      3
    ),
  ]
  const result = await search()
  expect(result.experts.map((expert) => expert.email)).toEqual([email(adminId)])
  expect(result.otherContributors?.map((other) => other.name)).toEqual(['Pat Developer'])
})

it('reports partial coverage when the search behind it reached no source', async () => {
  nothingSearched.value = true
  liveItems.value = []
  const result = await search()
  expect(result.coverage).toBe('partial')
})
