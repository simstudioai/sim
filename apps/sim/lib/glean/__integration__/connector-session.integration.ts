/** The session end to end: its probe, listings that are not whole, failures on the way to Glean, and pacing. */
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { describe, expect, it } from 'vitest'
import { createStorageAdapter } from '@/lib/core/rate-limiter/storage/factory'
import {
  glean,
  id,
  NOTES,
  notesPart,
  once,
  openSession,
  openSessions,
  paper,
  SUMMARY,
  summaryPart,
  tokensFrom,
  transcript,
  useFakeGlean,
} from '@/lib/glean/__integration__/connector.test-helpers'
import { toolText } from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { waitForGleanCapacity } from '@/lib/glean/pacing'
import { createGleanSession } from '@/lib/glean/session'
import { getRetryAfterMs } from '@/lib/knowledge/documents/utils'

useFakeGlean()

describe('probe', () => {
  it('names the caller and says which kinds can be read, and why the rest cannot', async () => {
    const capabilities = await openSession().probe()

    expect(capabilities.person).toEqual({
      gleanPersonId: 'robin@acme.example',
      email: 'Robin@acme.example',
      name: 'Robin Vale',
    })
    expect(capabilities.readable.meeting).toEqual({ ok: true })
    expect(capabilities.readable.artifact).toEqual({ ok: true })
    expect(capabilities.readable.chat).toEqual({ ok: true })

    glean.tools = ['search', 'memory_schema']
    const limited = await openSession().probe()
    expect(limited.readable.meeting).toEqual({
      ok: false,
      reason: 'toolset_disabled',
      detail: expect.stringContaining('read_document'),
    })
  })

  it.each([['mcp'], ['MCP']])(
    'reads meetings and documents on the %s permission alone, and names what the rest lack',
    async (scope) => {
      const granted = (grantedScopes: string[]) => ({
        ...tokensFrom(),
        getToken: async () => ({ ...(await tokensFrom().getToken()), grantedScopes }),
      })
      const { readable } = await openSession(granted([scope])).probe()

      expect([readable.meeting, readable.artifact]).toEqual([{ ok: true }, { ok: true }])
      for (const [kind, permission] of [
        ['go_link', 'shortcuts'],
        ['project', 'collections'],
        ['agent', 'agents'],
      ] as const) {
        expect(readable[kind]).toEqual({
          ok: false,
          reason: 'missing_scope',
          detail: expect.stringContaining(permission),
        })
      }

      const full = await openSession(granted([scope, 'Shortcuts'])).probe()
      expect(full.readable.go_link).toEqual({ ok: true })
    }
  )

  it('names the missing scope before asking Glean for anything', async () => {
    const tokens = tokensFrom()
    const session = openSession({
      ...tokens,
      getToken: async () => ({ ...(await tokens.getToken()), grantedScopes: ['search'] }),
    })

    await expect(session.probe()).rejects.toMatchObject({ reason: 'missing_scope' })
    expect(glean.requests).toEqual([])
  })
})

describe('a listing that is not whole', () => {
  const search = (answer: string) => glean.overrides.set('search', () => toolText(answer))

  it('is refused when a source failed', async () => {
    search(
      '## Search Notices\n\nNo results found.\n\n---\nfederatedSearchErrors[1]{datasource,statusCode}:\n  artifacts,500'
    )

    await expect(openSession().discover('artifact', {})).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
    await expect(openSession().discover('meeting', {})).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
  })

  it('is refused when the source of the transcripts failed, and not for any other', async () => {
    const failing = (source: string) =>
      glean.overrides.set('search', (args) =>
        args.dynamic_search_result_filters === 'app:meetingnotes'
          ? {
              content: [
                {
                  type: 'text',
                  text: `No results found.\n\n---\nfederatedSearchErrors[1]{datasource,statusCode}:\n  ${source},500`,
                },
              ],
            }
          : undefined
      )
    glean.artifacts = [notesPart()]

    failing('gdrive')
    expect((await openSession().discover('meeting', {})).refs).toHaveLength(1)
    failing('scribe')
    await expect(openSession().discover('meeting', {})).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
  })

  it('is refused when a transcript is missing from the answer that should have it', async () => {
    glean.artifacts = [summaryPart(), notesPart()]
    glean.transcripts = [transcript([SUMMARY, NOTES])]
    glean.overrides.set('read_document', () => toolText('documents[0]:'))

    await expect(openSession().discover('meeting', {})).rejects.toMatchObject({
      detail: 'read_document: url',
    })
  })

  it('is refused when the page Glean promised comes back empty', async () => {
    glean.pageSize = 1
    glean.artifacts = [paper('1'), paper('2')]
    const session = openSession()
    const first = await session.discover('artifact', {})
    glean.artifacts = []

    await expect(session.discover('artifact', { cursor: first.nextCursor })).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
  })

  it('is refused when Glean keeps handing back the same cursor', async () => {
    glean.artifacts = [paper('1'), paper('2')]
    glean.pageSize = 1
    const session = openSession()
    const first = await session.discover('artifact', {})
    glean.overrides.set('search', () => ({
      content: [
        {
          type: 'text',
          text: `# Search Results (1 found, more available)\n\n_More results available. Call again with cursor="c1" to fetch the next page._\n\n---\n\n## 1. Paper\n**Source:** artifacts • **Updated:** 2026-03-02T10:00:00Z\n**Link:** ${glean.link(id('1'))}`,
        },
      ],
    }))

    await expect(session.discover('artifact', { cursor: first.nextCursor })).rejects.toMatchObject({
      reason: 'unexpected_shape',
      detail: 'search: cursor',
    })
  })
})

