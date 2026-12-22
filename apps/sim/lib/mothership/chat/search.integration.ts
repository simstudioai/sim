/**
 * Chat search against real PostgreSQL: whose chats it can find, which chats and messages it never
 * matches, how words match, hidden text, snippets, keyset paging across identical timestamps, and
 * that a message longer than a tsvector holds still saves.
 */
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats, copilotMessages, member, organization, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const access = vi.hoisted(() => ({ planEnabled: false }))
vi.mock('@/lib/mothership/feature-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/feature-flags')>()),
  isPlanModeEnabled: async () => access.planEnabled,
}))

import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { searchOrganizationChats } from '@/lib/mothership/chat/search'

const organizationId = generateId()
const otherOrganizationId = generateId()
const callerId = generateId()
const colleagueId = generateId()
const outsiderId = generateId()
const users = [callerId, colleagueId, outsiderId]

function session(userId: string): SessionPrincipal {
  return { kind: 'session', userId, sessionId: generateId() }
}

function search(query: string, input: { cursor?: string; userId?: string } = {}) {
  return searchOrganizationChats.execute({
    principal: session(input.userId ?? callerId),
    input: { organizationId, query, ...(input.cursor ? { cursor: input.cursor } : {}) },
  })
}

let clock = Date.parse('2026-11-01T00:00:00Z')
/** Each new chat is a minute more recent than the last, unless a test fixes its time. */
async function chat(values: Partial<typeof copilotChats.$inferInsert> = {}): Promise<string> {
  const id = generateId()
  clock += 60_000
  await db.insert(copilotChats).values({
    id,
    userId: callerId,
    organizationId,
    type: 'mothership',
    updatedAt: new Date(clock),
    ...values,
  })
  return id
}

async function say(
  chatId: string,
  content: string,
  extra: Partial<typeof copilotMessages.$inferInsert> = {}
): Promise<void> {
  await db.insert(copilotMessages).values({
    chatId,
    messageId: generateId(),
    role: 'assistant',
    content: { content },
    ...extra,
  })
}

const ids = (page: { chats: { id: string }[] }) => page.chats.map((match) => match.id)

