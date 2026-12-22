/**
 * Assistant chats read through a real session over HTTP, with real Redis, from a local server that
 * answers as Glean's search and its page reader do.
 */
import { generateId } from '@sim/utils/id'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  chatPage,
  type FakeChat,
  FakeGlean,
  toolText,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { createGleanSession } from '@/lib/glean/session'
import type { GleanChatItem, GleanDiscoverResult } from '@/lib/glean/types'

let glean: FakeGlean
const open: { close(): Promise<void> }[] = []

beforeEach(async () => {
  glean = new FakeGlean()
  await glean.start()
})
afterEach(async () => {
  await Promise.all(open.splice(0).map((session) => session.close()))
  await glean.stop()
})

function openSession() {
  const token = {
    accessToken: 'token-1',
    grantedScopes: ['mcp'],
    backendOrigin: glean.origin,
    mcpServerUrl: `${glean.origin}/mcp/default`,
  }
  const session = createGleanSession({
    tokens: { getToken: async () => token, refreshToken: async () => token },
    userId: generateId(),
    signal: new AbortController().signal,
    scope: 'person',
  })
  open.push(session)
  return session
}

async function listAll() {
  const session = openSession()
  const pages: GleanDiscoverResult[] = []
  let cursor: string | undefined
  do {
    const page = await session.discover('chat', { cursor, since: new Date('2026-03-05') })
    pages.push(page)
    cursor = page.nextCursor
  } while (cursor)
  return pages
}

const UPDATED = '2026-03-04T09:00:31Z'
const asked = (content: string, values: object = {}) => ({
  role: 'user',
  content,
  message_type: 'CONTENT',
  ts: '2026-03-04 09:00:00.123456 +0000 UTC',
  ...values,
})
const answered = (content: string, values: object = {}) => ({
  role: 'assistant',
  content,
  message_type: 'CONTENT',
  ts: '2026-03-04 09:00:30.476137 +0000 UTC',
  ...values,
})
const visual = answered('<h1>Boats</h1>', { message_type: 'ARTIFACT_INLINE_HTML' })
const exchange = [asked('Which boat?'), answered('The blue one.')]

async function readPage(page: string | undefined, values: Partial<FakeChat> = {}) {
  glean.chats = [{ id: 'c1', updated: UPDATED, page, ...values }]
  const session = openSession()
  const { refs } = await session.discover('chat', {})
  return session.read(refs[0])
}
const read = (messages: object[], values: Partial<FakeChat> = {}, fields: object = {}) =>
  readPage(chatPage('c1', messages, fields), values)

async function chatOf(...args: Parameters<typeof read>) {
  const result = await read(...args)
  if (result.status !== 'ok') throw new Error(`The chat was ${result.status}`)
  return result.item as GleanChatItem
}

