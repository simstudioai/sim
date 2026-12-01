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
  it('lists and matches recent commits when the instance has no advanced search', async () => {
    const { client, requests } = gitlab({
      '/api/v4/application/settings': () => ({ elasticsearch_search: false }),
      '/api/v4/projects/42/repository/commits': () => [
        commit('Fix the cache eviction race'),
        commit('Bump version', 'aaaaaaa1'),
      ],
    })
    const page = await searchGitLab(client, commitSearch('cache race'))
    expect(page.documents.map((document) => document.id)).toEqual([SHA])
    expect(page.documents[0]?.kind).toBe('commits')
    expect(page.message).toContain('advanced search')
    expect(requests).not.toContain('/api/v4/projects/42/search')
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
      const input = commitSearch('cache', { limit: 4 })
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
    const input = commitSearch('cache', { limit: 4 })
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
    expect(requests).toEqual(['/api/v4/application/settings'])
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
    await searchGitLab(client, commitSearch('cache'), { ref: 'release' })
    expect(branches).toEqual(['release', 'release'])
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
