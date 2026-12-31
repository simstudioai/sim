/**
 * Memories read through a real session over HTTP, with real Redis, from a local server that answers
 * as Glean's memory tool does.
 */
import { generateId } from '@sim/utils/id'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FakeGlean, type FakeMemory } from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { createGleanMcp } from '@/lib/glean/mcp'
import { createGleanSession } from '@/lib/glean/session'
import type { GleanDiscoverResult, GleanItemRef } from '@/lib/glean/types'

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

function options() {
  const token = {
    accessToken: 'token-1',
    grantedScopes: ['mcp'],
    backendOrigin: glean.origin,
    mcpServerUrl: `${glean.origin}/mcp/default`,
  }
  return {
    tokens: { getToken: async () => token, refreshToken: async () => token },
    userId: generateId(),
    signal: new AbortController().signal,
  }
}

function openSession() {
  const session = createGleanSession({ ...options(), scope: 'person' })
  open.push(session)
  return session
}

async function listAll(session: ReturnType<typeof openSession>) {
  const pages: GleanDiscoverResult[] = []
  let cursor: string | undefined
  do {
    const page = await session.discover('memory', { cursor })
    pages.push(page)
    cursor = page.nextCursor
  } while (cursor)
  return pages
}

const saved = (content: string, values: Partial<FakeMemory> = {}): FakeMemory => ({
  id: 'saved',
  category: 'UserDefinedMemories',
  source: 'GleanAssistant',
  content,
  updatedAt: '2026-11-02T09:00:00Z',
  ...values,
})
const fromTool = (id: string, values: Partial<FakeMemory> = {}): FakeMemory => ({
  id,
  category: 'WorkingStyle',
  source: 'Cursor',
  content: `Text of ${id}`,
  createdAt: '2026-11-01T09:00:00Z',
  updatedAt: '2026-11-01T09:00:00Z',
  ...values,
})

describe('what comes over', () => {
  it('is a memory for each topic the person saved, and one for each entry of a tool', async () => {
    glean.memories = [
      saved('**Likes**. You like tea.\n**Work hours**. You start at 8.'),
      fromTool('t1'),
      fromTool('t2', { source: 'Shared', metadata: { 'payload.source': 'Windsurf' } }),
      fromTool('t3', { source: 'Shared' }),
      fromTool('t4', { source: 'constructor' }),
    ]
    const session = openSession()
    const [{ refs, coverage, hasMore }] = await listAll(session)

    expect({ coverage, hasMore }).toEqual({ coverage: 'full', hasMore: false })
    expect(refs.map(({ title, previewNotes }) => [title, previewNotes])).toEqual([
      ['Likes', undefined],
      ['Work hours', undefined],
      ['Text of t1', ['Saved by Cursor']],
      ['Text of t2', ['Saved by Windsurf']],
      ['Text of t3', ['Saved by another AI tool']],
      ['Text of t4', ['Saved by constructor']],
    ])
    expect(await session.read(refs[0])).toMatchObject({
      status: 'ok',
      item: { kind: 'memory', entryId: 'saved', text: 'You like tea.', savedBy: undefined },
    })
    expect(await session.read(refs[2])).toMatchObject({
      status: 'ok',
      item: { entryId: 't1', text: 'Text of t1', savedBy: 'Cursor' },
    })
    expect(glean.callsTo('memory')).toHaveLength(1)
  })

  it('changes the version of the topic that changed, and not of the others', async () => {
    glean.memories = [saved('**Likes**. You like tea.\n**Work hours**. You start at 8.')]
    const before = (await listAll(openSession()))[0].refs
    glean.memories = [
      saved('**Likes**. You like coffee.\n**Work hours**. You start at 8.', {
        updatedAt: '2026-11-03T09:00:00Z',
      }),
    ]
    const after = (await listAll(openSession()))[0].refs

    expect(after.map(({ externalId }) => externalId)).toEqual(
      before.map(({ externalId }) => externalId)
    )
    expect(after[0].versionKey).not.toBe(before[0].versionKey)
    expect(after[1].versionKey).toBe(before[1].versionKey)
  })

  it('is also what Glean learned by itself, whole and told apart, but no logs or files', async () => {
    const summary = '**Role**. Engineer.\n**Team**. Harbour.'
    glean.memories = [
      saved(summary, { id: 'p', category: 'ProfileSummary' }),
      saved('Anything else', { id: 'k', category: 'KnowledgeGraph' }),
      saved('Log', { id: 'l', category: 'DailySessionLog' }),
      fromTool('native', { category: 'NativeMemories' }),
    ]
    const session = openSession()
    const [{ refs, notImportable }] = await listAll(session)

    expect(refs.map(({ externalId, title }) => [externalId, title])).toEqual([
      ['p', 'Role. Engineer. Team. Harbour.'],
      ['k', 'Anything else'],
    ])
    for (const ref of refs) {
      expect(ref).toMatchObject({ previewNotes: ['Learned by Glean'], startsUnticked: true })
    }
    expect(notImportable ?? 0).toBe(0)
    expect(await session.read(refs[0])).toMatchObject({
      status: 'ok',
      item: { text: summary, isLearned: true },
    })
  })
})

