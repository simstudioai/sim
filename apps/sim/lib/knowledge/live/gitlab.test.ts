import { createDeferred, flushMacrotask } from '@sim/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readGitLab, resolveGitLabPerson, searchGitLab } from '@/lib/knowledge/live/gitlab'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import type { NativeClient, NativeSearchInput } from '@/lib/knowledge/live/types'

const PROJECT = { id: 42, web_url: 'https://git.example.com/team/repo', default_branch: 'main' }
const SHA = '4109c2d872d5fdb1ed057400d103766aaea97f98'

type Route = (query: Record<string, string | string[]> | undefined) => unknown

/** A GitLab API that answers each path it knows and fails like GitLab on any other. */
function gitlab(routes: Record<string, Route>) {
  const requests: string[] = []
  const client: NativeClient = {
    text: async () => '',
    bytes: async () => Buffer.alloc(0),
    async json(path, options) {
      requests.push(path)
      const route = routes[path]
      if (!route) throw new NativeSearchError('unavailable', 'Not found', undefined, 404)
      return route(options?.query)
    },
  }
  return { client, requests }
}

const commit = (message: string, id = SHA) => ({
  id,
  title: message.split('\n')[0],
  message,
  author_name: 'Ada',
  authored_date: '2026-11-02T10:00:00Z',
  project_id: 42,
})

const commitSearch = (
  query: string,
  extra: Partial<NativeSearchInput> = {}
): NativeSearchInput => ({
  query,
  limit: 10,
  scopes: [],
  native: { provider: 'gitlab', query, project: '42', kind: 'commits' },
  ...extra,
})

