/**
 * Chat search against real PostgreSQL: whose chats it can find, which chats and messages it never
 * matches, how words match, hidden text, snippets, and keyset paging across identical timestamps.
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

  it('never matches a turn Sim started itself, which the transcript does not show', async () => {
    const id = await chat()
    await say(id, 'Task 42 (workflow run) completed', {
      role: 'user',
      content: { content: 'Task 42 (workflow run) completed', origin: 'task' },
    })
    expect(ids(await search('workflow run'))).toEqual([])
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

  it('requires every word, anywhere in a word and in any order, and ignores case', async () => {
    const both = await chat()
    await say(both, 'Connecting CONFLUENCE to the onboarding docs')
    const one = await chat()
    await say(one, 'Confluence pages only')

    expect(ids(await search('onboard confl'))).toEqual([both])
    expect(ids(await search('confluence'))).toEqual([one, both])
    expect(ids(await search('confluence invoices'))).toEqual([])
  })

  it.each([
    ['SIM-1671', 'Ticket SIM-1671 is ready'],
    ['2026-12-22', 'Deployed on 2026-12-22 at noon'],
    ['search.ts', 'Edit apps/sim/lib/search.ts please'],
    ['https://docs.example.com/start', 'See https://docs.example.com/start/here'],
    ['smith@example', 'Mail alice.smith@example.com'],
    ['预算', '我们讨论预算审批'],
    ['100%_done', 'Now 100%_done'],
  ])('finds %s as written, and only there', async (query, text) => {
    const written = await chat()
    await say(written, text)
    const other = await chat()
    await say(other, 'Ticket SIM and 1671, 100 percent done')

    const page = await search(query)
    expect(ids(page)).toEqual([written])
    const snippet = page.chats[0]?.snippet
    expect(snippet?.highlights.map(([from, to]) => snippet.text.slice(from, to))).toEqual([query])
  })

  it('leaves citations out, closed or cut off, and keeps the text around them', async () => {
    const hidden = await chat()
    await say(hidden, 'Summary <source>{"id":"classified"}</source>')
    await say(hidden, `Summary <source>{"id":"classified${'x'.repeat(100_000)}`)
    const visible = await chat()
    await say(visible, 'Classified <source>{"id":"secret"}</source> report')

    const page = await search('classified')
    expect(ids(page)).toEqual([visible])
    expect(page.chats[0]?.snippet?.text).toBe('Classified report')
  })

  it('shows the part of a long message around the match', async () => {
    const id = await chat()
    await say(id, `${'before '.repeat(100)}escalation ${'after '.repeat(100)}`)

    const snippet = (await search('escalation')).chats[0]?.snippet
    expect(snippet?.text).toMatch(/^…before .*escalation.*…$/)
    expect(snippet?.highlights.map(([from, to]) => snippet.text.slice(from, to))).toEqual([
      'escalation',
    ])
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

  it('keeps literal tags in user questions while hiding the same assistant markup', async () => {
    const id = await chat()
    const question = 'How does <thinking>budget</thinking> work?'
    await say(id, question, { role: 'user', createdAt: new Date(0) })
    await say(id, '<thinking>budget</thinking>Here is how.')
    expect((await search('budget')).chats[0]?.snippet?.text).toBe(question)
  })

  it('finds text after a literal unclosed tag, unless the read limit cut the message off', async () => {
    const literal = await chat()
    await say(literal, 'Open with <thinking> first. Then set the budget.')
    const cutOff = await chat()
    await say(cutOff, `<thinking>budget ${'x'.repeat(100_000)}</thinking>Done.`)

    const page = await search('budget')
    expect(ids(page)).toEqual([literal])
    expect(page.chats[0]?.snippet?.text).toContain('Then set the budget.')
  })

  it('continues past a page whose only matches are hidden', async () => {
    const visible = await chat({ updatedAt: new Date('2026-01-01') })
    await say(visible, 'Budget approved')
    for (let i = 0; i < 20; i++) await say(await chat(), '<thinking>budget</thinking>')

    const first = await search('budget')
    expect(first.chats).toEqual([])
    expect(ids(await search('budget', { cursor: first.nextCursor ?? undefined }))).toEqual([
      visible,
    ])
  })

  it('finds an older visible hit behind newer hidden matches', async () => {
    const id = await chat()
    await say(id, 'Budget approved', { createdAt: new Date(0) })
    for (let i = 0; i < 19; i++) await say(id, '<thinking>budget</thinking>')
    expect((await search('budget')).chats[0]?.snippet?.text).toBe('Budget approved')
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
      seen.push(...ids(page))
      cursor = page.nextCursor ?? undefined
      pages++
    } while (cursor)

    expect(pages).toBe(3)
    expect(seen.slice(0, 20).sort()).toEqual(created.slice(0, 20).sort())
    expect(new Set(seen).size).toBe(seen.length)
    expect([...seen].sort()).toEqual([...created].sort())
  })

  it('refuses a forged cursor', async () => {
    const any = await chat()
    await say(any, 'hello world')

    await expect(search('hello', { cursor: 'not-a-cursor' })).rejects.toMatchObject({
      code: 'validation',
    })
    const injected = Buffer.from(
      JSON.stringify({ updatedAt: "2026-01-01'; DROP TABLE user; --", id: any })
    ).toString('base64url')
    await expect(search('hello', { cursor: injected })).rejects.toMatchObject({
      code: 'validation',
    })
  })
})