describe('failures on the way to Glean', () => {
  it('waits as long as a 429 says, and holds back the person’s other sessions too', async () => {
    glean.artifacts = [paper('1')]
    const userId = generateId()
    const [session, other] = [openSession(undefined, userId), openSession(undefined, userId)]
    await Promise.all([session.probe(), other.probe()])
    glean.requests = []
    glean.scripted = [once({ status: 429, headers: { 'retry-after': '2' } })]

    const listing = session.discover('artifact', {})
    const pauseKey = `glean:person:${new URL(glean.origin).host}:${userId}:pause`
    await expect.poll(() => createStorageAdapter().getCooldownUntil(pauseKey)).not.toBeNull()
    const refusedAt = glean.requests[0].at
    const [{ refs }] = await Promise.all([listing, other.discover('artifact', {})])

    expect(refs).toHaveLength(1)
    const later = glean.requests.slice(1)
    expect(later.length).toBeGreaterThanOrEqual(2)
    expect(Math.min(...later.map(({ at }) => at)) - refusedAt).toBeGreaterThan(1_900)
  })

  it('gives up on a 429 that asks for longer than a request may take, and says for how long', async () => {
    const session = openSession()
    await session.probe()
    glean.scripted = [once({ status: 429, headers: { 'retry-after': '600' } })]

    const error = await session.discover('artifact', {}).catch((thrown: unknown) => thrown)
    expect(error).toMatchObject({ category: 'rate_limit', status: 429 })
    expect(getRetryAfterMs(error)).toBe(600_000)
  })

  it('tries again after a 500 and after a reply that breaks off', async () => {
    glean.artifacts = [paper('1')]
    const session = openSession()
    await session.probe()
    glean.scripted = [
      once({ status: 500 }),
      once('drop'),
      once({ status: 200, headers: { 'content-type': 'text/event-stream' } }),
    ]

    expect((await session.discover('artifact', {})).refs).toHaveLength(1)
  })

  it('reads a reply whose event is split over several lines', async () => {
    glean.artifacts = [paper('1')]
    glean.splitReplies = true

    expect((await openSession().discover('artifact', {})).refs).toHaveLength(1)
  })

  it('refreshes once when the token is refused', async () => {
    glean.token = 'token-2'
    // A spent allowance on the same answer does not make it throttling.
    glean.scripted = [() => ({ status: 401, headers: { 'retry-after': '60' } })]
    let refreshed = 0
    const tokens = tokensFrom()
    const session = openSession({
      getToken: async () => (refreshed ? tokens.refreshToken('') : tokens.getToken()),
      refreshToken: async (rejected) => {
        refreshed++
        expect(rejected).toBe('token-1')
        return tokens.refreshToken(rejected)
      },
    })

    await session.probe()
    expect(refreshed).toBe(1)
  })

  it('reports a refused new token as a sign-in problem, without trying on', async () => {
    glean.token = 'another'

    await expect(openSession().probe()).rejects.toMatchObject({
      category: 'authorization',
      status: 401,
    })
    expect(glean.requests.map(({ token }) => token)).toEqual(['token-1', 'token-2'])
  })

  it('passes on what the token source throws, unchanged', async () => {
    class SignInLost extends Error {}
    const outage = Object.assign(new Error('fetch failed'), { code: 'ECONNREFUSED' })
    const failing = (error: Error) => async () => {
      throw error
    }

    const lost = new SignInLost()
    await expect(openSession(tokensFrom({ getToken: failing(lost) })).probe()).rejects.toBe(lost)

    glean.token = 'another'
    const garbled = new SyntaxError('Unexpected token <')
    for (const error of [lost, outage, garbled]) {
      const session = openSession(tokensFrom({ refreshToken: failing(error) }))
      await expect(session.probe()).rejects.toBe(error)
    }
  })

  it('names a tool whose reply is not a tool’s reply', async () => {
    glean.overrides.set('search', () => ({ content: 'nothing like it' }))

    await expect(openSession().discover('artifact', {})).rejects.toMatchObject({
      reason: 'unexpected_shape',
      detail: expect.stringContaining('search'),
    })
  })

  it('calls a 403 a missing scope', async () => {
    const session = openSession()
    await session.probe()
    glean.scripted = [once({ status: 403 })]

    await expect(session.discover('artifact', {})).rejects.toMatchObject({
      reason: 'missing_scope',
    })
  })

  it('sends the token to no other origin', async () => {
    const tokens = tokensFrom()
    const session = openSession({
      ...tokens,
      getToken: async () => ({
        ...(await tokens.getToken()),
        backendOrigin: 'https://acme-be.glean.com',
      }),
    })

    await expect(session.probe()).rejects.toMatchObject({ category: 'source_unavailable' })
    expect(glean.requests).toEqual([])
  })

  it('opens another MCP session when Glean ends the first', async () => {
    glean.artifacts = [paper('1')]
    const session = openSession()
    await session.probe()
    glean.endSessions()

    expect((await session.discover('artifact', {})).refs).toHaveLength(1)
  })

  it('reads a plain JSON reply as well as a stream', async () => {
    glean.eventStream = false
    glean.artifacts = [paper('1')]

    expect((await openSession().discover('artifact', {})).refs).toHaveLength(1)
  })
})