describe('GitLab commit search', () => {
  it('searches a project’s commits under basic search, whatever the instance’s advanced search', async () => {
    const { client, requests } = gitlab({
      '/api/v4/application/settings': () => ({ elasticsearch_search: false }),
      '/api/v4/projects/42': () => PROJECT,
      '/api/v4/projects/42/search': (query) =>
        query?.scope === 'commits' ? [commit('Fix the cache eviction race')] : [],
    })
    const page = await searchGitLab(client, commitSearch('cache race'))
    expect(page.documents.map((document) => document.id)).toEqual([SHA])
    expect(page.documents[0]?.url).toBe(`${PROJECT.web_url}/-/commit/${SHA}`)
    expect(requests).not.toContain('/api/v4/application/settings')
    expect(requests).not.toContain('/api/v4/projects/42/repository/commits')
  })

  it('lists a project’s commits for a dated search and dates them where they were committed', async () => {
    const windows: unknown[] = []
    const { client } = gitlab({
      '/api/v4/projects/42/repository/commits': (query) => {
        windows.push([query?.since, query?.until])
        return [{ ...commit('Fix cache'), committed_date: '2026-11-20T09:00:00Z' }]
      },
    })
    const page = await searchGitLab(
      client,
      commitSearch('cache', { filters: { startDate: '2026-11-15T00:00:00Z' } })
    )
    expect(windows).toEqual([['2026-11-15T00:00:00.000Z', undefined]])
    expect(page.documents[0]?.modifiedAt).toBe('2026-11-20T09:00:00.000Z')
  })

  it('continues a commit listing without skipping matches beyond one result page', async () => {
    const history = Array.from({ length: 9 }, (_, index) =>
      commit(index % 3 === 1 ? `Bump version ${index}` : `Fix cache ${index}`, `${index}`.repeat(7))
    )
    const { client } = gitlab({
      '/api/v4/application/settings': () => ({ elasticsearch_search: false }),
      '/api/v4/projects/42/repository/commits': (query) => {
        const size = Number(query?.per_page)
        const start = (Number(query?.page) - 1) * size
        return history.slice(start, start + size)
      },
    })
    const seen: string[] = []
    let cursor: string | undefined
    do {
      const input = commitSearch('cache', {
        limit: 4,
        filters: { startDate: '2026-01-01T00:00:00Z' },
      })
      const page = await searchGitLab(client, {
        ...input,
        native: { provider: 'gitlab', query: 'cache', project: '42', kind: 'commits', cursor },
      })
      expect(page.documents.length).toBeLessThanOrEqual(4)
      seen.push(...page.documents.map((document) => document.id))
      cursor = page.nextCursor
    } while (cursor)
    expect(seen).toEqual(
      history.filter((row) => row.message.startsWith('Fix')).map((row) => row.id)
    )
  })

  it('reports a commit listing that reaches GitLab’s last page as incomplete, not finished', async () => {
    const { client } = gitlab({
      '/api/v4/application/settings': () => ({ elasticsearch_search: false }),
      '/api/v4/projects/42/repository/commits': () =>
        Array.from({ length: 4 }, () => commit('Bump version')),
    })
    const input = commitSearch('cache', {
      limit: 4,
      filters: { startDate: '2026-01-01T00:00:00Z' },
    })
    const page = await searchGitLab(client, {
      ...input,
      native: {
        provider: 'gitlab',
        query: 'cache',
        project: '42',
        kind: 'commits',
        cursor: '10000',
      },
    })
    expect(page).toMatchObject({ partial: true, hasMore: true })
    expect(page.nextCursor).toBeUndefined()
  })

  it('refuses a project reference that would resolve away from the project endpoint', async () => {
    const { client, requests } = gitlab({
      '/api/v4/application/settings': () => ({ elasticsearch_search: false }),
    })
    await expect(
      searchGitLab(client, {
        ...commitSearch('cache'),
        native: { provider: 'gitlab', query: 'cache', project: '..', kind: 'commits' },
      })
    ).rejects.toThrow('Invalid GitLab project reference')
    expect(requests).toEqual([])
  })

  it('falls back to the listing when GitLab rejects the commit search scope', async () => {
    const { client } = gitlab({
      '/api/v4/projects/42/search': () => {
        throw new NativeSearchError('unavailable', 'Bad scope', undefined, 400)
      },
      '/api/v4/projects/42/repository/commits': () => [commit('Fix the cache eviction race')],
    })
    const page = await searchGitLab(client, commitSearch('cache'))
    expect(page.documents.map((document) => document.id)).toEqual([SHA])
  })

  it('keeps commit search and listing on the branch a source is limited to', async () => {
    const branches: unknown[] = []
    const { client } = gitlab({
      '/api/v4/projects/42/search': (query) => {
        branches.push(query?.ref)
        throw new NativeSearchError('unavailable', 'Bad scope', undefined, 400)
      },
      '/api/v4/projects/42/repository/commits': (query) => {
        branches.push(query?.ref_name)
        return [commit('Fix the cache eviction race')]
      },
    })
    const page = await searchGitLab(client, commitSearch('cache'), { ref: 'release' })
    expect(branches).toEqual(['release', 'release'])
    expect(page.documents[0]?.accessMetadata).toEqual({ ref: 'release' })
  })

  it('refuses commit search across a group without advanced search, so the group searches its projects', async () => {
    const { client } = gitlab({
      '/api/v4/application/settings': () => ({ elasticsearch_search: false }),
    })
    const failure = await searchGitLab(client, commitSearch('cache'), { groupId: 7 }).catch(
      (error: unknown) => error
    )
    expect(failure).toBeInstanceOf(NativeSearchError)
    expect(failure).toMatchObject({ httpStatus: 400, message: expect.stringContaining('project') })
  })

  it('refuses oldest-first commit order, which GitLab cannot list', async () => {
    const { client } = gitlab({})
    await expect(
      searchGitLab(client, commitSearch('', { filters: { sortBy: 'oldest' } }))
    ).rejects.toThrow('newest first')
  })
})

