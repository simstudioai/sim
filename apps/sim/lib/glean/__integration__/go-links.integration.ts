/**
 * Go links read through a real session over HTTP, with real Redis, from a local server that answers
 * as Glean's REST API does.
 */
import type { SourceImportScope } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  FakeGlean,
  FOR_EVERYONE,
  shortcut,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { createGleanSession } from '@/lib/glean/session'
import type { GleanTokens } from '@/lib/glean/token'
import type { GleanDiscoverResult, GleanItemRef } from '@/lib/glean/types'

const ME = 'robin@acme.example'
const OTHER = 'kim@acme.example'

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

function tokensFrom(overrides: Partial<GleanTokens> = {}): GleanTokens {
  const token = (accessToken: string) => ({
    accessToken,
    grantedScopes: ['mcp', 'shortcuts'],
    backendOrigin: glean.origin,
    mcpServerUrl: `${glean.origin}/mcp/default`,
  })
  return {
    getToken: async () => token('token-1'),
    refreshToken: async () => token('token-2'),
    ...overrides,
  }
}

function openSession(tokens = tokensFrom(), scope: SourceImportScope = 'person') {
  const session = createGleanSession({
    tokens,
    userId: generateId(),
    signal: new AbortController().signal,
    scope,
  })
  open.push(session)
  return session
}

type Session = ReturnType<typeof openSession>

async function listAll(session: Session): Promise<GleanDiscoverResult[]> {
  const pages: GleanDiscoverResult[] = []
  let cursor: string | undefined
  do {
    const page = await session.discover('go_link', { cursor })
    pages.push(page)
    cursor = page.nextCursor
  } while (cursor)
  return pages
}

const refsOf = (pages: GleanDiscoverResult[]) => pages.flatMap(({ refs }) => refs)
const idOf = (id: number) => `${new URL(glean.origin).host}/${id}`
const refTo = (id: number): GleanItemRef => ({
  kind: 'go_link',
  externalId: idOf(id),
  versionKey: 'v',
  title: 'go/x',
  ownedByCaller: true,
})
const restCalls = () => glean.requests.filter(({ label }) => label === 'POST').length

const mine = (count: number, from = 1) =>
  Array.from({ length: count }, (_, index) =>
    shortcut(from + index, `link-${from + index}`, ME, { unlisted: true })
  )

describe('whose import it reads for', () => {
  const everySort = () => [
    shortcut(1, 'my-unlisted', 'ROBIN@acme.example', { unlisted: true }),
    shortcut(2, 'my-listed', ME, FOR_EVERYONE),
    shortcut(3, 'their-unlisted', OTHER, { unlisted: true, ...FOR_EVERYONE }),
    shortcut(4, 'their-listed', OTHER),
    shortcut(5, 'nobody-listed', null, { unlisted: false }),
    shortcut(6, 'nobody-unlisted', null, { unlisted: true }),
  ]

  it('gives a person the unlisted links they made, and no other', async () => {
    glean.shortcuts = everySort().slice(0, 5)
    const session = openSession()
    const refs = refsOf(await listAll(session))
    expect(refs.map(({ title, ownedByCaller }) => [title, ownedByCaller])).toEqual([
      ['go/my-unlisted', true],
    ])
    expect(await session.read(refTo(2))).toEqual({ status: 'gone' })
  })

  it('gives the organization nothing of another kind, which would be the admin’s own', async () => {
    const session = openSession(tokensFrom(), 'organization')
    const { readable } = await session.probe()
    expect([readable.meeting.ok, readable.artifact.ok, readable.go_link.ok]).toEqual([
      false,
      false,
      true,
    ])
    await expect(session.discover('meeting', {})).rejects.toThrow('cannot have')
  })

  it('gives the organization every listed link, and nothing of an unlisted one', async () => {
    glean.shortcuts = everySort()
    const session = openSession(tokensFrom(), 'organization')
    const pages = await listAll(session)
    expect(refsOf(pages).map(({ title, ownedByCaller }) => [title, ownedByCaller])).toEqual([
      ['go/my-listed', true],
      ['go/their-listed', false],
      ['go/nobody-listed', false],
    ])
    expect(JSON.stringify(pages)).not.toContain('unlisted')
    expect(pages[0].notImportable).toBeUndefined()
    for (const id of [1, 3, 6]) expect(await session.read(refTo(id))).toEqual({ status: 'gone' })
    expect(await session.read(refTo(4))).toMatchObject({ item: { ownerEmail: OTHER } })
  })
})