describe('pacing', () => {
  const person = () => [generateId()]
  const crowd = () => Array.from({ length: 40 }, () => generateId())

  /**
   * How long it takes to admit one request more than a second allows. A slow machine can only make
   * it longer. It starts between two refills of a full bucket, when the next one comes early and
   * more requests fit in a second than from a new bucket.
   */
  async function timeToAdmit(count: number, search: boolean, userIds: string[], refillMs: number) {
    const tenant = generateId()
    const admit = (index: number) =>
      waitForGleanCapacity(
        { tenant, userId: userIds[index % userIds.length] },
        { search, signal: new AbortController().signal, deadlineAt: Date.now() + 20_000 }
      )
    await admit(0)
    await sleep(refillMs * 1.4)
    const startedAt = Date.now()
    await Promise.all(Array.from({ length: count }, (_, index) => admit(index)))
    return Date.now() - startedAt
  }

  it.each([
    ['25 requests a second to one person', 26, false, person, 50],
    ['4 searches a second to one person', 5, true, person, 334],
    ['100 requests a second to a tenant', 101, false, crowd, 100],
  ])('allows no more than %s', async (_name, count, search, people, refillMs) => {
    expect(await timeToAdmit(count, search, people(), refillMs)).toBeGreaterThanOrEqual(1_000)
  })

  it('paces the searches a session sends', async () => {
    const userId = generateId()
    const sessions = [openSession(undefined, userId), openSession(undefined, userId)]
    const startedAt = Date.now()
    await Promise.all(
      sessions.flatMap((session) => [1, 2, 3].map(() => session.discover('artifact', {})))
    )

    expect(glean.callsTo('search')).toHaveLength(6)
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1_000)
  })

  it('stops what it is waiting for when its signal ends', async () => {
    const controller = new AbortController()
    const session = createGleanSession({
      scope: 'person',
      tokens: tokensFrom(),
      userId: generateId(),
      signal: controller.signal,
    })
    openSessions.push(session)
    await session.probe()
    glean.scripted = [once({ status: 429, headers: { 'retry-after': '60' } })]

    const sentBefore = glean.requests.length
    const listing = session.discover('artifact', {})
    await expect.poll(() => glean.requests.length).toBeGreaterThan(sentBefore)
    controller.abort(new Error('Run paused'))
    await expect(listing).rejects.toThrow('Run paused')
  })

  it('fails as throttled when the wait is longer than the request may take', async () => {
    const requester = { tenant: generateId(), userId: generateId() }
    const signal = new AbortController().signal
    const search = (budgetMs: number) =>
      waitForGleanCapacity(requester, { search: true, signal, deadlineAt: Date.now() + budgetMs })

    await search(20_000)
    await expect(search(100)).rejects.toMatchObject({ category: 'rate_limit' })
  })
})