describe('GitLab text search', () => {
  const ISSUE = {
    id: 501,
    iid: 12,
    project_id: 42,
    title: 'R1 LV battery diagnostics',
    description: 'Steps to diagnose a drained low voltage battery.',
    state: 'opened',
    web_url: 'https://git.example.com/team/repo/-/issues/12',
    updated_at: '2026-11-20T09:00:00Z',
  }

  it('finds an issue for a question whose common words the issue lacks', async () => {
    const query = 'how to diagnose lv battery for r1?'
    // Issue search as GitLab runs it: an issue matches only when it holds every searched word.
    const { client } = gitlab({
      '/api/v4/projects/42/search': (params) => {
        const words = String(params?.search ?? '')
          .toLowerCase()
          .split(/\s+/)
        const text = `${ISSUE.title} ${ISSUE.description}`.toLowerCase()
        return params?.scope === 'issues' && words.every((word) => text.includes(word))
          ? [ISSUE]
          : []
      },
    })
    const page = await searchGitLab(client, {
      query,
      limit: 10,
      scopes: [],
      native: { provider: 'gitlab', query, project: '42', kind: 'issues' },
    })
    expect(page.documents.map((document) => document.title)).toEqual([ISSUE.title])
  })

  it('keeps an exact wiki phrase whole, since basic search greps the query as one string', async () => {
    const query = 'set up the vpn'
    const page = { basename: 'vpn', path: 'vpn.md', data: 'To set up the vpn, install the client.' }
    const { client } = gitlab({
      '/api/v4/projects/42/search': (params) =>
        params?.scope === 'wiki_blobs' && page.data.includes(String(params.search)) ? [page] : [],
    })
    const found = await searchGitLab(client, {
      query,
      limit: 10,
      scopes: [],
      native: { provider: 'gitlab', query, project: '42', kind: 'wiki' },
    })
    expect(found.documents).toHaveLength(1)
  })
})

describe('GitLab date filters', () => {
  it('leaves undated code out of a dated search without a kind, rather than failing on it', async () => {
    const { client } = gitlab({
      '/api/v4/projects/42/issues': () => [],
      '/api/v4/projects/42/merge_requests': () => [],
    })
    const page = await searchGitLab(client, {
      query: 'cache',
      limit: 10,
      scopes: [],
      filters: { startDate: '2026-11-15T00:00:00Z' },
      native: { provider: 'gitlab', query: 'cache', project: '42' },
    })
    expect(page.partial).toBe(false)
    expect(page.message).toContain('no dates')
  })

  it('says once why code was left out, however many projects it searched', async () => {
    const issue = (iid: number, project_id: number) => [
      { iid, project_id, title: `Issue ${iid}`, updated_at: '2026-11-20T00:00:00Z' },
    ]
    const { client } = gitlab({
      '/api/v4/projects': () => [{ id: 42 }, { id: 43 }],
      '/api/v4/projects/42/issues': () => issue(1, 42),
      '/api/v4/projects/43/issues': () => issue(2, 43),
      '/api/v4/projects/42/merge_requests': () => [],
      '/api/v4/projects/43/merge_requests': () => [],
    })
    const page = await searchGitLab(client, {
      query: 'cache',
      limit: 1,
      scopes: [],
      filters: { startDate: '2026-11-15T00:00:00Z' },
    })
    expect(page.message?.split('GitLab code and wiki have no dates')).toHaveLength(2)
  })
})

