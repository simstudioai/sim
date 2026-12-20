/**
 * Meetings in Search against real PostgreSQL, through the use case every surface shares: who
 * finds what, who finds nothing at all, and what an empty set of connected sources still says.
 */
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats, meeting, meetingPassage, meetingShare, organization } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadMeetingReader } from '@/lib/meetings/access'
import { openMeetingChat } from '@/lib/meetings/application/chat'
import { appendMeetingLines, startMeeting } from '@/lib/meetings/application/use-cases'
import { formatTranscript, readMeetingContent } from '@/lib/meetings/content'
import { type MeetingOrganization, meetingOrganization } from '@/lib/meetings/reading.test-helpers'
import { createTrustedOrganizationCopilotPrincipal } from '@/lib/mothership/auth/application-delegation'
import { searchWorkspaceServerTool } from '@/lib/mothership/tools/server/knowledge/workspace-search'
import {
  listLiveSearchAccounts,
  type LiveSearchInput,
  readLiveDocument,
  searchLiveKnowledge,
} from '@/lib/sim-search/live/application'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

vi.hoisted(() => vi.stubEnv('ELEVENLABS_API_KEY', 'fixture'))
const { flags } = vi.hoisted(() => ({ flags: { meetings: true, broken: false } }))
vi.mock('@sim/auth/principal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@sim/auth/principal')>()
  return {
    ...actual,
    resolvePrincipalSubjectUserId: (principal: Principal) => {
      if (flags.broken) throw new Error('lookup failed')
      return actual.resolvePrincipalSubjectUserId(principal)
    },
  }
})
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  const isFeatureEnabled = (...args: Parameters<typeof actual.isFeatureEnabled>) =>
    args[0] === 'meetings' ? Promise.resolve(flags.meetings) : actual.isFeatureEnabled(...args)
  return { ...actual, isFeatureEnabled, isFeatureKnownEnabled: isFeatureEnabled }
})

let org: MeetingOrganization
let owner: string
let colleague: string

const as = (userId: string) => createSessionPrincipal({ userId })

const find = (
  query: string,
  principal: Principal = as(owner),
  options: Partial<LiveSearchInput> = {}
) =>
  searchLiveKnowledge.execute({
    principal: principal as ReturnType<typeof as>,
    input: { organizationId: org.organizationId, query, topK: 20, ...options } as LiveSearchInput,
  })