describe('listing', () => {
  it('asks for the person’s own chats, all of them, over every page', async () => {
    glean.pageSize = 2
    glean.chats = ['c1', 'c2', 'c3'].map((id, day) => ({ id, updated: `2026-03-0${day + 1}` }))
    const pages = await listAll()

    expect(pages.flatMap(({ refs }) => refs.map(({ externalId }) => externalId))).toEqual(
      expect.arrayContaining(['c1', 'c2', 'c3'])
    )
    expect(pages.map(({ coverage }) => coverage)).toEqual(['full', 'full'])
    for (const { args } of glean.callsTo('search')) {
      expect(args).toMatchObject({ app: 'assistant', owner: 'me' })
      expect(args.after).toBeUndefined()
    }
  })

  it('leaves out agent runs, which Glean keeps beside chats', async () => {
    glean.chats = [
      { id: 'run', updated: UPDATED, type: 'workflow' },
      { id: 'c1', updated: UPDATED },
    ]
    const [{ refs }] = await listAll()
    expect(refs.map(({ externalId }) => externalId)).toEqual(['c1'])
  })

  it('names a chat without a title by its first question, and only such a chat', async () => {
    const snippet = `# User: ${'Which boat is it? '.repeat(9)}\nAssistant: Blue.`
    glean.chats = [
      { id: 'c1', updated: UPDATED, title: '', snippet },
      { id: 'c2', updated: UPDATED, title: 'Untitled', snippet },
      { id: 'c3', updated: UPDATED, title: '' },
    ]
    const [{ refs }] = await listAll()
    const titles = Object.fromEntries(refs.map(({ externalId, title }) => [externalId, title]))
    expect(titles).toMatchObject({ c2: 'Untitled', c3: 'Untitled chat' })
    expect(titles.c1).toMatch(/^Which boat is it\? .{60,66}\.\.\.$/)
  })

  it('shows a new version for a new turn, and for a new title alone', async () => {
    const versionOf = async (chat: Partial<FakeChat>) => {
      glean.chats = [{ id: 'c1', updated: UPDATED, ...chat }]
      const [{ refs }] = await listAll()
      return refs[0].versionKey
    }
    const before = await versionOf({})
    expect(await versionOf({})).toBe(before)
    expect(await versionOf({ updated: '2026-03-05T09:00:00Z' })).not.toBe(before)
    expect(await versionOf({ title: 'Renamed' })).not.toBe(before)
  })
})

