import { describe, expect, it } from 'vitest'
import { readGitLab, searchGitLab } from '@/lib/sim-search/live/gitlab'
import { NativeSearchError } from '@/lib/sim-search/live/http'
import type { NativeClient, NativeSearchInput } from '@/lib/sim-search/live/types'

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