describe('GitLab merge request reads', () => {
  const MR = {
    iid: 9,
    project_id: 42,
    title: 'Add cache',
    description: 'Adds the cache layer',
    state: 'opened',
    source_branch: 'cache',
    target_branch: 'main',
    author: { id: 1, name: 'Ada' },
  }
  const discussions = [
    {
      id: 'd1',
      notes: [
        {
          id: 1,
          type: 'DiffNote',
          body: 'Use an LRU here',
          author: { username: 'bob' },
          created_at: '2026-11-03T10:00:00Z',
          position: { new_path: 'src/cache.ts', new_line: 12 },
          resolvable: true,
          resolved: false,
        },
        {
          id: 2,
          body: 'Security reviewers only: the token is logged',
          internal: true,
          author: { username: 'sec' },
          created_at: '2026-11-03T11:00:00Z',
        },
      ],
    },
    {
      id: 'd2',
      notes: [{ id: 3, body: 'added 1 commit', system: true, author: { username: 'ada' } }],
    },
  ]
  const base = `/api/v4/projects/42/merge_requests/9`

  it('shows a merge request’s diff and diff threads only within the source’s code scope', async () => {
    const routes = {
      [base]: () => MR,
      [`${base}/discussions`]: () => [
        ...discussions,
        {
          id: 'd3',
          notes: [
            {
              id: 4,
              type: 'DiffNote',
              body: 'Rotate this key',
              author: { username: 'eve' },
              position: { new_path: 'secrets/keys.ts', new_line: 3 },
            },
          ],
        },
        {
          id: 'd4',
          notes: [
            {
              id: 5,
              type: 'DiffNote',
              body: 'Old secret moved here',
              author: { username: 'eve' },
              position: { new_path: 'src/moved.ts', old_path: 'secrets/old.ts', new_line: 1 },
            },
          ],
        },
        { id: 'd5', notes: [{ id: 6, body: 'Looks good to me', author: { username: 'ann' } }] },
      ],
      [`${base}/diffs`]: () => [
        { new_path: 'src/cache.ts', old_path: 'src/cache.ts', diff: '+cached' },
        { new_path: 'secrets/keys.ts', old_path: 'secrets/keys.ts', diff: '+key' },
        { new_path: 'src/moved.ts', old_path: 'secrets/old.ts', diff: '+moved' },
      ],
    }
    const scoped = gitlab(routes)
    const inSrc = await readGitLab(scoped.client, '9', '42', 'merge_requests', undefined, {
      allows: (path) => path.startsWith('src/'),
    })
    expect(inSrc.content).toContain('+cached')
    expect(inSrc.content).toContain('Use an LRU here')
    expect(inSrc.content).toContain('2 changed files fall outside this source')
    for (const hidden of ['+key', '+moved', 'Rotate this key', 'Old secret', 'secrets/'])
      expect(inSrc.content).not.toContain(hidden)

    const noCode = gitlab(routes)
    const withoutCode = await readGitLab(
      noCode.client,
      '9',
      '42',
      'merge_requests',
      undefined,
      null
    )
    expect(withoutCode.content).not.toContain('+cached')
    expect(withoutCode.content).not.toContain('Use an LRU here')
    expect(noCode.requests).not.toContain(`${base}/diffs`)

    const otherRef = gitlab(routes)
    const release = await readGitLab(otherRef.client, '9', '42', 'merge_requests', undefined, {
      allows: () => true,
      ref: 'release',
    })
    expect(release.content).not.toContain('+cached')
    expect(release.content).not.toContain('Use an LRU here')
    expect(release.content).toContain('Looks good to me')
    expect(otherRef.requests).not.toContain(`${base}/diffs`)
  })

  it('leaves internal and confidential notes out of a merge request it reads', async () => {
    const { client } = gitlab({
      [base]: () => MR,
      [`${base}/discussions`]: () => [
        ...discussions,
        {
          id: 'd6',
          notes: [
            {
              id: 7,
              body: 'Confidential: the customer is churning',
              confidential: true,
              author: { username: 'pm' },
            },
            { id: 8, body: 'Public reply', author: { username: 'ann' } },
          ],
        },
      ],
      [`${base}/diffs`]: () => [],
    })
    const document = await readGitLab(client, '9', '42', 'merge_requests')
    expect(document.content).toContain('Public reply')
    expect(document.content).not.toContain('the token is logged')
    expect(document.content).not.toContain('the customer is churning')
  })

  it('reads a commit without its diff for a source that does not serve code', async () => {
    const commitPath = `/api/v4/projects/42/repository/commits/${SHA}`
    const { client, requests } = gitlab({
      [commitPath]: () => commit('Fix the cache race'),
      [`${commitPath}/diff`]: () => [{ new_path: 'src/cache.ts', diff: '+fixed' }],
    })
    const document = await readGitLab(client, SHA, '42', 'commits', undefined, null)
    expect(document.content).toContain('Fix the cache race')
    expect(document.content).not.toContain('+fixed')
    expect(requests).not.toContain(`${commitPath}/diff`)
  })

  it('stops reading diffs when an instance repeats a page instead of advancing', async () => {
    const files = Array.from({ length: 50 }, (_, index) => ({
      new_path: `src/file${index}.ts`,
      old_path: `src/file${index}.ts`,
      diff: `+line ${index}`,
    }))
    const { client, requests } = gitlab({
      [base]: () => MR,
      [`${base}/discussions`]: () => [],
      [`${base}/diffs`]: () => files,
    })
    const document = await readGitLab(client, '9', '42', 'merge_requests')
    expect(requests.filter((path) => path === `${base}/diffs`)).toHaveLength(2)
    expect(document.content.split('### src/file0.ts')).toHaveLength(2)
    expect(document.content).not.toContain('Coverage incomplete')
  })

  it('returns the discussion and diff, leaving out internal and system notes', async () => {
    const { client } = gitlab({
      '/api/v4/projects/42': () => PROJECT,
      [base]: () => MR,
      [`${base}/discussions`]: () => discussions,
      [`${base}/diffs`]: () => [
        { new_path: 'src/cache.ts', old_path: 'src/cache.ts', diff: '@@ -1 +1 @@\n-a\n+b' },
        { new_path: 'dist/bundle.js', old_path: 'dist/bundle.js', diff: '', too_large: true },
      ],
    })
    const document = await readGitLab(client, '9', '42', 'merge_requests')
    expect(document.content).toContain('Use an LRU here')
    expect(document.content).toContain('src/cache.ts · line 12')
    expect(document.content).toContain('+b')
    expect(document.content).toContain('Diff withheld: dist/bundle.js (modified), too large')
    expect(document.content).not.toContain('token is logged')
    expect(document.content).not.toContain('added 1 commit')
    expect(document.accessMetadata).toMatchObject({ authorId: 1 })
  })

  it('warns first when the diff exceeds its text budget', async () => {
    const { client } = gitlab({
      '/api/v4/projects/42': () => PROJECT,
      [base]: () => MR,
      [`${base}/discussions`]: () => [],
      [`${base}/diffs`]: () => [
        { new_path: 'a.txt', diff: `+${'x'.repeat(130_000)}` },
        { new_path: 'b.txt', diff: '+never shown' },
      ],
    })
    const document = await readGitLab(client, '9', '42', 'merge_requests')
    expect(document.content.startsWith('Coverage incomplete: Changes exceeded')).toBe(true)
    expect(document.content).not.toContain('never shown')
    expect(document.content.length).toBeLessThan(125_000)
  })

  it('reads changes from the older endpoint on instances without paginated diffs', async () => {
    const { client } = gitlab({
      '/api/v4/projects/42': () => PROJECT,
      [base]: () => MR,
      [`${base}/discussions`]: () => [],
      [`${base}/changes`]: () => ({ changes: [{ new_path: 'old.ts', diff: '+legacy' }] }),
    })
    const document = await readGitLab(client, '9', '42', 'merge_requests')
    expect(document.content).toContain('+legacy')
    expect(document.content).not.toContain('Coverage incomplete')
  })
})