const titles = async (...args: Parameters<typeof find>) =>
  (await find(...args)).results.map(({ documentName }) => documentName?.replace(/ \(.*/, ''))
const text = async (...args: Parameters<typeof find>) =>
  (await find(...args)).results.map(({ content }) => content).join('\n')
const read = (documentId: string, principal: Principal = as(owner)) =>
  readLiveDocument.execute({
    principal: principal as ReturnType<typeof as>,
    input: {
      organizationId: org.organizationId,
      documentId,
      limit: 8,
      resultSecretRegistry: new ResolvedSecretTraceRegistry(),
    },
  })

async function chatPrincipal(values: Partial<typeof copilotChats.$inferInsert> = {}) {
  const [chat] = await db
    .insert(copilotChats)
    .values({
      userId: owner,
      organizationId: org.organizationId,
      type: 'mothership',
      config: { conversationMode: 'assistant' },
      ...values,
    })
    .returning({ id: copilotChats.id })
  return copilotIn(chat?.id ?? '')
}
const copilotIn = (chatId: string, userId = owner) =>
  createTrustedOrganizationCopilotPrincipal(
    {
      userIsActing: true,
      userId,
      organizationId: org.organizationId,
      chatId,
      delegationId: generateId(),
    },
    { audience: 'sim:knowledge', ttlMs: 60_000 }
  )

beforeEach(async () => {
  org = await meetingOrganization()
  owner = await org.person()
  colleague = await org.person()
})
afterEach(() => org.cleanUp())

describe('what matches', () => {
  it('finds titles, summaries, spoken lines and the searcher’s own notes by any word, best first', async () => {
    await org.meeting(owner, { title: 'Nothing in common', lines: ['hello there'] })
    await org.meeting(owner, { title: 'One word', lines: ['we talked about halyard'] })
    await org.meeting(owner, {
      title: 'Two words',
      summary: { gist: 'The halyard migration slips.', body: '' },
    })
    await org.meeting(owner, { title: 'Halyard' })
    await org.meeting(owner, { title: 'Noted', notes: 'halyard: ask legal' })
    const found = await titles('What did we decide about the halyard migration?')
    expect(found[0]).toBe('Two words')
    expect(new Set(found)).toEqual(new Set(['Two words', 'One word', 'Halyard', 'Noted']))
  })

  it('answers with the passage that matched and what followed it', async () => {
    await org.meeting(owner, {
      title: 'Long',
      lines: [
        ...Array.from({ length: 60 }, (_, index) => `filler ${index}`),
        'the halyard budget',
        'is nine million',
      ],
    })
    const { results } = await find('halyard')
    expect(results).toHaveLength(1)
    expect(results[0]?.content).toContain('[1:00] Others: the halyard budget')
    expect(results[0]?.content).toContain('is nine million')
    expect(results[0]?.sourceUrl).toMatch(/\/meetings\/[^/]+\?line=60$/)
    expect(results[0]).toMatchObject({
      connectorType: 'sim_meetings',
      sourceDateType: 'event_start',
    })
  })

  it('finds what a recorder uploads, across passages, and nothing for a question of common words', async () => {
    const id = generateId()
    const base = { organizationId: org.organizationId, meetingId: id }
    await startMeeting.execute({
      principal: as(owner),
      input: { ...base, id, title: 'Uploaded', timeZone: 'UTC', deviceId: 'mac', takeover: false },
    })
    const upload = (seq: number, text: string) =>
      appendMeetingLines.execute({
        principal: as(owner),
        input: {
          ...base,
          lines: [
            { seq, capture: 1, kind: 'speech', track: 'me', text, startMs: seq, endMs: seq + 1 },
          ],
        },
      })
    await Promise.all([
      upload(3, 'the halyard'),
      upload(4, 'the budget'),
      upload(30, 'the severance'),
    ])
    const passages = await db
      .select({ words: sql<string>`${meetingPassage.search}::text` })
      .from(meetingPassage)
      .where(eq(meetingPassage.meetingId, id))
    expect(passages).toHaveLength(2)
    /** Nothing uses where in a passage a word is. */
    for (const { words } of passages) expect(words).not.toContain(':')
    for (const word of ['halyard', 'budget', 'severance'])
      expect(await titles(word)).toEqual(['Uploaded'])
    expect(await titles('what about the')).toEqual([])
  })

  it('says Sim Meetings could not be searched, and fails nothing else, when that search cannot start', async () => {
    await org.meeting(owner, { title: 'Halyard' })
    flags.broken = true
    try {
      const { results, retrieval, live } = await find('halyard')
      expect(results).toEqual([])
      expect(retrieval.status).toBe('partial')
      expect(live?.guidance).toContain('Sim Meetings could not be searched')
    } finally {
      flags.broken = false
    }
  })

  it('opens a match where it is, however much was said after it', async () => {
    const id = await org.meeting(owner, { title: 'Long' })
    for (let from = 0; from < 400; from += 100)
      await org.say(
        id,
        Array.from({ length: 100 }, (_, index) =>
          from + index === 24 ? 'the halyard' : 'x'.repeat(2_500)
        ),
        from
      )
    const { results } = await find('halyard')
    const opened = await read(results[0]?.documentId ?? '')
    expect(opened.chunks[0]?.content).toMatch(/^\[0:24\] Others: the halyard/)
    const reader = await loadMeetingReader({ userId: owner, organizationId: org.organizationId })
    const spoken = formatTranscript(await readMeetingContent(reader, id, 24))
    expect(spoken.at(-1)).toContain('Later lines are left out')
    expect(spoken[0]).not.toContain('left out')
  })

  it('treats search syntax in a question as words', async () => {
    await org.meeting(owner, { title: 'Halyard & co' })
    for (const query of ["halyard' | !", 'halyard:* & (co', '"halyard" <-> \\', 'halyard\u0000'])
      expect(await titles(query)).toEqual(['Halyard & co'])
  })

  it('lists meetings by date when there are no words, within the dates and people asked for', async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 10, day, 12))
    await org.meeting(owner, { title: 'Early', startedAt: at(1) })
    await org.meeting(owner, {
      title: 'Late',
      startedAt: at(20),
      attendees: ['priya@example.test'],
    })
    await org.meeting(owner, { title: 'Latest', startedAt: at(25) })
    expect(await titles('', as(owner), { filters: { sortBy: 'newest' } })).toEqual([
      'Latest',
      'Late',
      'Early',
    ])
    expect(
      await titles('', as(owner), {
        filters: { startDate: at(10).toISOString(), endDate: at(22).toISOString() },
      })
    ).toEqual(['Late'])
    expect(
      await titles('', as(owner), {
        filters: { sortBy: 'oldest' },
        involving: 'priya@example.test',
      })
    ).toEqual(['Late'])
    expect(await titles('', as(owner), { filters: { sortBy: 'oldest' }, involving: 'me' })).toEqual(
      ['Early', 'Late', 'Latest']
    )
  })

  it('keeps the newest or oldest matches, however well the others match', async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 10, day, 12))
    for (const day of [1, 25])
      await org.meeting(owner, { title: `Halyard ${day}`, startedAt: at(day) })
    await org.meeting(owner, { title: 'Halyard budget', startedAt: at(12) })
    const first = (sortBy?: 'relevance' | 'newest' | 'oldest') =>
      titles('halyard budget', as(owner), { topK: 1, filters: { sortBy } })
    expect(await first()).toEqual(['Halyard budget'])
    expect(await first('relevance')).toEqual(['Halyard budget'])
    expect(await first('newest')).toEqual(['Halyard 25'])
    expect(await first('oldest')).toEqual(['Halyard 1'])
  })

  it('shows the notes when they match more of the question than the rest does', async () => {
    const meetingWith = (notes: string) =>
      org.meeting(owner, {
        title: 'Halyard',
        summary: { gist: 'What was agreed.', body: 'The body.' },
        notes,
      })
    const id = await meetingWith('migration budget')
    expect(await text('halyard migration budget')).toBe('migration budget')
    await db.update(meeting).set({ title: 'Halyard migration' }).where(eq(meeting.id, id))
    expect(await text('halyard migration')).toContain('What was agreed.')
  })

  it('finds every meeting changed in a stretch of time, past others that match as well', async () => {
    const at = (day: number) => new Date(Date.UTC(2026, 10, day, 12))
    const changed = (id: string, day: number) =>
      db
        .update(meeting)
        .set({ updatedAt: at(day) })
        .where(eq(meeting.id, id))
    await changed(await org.meeting(owner, { title: 'Halyard then', startedAt: at(1) }), 10)
    for (let day = 11; day <= 28; day += 1)
      await changed(await org.meeting(owner, { title: 'Halyard', startedAt: at(day) }), day)
    for (const query of ['halyard', ''])
      expect(
        await titles(query, as(owner), {
          topK: 3,
          filters: { modifiedAfter: at(9).toISOString(), modifiedBefore: at(10).toISOString() },
        })
      ).toEqual(['Halyard then'])
  })

  it('searches only meetings, or none of them, by the source asked for', async () => {
    await org.meeting(owner, { title: 'Halyard' })
    const only = await find('halyard', as(owner), { filters: { source: 'sim_meetings' } })
    expect(only.results).toHaveLength(1)
    expect(only.retrieval.status).toBe('complete')
    expect(await titles('halyard', as(owner), { filters: { source: 'gmail' } })).toEqual([])
  })
})

