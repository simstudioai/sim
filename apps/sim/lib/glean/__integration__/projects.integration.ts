/**
 * Projects read through a real session over HTTP, with real Redis, from a local server that answers
 * as Glean's REST API does.
 */
import { generateId } from '@sim/utils/id'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Requests are tried again as often as ever, without the waits between. */
vi.mock('@/lib/knowledge/documents/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/knowledge/documents/utils')>()
  const retryWithExponentialBackoff: typeof actual.retryWithExponentialBackoff = (work, options) =>
    actual.retryWithExponentialBackoff(work, { ...options, initialDelayMs: 1, maxDelayMs: 5 })
  return { ...actual, retryWithExponentialBackoff }
})

import {
  FakeGlean,
  shortcut,
  toolFailure,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { createGleanSession } from '@/lib/glean/session'
import type { GleanProjectItem } from '@/lib/glean/types'

const ME = 'robin@acme.example'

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
    grantedScopes: ['mcp', 'shortcuts', 'collections'],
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

const byEmail = (email: string) => ({ name: 'A person', metadata: { email } })
const byId = (obfuscatedId: string) => ({ name: 'A person', obfuscatedId })
const project = (id: number, values: Record<string, unknown> = {}) => ({
  id,
  name: `Project ${id}`,
  description: '',
  createTime: '2026-03-01T09:00:00Z',
  updateTime: '2026-03-02T09:00:00Z',
  creator: byEmail(ME),
  collectionType: 'PROJECT',
  ...values,
})
const page = (name: string, values: Record<string, unknown> = {}) => ({
  itemType: 'URL',
  name,
  url: `https://wiki.acme.example/${name}`,
  ...values,
})

async function list(...projects: Record<string, unknown>[]) {
  glean.collections = projects
  const { refs, ...rest } = await openSession().discover('project', {})
  return { ids: refs.map(({ externalId }) => Number(externalId.split('/')[1])), refs, ...rest }
}

async function read(values: Record<string, unknown>) {
  glean.collections = [project(1, values)]
  const session = openSession()
  const { refs } = await session.discover('project', {})
  return session.read(refs[0])
}
async function itemOf(values: Record<string, unknown>) {
  const result = await read(values)
  if (result.status !== 'ok') throw new Error(`The project was ${result.status}`)
  return result.item as GleanProjectItem
}

describe('whose a project is', () => {
  it('is the person’s when they made it or own it, and no one else’s is given', async () => {
    const kim = byEmail('kim@acme.example')
    const role = (name: string) => [{ role: name, person: byEmail('Robin@Acme.example') }]
    const listed = await list(
      project(1),
      project(2, { creator: kim }),
      project(3, { creator: kim, roles: role('OWNER') }),
      project(4, { creator: kim, roles: role('EDITOR') }),
      project(5, { roles: [{ role: 'OWNER', person: kim }, ...role('EDITOR')] })
    )
    expect(listed).toMatchObject({ ids: [1, 3], coverage: 'full', unopened: 0 })
  })

  it('is in doubt when a group owns it, whoever made it', async () => {
    const owner = { role: 'OWNER', group: { type: 'TEAM', id: 'boats' } }
    const mine = { role: 'OWNER', person: byEmail(ME) }
    const kims = { role: 'OWNER', person: byEmail('kim@acme.example') }
    const listed = await list(
      project(1, { roles: [owner] }),
      project(2, { roles: [owner, mine] }),
      project(3, { roles: [owner, kims] })
    )
    expect(listed).toMatchObject({ ids: [2], unopened: 2 })
  })

  it('is told of those with an email even while the person’s ID cannot be looked up', async () => {
    glean.artifacts = [
      {
        id: 'a'.repeat(32),
        title: 'Paper',
        type: 'paper',
        owner: 'Robin Vale',
        created: '2026-03-01T09:00:00Z',
        updated: '2026-03-01T09:00:00Z',
        text: 'Text',
      },
    ]
    glean.overrides.set('list_artifact_versions', () => toolFailure('Something broke'))
    const nameless = [2, 3, 4].map((id) => project(id, { creator: byId('someone') }))
    expect(await list(project(1), ...nameless)).toMatchObject({ ids: [1], unopened: 3 })
    const lookups = glean.callsTo('search').filter(({ args }) => args.app === 'artifacts')
    expect(lookups, 'the ID is looked for once').toHaveLength(1)
  })

  it('goes by the person’s ID where Glean gives no email', async () => {
    glean.shortcuts = [
      shortcut(7, 'boats', ME, {
        unlisted: true,
        createdBy: { obfuscatedId: 'me', metadata: { email: ME } },
      }),
    ]
    const listed = await list(
      project(1, { creator: byId('me') }),
      project(2, { creator: byId('kim') }),
      project(3, { creator: byId('') })
    )
    expect(listed, 'only the last is in doubt').toMatchObject({ ids: [1], unopened: 1 })
  })

  it.each([
    ['the person’s ID is unknown', byId('someone')],
    ['Glean gives neither', byId('')],
    ['there is no maker', undefined],
  ])('is not guessed, and nothing counts as gone, when %s', async (_, creator) => {
    const listed = await list(project(1), project(2, { creator }))
    expect(listed).toMatchObject({ ids: [1], coverage: 'since', unopened: 1 })
  })
})

describe('listing', () => {
  it('shows a new version for each thing the index tells, and only then', async () => {
    const versionOf = async (values: Record<string, unknown> = {}) =>
      (await list(project(1, values))).refs[0].versionKey
    const before = await versionOf()
    expect(await versionOf({ agentConfig: {} })).toBe(before)
    for (const change of [
      { name: 'Boats' },
      { description: 'All of them' },
      { itemCount: 1 },
      { updateTime: '2026-03-03T09:00:00Z' },
      { items: [page('a')] },
      { items: [{ itemType: 'TEXT', description: 'A note' }] },
    ]) {
      expect(await versionOf(change)).not.toBe(before)
    }
  })

  it('counts a project it could not make out, and takes none for gone', async () => {
    expect(await list(project(1), { name: 'No ID' })).toMatchObject({
      ids: [1],
      coverage: 'since',
      unopened: 1,
    })
  })
})

describe('a long listing', () => {
  const many = Array.from({ length: 45 }, (_, index) => project(45 - index))
  const idsOf = ({ refs }: { refs: { externalId: string }[] }) =>
    refs.map(({ externalId }) => Number(externalId.split('/')[1]))

  it('comes in pages that another worker can go on from, and counts what is in doubt once', async () => {
    glean.collections = [...many, project(50, { creator: undefined })]
    const first = await openSession().discover('project', {})
    expect(glean.restCalls.filter((call) => call.endsWith('getcollection'))).toHaveLength(20)
    const other = openSession()
    const second = await other.discover('project', { cursor: first.nextCursor })
    const third = await other.discover('project', { cursor: second.nextCursor })
    expect([first, second, third].flatMap(idsOf)).toEqual(many.map(({ id }) => id).reverse())
    expect([first, second, third].map(({ hasMore, unopened }) => [hasMore, unopened])).toEqual([
      [true, 0],
      [true, 0],
      [false, 1],
    ])
    const lists = glean.restCalls.filter((call) => call.endsWith('listcollections'))
    expect(lists, 'once for each worker').toHaveLength(2)

    glean.collections = []
    const emptied = await openSession().discover('project', { cursor: first.nextCursor })
    expect(emptied, 'nothing is gone by an empty answer').toMatchObject({ coverage: 'since' })
  })
})

describe('reading', () => {
  it('gives everything in it, in Glean’s order', async () => {
    const { name, description, items, missing } = await itemOf({
      name: 'Boats',
      description: 'All of them',
      itemCount: 4,
      items: [
        page('Plan', { description: 'Start here' }),
        { itemType: 'TEXT', name: 'Remember', description: 'Paint it blue' },
        {
          itemType: 'DOCUMENT',
          url: 'https://drive.example/1',
          document: { title: 'Costs', datasource: 'GDRIVE' },
        },
        {
          itemType: 'COLLECTION',
          url: 'https://g.example/2',
          collection: { id: 2, name: 'Sails' },
        },
        { itemType: 'LATER', url: 'https://wiki.acme.example/nameless' },
      ],
    })
    expect({ name, description, missing }).toEqual({
      name: 'Boats',
      description: 'All of them',
      missing: 0,
    })
    const link = { isNote: false, description: undefined, source: undefined }
    expect(items).toEqual([
      { ...link, title: 'Plan', url: 'https://wiki.acme.example/Plan', description: 'Start here' },
      { ...link, isNote: true, title: 'Remember', url: undefined, description: 'Paint it blue' },
      { ...link, title: 'Costs', url: 'https://drive.example/1', source: 'GDRIVE' },
      { ...link, title: 'Sails', url: 'https://g.example/2', source: 'COLLECTIONS' },
      { ...link, title: undefined, url: 'https://wiki.acme.example/nameless' },
    ])
  })

  it('says how many Glean did not give, notes of text aside', async () => {
    const note = { itemType: 'TEXT', name: 'A note' }
    const missing = async (itemCount: number | undefined, ...items: unknown[]) =>
      (await itemOf({ itemCount, items })).missing
    expect(await missing(3, page('a'), note, note)).toBe(2)
    expect(await missing(2, page('a'), { itemType: 'DOCUMENT' }), 'one that says nothing').toBe(1)
    expect(await missing(1, page('a'), { itemType: 'TEXT' }), 'a blank note').toBe(0)
    expect(await missing(undefined, page('a'), 'odd'), 'one it could not make out').toBe(1)
    expect(await missing(undefined, page('a'), note), 'no count').toBe(0)
    expect(await missing(undefined), 'nothing in it').toBe(0)
  })

  it('is refused when Glean gives none of what it counts, and due again once it does', async () => {
    expect(await read({ itemCount: 1 })).toMatchObject({ status: 'unreadable' })
    const versions = [(await list(project(1, { itemCount: 1 }))).refs[0].versionKey]
    versions.push((await list(project(1, { itemCount: 1, items: [page('a')] }))).refs[0].versionKey)
    expect(new Set(versions).size).toBe(2)
  })

  it('waits by itself when Glean fails on it, with the others listed', async () => {
    glean.collections = [project(1), project(2)]
    glean.restStatus = (_, id) => (id === 2 ? 500 : undefined)
    const session = openSession()
    const { refs } = await session.discover('project', {})
    expect(refs).toHaveLength(2)
    expect(await session.read(refs[0])).toMatchObject({ status: 'ok' })
    glean.restStatus = () => undefined
    expect(await session.read(refs[1])).toMatchObject({ status: 'ok' })
  })

  it('is read again when it comes with less than was listed, but not when that is all', async () => {
    const whole = project(1, { itemCount: 2, items: [page('a'), page('b')] })
    glean.collections = [whole]
    const session = openSession()
    const { refs } = await session.discover('project', {})
    glean.collections = [{ ...whole, items: [page('a')] }]
    await expect(session.read(refs[0])).rejects.toThrow('not answering')
    glean.collections = [{ ...whole, items: [] }]
    await expect(session.read(refs[0])).rejects.toThrow('not answering')
    glean.collections = [{ ...whole, items: [page('a')] }]
    const again = await session.discover('project', {})
    expect(await session.read(again.refs[0])).toMatchObject({ item: { missing: 1 } })
  })

  it('cannot be read at all where Glean does not offer it', async () => {
    const readable = async () => (await openSession().probe()).readable.project
    expect(await readable()).toEqual({ ok: true })
    glean.restStatus = (path) => (path.includes('listcollections') ? 404 : undefined)
    expect(await readable()).toEqual({
      ok: false,
      reason: 'toolset_disabled',
      detail: expect.stringContaining('listcollections'),
    })
  })

  it('never reads the project another company’s Glean has under the same number', async () => {
    glean.collections = [project(1)]
    const session = openSession()
    const { refs } = await session.discover('project', {})
    const ref = { ...refs[0], externalId: 'other.example/1' }
    expect(await session.read(ref)).toMatchObject({ status: 'unreadable' })
  })

  it('tells a project that is gone from one Glean does not open', async () => {
    glean.collections = [project(1)]
    const session = openSession()
    const { refs } = await session.discover('project', {})
    glean.collections = []
    expect(await session.read(refs[0])).toEqual({ status: 'gone' })
    glean.restStatus = () => 404
    expect(await session.read(refs[0]), 'no such endpoint').toMatchObject({
      status: 'unreadable',
      reason: 'toolset_disabled',
    })
  })
})