describe('GitLab commit reads', () => {
  it('rejects a reference that is not a commit SHA before any request', async () => {
    const { client, requests } = gitlab({ '/api/v4/projects/42': () => PROJECT })
    await expect(readGitLab(client, '../../users', '42', 'commits')).rejects.toThrow(
      'Invalid GitLab commit reference'
    )
    expect(requests).toEqual([])
  })
})

describe('GitLab issue reads', () => {
  it('asks for the discussion while the issue is still loading, not one round trip after', async () => {
    const issue = createDeferred<unknown>()
    const base = '/api/v4/projects/42/issues/7'
    const { client, requests } = gitlab({
      [base]: () => issue.promise,
      [`${base}/discussions`]: () => [{ id: 'd1', notes: [{ id: 1, body: 'Ship it' }] }],
    })
    const reading = readGitLab(client, '7', '42', 'issues')
    await flushMacrotask()
    expect(requests).toEqual([`${base}/discussions`, base])
    issue.resolve({ project_id: 42, iid: 7, title: 'Launch', confidential: false })
    expect((await reading).content).toContain('Ship it')
  })
})

describe('GitLab person filters', () => {
  const ADA = {
    id: 7,
    email: 'ada@example.com',
    state: 'active',
    confirmed_at: '2026-01-01T00:00:00Z',
  }
  const person = { id: 7, emails: ['ada@example.com', 'ada@users.example.com'] }
  const search = (kind?: 'issues' | 'merge_requests' | 'code' | 'commits'): NativeSearchInput => ({
    query: 'cache',
    limit: 2,
    scopes: [],
    native: { provider: 'gitlab', query: 'cache', project: '42', ...(kind ? { kind } : {}) },
  })

  it('names a person only by the verified primary email an administrator sees', async () => {
    const resolve = (users: unknown[]) =>
      resolveGitLabPerson(
        gitlab({
          '/api/v4/users': () => users,
          '/api/v4/users/7/emails': () => [
            { email: 'ada@users.example.com', confirmed_at: '2026-01-02T00:00:00Z' },
            { email: 'unverified@example.com', confirmed_at: null },
          ],
        }).client,
        'Ada@Example.com'
      )
    await expect(resolve([ADA, { ...ADA, id: 8, email: 'ada.l@example.com' }])).resolves.toEqual(
      person
    )
    await expect(
      resolve([{ id: 7, username: 'ada', public_email: 'ada@example.com' }])
    ).rejects.toThrow('administrator token')
    await expect(resolve([{ ...ADA, confirmed_at: null }])).rejects.toThrow('No single active')
    await expect(resolve([{ ...ADA, state: 'blocked' }])).rejects.toThrow('No single active')
    await expect(resolve([{ ...ADA, locked: true }])).rejects.toThrow('No single active')
    await expect(resolve([ADA, { ...ADA, id: 9 }])).rejects.toThrow('No single active')
  })

  it('merges what the person authored, is assigned or reviews, a result page at a time, skipping none', async () => {
    const roles = new Set<string>()
    const mr = (iid: number) => ({
      iid,
      project_id: 42,
      title: `MR ${iid}`,
      updated_at: `2026-11-${String(10 + iid).padStart(2, '0')}T00:00:00Z`,
      author: { id: 1 },
    })
    const byRole: Record<string, number[]> = {
      author_id: [5, 4, 3, 2, 1],
      assignee_id: [6, 2],
      reviewer_id: [9, 8, 7, 3],
    }
    const { client } = gitlab({
      '/api/v4/projects/42/merge_requests': (query) => {
        const role = Object.keys(byRole).find((key) => query?.[key] === '7') ?? ''
        roles.add(role)
        const size = Number(query?.per_page)
        const start = (Number(query?.page) - 1) * size
        return (byRole[role] ?? []).slice(start, start + size).map(mr)
      },
    })
    for (const limit of [1, 3]) {
      const seen: string[] = []
      let cursor: string | undefined
      do {
        const page = await searchGitLab(
          client,
          {
            ...search('merge_requests'),
            limit,
            native: {
              provider: 'gitlab',
              query: 'cache',
              project: '42',
              kind: 'merge_requests',
              cursor,
            },
          },
          { person }
        )
        expect(page.documents.length).toBeLessThanOrEqual(limit)
        seen.push(...page.documents.map((document) => document.id))
        cursor = page.nextCursor
      } while (cursor)
      expect(seen).toEqual(['9', '8', '7', '6', '5', '4', '3', '2', '1'])
    }
    expect([...roles].sort()).toEqual(['assignee_id', 'author_id', 'reviewer_id'])
  })

  it('finds the person’s issues in a group’s archived projects, as group search does', async () => {
    const { client } = gitlab({
      '/api/v4/groups/5/issues': (query) =>
        query?.author_id === '7' && query?.non_archived === 'false'
          ? [{ iid: 1, project_id: 42, title: 'Archived', updated_at: '2026-11-01T00:00:00Z' }]
          : [],
    })
    const page = await searchGitLab(
      client,
      { ...search('issues'), native: { provider: 'gitlab', query: 'cache', kind: 'issues' } },
      { person, groupId: 5 }
    )
    expect(page.documents.map((document) => document.title)).toEqual(['Archived'])
  })

  it('searches only collections with an author, and refuses code under a person filter', async () => {
    const paths: string[] = []
    const { client } = gitlab({
      '/api/v4/projects/42/issues': () => {
        paths.push('issues')
        return []
      },
      '/api/v4/projects/42/merge_requests': () => {
        paths.push('merge_requests')
        return []
      },
    })
    const page = await searchGitLab(client, search(), { person })
    expect([...new Set(paths)].sort()).toEqual(['issues', 'merge_requests'])
    expect(page.message).toContain('no author')
    await expect(searchGitLab(client, search('code'), { person })).rejects.toThrow('no author')
  })

  it('keeps only commits written under the person’s verified emails', async () => {
    const { client } = gitlab({
      '/api/v4/projects/42/repository/commits': () => [
        { ...commit('Fix cache'), author_email: 'ADA@users.example.com' },
        { ...commit('Fix cache too', 'bbbbbbb1'), author_email: 'mallory@example.com' },
      ],
    })
    const page = await searchGitLab(client, { ...search('commits'), limit: 4 }, { person })
    expect(page.documents.map((document) => document.id)).toEqual([SHA])
    const capped = await searchGitLab(
      client,
      { ...search('commits'), limit: 4 },
      { person: { ...person, emailsCapped: true } }
    )
    expect(capped).toMatchObject({ partial: true, message: expect.stringContaining('more') })
    const full = gitlab({
      '/api/v4/projects/42/repository/commits': () => [
        { ...commit('Fix cache'), author_email: 'ada@example.com' },
        { ...commit('Fix cache too', 'bbbbbbb1'), author_email: 'ada@example.com' },
      ],
    })
    const last = await searchGitLab(
      full.client,
      {
        ...search('commits'),
        limit: 4,
        native: {
          provider: 'gitlab',
          query: 'cache',
          project: '42',
          kind: 'commits',
          cursor: 'p.40000.40000',
        },
      },
      { person }
    )
    expect(last).toMatchObject({ partial: true, hasMore: true })
    expect(last.nextCursor).toBeUndefined()
  })
})