describe('reading', () => {
  it('keeps the questions and answers, and drops the steps between them', async () => {
    const step = answered('Searching', { message_type: 'UPDATE' })
    const chat = await chatOf([exchange[0], step, exchange[1], answered('')])
    expect(chat.messages).toEqual([
      expect.objectContaining({ role: 'user', text: 'Which boat?' }),
      expect.objectContaining({
        role: 'assistant',
        text: 'The blue one.',
        ts: new Date('2026-03-04T09:00:30.476Z'),
      }),
    ])
    expect(chat.endUnsure).toBe(false)
  })

  it('keeps a chat with messages of a type it does not know, and marks where they were', async () => {
    const strange = {
      role: 7,
      content: { html: '<h1>Boats</h1>' },
      message_type: 'NEW',
      ts: 'soon',
      citations: 'none',
    }
    const { messages } = await chatOf([strange, ...exchange, visual, answered('Both float.')])
    expect(messages.map(({ role, text, leftOut }) => [role, leftOut ?? text])).toEqual([
      ['assistant', true],
      ['user', 'Which boat?'],
      ['assistant', 'The blue one.'],
      ['assistant', true],
      ['assistant', 'Both float.'],
    ])
    expect(JSON.stringify(messages)).not.toContain('<h1>')

    const spoken = asked('', { message_type: 'VOICE' })
    const odd = answered('x', { message_type: null })
    const chat = await chatOf([spoken, exchange[1], odd])
    expect(chat.messages.map(({ role, leftOut }) => [role, leftOut ?? false])).toEqual([
      ['user', true],
      ['assistant', false],
      ['assistant', true],
    ])
  })

  it('finds what an answer cites in both places Glean may put it', async () => {
    const boats = { title: 'Boats', url: 'https://wiki.acme.example/boats' }
    const { messages } = await chatOf([
      exchange[0],
      answered('', {
        fragments: [
          { text: 'The blue ' },
          { text: 'one.', citation: { sourceDocument: boats } },
          { citation: { sourceFile: { id: 'f', name: 'list.pdf' } } },
          { citation: { sourceSkill: { id: 's' } } },
        ],
        citations: [{ sourcePerson: { name: 'Kim Berg' }, referenceRanges: [] }],
      }),
    ])
    expect(messages[1].text).toBe('The blue one.')
    expect(messages[1].citations).toEqual([
      boats,
      { title: 'list.pdf', url: undefined },
      { title: 'Kim Berg', url: undefined },
    ])
  })

  it.each([
    ['cut off in the middle', chatPage('c1', exchange).slice(0, -40)],
    ['without messages', chatPage('c1', [])],
    ['with only steps', chatPage('c1', [answered('Searching', { message_type: 'UPDATE' })])],
    ['with nothing but a visual', chatPage('c1', [visual])],
    ['of another chat', chatPage('c2', exchange)],
    [
      'with a message of no known side',
      chatPage('c1', [...exchange, asked('x', { role: 'system' })]),
    ],
    ['with a time that is not one', chatPage('c1', [asked('x', { ts: 'yesterday' })])],
  ])('refuses a chat %s', async (_, page) => {
    expect(await readPage(page)).toMatchObject({ status: 'unreadable', reason: 'unexpected_shape' })
  })

  it('keeps a chat without its opening question, and says that its start is missing', async () => {
    const [, answer] = exchange
    const chat = await chatOf([visual, answer, asked('And the red one?')])
    expect(chat.startMissing).toBe(true)
    expect(chat.messages.map(({ role, leftOut }) => [role, leftOut ?? false])).toEqual([
      ['assistant', true],
      ['assistant', false],
      ['user', false],
    ])
    expect((await chatOf([visual, ...exchange])).startMissing).toBe(false)
  })

  it('keeps what a chat Glean did not finish has, and says that it is not finished', async () => {
    const [question] = exchange
    expect(await chatOf([question], {}, { status: 'PARTIAL' })).toMatchObject({
      messages: [{ role: 'user', text: 'Which boat?' }],
      unfinished: true,
    })
    for (const status of ['SUCCESS', 'success', null]) {
      expect((await chatOf(exchange, {}, { status })).unfinished).toBe(false)
    }
  })

  it('takes a chat with no messages for one with nothing to bring, unlike one it cannot read', async () => {
    expect(await read([])).toEqual({ status: 'gone' })
    expect(await read([visual])).toMatchObject({
      status: 'unreadable',
      reason: 'unexpected_shape',
      detail: 'read_document: messages',
    })
  })

  it('refuses a page that came in more parts than one', async () => {
    const part = JSON.stringify(chatPage('c1', exchange))
    glean.overrides.set('read_document', () =>
      toolText(`documents[1]:\n  - docType: chat\n    snippets[2]: ${part},${part}`)
    )
    expect(await read(exchange)).toMatchObject({ status: 'unreadable' })
  })

  it('says that the end is in doubt when Glean lists a change well after the last message', async () => {
    const endUnsure = async (updated: string, messages: object[] = exchange) =>
      (await chatOf(messages, { updated })).endUnsure
    expect(await endUnsure('2026-03-04T09:01:30Z'), 'the answer took a while').toBe(false)
    expect(await endUnsure('2026-03-04T09:01:31Z')).toBe(true)
    const later = answered('Done', {
      message_type: 'UPDATE',
      ts: '2026-03-04 09:01:00.5 +0000 UTC',
    })
    expect(await endUnsure('2026-03-04T09:01:31Z', [...exchange, later])).toBe(false)
    const untimed = exchange.map((message) => ({ ...message, ts: '0001-01-01 00:00:00 +0000 UTC' }))
    expect(await endUnsure('2026-03-04T09:01:31Z', untimed), 'no time to go by').toBe(false)
  })

  it('tells a chat that is gone from one that failed to open', async () => {
    expect(await readPage(undefined)).toEqual({ status: 'gone' })
    glean.overrides.set('read_document', () =>
      toolText('documents[1]:\n  - problemType: UNKNOWN_ERROR_LINK')
    )
    await expect(read(exchange)).rejects.toThrow('read_document')
  })

  it('takes a chat that Glean can no longer fetch for gone, as its history keeps only so long', async () => {
    glean.overrides.set('read_document', () =>
      toolText('documents[1]:\n  - problemType: DOC_FETCH_BY_ID_FAILED')
    )
    expect(await read(exchange)).toEqual({ status: 'gone' })
  })
})