describe('files of projects', () => {
  const native = (
    id: string,
    metadata?: Record<string, string>,
    content = ' # Rules\n\nBe brief. \n'
  ) => fromTool(id, { category: 'NativeMemories', source: 'ClaudeCode', content, metadata })
  const list = (session: ReturnType<typeof openSession>) => session.discover('project_file', {})

  it('are named after the project and the tool, never after a folder around it', async () => {
    glean.memories = [
      native('a', { project_name: 'my-project' }),
      native('b', { 'payload.project_name': '/Users/robin/work/api/' }),
      native('c'),
      native('empty', { project_name: 'empty' }, ' \n'),
      fromTool('t1'),
    ]
    const session = openSession()
    const { refs, coverage } = await list(session)

    expect(coverage).toBe('full')
    expect(refs.map(({ title }) => title)).toEqual([
      'my-project (Claude Code)',
      'api (Claude Code)',
      'Project file (Claude Code)',
    ])
    expect(await session.read(refs[0])).toMatchObject({
      status: 'ok',
      item: { kind: 'project_file', text: ' # Rules\n\nBe brief. \n' },
    })
  })

  it('are read from the same answer as memories', async () => {
    glean.memories = [native('a'), fromTool('t1')]
    const session = openSession()
    const [[{ refs }], files] = [await listAll(session), await list(session)]

    expect(refs.map(({ externalId }) => externalId)).toEqual(['t1'])
    expect(files.refs.map(({ externalId }) => externalId)).toEqual(['a'])
    expect(glean.callsTo('memory')).toHaveLength(1)
  })
})

describe('how it asks', () => {
  it('never calls the tool for anything but reading, whatever a caller passes', async () => {
    glean.memories = [fromTool('t1')]
    const mcp = createGleanMcp(options())
    open.push(mcp)
    await mcp.call('memory', { action: 'delete', memory_id: 't1' })
    await listAll(openSession())

    expect(glean.callsTo('memory').map(({ args }) => args.action)).toEqual(['read', 'read'])
  })

  it('gets more than the ten that Glean gives by default, page by page', async () => {
    glean.memories = Array.from({ length: 403 }, (_, at) => fromTool(`t${at}`))
    const pages = await listAll(openSession())

    expect(pages.map(({ refs }) => refs.length)).toEqual([200, 200, 3])
    expect(pages.every(({ coverage }) => coverage === 'full')).toBe(true)
  })
})