describe('GitLab group code search', () => {
  const codeSearch = (query: string): NativeSearchInput => ({
    query,
    limit: 10,
    scopes: [],
    native: { provider: 'gitlab', query, kind: 'code' },
  })
  const blob = (path: string) => ({
    basename: path,
    path,
    data: 'cache',
    project_id: 42,
    ref: 'main',
  })
  /**
   * A group search backend that answers code searches a microtask after taking them, recording
   * whether each sent `exclude_forks` and how many were in flight at once; `accepts` decides
   * whether it takes the option, and `refuses` whether it refuses the query itself.
   */
  function backend(
    group: number,
    options: { accepts: () => boolean; refuses?: (query: string) => boolean }
  ) {
    const sent: boolean[] = []
    let inFlight = 0
    let mostInFlight = 0
    const { client } = gitlab({
      '/api/v4/projects/42': () => PROJECT,
      [`/api/v4/groups/${group}/search`]: async (query) => {
        const forks = query?.exclude_forks !== undefined
        sent.push(forks)
        mostInFlight = Math.max(mostInFlight, ++inFlight)
        await Promise.resolve()
        inFlight--
        if ((forks && !options.accepts()) || options.refuses?.(String(query?.search)))
          throw new NativeSearchError('unavailable', 'Rejected (400).', undefined, 400)
        return [blob(forks ? 'with-forks.ts' : 'without-forks.ts')]
      },
    })
    return {
      client,
      sent,
      takeMostInFlight: () => {
        const most = mostInFlight
        mostInFlight = 0
        return most
      },
    }
  }
  /** Moves past the time a refused fork option is left out for. */
  const waitOutRefusal = () => vi.advanceTimersByTimeAsync(60 * 60 * 1000 + 1)
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(performance, 'now').mockImplementation(() => Date.now())
  })
  afterEach(() => {
    // The cache keeps its clock reading until its own timer fires.
    vi.runOnlyPendingTimers()
    vi.useRealTimers()
  })
  const paths = (page: { documents: Array<{ title?: string }> }) =>
    page.documents.map((document) => document.title)

  it('leaves out a fork option the backend refused within the hour, then sends both searches at once', async () => {
    const gitlabGroup = backend(7, { accepts: () => false })
    const first = await searchGitLab(gitlabGroup.client, codeSearch('cache'), {
      groupId: 7,
      backend: 'source-a/7',
    })
    expect(gitlabGroup.sent).toEqual([true, false])
    gitlabGroup.sent.length = 0
    const recent = await searchGitLab(gitlabGroup.client, codeSearch('cache'), {
      groupId: 7,
      backend: 'source-a/7',
    })
    expect(gitlabGroup.sent).toEqual([false])
    expect(paths(recent)).toEqual(paths(first))
    expect(gitlabGroup.takeMostInFlight()).toBe(1)

    await vi.advanceTimersByTimeAsync(59 * 60 * 1000)
    gitlabGroup.sent.length = 0
    await searchGitLab(gitlabGroup.client, codeSearch('cache'), {
      groupId: 7,
      backend: 'source-a/7',
    })
    expect(gitlabGroup.sent).toEqual([false])

    await waitOutRefusal()
    gitlabGroup.sent.length = 0
    const second = await searchGitLab(gitlabGroup.client, codeSearch('cache'), {
      groupId: 7,
      backend: 'source-a/7',
    })
    expect(gitlabGroup.takeMostInFlight()).toBe(2)
    expect(gitlabGroup.sent).toEqual([true, false])
    expect(paths(second)).toEqual(paths(first))
  })

  it('keeps the answer with forks once the backend accepts the option, and forgets the refusal', async () => {
    let accepts = false
    const gitlabGroup = backend(8, { accepts: () => accepts })
    await searchGitLab(gitlabGroup.client, codeSearch('cache'), {
      groupId: 8,
      backend: 'source-a/8',
    })
    accepts = true
    await waitOutRefusal()
    const page = await searchGitLab(gitlabGroup.client, codeSearch('cache'), {
      groupId: 8,
      backend: 'source-a/8',
    })
    expect(paths(page)).toEqual(['with-forks.ts'])
    gitlabGroup.sent.length = 0
    await searchGitLab(gitlabGroup.client, codeSearch('cache'), {
      groupId: 8,
      backend: 'source-a/8',
    })
    expect(gitlabGroup.sent).toEqual([true])
  })

  it('never remembers a refusal of the query itself as one of the fork option', async () => {
    const gitlabGroup = backend(9, { accepts: () => false, refuses: (query) => query === 'bad[' })
    await expect(
      searchGitLab(gitlabGroup.client, codeSearch('bad['), { groupId: 9, backend: 'source-b/9' })
    ).rejects.toThrow()
    gitlabGroup.takeMostInFlight()
    await searchGitLab(gitlabGroup.client, codeSearch('cache'), {
      groupId: 9,
      backend: 'source-b/9',
    })
    expect(gitlabGroup.takeMostInFlight()).toBe(1)
  })
})