it('gives every link once over many pages, and reads them all from one listing', async () => {
  glean.shortcuts = mine(250)
  const session = openSession()
  const pages = await listAll(session)

  expect(pages.map(({ refs }) => refs.length)).toEqual([100, 100, 50])
  expect(pages.every(({ coverage }) => coverage === 'full')).toBe(true)
  const refs = refsOf(pages)
  expect(new Set(refs.map(({ externalId }) => externalId)).size).toBe(250)
  await Promise.all(refs.slice(0, 20).map((ref) => session.read(ref)))
  expect(restCalls()).toBe(3)
})

it('lists once for links read at the same moment by a session that listed nothing', async () => {
  glean.shortcuts = mine(3)
  const session = openSession()
  const results = await Promise.all([1, 2, 3].map((id) => session.read(refTo(id))))
  expect(results.map(({ status }) => status)).toEqual(['ok', 'ok', 'ok'])
  expect(restCalls()).toBe(1)
})

it('calls a link gone only after a whole listing', async () => {
  glean.shortcuts = mine(150)
  glean.shortcutsPage = (cursor) =>
    cursor ? { shortcuts: [], meta: { hasNextPage: true } } : undefined
  const session = openSession()
  await expect(session.read(refTo(140))).rejects.toThrow('not answering')

  glean.shortcutsPage = undefined
  expect(await session.read(refTo(140))).toMatchObject({ status: 'ok' })
  expect(await session.read(refTo(999))).toEqual({ status: 'gone' })
})

it('stops on a cursor that leads back to itself', async () => {
  glean.shortcutsPage = () => ({ shortcuts: mine(1), meta: { hasNextPage: true, cursor: '7' } })
  await expect(openSession().discover('go_link', {})).rejects.toThrow('meta.cursor')
})

it('has a listing begun by another session started over, since it may have changed', async () => {
  glean.shortcuts = mine(150)
  const { nextCursor } = await openSession().discover('go_link', {})
  const refused = openSession().discover('go_link', { cursor: nextCursor })
  await expect(refused).rejects.toMatchObject({ category: 'request_rejected' })
})

it('goes on without a link it cannot make out, and then calls none gone', async () => {
  glean.shortcuts = [
    { ...shortcut(1, 'no-id', ME, { unlisted: true }), id: undefined },
    ...mine(1, 2),
    shortcut(3, 'odd-date', ME, { unlisted: true, createTime: 'yesterday' }),
  ]
  const session = openSession()
  const [page] = await listAll(session)
  expect(page.refs.map(({ title }) => title)).toEqual(['go/link-2', 'go/odd-date'])
  expect(page.coverage).toBe('since')
  expect(await session.read(refTo(9))).toMatchObject({ status: 'unreadable' })

  /** Someone else's is dropped whatever it looks like, so it takes nothing from the person's. */
  const theirs = { ...shortcut(1, 'theirs', OTHER), id: undefined }
  glean.shortcuts = [theirs, theirs, ...mine(1, 2)]
  expect((await listAll(openSession()))[0].coverage).toBe('full')
})

it('says a listing is not whole when an unlisted link does not say whose it is', async () => {
  glean.shortcuts = [...mine(1), shortcut(2, 'nobody-unlisted', null, { unlisted: true })]
  const session = openSession()
  const [page] = await listAll(session)
  expect(page.refs.map(({ title }) => title)).toEqual(['go/link-1'])
  expect(page.coverage).toBe('since')
  expect(await session.read(refTo(2))).toMatchObject({ status: 'unreadable' })
  const ofOrganization = openSession(tokensFrom(), 'organization')
  expect((await listAll(ofOrganization))[0].coverage).toBe('full')
})

it('calls no link gone that a deletion moved off the page still to be read', async () => {
  const links = mine(150)
  glean.shortcuts = links
  glean.shortcutsPage = (cursor) => {
    if (cursor) glean.shortcuts = links.slice(1)
    return undefined
  }
  const session = openSession()
  const pages = await listAll(session)
  const refs = refsOf(pages)
  expect(refs.map(({ externalId }) => externalId)).not.toContain(idOf(101))
  expect(pages.map(({ coverage }) => coverage)).toEqual(['since', 'since'])
  expect(await session.read(refTo(101))).toMatchObject({ status: 'unreadable' })
})