describe('what is taken for deleted', () => {
  const lost: GleanItemRef = {
    kind: 'memory',
    externalId: 'lost',
    versionKey: 'v',
    title: 'Lost',
    ownedByCaller: true,
  }

  it.each([
    [
      'as many as Glean may stop at',
      () => {
        glean.memories = Array.from({ length: 120 }, (_, at) => fromTool(`t${at}`))
        glean.memoryCeiling = 100
      },
    ],
    [
      'an entry that cannot be made out',
      () => {
        glean.memories = [fromTool('t1'), { ...fromTool('t2'), id: '' }]
      },
    ],
  ])('is nothing after %s', async (_, arrange) => {
    arrange()
    const session = openSession()
    const pages = await listAll(session)

    expect(pages.at(-1)?.coverage).toBe('since')
    await expect(session.read(lost)).rejects.toThrow()
  })

  it('is nothing that another session had already gone past', async () => {
    glean.memories = Array.from({ length: 203 }, (_, at) => fromTool(`t${at}`))
    const [{ nextCursor }] = await listAll(openSession())
    glean.memories.reverse()

    const session = openSession()
    await session.discover('project_file', {})
    await expect(session.discover('memory', { cursor: nextCursor })).rejects.toThrow()
  })

  it('is nothing when only other things are left in the answer', async () => {
    glean.memories = [
      saved('Profile', { id: 'p', category: 'DailySessionLog' }),
      fromTool('native', { category: 'NativeMemories' }),
    ]
    await expect(openSession().read(lost)).rejects.toThrow()
  })

  it('is one missing from a whole answer, and none when there are no memories at all', async () => {
    glean.memories = [fromTool('t1')]
    expect(await openSession().read(lost)).toEqual({ status: 'gone' })

    glean.memories = []
    const session = openSession()
    expect((await listAll(session))[0]).toMatchObject({ refs: [], coverage: 'full' })
    await expect(session.read(lost)).rejects.toThrow()
  })

  it('takes one that comes twice in an answer as it came last', async () => {
    const older = fromTool('t1', { content: 'Old', updatedAt: '2026-10-01T09:00:00Z' })
    glean.memories = [older, fromTool('t1', { content: 'New' })]
    const session = openSession()
    const [{ refs }] = await listAll(session)

    expect(refs).toHaveLength(1)
    expect(await session.read(refs[0])).toMatchObject({ item: { text: 'New' } })
  })

  it('asks again later for a memory that Glean gives in an older state than it listed', async () => {
    glean.memories = [fromTool('t1')]
    const session = openSession()
    const [{ refs }] = await listAll(session)
    const listed = { ...refs[0], updatedAt: new Date('2026-11-05T09:00:00Z') }

    await expect(session.read(listed)).rejects.toThrow()
    expect(await session.read(refs[0])).toMatchObject({ status: 'ok' })
  })

  it('takes an answer without a date for an older one, unless it says the same', async () => {
    glean.memories = [fromTool('t1', { updatedAt: undefined })]
    const session = openSession()
    const [{ refs }] = await listAll(session)
    const listed = { ...refs[0], updatedAt: new Date('2026-11-05T09:00:00Z') }

    expect(await session.read(listed)).toMatchObject({ status: 'ok' })
    await expect(session.read({ ...listed, versionKey: 'other' })).rejects.toThrow()
  })

  it('cuts a long topic name to what Sim can keep', async () => {
    const name = 'n'.repeat(250)
    glean.memories = [saved(`**${name}**. Text.`), fromTool('t1', { content: 'x'.repeat(250) })]
    const session = openSession()
    const [{ refs }] = await listAll(session)
    expect(refs.map(({ title }) => title)).toEqual(['n'.repeat(200), `${'x'.repeat(80)}...`])
    // The name itself stays whole, and a title made of the text is no name.
    expect(await session.read(refs[0])).toMatchObject({ item: { name } })
    expect(await session.read(refs[1])).toMatchObject({ item: { name: null } })
  })

  it.each([
    ['text', fromTool('long', { content: 'x'.repeat(100_001) })],
    ['topic name', saved(`**${'n'.repeat(100_001)}**. Text.`)],
  ])('refuses a %s longer than Sim keeps, and only that memory', async (_, long) => {
    glean.memories = [long, fromTool('t1')]
    const session = openSession()
    const [{ refs }] = await listAll(session)

    expect(await session.read(refs[0])).toMatchObject({ status: 'unreadable', reason: 'too_large' })
    expect(await session.read(refs[1])).toMatchObject({ status: 'ok' })
  })
})