describe('who finds what', () => {
  it('shows a recipient the meeting but never a match in the owner’s notes', async () => {
    await org.meeting(owner, {
      title: 'Shared',
      summary: { gist: 'Halyard ships.', body: '' },
      notes: 'severance for sam',
      sharedWith: [colleague],
    })
    expect(await titles('severance')).toEqual(['Shared'])
    expect(await text('severance')).toContain('severance for sam')
    expect(await titles('severance', as(colleague))).toEqual([])
    const shared = await find('halyard severance', as(colleague))
    expect(shared.results).toHaveLength(1)
    expect(shared.results[0]?.content).not.toContain('severance')
    const opened = await read(shared.results[0]?.documentId ?? '', as(colleague))
    expect(opened.chunks[0]?.content).toContain('Halyard ships.')
    expect(opened.chunks[0]?.content).not.toContain('severance')
  })

  it.each([
    ['is not theirs', async () => {}],
    [
      'was unshared',
      async (id: string) => {
        await db.insert(meetingShare).values({ meetingId: id, userId: colleague })
        expect(await titles('halyard', as(colleague))).toContain('Halyard')
        await db.delete(meetingShare).where(eq(meetingShare.meetingId, id))
      },
    ],
    [
      'is deleted',
      async (id: string) => {
        await db.insert(meetingShare).values({ meetingId: id, userId: colleague })
        await db.update(meeting).set({ deletedAt: new Date() }).where(eq(meeting.id, id))
      },
    ],
  ])('finds nothing in a meeting that %s', async (_name, change) => {
    await change(await org.meeting(owner, { title: 'Halyard', lines: ['halyard'] }))
    expect(await titles('halyard', as(colleague))).toEqual([])
  })

  it.each([
    ['transcript sharing is off', { meetingSettings: { transcriptSharing: false } }],
    ['it has expired', { dataRetentionSettings: { meetingTranscriptRetentionHours: 24 } }],
  ])('finds nothing in a transcript once %s', async (_name, settings) => {
    await org.meeting(owner, {
      lines: ['halyard'],
      startedAt: new Date(Date.now() - 25 * 3_600_000),
      sharedWith: [colleague],
    })
    const { results } = await find('halyard', as(colleague))
    expect(results).toHaveLength(1)
    await db.update(organization).set(settings).where(eq(organization.id, org.organizationId))
    expect(await titles('halyard', as(colleague))).toEqual([])
    const opened = await read(results[0]?.documentId ?? '', as(colleague))
    expect(opened.chunks[0]?.content).not.toContain('halyard')
  })

  it('refuses a read once access ends, and an ID minted for someone else', async () => {
    const id = await org.meeting(owner, { title: 'Halyard', sharedWith: [colleague] })
    const mine = (await find('halyard')).results[0]?.documentId ?? ''
    const theirs = (await find('halyard', as(colleague))).results[0]?.documentId ?? ''
    await expect(read(mine, as(colleague))).rejects.toMatchObject({ code: 'not_found' })
    await expect(read(theirs, as(colleague))).resolves.toBeDefined()
    await db.delete(meetingShare).where(eq(meetingShare.meetingId, id))
    await expect(read(theirs, as(colleague))).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('who finds none at all', () => {
  const executor = (): Principal => ({
    kind: 'organization_delegated',
    serviceId: 'executor',
    organizationId: org.organizationId,
    subjectUserId: owner,
    delegationId: generateId(),
    audience: 'sim:knowledge',
    issuedAt: new Date(Date.now() - 1_000),
    expiresAt: new Date(Date.now() + 60_000),
    resourceScope: { workflowId: generateId(), workspaceId: generateId() },
    delegationContext: { kind: 'workflow_execution', workflowId: generateId() },
  })

  it.each<[string, () => Promise<Principal>]>([
    ['a workflow', async () => executor()],
    [
      'a Slack conversation',
      () => chatPrincipal({ externalConversationKey: `slack:${generateId()}` }),
    ],
    ['an agent’s chat', () => chatPrincipal({ config: { conversationMode: 'agent' } })],
    ['a plan', () => chatPrincipal({ config: { conversationMode: 'plan' } })],
    [
      'a benchmark running as someone else',
      () => chatPrincipal({ config: { benchmark: { id: 'b', operatorUserId: colleague } } }),
    ],
  ])(
    'keeps meetings from %s, whatever it calls itself, by search or by ID',
    async (_name, principal) => {
      await org.meeting(owner, { title: 'Halyard', lines: ['halyard'] })
      const documentId = (await find('halyard')).results[0]?.documentId ?? ''
      const caller = await principal()
      for (const surface of ['dashboard', 'mcp', 'copilot'] as const)
        expect(await titles('halyard', caller, { surface })).toEqual([])
      expect(await titles('halyard', caller, { filters: { source: 'sim_meetings' } })).toEqual([])
      await expect(read(documentId, caller)).rejects.toMatchObject({ code: 'not_found' })
    }
  )

  it('gives them to the person’s own chat, except the meeting that chat is already about', async () => {
    const id = await org.meeting(owner, { title: 'Halyard one', lines: ['halyard'] })
    await org.meeting(owner, { title: 'Halyard two' })
    expect(new Set(await titles('halyard', await chatPrincipal()))).toEqual(
      new Set(['Halyard one', 'Halyard two'])
    )
    const { chatId } = await openMeetingChat.execute({
      principal: as(owner),
      input: { organizationId: org.organizationId, meetingId: id },
    })
    const documentId =
      (await find('one')).results.find(({ documentName }) =>
        documentName?.startsWith('Halyard one')
      )?.documentId ?? ''
    expect(await titles('halyard', copilotIn(chatId))).toEqual(['Halyard two'])
    const found = await searchWorkspaceServerTool.execute(
      { query: 'halyard', topK: 5 },
      {
        userId: owner,
        organizationId: org.organizationId,
        chatId,
        toolCallId: generateId(),
        copilotToolExecution: true,
        requestMode: 'assistant',
        resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry(),
      }
    )
    expect(found).toMatchObject({ success: true, data: { results: [{}] } })
    await expect(read(documentId, copilotIn(chatId))).rejects.toThrow('this chat is about')
  })

  it('names them to the Assistant only where they can be searched', async () => {
    const inventory = async (chat: Principal) =>
      (
        await listLiveSearchAccounts.execute({
          principal: chat as ReturnType<typeof as>,
          input: { organizationId: org.organizationId },
        })
      ).guidance
    const chat = await chatPrincipal()
    expect(await inventory(chat)).toContain('sim_meetings')
    flags.meetings = false
    try {
      expect(await inventory(chat)).not.toMatch(/sim.meetings/i)
    } finally {
      flags.meetings = true
    }
  })

  it('turns them off with the organization’s flag', async () => {
    await org.meeting(owner, { title: 'Halyard' })
    flags.meetings = false
    try {
      expect(await titles('halyard')).toEqual([])
    } finally {
      flags.meetings = true
    }
  })

  it('keeps them out of expert rankings', async () => {
    await org.meeting(owner, { title: 'Halyard' })
    expect(await titles('halyard', as(owner), { onContributions: () => {} })).toEqual([])
  })
})

describe('with nothing connected', () => {
  it('still asks the person to connect something, with or without meetings found', async () => {
    await org.meeting(owner, { title: 'Halyard' })
    for (const query of ['halyard', 'absent']) {
      const { live, retrieval } = await find(query)
      expect(live?.accounts).toEqual([])
      expect(live?.guidance).toContain('you have no connected sources here')
      expect(live?.guidance).toContain('/integrations')
      expect(retrieval.status).toBe('partial')
    }
  })

  it('hands the Assistant the meetings it found instead of saying nothing was searched', async () => {
    await org.meeting(owner, { title: 'Halyard' })
    const { resourceScope } = await chatPrincipal()
    if (!('chatId' in resourceScope)) throw new Error('Expected a chat')
    const search = (query: string) =>
      searchWorkspaceServerTool.execute(
        { query, topK: 5 },
        {
          userId: owner,
          organizationId: org.organizationId,
          chatId: resourceScope.chatId,
          toolCallId: generateId(),
          copilotToolExecution: true,
          requestMode: 'assistant',
          resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry(),
        }
      )
    expect(await search('halyard')).toMatchObject({
      success: true,
      message: expect.stringContaining('Found 1 live results'),
      data: { results: [{ siteName: 'Sim Meetings' }] },
    })
    expect(await search('absent')).toMatchObject({
      message: expect.stringContaining('Nothing was searched'),
    })
  })
})