describe('organization chat search', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      users.map((id) => ({
        id,
        name: 'Search fixture',
        email: `${id}@chat-search.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values(
      [organizationId, otherOrganizationId].map((id) => ({
        id,
        name: 'Search fixture',
        slug: `chat-search-${id}`,
      }))
    )
    await db.insert(member).values([
      { id: generateId(), userId: callerId, organizationId, role: 'member' },
      { id: generateId(), userId: colleagueId, organizationId, role: 'member' },
    ])
  })

  beforeEach(async () => {
    await db.update(member).set({ seatClass: 'platform' }).where(eq(member.userId, callerId))
    access.planEnabled = false
    await db.delete(copilotChats).where(inArray(copilotChats.userId, users))
  })

  afterAll(async () => {
    await db.delete(copilotChats).where(inArray(copilotChats.userId, users))
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, users))
    await db.$client.end()
  })

  it("finds only the caller's own chats in this organization", async () => {
    const mine = await chat()
    await say(mine, 'The quarterly budget review is on Friday')
    const colleagues = await chat({ userId: colleagueId })
    await say(colleagues, 'The quarterly budget review is on Friday')
    const otherOrganization = await chat({ organizationId: otherOrganizationId })
    await say(otherOrganization, 'The quarterly budget review is on Friday')

    expect(ids(await search('budget review'))).toEqual([mine])
    expect(ids(await search('budget review', { userId: colleagueId }))).toEqual([colleagues])
  })

  it('refuses a person who is not a member of the organization', async () => {
    await expect(search('budget', { userId: outsiderId })).rejects.toBeInstanceOf(
      OrganizationMembershipNotFoundError
    )
  })

  it('never matches deleted, unlisted or benchmark chats, or deleted messages', async () => {
    const live = await chat()
    await say(live, 'renewal terms')
    const deletedChat = await chat({ deletedAt: new Date() })
    await say(deletedChat, 'renewal terms')
    const unlisted = await chat({ config: { unlisted: true } })
    await say(unlisted, 'renewal terms')
    const benchmark = await chat({ config: { benchmark: { runId: 'r' } } })
    await say(benchmark, 'renewal terms')
    const deletedMessage = await chat()
    await say(deletedMessage, 'renewal terms', { deletedAt: new Date() })

    expect(ids(await search('renewal'))).toEqual([live])
  })

  it('shows agent chats only with Build, and plan chats only with Plan mode too', async () => {
    const assistant = await chat()
    await say(assistant, 'migration plan')
    const agent = await chat({ config: { conversationMode: 'agent' } })
    await say(agent, 'migration plan')
    const plan = await chat({ config: { conversationMode: 'plan' } })
    await say(plan, 'migration plan')

    expect(ids(await search('migration'))).toEqual([agent, assistant])
    access.planEnabled = true
    expect(ids(await search('migration'))).toEqual([plan, agent, assistant])
    await db.update(member).set({ seatClass: 'search' }).where(eq(member.userId, callerId))
    expect(ids(await search('migration'))).toEqual([assistant])
  })

  it('requires every word, matches the last as a prefix, and ignores case', async () => {
    const both = await chat()
    await say(both, 'Connecting CONFLUENCE to the onboarding docs')
    const one = await chat()
    await say(one, 'Confluence pages only')

    expect(ids(await search('onboarding confl'))).toEqual([both])
    expect(ids(await search('confluence'))).toEqual([one, both])
    expect(ids(await search('onboard confluence'))).toEqual([])
  })

  it('matches an address or hostname as indexed, including its visible highlight', async () => {
    const email = await chat()
    await say(email, 'Contact Alice.Smith@example.com.')
    const site = await chat()
    await say(site, 'Visit https://docs.example.com/start')
    const words = await chat()
    await say(words, 'Alice Smith example com docs')
    const page = await search('alice.smith@example.com')
    expect(ids(page)).toEqual([email])
    expect(page.topMatches?.[0].snippet?.highlights).toEqual([[8, 31]])
    expect(ids(await search('docs.example.com'))).toEqual([site])
  })

  it('matches the title alone, without a snippet', async () => {
    const titled = await chat({ title: 'Vendor security questionnaire' })
    await say(titled, 'Unrelated body text')

    const page = await search('questionnaire')
    expect(ids(page)).toEqual([titled])
    expect(page.chats[0]).not.toHaveProperty('snippet')
  })

  it('leaves out a chat whose only match is hidden text, and snippets the visible match', async () => {
    const hidden = await chat()
    await say(hidden, '<thinking>check the escalation matrix first</thinking>The answer is no.')
    await say(hidden, '<options>{"choices":["escalation"]}</options>')
    const visible = await chat()
    await say(visible, '<thinking>private</thinking>Use the escalation matrix in the runbook.')

    const page = await search('escalation')
    expect(ids(page)).toEqual([visible])
    const snippet = page.chats[0]?.snippet
    expect(snippet?.text).toBe('Use the escalation matrix in the runbook.')
    expect(snippet?.highlights.map(([from, to]) => snippet.text.slice(from, to))).toEqual([
      'escalation',
    ])
  })

  it('hides reasoning after a nested closing tag, even when the outer block is truncated', async () => {
    const id = await chat()
    const reasoning = '<thinking>outer <thinking>inner</thinking> confidential'
    await say(id, reasoning)
    await say(id, `${reasoning}</thinking>Published result.`)
    expect(ids(await search('confidential'))).toEqual([])
    expect((await search('published')).chats[0]?.snippet?.text).toBe('Published result.')
  })

  it('keeps literal tags in user questions while hiding the same assistant markup', async () => {
    const id = await chat()
    const question = 'How does <thinking>budget</thinking> work?'
    await say(id, question, { role: 'user', createdAt: new Date(0) })
    await say(id, '<thinking>budget</thinking>Here is how.')
    expect((await search('budget')).chats[0]?.snippet?.text).toBe(question)
  })

  it('keeps prose after a card with a closing tag inside a quoted value', async () => {
    const id = await chat()
    await say(id, 'Done. <options>[{"title":"</options> inside"}]</options> After.')
    expect((await search('after')).chats[0]?.snippet?.text).toBe('Done. After.')
  })

  it('keeps the answer after bracketed thinking and source text', async () => {
    const id = await chat()
    await say(id, '<thinking>[Plan] notes</thinking><source>[private]</source>Published.')
    expect((await search('published')).chats[0]?.snippet?.text).toBe('Published.')
  })

  it('excludes citation payloads even when truncated or beside a visible hit', async () => {
    const hidden = await chat()
    await say(hidden, '<source>{"id":"classified"}</source>')
    await say(hidden, '<source>{"id":"</source> classified"}</source>')
    await say(hidden, 'Summary <source>{"id":"classified')
    const visible = await chat()
    await say(visible, 'Classified <source>{"id":"</source> secret"}</source> report')
    const page = await search('classified')
    expect(ids(page)).toEqual([visible])
    expect(page.chats[0]?.snippet?.text).toBe('Classified report')
  })

  it('finds an older visible hit behind newer hidden matches', async () => {
    const id = await chat()
    await say(id, 'Budget approved', { createdAt: new Date(0) })
    for (let i = 0; i < 4; i++) await say(id, '<thinking>budget</thinking>')
    expect((await search('budget')).chats[0]?.snippet?.text).toBe('Budget approved')
  })

  it('promotes an exact title and close words beyond the first page without an empty follow-up page', async () => {
    const exact = await chat({ title: 'Vendor renewal' })
    const close = await chat()
    await say(close, 'Vendor contract renewal')
    const recent = []
    for (let i = 0; i < 20; i++) {
      const id = await chat()
      await say(id, 'Vendor supporting our operations team until renewal')
      recent.push(id)
    }
    const first = await search('vendor renewal')
    expect(first.topMatches?.map(({ id }) => id)).toEqual([exact, close, recent[19]])
    expect(ids(first)).toEqual([...recent.reverse(), close, exact])
    expect(first.nextCursor).toBeNull()
  })

  it('combines independent visible matches and chooses the strongest snippet', async () => {
    const both = await chat()
    await say(both, 'Discuss vendor renewal tomorrow', { role: 'user' })
    await say(both, 'Vendor contract renewal is due next week.')
    const repeated = await chat()
    for (let i = 0; i < 3; i++) await say(repeated, 'Vendor renewal')
    const hidden = await chat()
    await say(hidden, '<thinking>vendor renewal</thinking>Done.')
    const page = await search('vendor renewal')
    expect(page.topMatches?.map(({ id }) => id)).toEqual([both, repeated])
    expect(page.topMatches?.[0].snippet?.text).toBe('Discuss vendor renewal tomorrow')
  })

  it('allows freshness to break a close rank gap but keeps an exact phrase ahead', async () => {
    const older = await chat({ updatedAt: new Date(0) })
    await say(older, 'Vendor contract renewal')
    const fresh = await chat({ updatedAt: new Date(Date.now() - 60000) })
    await say(fresh, 'Vendor contract terms for renewal')
    const phrase = await chat({ updatedAt: new Date(0) })
    await say(phrase, 'This vendor renewal is due')
    expect((await search('vendor renewal')).topMatches?.map(({ id }) => id)).toEqual([
      phrase,
      fresh,
      older,
    ])
  })

  it('pages through chats that share a timestamp without repeating or skipping one', async () => {
    const at = new Date('2026-11-20T10:00:00.123Z')
    const created: string[] = []
    for (let index = 0; index < 45; index++) {
      const id = await chat({ updatedAt: at })
      await say(id, `incident postmortem ${index}`)
      created.push(id)
    }
    created.sort()
    // The last row of page one is one microsecond newer than every row of page two.
    await db
      .update(copilotChats)
      .set({ updatedAt: sql`'2026-11-20 10:00:00.123001'::timestamp` })
      .where(inArray(copilotChats.id, created.slice(0, 20)))

    const seen: string[] = []
    let cursor: string | undefined
    let pages = 0
    do {
      const page = await search('postmortem', { cursor })
      if (cursor) expect(page.topMatches).toBeUndefined()
      seen.push(...ids(page))
      cursor = page.nextCursor ?? undefined
      pages++
    } while (cursor)

    expect(pages).toBe(3)
    expect(seen.slice(0, 20).sort()).toEqual(created.slice(0, 20).sort())
    expect(new Set(seen).size).toBe(seen.length)
    expect([...seen].sort()).toEqual([...created].sort())
  })

  it('saves a message longer than a tsvector can hold, and still finds its start', async () => {
    const long = await chat()
    const words = Array.from({ length: 250_000 }, (_, index) => `w${index}`).join(' ')
    await say(long, `kickoff ${words}`)

    expect(ids(await search('kickoff'))).toEqual([long])
  })

  it('returns nothing for a search with no words, and refuses a forged cursor', async () => {
    const any = await chat()
    await say(any, 'hello world')

    expect(await search('?!. ---')).toEqual({ chats: [], nextCursor: null })
    await expect(search('hello', { cursor: 'not-a-cursor' })).rejects.toMatchObject({
      code: 'validation',
    })
    const injected = Buffer.from(
      JSON.stringify({ updatedAt: "2026-01-01'; DROP TABLE user; --", id: any })
    ).toString('base64url')
    await expect(search('hello', { cursor: injected })).rejects.toMatchObject({
      code: 'validation',
    })
    expect(await db.select().from(user).where(eq(user.id, callerId))).toHaveLength(1)
  })
})