describe('GitLab instance-wide search', () => {
  const instanceSearch = (kind: 'code' | 'issues'): NativeSearchInput => ({
    query: 'cache',
    limit: 10,
    scopes: [],
    native: { provider: 'gitlab', query: 'cache', kind },
  })

  it('searches every project at once, archived projects and forks included', async () => {
    const { client, requests } = gitlab({
      '/api/v4/search': (query) =>
        query?.scope === 'blobs' &&
        query.include_archived === 'true' &&
        query.exclude_forks === 'false'
          ? [{ basename: 'a.ts', path: 'a.ts', data: 'cache', project_id: 42, ref: 'main' }]
          : [],
    })
    const page = await searchGitLab(client, instanceSearch('code'), {
      instance: true,
      backend: 'source-a/instance',
    })
    expect(page.documents.map((document) => [document.container, document.title])).toEqual([
      ['42', 'a.ts'],
    ])
    expect(requests).toEqual(['/api/v4/search'])
  })

  it('finds a person’s issues in every project, not only the token’s own', async () => {
    const { client } = gitlab({
      '/api/v4/issues': (query) =>
        query?.author_id === '7' && query.scope === 'all' && query.non_archived === 'false'
          ? [{ iid: 1, project_id: 42, title: 'Archived', updated_at: '2026-11-01T00:00:00Z' }]
          : [],
    })
    const page = await searchGitLab(client, instanceSearch('issues'), {
      instance: true,
      person: { id: 7, emails: ['ada@example.com'] },
    })
    expect(page.documents.map((document) => document.title)).toEqual(['Archived'])
  })

  it('lists dated issues across the instance, archived projects included', async () => {
    const { client, requests } = gitlab({
      '/api/v4/issues': (query) =>
        query?.scope === 'all' &&
        query.non_archived === 'false' &&
        query.include_archived === undefined &&
        query.search === 'cache' &&
        query.updated_after === '2026-11-01T00:00:00.000Z' &&
        query.order_by === 'updated_at'
          ? [{ iid: 1, project_id: 42, title: 'Dated', updated_at: '2026-11-02T00:00:00Z' }]
          : [],
    })
    const page = await searchGitLab(
      client,
      { ...instanceSearch('issues'), filters: { startDate: '2026-11-01T00:00:00Z' } },
      { instance: true }
    )
    expect(page.documents.map((document) => document.title)).toEqual(['Dated'])
    expect(requests).toEqual(['/api/v4/issues'])
  })
})