it('refuses a tenant the sign-in moves to while it is being read', async () => {
  const elsewhere = new FakeGlean()
  await elsewhere.start()
  open.push({ close: () => elsewhere.stop() })
  elsewhere.shortcuts = mine(1)
  glean.shortcuts = mine(1)
  const tokens = tokensFrom()
  let hasMoved = false
  const moving = tokensFrom({
    getToken: async () => {
      const token = await tokens.getToken()
      return hasMoved ? { ...token, backendOrigin: elsewhere.origin } : token
    },
  })
  const session = openSession(moving)
  await session.probe()
  hasMoved = true
  await expect(session.discover('go_link', {})).rejects.toThrow('registration changed')
  expect(elsewhere.requests).toEqual([])
})

it('changes a link’s version with what Sim keeps of it and nothing else', async () => {
  const versionOf = async (values: Record<string, unknown>) => {
    glean.shortcuts = [shortcut(1, 'plan', ME, { unlisted: true, ...values })]
    return refsOf(await listAll(openSession()))[0].versionKey
  }
  const before = await versionOf({})
  expect(await versionOf({ updateTime: '2026-02-01T00:00:00Z', favoriteInfo: { count: 4 } })).toBe(
    before
  )
  const changes = [
    { inputAlias: 'Plan' },
    { destinationUrl: 'https://other.example' },
    { urlTemplate: 'https://other.example/{*}' },
    { description: 'New' },
    { createTime: '2025-05-01T08:00:00Z' },
    FOR_EVERYONE,
  ]
  const versions = new Set([before])
  for (const change of changes) versions.add(await versionOf(change))
  expect(versions.size).toBe(changes.length + 1)
})

it('refuses only the link whose destination Glean left out', async () => {
  glean.shortcuts = [
    shortcut(1, 'empty', ME, { unlisted: true, destinationUrl: undefined }),
    ...mine(1, 2),
  ]
  const session = openSession()
  expect(await session.read(refTo(1))).toMatchObject({
    status: 'unreadable',
    reason: 'unexpected_shape',
  })
  expect(await session.read(refTo(2))).toMatchObject({ status: 'ok' })
})

it.each([
  [403, 'missing_scope'],
  [404, 'toolset_disabled'],
])(
  'says that links cannot be read when Glean answers %i, and not for an outage',
  async (status, reason) => {
    const unsaid = tokensFrom({
      getToken: async () => ({ ...(await tokensFrom().getToken()), grantedScopes: null }),
    })
    glean.shortcutsStatus = status
    expect((await openSession(unsaid).probe()).readable.go_link).toEqual({
      ok: false,
      reason,
      detail: expect.any(String),
    })
    glean.shortcutsStatus = 400
    expect((await openSession(unsaid).probe()).readable.go_link).toEqual({ ok: true })
  }
)

describe('the sign-in', () => {
  it('is refreshed once when Glean refuses it', async () => {
    glean.shortcuts = mine(1)
    glean.token = 'token-2'
    let current = 'token-1'
    const tokens = tokensFrom()
    const refreshing = tokensFrom({
      getToken: async () => ({
        ...(await tokens.getToken()),
        accessToken: current,
      }),
      refreshToken: async () => {
        current = 'token-2'
        return tokens.refreshToken('')
      },
    })
    expect(refsOf(await listAll(openSession(refreshing)))).toHaveLength(1)
  })

  it('passes on what the token source says when it can no longer refresh', async () => {
    class SignInAgain extends Error {}
    const session = openSession(
      tokensFrom({
        refreshToken: async () => {
          throw new SignInAgain()
        },
      })
    )
    await session.probe()
    glean.token = 'revoked'
    await expect(session.discover('go_link', {})).rejects.toBeInstanceOf(SignInAgain)
  })
})

it('tries a page again when its reply breaks off', async () => {
  glean.shortcuts = mine(2)
  const session = openSession()
  await session.probe()
  glean.scripted = [(label) => (label === 'POST' ? 'drop' : undefined)]
  expect(refsOf(await listAll(session))).toHaveLength(2)
})
