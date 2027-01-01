import { createDeferred, type Deferred, flushMacrotask } from '@sim/testing'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { previewConfluence, readAtlassian, searchAtlassian } from '@/lib/knowledge/live/atlassian'
import { NATIVE_SEARCH_REQUEST_BUDGET, NativeSearchError } from '@/lib/knowledge/live/http'
import { createPolicyVerifier } from '@/lib/knowledge/live/policy'
import { defaultLiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
import type { NativeClient } from '@/lib/knowledge/live/types'

const SITE = { id: 'cloud', url: 'https://acme.atlassian.net' }

/** Answers only the paths a test names, so a read through the v1 content API fails loudly. */
function client(rows: Record<string, unknown>): NativeClient & { json: ReturnType<typeof vi.fn> } {
  return {
    json: vi.fn(async (path: string) => {
      if (path === '/oauth/token/accessible-resources') return [SITE]
      if (!(path in rows)) throw new Error(`Unexpected request: ${path}`)
      return rows[path]
    }),
    text: vi.fn(),
    bytes: vi.fn(),
  }
}

const v2 = '/ex/confluence/cloud/wiki/api/v2'

describe('Confluence live documents', () => {
  it('reads pages and blog posts through v2, which needs only the granular read scopes', async () => {
    const api = client({
      [`${v2}/pages/123`]: {
        id: '123',
        title: 'Runbook',
        body: { view: { value: '<p>Restart the <b>ingest</b> worker.</p>' } },
        version: { createdAt: '2026-09-18T04:50:29.778Z' },
        _links: { webui: '/spaces/ENG/pages/123/Runbook' },
      },
      [`${v2}/blogposts/9`]: {
        id: '9',
        title: 'Release notes',
        body: { view: { value: '<p>Shipped search.</p>' } },
        version: { createdAt: '2026-09-20T00:00:00.000Z' },
        _links: { webui: '/spaces/ENG/blog/9' },
      },
    })
    await expect(readAtlassian(api, 'confluence', '123', 'cloud', 'page')).resolves.toMatchObject({
      id: '123',
      kind: 'page',
      title: 'Runbook',
      content: expect.stringContaining('Restart the ingest worker.'),
      url: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Runbook',
      modifiedAt: '2026-09-18T04:50:29.778Z',
    })
    await expect(readAtlassian(api, 'confluence', '9', 'cloud', 'blogpost')).resolves.toMatchObject(
      {
        kind: 'blogpost',
        content: expect.stringContaining('Shipped search.'),
      }
    )
  })

  it('reads a legacy reference without a kind as a blog post when no page has that id', async () => {
    const api: NativeClient = {
      json: vi.fn(async (path: string) => {
        if (path === '/oauth/token/accessible-resources') return [SITE]
        if (path === `${v2}/blogposts/9`)
          return { id: '9', title: 'Release notes', body: { view: { value: '<p>Shipped.</p>' } } }
        throw new NativeSearchError('unavailable', 'Provider request failed (404).', undefined, 404)
      }),
      text: vi.fn(),
      bytes: vi.fn(),
    }
    await expect(readAtlassian(api, 'confluence', '9', 'cloud')).resolves.toMatchObject({
      kind: 'blogpost',
      content: expect.stringContaining('Shipped.'),
    })
  })

  it('keeps a legacy reference page failure that is not a missing page', async () => {
    const failure = new NativeSearchError(
      'unavailable',
      'Provider request failed (500).',
      undefined,
      500
    )
    const api: NativeClient = {
      json: vi.fn(async (path: string) => {
        if (path === '/oauth/token/accessible-resources') return [SITE]
        if (path === `${v2}/pages/9`) throw failure
        throw new Error(`Unexpected request: ${path}`)
      }),
      text: vi.fn(),
      bytes: vi.fn(),
    }
    await expect(readAtlassian(api, 'confluence', '9', 'cloud')).rejects.toBe(failure)
  })

  it('reads a space result as its homepage, keeping the space as the document', async () => {
    const api = client({
      [`${v2}/spaces`]: {
        results: [{ id: '7', key: 'ENG', name: 'Engineering', homepageId: '55' }],
      },
      [`${v2}/pages/55`]: {
        id: '55',
        title: 'Engineering Home',
        body: { view: { value: '<p>Team charter.</p>' } },
        _links: { webui: '/spaces/ENG/overview' },
      },
    })
    await expect(readAtlassian(api, 'confluence', 'ENG', 'cloud', 'space')).resolves.toMatchObject({
      id: 'ENG',
      kind: 'space',
      title: 'Engineering',
      content: expect.stringContaining('Team charter.'),
    })
  })

  it('records whether a search result is a page, blog post, or space so its read picks the endpoint', async () => {
    const api = client({
      '/ex/confluence/cloud/wiki/rest/api/search': {
        results: [
          {
            content: {
              id: '123',
              type: 'page',
              space: { key: 'ENG' },
              title: 'Runbook',
              _links: { webui: '/spaces/ENG/pages/123' },
            },
          },
          {
            content: {
              id: '9',
              type: 'blogpost',
              title: 'Release notes',
              _links: { webui: '/spaces/ENG/blog/9' },
            },
          },
          {
            entityType: 'space',
            title: 'Engineering',
            url: '/spaces/ENG',
            space: { key: 'ENG', name: 'Engineering' },
          },
        ],
        _links: {},
      },
    })
    const page = await searchAtlassian(api, 'confluence', {
      query: 'runbook',
      limit: 10,
      scopes: [],
    })
    expect(page.documents.map(({ id, kind }) => ({ id, kind }))).toEqual([
      { id: '123', kind: 'page' },
      { id: '9', kind: 'blogpost' },
      { id: 'ENG', kind: 'space' },
    ])
    expect(page.documents[2]?.url).toBe('https://acme.atlassian.net/wiki/spaces/ENG')
    expect(page.documents[0]?.accessMetadata).toEqual({ spaceKey: 'ENG' })
    expect(page.documents[2]?.accessMetadata).toEqual({ spaceKey: 'ENG' })
  })

  it('drops native CQL matches that the page and blog post reads cannot open, as filtered rather than missed', async () => {
    const api = client({
      '/ex/confluence/cloud/wiki/rest/api/search': {
        results: [
          { content: { id: '123', type: 'page', title: 'Runbook' } },
          { content: { id: '77', type: 'attachment', title: 'diagram.png' } },
          { content: { id: '78', type: 'comment', title: 'Re: Runbook' } },
          { content: { id: '79', type: 'whiteboard', title: 'Planning' } },
          { content: { id: '80', type: 'folder', title: 'Archive' } },
        ],
        _links: {},
      },
    })
    const page = await searchAtlassian(api, 'confluence', {
      query: '',
      native: { provider: 'confluence', query: 'title ~ "runbook"' },
      limit: 10,
      scopes: [],
    })
    expect(page.documents.map(({ id, kind }) => ({ id, kind }))).toEqual([
      { id: '123', kind: 'page' },
    ])
    expect(page.message).toContain('cannot be read')
    expect(page.partial).toBe(false)
  })

  it('reports a page match it could not open as a coverage gap', async () => {
    const api = client({
      '/ex/confluence/cloud/wiki/rest/api/search': {
        results: [
          { content: { id: '123', type: 'page', title: 'Runbook' } },
          { content: { id: '', type: 'page', title: 'Runbook draft' } },
        ],
        _links: {},
      },
    })
    const page = await searchAtlassian(api, 'confluence', {
      query: '',
      native: { provider: 'confluence', query: 'title ~ "runbook"' },
      limit: 10,
      scopes: [],
    })
    expect(page.documents.map(({ id }) => id)).toEqual(['123'])
    expect(page.partial).toBe(true)
    expect(page.message ?? '').not.toContain('cannot be read')
  })

  it('keeps the search excerpt when a previewed page body has no text', async () => {
    const page = (value: string) =>
      client({ [`${v2}/pages/7`]: { id: '7', title: 'Diagram', body: { view: { value } } } })
    const document = {
      id: '7',
      kind: 'page',
      container: 'cloud',
      title: 'Diagram',
      url: '',
      content: '',
    }
    expect(await previewConfluence(page('<img src="x.png">'), document)).toBeUndefined()
    expect(await previewConfluence(page('<p>Rollout steps</p>'), document)).toBe('Rollout steps')
  })
})

describe('Jira any-term search', () => {
  const issues = {
    '/ex/jira/cloud/rest/api/3/search/jql': {
      issues: [
        { key: 'ENG-1', fields: { summary: 'Token creator role request' } },
        { key: 'ENG-2', fields: { summary: 'Role request form' } },
      ],
    },
  }
  const query = { query: 'glean token creator role request', limit: 25, scopes: [] }

  it('keeps only issues holding at least half the query terms', async () => {
    const page = await searchAtlassian(client(issues), 'jira', { ...query, textMatch: 'any' })
    expect(page.documents.map((document) => document.id)).toEqual(['ENG-1'])
  })

  it('counts only the summary and description, not the added status line', async () => {
    const api = client({
      '/ex/jira/cloud/rest/api/3/search/jql': {
        issues: [{ key: 'ENG-3', fields: { summary: 'Release update', status: { name: 'Open' } } }],
      },
    })
    const page = await searchAtlassian(api, 'jira', {
      query: 'release status update owner timeline',
      limit: 25,
      scopes: [],
      textMatch: 'any',
    })
    expect(page.documents).toEqual([])
  })

  it('keeps every issue an all-terms search returns', async () => {
    const page = await searchAtlassian(client(issues), 'jira', query)
    expect(page.documents.map((document) => document.id)).toEqual(['ENG-1', 'ENG-2'])
  })

  it('leaves a Confluence any-term search to its relevance ranking', async () => {
    const api = client({
      '/ex/confluence/cloud/wiki/rest/api/search': {
        results: [{ content: { id: '5', type: 'page', title: 'Role request form' } }],
        _links: {},
      },
    })
    const page = await searchAtlassian(api, 'confluence', { ...query, textMatch: 'any' })
    expect(page.documents.map((document) => document.id)).toEqual(['5'])
  })

  it('searches nothing for a Confluence query with no word left, which would list every page', async () => {
    const api = client({})
    const page = await searchAtlassian(api, 'confluence', { ...query, query: String.raw` :\ ` })
    expect(page.documents).toEqual([])
    expect(api.json).not.toHaveBeenCalled()
  })
})

describe('Jira selected-project search', () => {
  it('checks each hit by the project its search response named, without reading the issue', async () => {
    const json = vi.fn(async (path: string, options?: { body?: { fields?: string[] } }) => {
      if (path === '/oauth/token/accessible-resources') return [SITE]
      if (!path.endsWith('/search/jql')) throw new Error(`Unexpected request: ${path}`)
      const project = options?.body?.fields?.includes('project') ? { project: { key: 'ENG' } } : {}
      return { issues: [{ key: 'ENG-1', fields: { summary: 'Billing', ...project } }] }
    })
    const api: NativeClient = { json, text: vi.fn(), bytes: vi.fn() }
    const policy = (included: string[]) => ({
      ...defaultLiveSearchPolicy(),
      mode: 'selected' as const,
      included,
    })
    const page = await searchAtlassian(api, 'jira', {
      query: 'billing',
      limit: 25,
      scopes: [],
      policy: policy(['ENG']),
    })
    const [hit] = page.documents
    if (!hit) throw new Error('Expected a search hit')
    expect(
      await createPolicyVerifier('jira', policy(['ENG']), api, '')(hit, hit.accessMetadata)
    ).toBe(true)
    expect(
      await createPolicyVerifier('jira', policy(['HR']), api, '')(hit, hit.accessMetadata)
    ).toBe(false)
  })
})

describe('Atlassian query refusals', () => {
  /** Refuses every Jira search the way Jira refuses JQL it cannot run. */
  const refusing: NativeClient = {
    json: vi.fn(async (path: string) => {
      if (path === '/oauth/token/accessible-resources') return [SITE]
      throw new NativeSearchError('unavailable', 'Rejected (400).', undefined, 400)
    }),
    text: vi.fn(),
    bytes: vi.fn(),
  }

  it('records a refused native query as sent, with the scope Sim added', async () => {
    const policy = {
      ...defaultLiveSearchPolicy('jira'),
      mode: 'selected' as const,
      included: ['10042'],
    }
    await expect(
      searchAtlassian(refusing, 'jira', {
        query: '',
        limit: 25,
        scopes: [],
        native: { provider: 'jira', query: 'sprintt = 5' },
        policy,
      })
    ).rejects.toMatchObject({ refusedQuery: '(sprintt = 5) AND (project = "10042")' })
    await expect(
      searchAtlassian(refusing, 'jira', { query: 'release process', limit: 25, scopes: [] })
    ).rejects.toMatchObject({ refusedQuery: undefined })
  })
})

describe('Confluence plain search ranking', () => {
  const search = '/ex/confluence/cloud/wiki/rest/api/search'
  /** Answers the all-terms query with `exact` and the relevance query with `ranked`, or its failure. */
  function confluence(exact: { ids: string[]; more: boolean }, ranked: string[] | (() => never)) {
    const results = (ids: string[]) =>
      ids.map((id) => ({ content: { id, type: 'page', title: id } }))
    const json = vi.fn(async (path: string, options?: { query?: Record<string, string> }) => {
      if (path === '/oauth/token/accessible-resources') return [SITE]
      if (path !== search) throw new Error(`Unexpected request: ${path}`)
      if (options?.query?.cql?.includes('siteSearch ~'))
        return { results: results(typeof ranked === 'function' ? ranked() : ranked), _links: {} }
      return {
        results: results(exact.ids),
        _links: exact.more ? { next: `${search}?cursor=page-2` } : {},
      }
    })
    return { json, text: vi.fn(), bytes: vi.fn() } satisfies NativeClient
  }
  const query = { query: 'merge train service', limit: 2, scopes: [] }
  const overflowing = { ids: ['old-1', 'old-2'], more: true }

  it('ranks an all-terms match too large for one page with relevance search, as more results rather than a gap', async () => {
    const api = confluence(overflowing, ['best', 'next'])
    const page = await searchAtlassian(api, 'confluence', query)
    expect(page.documents.map((document) => document.id)).toEqual(['best', 'next'])
    expect(page.hasMore).toBe(true)
    expect(page.partial).toBe(false)
    expect(page.nextCursor).toBeUndefined()
  })

  it('still reports a page the all-terms search returned without an ID after relevance ranking', async () => {
    const api = confluence({ ids: ['old-1', ''], more: true }, ['best', 'next'])
    const page = await searchAtlassian(api, 'confluence', query)
    expect(page.documents.map((document) => document.id)).toEqual(['best', 'next'])
    expect(page.partial).toBe(true)
  })

  it.each([
    ['a provider refusal', new NativeSearchError('rate_limited', 'Rate limited.', 30)],
    ['a request timeout', new Error('Request timed out after 10000ms')],
  ])(
    'keeps the all-terms page and its cursor when relevance ranking fails on %s',
    async (_, failure) => {
      const api = confluence(overflowing, () => {
        throw failure
      })
      const page = await searchAtlassian(api, 'confluence', query)
      expect(page.documents.map((document) => document.id)).toEqual(['old-1', 'old-2'])
      expect(page.nextCursor).toBe('page-2')
      expect(page.partial).toBe(true)
    }
  )

  it.each([
    ['an Error', new Error('Caller stopped')],
    ['a string', 'AbortReason.UserStop'],
    ['a DOMException', new DOMException('Search cancelled', 'AbortError')],
  ])('propagates a cancellation whose reason is %s', async (_, reason) => {
    const caller = new AbortController()
    const api = confluence(overflowing, () => {
      caller.abort(reason)
      throw reason
    })
    await expect(
      searchAtlassian(api, 'confluence', { ...query, signal: caller.signal })
    ).rejects.toBe(reason)
  })

  it('keeps an all-terms match that fits on one page', async () => {
    const api = confluence({ ids: ['exact'], more: false }, ['loose'])
    const page = await searchAtlassian(api, 'confluence', query)
    expect(page.documents.map((document) => document.id)).toEqual(['exact'])
    expect(api.json).toHaveBeenCalledTimes(2)
  })

  it('keeps date order and native queries on the all-terms page', async () => {
    const dated = confluence({ ids: ['newest', 'older'], more: true }, ['best'])
    const byDate = await searchAtlassian(dated, 'confluence', {
      ...query,
      filters: { sortBy: 'newest' },
    })
    expect(byDate.documents.map((document) => document.id)).toEqual(['newest', 'older'])
    expect(byDate.nextCursor).toBe('page-2')
    const native = confluence({ ids: ['a', 'b'], more: true }, ['best'])
    const own = await searchAtlassian(native, 'confluence', {
      ...query,
      native: { provider: 'confluence', query: 'text ~ "merge train"' },
    })
    expect(own.documents.map((document) => document.id)).toEqual(['a', 'b'])
    expect(own.nextCursor).toBe('page-2')
  })
})

describe('Jira person filter', () => {
  const users = '/ex/jira/cloud/rest/api/3/user/search'
  const search = (api: NativeClient) =>
    searchAtlassian(api, 'jira', { query: '', limit: 20, scopes: [], involving: 'jan@acme.com' })

  it('never takes a prefix match showing another address as the person', async () => {
    const api = client({ [users]: [{ accountId: 'other-id', emailAddress: 'jan@acme.com.au' }] })
    await expect(search(api)).rejects.toThrow('No single Jira user')
    expect(api.json).not.toHaveBeenCalledWith(
      '/ex/jira/cloud/rest/api/3/search/jql',
      expect.anything()
    )
  })
  it('scopes issues to the one user whose address Jira hides', async () => {
    const api = client({
      [users]: [{ accountId: 'jan-id' }],
      '/ex/jira/cloud/rest/api/3/search/jql': { issues: [] },
    })
    await search(api)
    const [, options] = api.json.mock.calls.find(([path]) => path.endsWith('/search/jql')) ?? []
    expect(options?.body?.jql).toBe('(assignee = "jan-id" OR reporter = "jan-id")')
  })
})

describe('Atlassian contributors', () => {
  it('names who created, reported and is assigned a Jira issue, and who wrote and last edited a page', async () => {
    const person = (name: string, emailAddress?: string) => ({
      displayName: name,
      accountId: `id-${name}`,
      ...(emailAddress ? { emailAddress } : {}),
    })
    const jiraApi = client({
      '/ex/jira/cloud/rest/api/3/search/jql': {
        issues: [
          {
            key: 'ENG-9',
            fields: {
              summary: 'Billing',
              creator: person('Casey'),
              reporter: person('Riley', 'Riley@Example.test'),
              assignee: person('Morgan', 'morgan@example.test'),
            },
          },
        ],
      },
    })
    const jira = await searchAtlassian(jiraApi, 'jira', {
      query: 'billing',
      limit: 25,
      scopes: [],
      contributors: true,
    })
    expect(jira.documents[0]?.contributors).toEqual([
      { role: 'author', name: 'Casey', providerUserId: 'id-Casey' },
      { role: 'reporter', name: 'Riley', email: 'riley@example.test', providerUserId: 'id-Riley' },
      {
        role: 'assignee',
        name: 'Morgan',
        email: 'morgan@example.test',
        providerUserId: 'id-Morgan',
      },
    ])
    const confluenceApi = client({
      '/ex/confluence/cloud/wiki/rest/api/search': {
        results: [
          {
            content: {
              id: '7',
              type: 'page',
              title: 'Billing runbook',
              history: { createdBy: person('Casey') },
              version: { by: person('Morgan') },
            },
          },
        ],
      },
    })
    const confluence = await searchAtlassian(confluenceApi, 'confluence', {
      query: 'billing',
      limit: 25,
      scopes: [],
      contributors: true,
    })
    expect(
      confluence.documents[0]?.contributors?.map(({ role, name }) => ({ role, name }))
    ).toEqual([
      { role: 'author', name: 'Casey' },
      { role: 'editor', name: 'Morgan' },
    ])
    const options = (api: typeof jiraApi, suffix: string) =>
      api.json.mock.calls.find(([path]) => String(path).endsWith(suffix))?.[1]
    expect(options(jiraApi, '/search/jql')?.body?.fields).toEqual(
      expect.arrayContaining(['creator', 'reporter', 'assignee'])
    )
    expect(options(confluenceApi, '/rest/api/search')?.query?.expand).toContain('content.history')
  })
})

describe('Atlassian site coverage', () => {
  const OTHER = { id: 'other', url: 'https://beta.atlassian.net' }
  /** A grant reaching `granted`, whose every Jira search returns one issue and a next page. */
  const grant = (granted: unknown[]): NativeClient => ({
    json: vi.fn(async (path: string) =>
      path === '/oauth/token/accessible-resources'
        ? granted
        : {
            issues: [{ key: 'ENG-1', fields: { updated: '2026-09-01T00:00:00.000Z' } }],
            nextPageToken: 'next',
          }
    ),
    text: vi.fn(),
    bytes: vi.fn(),
  })
  const newest = { query: 'launch', limit: 10, scopes: [], filters: { sortBy: 'newest' as const } }

  it('names the fix when the grant reaches no site, or only sites the source does not allow', async () => {
    await expect(searchAtlassian(grant([]), 'confluence', newest)).rejects.toThrow(
      'choose the site that has Confluence'
    )
    const policy = { ...defaultLiveSearchPolicy('confluence'), sites: ['acme.atlassian.net'] }
    await expect(
      searchAtlassian(grant([OTHER]), 'confluence', { ...newest, policy })
    ).rejects.toThrow('no site this source allows (acme.atlassian.net)')
  })
})

describe('Jira date order', () => {
  const OTHER = { id: 'other', url: 'https://beta.atlassian.net' }
  /** A grant reaching `sites`, whose every Jira search returns issues updated at `updated`, in order. */
  const sorted = (sites: unknown[], updated: string[]): NativeClient => ({
    json: vi.fn(async (path: string) =>
      path === '/oauth/token/accessible-resources'
        ? sites
        : {
            issues: updated.map((date, index) => ({
              key: `ENG-${index}`,
              fields: { summary: 'Launch', updated: date },
            })),
            nextPageToken: 'next',
          }
    ),
    text: vi.fn(),
    bytes: vi.fn(),
  })
  const newest = { query: 'launch', limit: 10, scopes: [], filters: { sortBy: 'newest' as const } }
  const inOrder = ['2026-09-03T00:00:00.000Z', '2026-09-02T00:00:00.000Z']

  it('marks a lone site’s page that came back newest first as date-ordered', async () => {
    const page = await searchAtlassian(sorted([SITE], inOrder), 'jira', newest)
    expect(page.dateOrdered).toBe(true)
  })

  it('does not mark a page whose dates are out of the order asked for', async () => {
    const page = await searchAtlassian(sorted([SITE], [...inOrder].reverse()), 'jira', newest)
    expect(page.dateOrdered).toBeUndefined()
  })

  it('does not mark pages of several sites, which interleave by rank', async () => {
    const page = await searchAtlassian(sorted([SITE, OTHER], inOrder), 'jira', newest)
    expect(page.dateOrdered).toBeUndefined()
  })
})

describe('Confluence pages slow to render', () => {
  const NOTICE = 'Coverage incomplete: Confluence was too slow to render this page'
  const STORED = {
    id: '123',
    title: 'Runbook',
    body: {
      storage: {
        value:
          '<p>Restart the worker.</p><ac:structured-macro ac:name="jira"><ac:parameter ac:name="jqlQuery">project = OPS</ac:parameter></ac:structured-macro>',
      },
    },
    version: { createdAt: '2026-09-18T04:50:29.778Z' },
    _links: { webui: '/spaces/ENG/pages/123/Runbook' },
  }

  /**
   * Serves each path by body format: `hang` holds the request until its signal aborts, as a page
   * Confluence is still rendering does, `late` fails it after six seconds whatever its signal, and
   * an Error is thrown as the request's failure.
   */
  function confluence(routes: Record<string, unknown>) {
    const json = vi.fn(
      (path: string, options?: { query?: Record<string, string>; signal?: AbortSignal }) => {
        if (path === '/oauth/token/accessible-resources') return Promise.resolve([SITE])
        const route = routes[`${path}?${options?.query?.['body-format']}`]
        // A transport can settle a stopped request late, after the render wait also ran out.
        if (route === 'late')
          return new Promise((_, reject) =>
            setTimeout(() => reject(new DOMException('Timed out', 'TimeoutError')), 6_000)
          )
        if (route === 'hang')
          return new Promise((_, reject) => {
            options?.signal?.addEventListener('abort', () => reject(options.signal?.reason))
          })
        if (route instanceof Error) return Promise.reject(route)
        if (route === undefined) return Promise.reject(new Error(`Unexpected request: ${path}`))
        return Promise.resolve(route)
      }
    )
    const api: NativeClient = { json: json as NativeClient['json'], text: vi.fn(), bytes: vi.fn() }
    const formats = () =>
      json.mock.calls
        .filter(([path]) => path !== '/oauth/token/accessible-resources')
        .map(([path, options]) => `${path}?${options?.query?.['body-format']}`)
    return { api, formats }
  }
  const notFound = () =>
    new NativeSearchError('unavailable', 'Provider request failed (404).', undefined, 404)

  afterEach(() => vi.useRealTimers())

  it('reads the stored body with a notice when the page outlasts its render wait', async () => {
    vi.useFakeTimers()
    const { api, formats } = confluence({
      [`${v2}/pages/123?view`]: 'hang',
      [`${v2}/pages/123?storage`]: STORED,
    })
    const read = readAtlassian(api, 'confluence', '123', 'cloud', 'page')
    await vi.advanceTimersByTimeAsync(3_999)
    expect(formats()).toEqual([`${v2}/pages/123?view`])
    await vi.advanceTimersByTimeAsync(1)
    const document = await read
    expect(document).toMatchObject({
      title: 'Runbook',
      content: expect.stringMatching(new RegExp(`^${NOTICE}.*\\n\\nRestart the worker\\.$`, 's')),
      modifiedAt: '2026-09-18T04:50:29.778Z',
      url: 'https://acme.atlassian.net/wiki/spaces/ENG/pages/123/Runbook',
    })
    expect(document.content).not.toContain('project = OPS')
  })

  it('adds no notice when a legacy reference turns out to be a blog post that renders', async () => {
    vi.useFakeTimers()
    const { api, formats } = confluence({
      [`${v2}/pages/9?view`]: 'hang',
      [`${v2}/pages/9?storage`]: notFound(),
      [`${v2}/blogposts/9?view`]: {
        id: '9',
        title: 'Release notes',
        body: { view: { value: '<p>Shipped.</p>' } },
      },
    })
    const read = readAtlassian(api, 'confluence', '9', 'cloud')
    await vi.advanceTimersByTimeAsync(4_000)
    await expect(read).resolves.toMatchObject({ kind: 'blogpost', content: 'Shipped.' })
    expect(formats()).toEqual([
      `${v2}/pages/9?view`,
      `${v2}/pages/9?storage`,
      `${v2}/blogposts/9?view`,
    ])
  })

  it('keeps a page read failure that came before the render wait ran out', async () => {
    const failure = new NativeSearchError(
      'unavailable',
      'Provider request failed (500).',
      undefined,
      500
    )
    const { api, formats } = confluence({
      [`${v2}/pages/123?view`]: failure,
      [`${v2}/pages/123?storage`]: STORED,
    })
    await expect(readAtlassian(api, 'confluence', '123', 'cloud', 'page')).rejects.toBe(failure)
    expect(formats()).toEqual([`${v2}/pages/123?view`])
  })

  it('does not read the stored body once the read stopped because the site is gone', async () => {
    vi.useFakeTimers()
    const { api, formats } = confluence({
      [`${v2}/pages/123?view`]: 'late',
      [`${v2}/pages/123?storage`]: STORED,
    })
    const siteLost: NativeClient = {
      ...api,
      json: vi.fn((path: string, options?: { signal?: AbortSignal }) =>
        path === '/oauth/token/accessible-resources'
          ? new Promise((resolve) => setTimeout(() => resolve([]), 1_000))
          : api.json(path, options)
      ) as NativeClient['json'],
    }
    const read = readAtlassian(siteLost, 'confluence', '123', 'cloud', 'page')
    read.catch(() => {})
    await vi.advanceTimersByTimeAsync(10_000)
    await expect(read).rejects.toMatchObject({ diagnosticCode: 'no_accessible_site' })
    expect(formats()).toEqual([`${v2}/pages/123?view`])
  })
})

describe('Atlassian document reads', () => {
  const issuePath = '/ex/jira/cloud/rest/api/3/issue/ENG-1'
  /** Holds each request open until the test settles it, recording the signal it was sent with. */
  function held() {
    const pending = new Map<string, Deferred<unknown>>()
    const signals = new Map<string, AbortSignal | undefined>()
    const api: NativeClient = {
      json: vi.fn((path: string, options?: { signal?: AbortSignal }) => {
        const request = createDeferred<unknown>()
        pending.set(path, request)
        signals.set(path, options?.signal)
        return request.promise
      }) as NativeClient['json'],
      text: vi.fn(),
      bytes: vi.fn(),
    }
    return { api, pending, signals }
  }

  it('reads the issue while the site lookup runs, and links it to the site', async () => {
    const { api, pending } = held()
    const read = readAtlassian(api, 'jira', 'ENG-1', 'cloud')
    await Promise.resolve()
    expect([...pending.keys()]).toEqual(['/oauth/token/accessible-resources', issuePath])
    pending.get(issuePath)?.resolve({ key: 'ENG-1', fields: { summary: 'Launch' } })
    pending.get('/oauth/token/accessible-resources')?.resolve([SITE])
    await expect(read).resolves.toMatchObject({
      id: 'ENG-1',
      title: 'ENG-1: Launch',
      url: 'https://acme.atlassian.net/browse/ENG-1',
    })
  })

  it('names the lost site and stops the read when the grant no longer reaches it', async () => {
    const { api, pending, signals } = held()
    const read = readAtlassian(api, 'jira', 'ENG-1', 'cloud')
    await Promise.resolve()
    pending.get('/oauth/token/accessible-resources')?.resolve([{ id: 'other', url: SITE.url }])
    await expect(read).rejects.toMatchObject({
      status: 'reconnect',
      diagnosticCode: 'no_accessible_site',
      message: expect.stringContaining('no longer reaches'),
    })
    expect(signals.get(issuePath)?.aborted).toBe(true)

    const failed = held()
    const failedRead = readAtlassian(failed.api, 'confluence', '123', 'cloud', 'page')
    await Promise.resolve()
    failed.pending.get(`${v2}/pages/123`)?.reject(new Error('Not found'))
    failed.pending.get('/oauth/token/accessible-resources')?.resolve([])
    await expect(failedRead).rejects.toMatchObject({
      status: 'reconnect',
      diagnosticCode: 'no_accessible_site',
      message: expect.stringContaining('no longer reaches'),
    })
  })
})

describe('Atlassian searches from the sites a connection listed recently', () => {
  const A = { id: 'a', url: 'https://a.atlassian.net' }
  const B = { id: 'b', url: 'https://b.atlassian.net' }
  const input = { query: 'launch plan', limit: 10, scopes: [] }
  const accessible = '/oauth/token/accessible-resources'

  /**
   * An Atlassian API with a request budget like the native client's, whose site list is held until
   * released. Each site answers one match named for it, and Confluence a next page, so a plain
   * search also runs its relevance search.
   */
  function atlassianApi(budget = NATIVE_SEARCH_REQUEST_BUDGET) {
    let charged = 0
    const charge = () => {
      if (++charged > budget)
        throw new NativeSearchError('unavailable', 'Request budget reached. Narrow the query.')
    }
    const listed = createDeferred<unknown>()
    const searched: { cloudId: string; signal?: AbortSignal }[] = []
    const api: NativeClient = {
      charge,
      remaining: () => Math.max(0, budget - charged),
      json: vi.fn(async (path: string, options?: { signal?: AbortSignal; uncharged?: boolean }) => {
        if (!options?.uncharged) charge()
        if (path === accessible) return listed.promise
        const cloudId = path.split('/')[3] ?? ''
        searched.push({ cloudId, signal: options?.signal })
        return path.includes('/jira/')
          ? { issues: [{ key: `${cloudId}-1`, fields: { summary: `Launch ${cloudId}` } }] }
          : {
              results: [{ content: { id: cloudId, type: 'page', title: `Launch ${cloudId}` } }],
              _links: { next: '/wiki/rest/api/search?cursor=more' },
            }
      }),
      text: vi.fn(),
      bytes: vi.fn(),
    }
    return {
      api,
      searched,
      charged: () => charged,
      release: (rows: unknown[]) => listed.resolve(rows),
      fail: (error: unknown) => listed.reject(error),
    }
  }
  /** Fills the recent site list of `accountId` with these sites. */
  async function listRecently(accountId: string, rows: unknown[]) {
    const earlier = atlassianApi()
    earlier.release(rows)
    await searchAtlassian(earlier.api, 'jira', { ...input, accountId })
  }

  it.each(['jira', 'confluence'] as const)(
    'starts %s searches of the recent sites before the current list arrives',
    async (provider) => {
      await listRecently(`early-${provider}`, [A, B])
      const now = atlassianApi()
      const search = searchAtlassian(now.api, provider, {
        ...input,
        accountId: `early-${provider}`,
      })
      await flushMacrotask()
      expect(now.searched.map(({ cloudId }) => cloudId)).toEqual(['a', 'b'])
      now.release([A, B])
      await search
    }
  )

  it('leaves out, cancels and never charges a site removed since the recent list', async () => {
    await listRecently('removed', [A, B])
    const now = atlassianApi()
    const search = searchAtlassian(now.api, 'jira', { ...input, accountId: 'removed' })
    await flushMacrotask()
    now.release([A])
    const result = await search
    expect(result.documents.map(({ container }) => container)).toEqual(['a'])
    expect(now.searched.find(({ cloudId }) => cloudId === 'b')?.signal?.aborted).toBe(true)
    expect(now.charged()).toBe(2)
  })

  it.each(['jira', 'confluence'] as const)(
    'answers %s exactly as a search without the recent list, spending the same budget',
    async (provider) => {
      const moved = { ...A, url: 'https://moved.atlassian.net' }
      const current = [B, { id: 'new', url: 'https://new.atlassian.net' }, A]
      await listRecently(`same-${provider}`, [moved, { id: 'gone', url: 'https://gone.net' }, B])
      const cold = atlassianApi()
      cold.release(current)
      const expected = await searchAtlassian(cold.api, provider, input)
      const now = atlassianApi()
      const search = searchAtlassian(now.api, provider, { ...input, accountId: `same-${provider}` })
      await flushMacrotask()
      now.release(current)
      expect(await search).toEqual(expected)
      expect(now.charged()).toBe(cold.charged())
    }
  )

  it('fails with the site list error and cancels the recent sites', async () => {
    await listRecently('failed', [A])
    const now = atlassianApi()
    const failure = new NativeSearchError('rate_limited', 'Provider rate limit reached.')
    const search = searchAtlassian(now.api, 'jira', { ...input, accountId: 'failed' })
    await flushMacrotask()
    now.fail(failure)
    await expect(search).rejects.toBe(failure)
    expect(now.searched.map(({ cloudId, signal }) => [cloudId, signal?.aborted])).toEqual([
      ['a', true],
    ])
  })

  it('starts nothing early for a person filter, whose clause needs the current sites', async () => {
    await listRecently('person', [A])
    const now = atlassianApi()
    const search = searchAtlassian(now.api, 'jira', {
      ...input,
      involving: 'me',
      accountId: 'person',
    })
    await flushMacrotask()
    expect(now.searched).toEqual([])
    now.release([A])
    await search
  })

  it('starts nothing early when the budget could not charge every recent site', async () => {
    await listRecently('spent', [A, B])
    const now = atlassianApi(2)
    const search = searchAtlassian(now.api, 'jira', { ...input, accountId: 'spent' })
    await flushMacrotask()
    expect(now.searched).toEqual([])
    now.release([A, B])
    await expect(search).rejects.toThrow('Request budget reached')
  })
})
