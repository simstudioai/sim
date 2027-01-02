import { createDeferred, flushMacrotask, queueTableRows, schemaMock } from '@sim/testing'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import {
  knowledgeAccessScopeMock,
  knowledgeAccessScopeMockFns,
} from '@sim/testing/mocks/knowledge-access-scope.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { groupToken } from '@/lib/knowledge/access/tokens'
import {
  adminGitLabAccountsHolding,
  createAdminGitLabSession,
  listAdminGitLabAccounts,
  resolveAdminGitLabAccount,
} from '@/lib/knowledge/live/gitlab-admin'
import { NativeRefusal, NativeSearchError, withJsonMemo } from '@/lib/knowledge/live/http'
import {
  withSearchDiagnostics,
  withSearchProviderDiagnostics,
} from '@/lib/knowledge/search/diagnostics'
import {
  gitLabCsvGroupToken,
  setGitLabCsvContext,
} from '@/connectors/gitlab/permission-config/types'

const mocks = vi.hoisted(() => ({
  access: vi.fn(),
  seed: vi.fn(),
  directory: vi.fn(),
  acl: vi.fn(),
  search: vi.fn(),
  read: vi.fn(),
  grant: vi.fn(),
  grants: vi.fn(),
  metadata: vi.fn(),
  granting: vi.fn(),
  imported: vi.fn(),
  granted: vi.fn(),
}))
vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/knowledge/access/scope', () => knowledgeAccessScopeMock)
vi.mock('@/connectors/gitlab/permission-config/repository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/connectors/gitlab/permission-config/repository')>()),
  seedGitLabPermissionContext: mocks.seed,
}))
vi.mock('@/lib/knowledge/connectors/permission-store', () => ({
  connectorsGrantingSubject: mocks.granting,
  countConnectorMetadataItems: mocks.imported,
  countGrantedCollections: mocks.granted,
  hasConnectorPermissionGrant: mocks.grant,
  readConnectorPermissionGrants: mocks.grants,
  readConnectorPermissionMetadata: mocks.metadata,
}))
vi.mock('@/connectors/gitlab/permissions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/connectors/gitlab/permissions')>()),
  openGitLabDirectory: mocks.directory,
  getGitLabDocumentAcls: mocks.acl,
}))
vi.mock('@/lib/knowledge/live/gitlab', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/live/gitlab')>()),
  searchGitLab: mocks.search,
  readGitLab: mocks.read,
}))

const source = {
  id: 'source-a',
  config: { host: 'gitlab.example.com:8443', project: 'team/repo', contentTypes: 'all' },
}
const project = { id: 42, path_with_namespace: 'team/repo' }
const tokenUser = { id: 7, state: 'active', locked: false }
const own = 'u:reader@example.com'
const grant = groupToken({
  providerId: 'gitlab',
  tenantId: 'gitlab.example.com%3A8443/42',
  groupId: 'repository',
})!
const client = { json: vi.fn(), text: vi.fn(), bytes: vi.fn() }
/** Counts tests, giving each its own organization so no group search refusal carries over. */
let testIndex = 0
const session = (
  config: Record<string, unknown> = source.config,
  emptyRetryUntil?: number,
  signal = AbortSignal.timeout(5000)
) =>
  createAdminGitLabSession({
    owner: { organizationId: `org-${testIndex}` },
    userId: 'reader',
    source: { ...source, config },
    token: 'admin-token',
    client,
    signal,
    emptyRetryUntil,
  })
/** The fixed event counts a GitLab search reports on its provider summary. */
const signalsOf = async <T>(run: () => Promise<T>) => {
  const diagnostics = getMockLogger('KnowledgeSearchDiagnostics')
  diagnostics.info.mockClear()
  const result = await withSearchDiagnostics({ surface: 'copilot' }, () =>
    withSearchProviderDiagnostics({ provider: 'gitlab' }, run)
  )
  const summary = diagnostics.info.mock.calls.find(
    ([message]) => message === 'Live search provider completed'
  )?.[1] as { signals?: Record<string, number> } | undefined
  return { result, signals: summary?.signals ?? {} }
}
const file = { id: 'src/a.ts', container: '42', kind: 'code', revision: 'main' }
const dated = { startDate: '2026-11-01T00:00:00Z' }
/** A GitLab search per kind that refuses dated code and wiki searches, as the real one does. */
const searchRefusingUndated = async (
  _client: unknown,
  input: { filters?: unknown; native: { kind: string } }
) => {
  if (input.filters && ['code', 'wiki'].includes(input.native.kind))
    throw new NativeRefusal('date_filter_unsupported', 'GitLab code/wiki search has no dates.')
  return {
    documents: [
      { id: '1', container: '42', kind: input.native.kind, title: '', url: '', content: '' },
    ],
  }
}

beforeEach(() => {
  testIndex += 1
  vi.resetAllMocks()
  knowledgeAccessScopeMockFns.mockCreateUserKnowledgeAccessProvider.mockImplementation(() => ({
    get: mocks.access,
  }))
  mocks.access.mockResolvedValue({ kind: 'user', userId: 'reader', tokens: [own] })
  mocks.directory.mockResolvedValue({
    providerId: 'gitlab',
    tenantId: 'gitlab.example.com%3A8443/42',
    listGroups: async () => [{ id: 'repository' }],
    listGroupMembers: async () => ({ complete: true, memberTokens: [own] }),
  })
  mocks.acl.mockImplementation(async (_token, _config, docs) =>
    Object.fromEntries(docs.map((doc: { externalId: string }) => [doc.externalId, [grant]]))
  )
  client.json.mockImplementation(async (path: string) =>
    path === '/api/v4/user' ? tokenUser : project
  )
  mocks.search.mockResolvedValue({ documents: [] })
})

describe('administrator-managed live GitLab authorization', () => {
  it('requires the viewer’s verified identity even when an administrator token is available', async () => {
    mocks.access.mockResolvedValue({ kind: 'user', userId: 'reader', tokens: ['org', 'pub'] })
    await expect(session()).rejects.toThrow('verified organization identity')
    expect(mocks.directory).not.toHaveBeenCalled()
    expect(client.json).not.toHaveBeenCalled()
  })
  it('recomputes membership for each search/read operation and never uses stored administrator groups', async () => {
    expect(await (await session()).verify(file)).toBe(true)
    mocks.access.mockResolvedValue({ kind: 'user', userId: 'reader', tokens: [own, grant] })
    mocks.directory.mockResolvedValue({
      providerId: 'gitlab',
      tenantId: 'gitlab.example.com%3A8443/42',
      listGroups: async () => [{ id: 'repository' }],
      listGroupMembers: async () => ({ complete: true, memberTokens: [] }),
    })
    expect(await (await session()).verify(file)).toBe(false)
  })
  it('reads the project while membership is still being checked', async () => {
    const membership = createDeferred<void>()
    mocks.directory.mockResolvedValue({
      providerId: 'gitlab',
      tenantId: 'gitlab.example.com%3A8443/42',
      listGroups: async () => [{ id: 'repository' }],
      listGroupMembers: async () => {
        await membership.promise
        return { complete: true, memberTokens: [own] }
      },
    })
    const opening = session()
    await flushMacrotask()
    expect(client.json.mock.calls.map(([path]) => path)).toContain('/api/v4/projects/team%2Frepo')
    membership.resolve()
    expect(await (await opening).verify(file)).toBe(true)
  })
  it('reports a membership failure even when the project read also fails', async () => {
    mocks.directory.mockRejectedValue(new Error('GitLab denied access.'))
    client.json.mockRejectedValue(new NativeSearchError('rate_limited', 'Slow down', 30))
    await expect(session()).rejects.toThrow('GitLab denied access.')
  })
  it('fails closed on incomplete permission enumeration', async () => {
    mocks.directory.mockResolvedValue({
      listGroups: async () => [{ id: 'repository' }],
      listGroupMembers: async () => ({ complete: false, memberTokens: [own] }),
    })
    await expect(session()).rejects.toThrow('could not be verified')
  })
  it('cannot widen the configured host/project through a native query or forged document reference', async () => {
    const current = await session()
    expect(
      await current.search({
        query: 'secret',
        limit: 10,
        scopes: [],
        native: { provider: 'gitlab', query: 'secret', project: 'other/private', kind: 'code' },
      })
    ).toEqual({
      documents: [],
      outOfScope: true,
      message: expect.stringContaining('No GitLab group or project searched here'),
    })
    expect(await current.verify({ ...file, container: '99' })).toBe(false)
    expect(mocks.search).not.toHaveBeenCalled()
    expect(mocks.acl).not.toHaveBeenCalled()
  })
  it.each([
    ['TEAM/Repo', true],
    ['/team/repo.git/', true],
    ['https://gitlab.example.com:8443/team/repo/-/issues', true],
    ['team/repo', false],
    ['42', false],
  ])(
    'searches the configured project when a native query names it as %s',
    async (named, normalized) => {
      mocks.search.mockResolvedValue({ documents: [{ ...file }] })
      const { result, signals } = await signalsOf(async () =>
        (await session()).search({
          query: 'secret',
          limit: 10,
          scopes: [],
          native: { provider: 'gitlab', query: 'secret', project: named, kind: 'code' },
        })
      )
      expect(result.documents).toHaveLength(1)
      expect(mocks.search.mock.calls[0]?.[1].native.project).toBe('42')
      expect(signals['gitlab.project_normalized']).toBe(normalized ? 1 : undefined)
    }
  )
  it('says it does not search a collection the source does not serve', async () => {
    const page = await (
      await session({ ...source.config, contentTypes: 'wiki' })
    ).search({
      query: 'secret',
      limit: 10,
      scopes: [],
      native: { provider: 'gitlab', query: 'secret', kind: 'merge_requests' },
    })
    expect(page).toEqual({
      documents: [],
      outOfScope: true,
      message: expect.stringContaining('does not search merge requests'),
    })
    expect(mocks.search).not.toHaveBeenCalled()
  })
  it('gets current confidential issue and author metadata before invoking the canonical ACL evaluator', async () => {
    const current = await session()
    client.json.mockResolvedValue({
      project_id: 42,
      iid: 7,
      confidential: true,
      author: { id: 8 },
      assignees: [{ id: 9 }],
    })
    await current.verify({ id: '7', container: '42', kind: 'issues' })
    expect(mocks.acl).toHaveBeenCalledWith(
      'admin-token',
      source.config,
      [
        expect.objectContaining({
          externalId: 'issue:7',
          metadata: { confidential: true, authorId: 8, assigneeIds: [9] },
        }),
      ],
      expect.any(Object)
    )
  })
  it('checks confidentiality from the content response again before returning a document', async () => {
    const current = await session()
    client.json.mockResolvedValue({
      project_id: 42,
      iid: 7,
      confidential: false,
      author: { id: 8 },
      assignees: [],
    })
    mocks.read.mockResolvedValue({
      id: '7',
      container: '42',
      kind: 'issues',
      title: 'Secret',
      content: 'private',
      accessMetadata: { confidential: true, authorId: 9, assigneeIds: [] },
    })
    mocks.acl.mockImplementation(async (_token, _config, docs) => ({
      'issue:7': docs[0].metadata.confidential ? [] : [grant],
    }))
    await expect(current.read({ id: '7', container: '42', kind: 'issues' })).rejects.toThrow(
      'unavailable to your account'
    )
    expect(mocks.acl).toHaveBeenCalledTimes(2)
  })
  it('serves a commit only from the history of the ref a source is limited to, under the repository ACL', async () => {
    const sha = '4109c2d872d5fdb1ed057400d103766aaea97f98'
    const commit = { id: sha, container: '42', kind: 'commits' }
    const current = await session({ ...source.config, ref: 'v1.2.0' })
    client.json.mockResolvedValue({ id: 'aaaaaaa1aaaaaaa1aaaaaaa1aaaaaaa1aaaaaaa1' })
    expect(await current.verify(commit)).toBe(false)
    client.json.mockRejectedValue(new NativeSearchError('unavailable', 'Unrelated', undefined, 400))
    expect(await current.verify(commit)).toBe(false)
    expect(mocks.acl).not.toHaveBeenCalled()
    client.json.mockResolvedValue({ id: sha })
    expect(await current.verify(commit)).toBe(true)
    await current.search({
      query: 'fix',
      limit: 10,
      scopes: [],
      native: { provider: 'gitlab', query: 'fix', kind: 'commits' },
    })
    expect(mocks.search).toHaveBeenCalledWith(client, expect.any(Object), { ref: 'v1.2.0' })
    expect(mocks.acl).toHaveBeenCalledWith(
      'admin-token',
      expect.any(Object),
      [expect.objectContaining({ externalId: `commit:${sha}` })],
      expect.any(Object)
    )
  })
  it('trusts a ref-scoped search for a commit’s ref and checks any other commit once', async () => {
    const sha = '4109c2d872d5fdb1ed057400d103766aaea97f98'
    const current = await session({ ...source.config, ref: 'main' })
    client.json.mockResolvedValue({ id: sha })
    expect(
      await current.verify({ id: sha, container: '42', kind: 'commits' }, { ref: 'main' })
    ).toBe(true)
    expect(client.json).toHaveBeenCalledTimes(1)
    expect(await current.verify({ id: sha.slice(0, 8), container: '42', kind: 'commits' })).toBe(
      true
    )
    expect(await current.verify({ id: sha, container: '42', kind: 'commits' })).toBe(true)
    expect(
      client.json.mock.calls.filter(([path]) => String(path).endsWith('/merge_base'))
    ).toHaveLength(1)
  })
  it('reads with no repository content from a source that does not serve code', async () => {
    const actual = await vi.importActual<typeof import('@/lib/knowledge/live/gitlab')>(
      '@/lib/knowledge/live/gitlab'
    )
    mocks.read.mockImplementation(actual.readGitLab)
    const current = await session({ ...source.config, contentTypes: 'merge_requests' })
    const mergeRequest = {
      project_id: 42,
      iid: 9,
      title: 'Add cache',
      description: 'Adds the cache layer',
      target_branch: 'main',
      author: { id: 8 },
      assignees: [],
    }
    client.json.mockImplementation(async (path: string) => {
      if (path.endsWith('/merge_requests/9')) return mergeRequest
      if (path.endsWith('/merge_requests/9/discussions')) return []
      if (path.endsWith('/merge_requests/9/diffs'))
        return [{ new_path: 'src/secret.ts', old_path: 'src/secret.ts', diff: '+const key = 1' }]
      return project
    })
    const document = await current.read({ id: '9', container: '42', kind: 'merge_requests' })
    expect(document.content).toContain('Adds the cache layer')
    expect(document.content).not.toContain('const key')
    expect(document.content).toContain('Changes are not shown')
  })
  it('leaves commits out of a source that limits code to a path, whose commits span other files', async () => {
    const current = await session({ ...source.config, pathPrefix: 'docs' })
    expect(await current.verify({ id: '4109c2d8', container: '42', kind: 'commits' })).toBe(false)
    await current.search({
      query: 'fix',
      limit: 10,
      scopes: [],
      native: { provider: 'gitlab', query: 'fix', kind: 'commits' },
    })
    expect(mocks.search).not.toHaveBeenCalled()
  })
  it('searches commits only when asked, as a search without a source does', async () => {
    mocks.search.mockImplementation(async (_client, input) => ({
      documents: [
        { id: '1', container: '42', kind: input.native.kind, title: '', url: '', content: '' },
      ],
    }))
    const page = await (await session()).search({ query: 'fix', limit: 10, scopes: [] })
    expect(page.documents.map((document) => document.kind).sort()).toEqual([
      'code',
      'issues',
      'merge_requests',
      'wiki',
    ])
  })
  it('leaves undated code and wiki out of a dated search without a kind, saying so', async () => {
    mocks.search.mockImplementation(searchRefusingUndated)
    const page = await (
      await session()
    ).search({
      query: 'fix',
      limit: 10,
      scopes: [],
      filters: dated,
    })
    expect(page.documents.map((document) => document.kind).sort()).toEqual([
      'issues',
      'merge_requests',
    ])
    expect(page.partial).toBeFalsy()
    expect(page.message).toContain('no dates')
  })
  it('answers a dated search of a wiki-only source without a kind as out of scope', async () => {
    mocks.search.mockImplementation(searchRefusingUndated)
    const page = await (
      await session({ ...source.config, contentTypes: 'wiki' })
    ).search({
      query: 'fix',
      limit: 10,
      scopes: [],
      filters: dated,
    })
    expect(page).toEqual({
      documents: [],
      outOfScope: true,
      message: expect.stringContaining('no dates'),
    })
    expect(mocks.search).not.toHaveBeenCalled()
  })
  it('filters by the viewer’s own verified email for involving me, never the source’s account', async () => {
    const current = await session()
    const paths: string[] = []
    client.json.mockImplementation(
      async (path: string, options?: { query?: { search?: string } }) => {
        paths.push(path)
        if (path === '/api/v4/users')
          return options?.query?.search === 'reader@example.com'
            ? [{ id: 5, email: 'reader@example.com', state: 'active', confirmed_at: '2026-01-01' }]
            : []
        if (path === '/api/v4/users/5/emails') return []
        return project
      }
    )
    await current.search({ query: 'fix', limit: 10, scopes: [], involving: 'me' })
    expect(paths).not.toContain('/api/v4/user')
    expect(
      mocks.search.mock.calls.map(([, input, scope]) => [input.native.kind, scope.person])
    ).toEqual([
      ['issues', { id: 5, emails: ['reader@example.com'] }],
      ['merge_requests', { id: 5, emails: ['reader@example.com'] }],
    ])
  })
})

describe('non-admin token and CSV permissions', () => {
  beforeEach(() => {
    mocks.grant.mockResolvedValue(true)
    mocks.seed.mockImplementation(async (_id, context) =>
      setGitLabCsvContext(context, {
        connectorId: 'source-a',
        host: 'gitlab.example.com:8443',
        projectId: 42,
        projectPath: 'team/repo',
      })
    )
    mocks.access.mockResolvedValue({
      kind: 'user',
      userId: 'reader',
      tokens: [own, gitLabCsvGroupToken('source-a')],
    })
    mocks.acl.mockResolvedValue({ 'file:src/a.ts': [gitLabCsvGroupToken('source-a')] })
  })
  it('uses the current connector-local grant without requiring a personal account or an admin token', async () => {
    expect(await (await session()).verify(file)).toBe(true)
    expect(mocks.directory).not.toHaveBeenCalled()
  })
  it('uses current CSV grants while a legacy indexed ACL rewrite remains pending', async () => {
    mocks.access.mockResolvedValue({ kind: 'user', userId: 'reader', tokens: [own] })

    expect(await (await session()).verify(file)).toBe(true)

    expect(mocks.grant).toHaveBeenCalledExactlyOnceWith('source-a', 'project', own)
  })
  it('does not accept a grant from another configured source', async () => {
    mocks.grant.mockResolvedValue(false)
    mocks.access.mockResolvedValue({
      kind: 'user',
      userId: 'reader',
      tokens: [own, gitLabCsvGroupToken('source-b')],
    })
    await expect(session()).rejects.toThrow('not available')
    expect(client.json).not.toHaveBeenCalled()
  })
  it('fails closed when the configured project identity changes after the CSV was uploaded', async () => {
    client.json.mockImplementation(async (path: string) =>
      path === '/api/v4/user' ? tokenUser : { ...project, id: 99 }
    )
    await expect(session()).rejects.toThrow('update permissions')
  })
  it('reads the token identity and the project together', async () => {
    const answers = createDeferred<void>()
    const started: string[] = []
    client.json.mockImplementation(async (path: string) => {
      started.push(path)
      await answers.promise
      return path === '/api/v4/user' ? tokenUser : project
    })
    const opening = session()
    await flushMacrotask()
    expect(started).toEqual(['/api/v4/user', '/api/v4/projects/team%2Frepo'])
    answers.resolve()
    await opening
  })
  it('reports an inactive token identity even when the project read also fails', async () => {
    client.json.mockImplementation(async (path: string) => {
      if (path === '/api/v4/user') return { ...tokenUser, state: 'blocked' }
      throw new NativeSearchError('unavailable', 'Project unavailable', undefined, 404)
    })
    await expect(session()).rejects.toMatchObject({ status: 'reconnect' })
  })
  it('reports an inactive token identity before a malformed project reference', async () => {
    client.json.mockResolvedValue({ ...tokenUser, state: 'blocked' })
    await expect(session({ ...source.config, project: '..' })).rejects.toMatchObject({
      status: 'reconnect',
    })
  })
  it('observes CSV revocation on the next operation', async () => {
    expect(await (await session()).verify(file)).toBe(true)
    mocks.access.mockResolvedValue({ kind: 'user', userId: 'reader', tokens: [own] })
    mocks.grant.mockResolvedValue(false)
    await expect(session()).rejects.toThrow('not available')
  })
})

describe('administrator-managed GitLab group search with CSV permissions', () => {
  const groupConfig = {
    host: 'gitlab.example.com:8443',
    scope: 'group',
    group: 'team',
    contentTypes: 'all',
  }
  const summary = { filename: 'grants.csv', uploadedAt: '2026-11-01T00:00:00.000Z', rowCount: 1 }
  const groupScope = (scope: unknown) => (scope as { groupId?: number } | undefined)?.groupId
  beforeEach(() => {
    mocks.metadata.mockResolvedValue([
      {
        revision: 3,
        metadata: {
          mode: 'csv',
          userMapping: summary,
          projectPermissions: summary,
          host: 'gitlab.example.com:8443',
          group: { id: 7, path: 'team', includeSubgroups: false },
          projects: [{ id: 42, path: 'team/repo' }],
        },
      },
    ])
    mocks.grants.mockResolvedValue(new Set(['project:42']))
    mocks.grant.mockResolvedValue(true)
    client.json.mockImplementation(async (path: string) =>
      path === '/api/v4/groups/7'
        ? { id: 7, full_path: 'team' }
        : path === '/api/v4/user'
          ? tokenUser
          : project
    )
  })
  it('searches the commits of a source limited to a branch project by project, never across the group', async () => {
    await (
      await session({ ...groupConfig, ref: 'main' })
    ).search({
      query: 'fix',
      limit: 10,
      scopes: [],
      native: { provider: 'gitlab', query: 'fix', kind: 'commits' },
    })
    expect(mocks.search).toHaveBeenCalled()
    expect(mocks.search.mock.calls.map(([, , scope]) => groupScope(scope))).not.toContain(7)
  })
  describe('code searches of groups under one top-level group', () => {
    /** Each source's imported group; every test uses its own host and sources, so no refusal carries over. */
    const imported = new Map<string, { id: number; path: string; host: string }>()
    /** Whether each group code search sent `exclude_forks`, by group ID; every host here refuses it. */
    const sent = new Map<number, boolean[]>()
    beforeEach(async () => {
      imported.clear()
      sent.clear()
      const { searchGitLab } = await vi.importActual<typeof import('@/lib/knowledge/live/gitlab')>(
        '@/lib/knowledge/live/gitlab'
      )
      mocks.search.mockImplementation(searchGitLab)
      mocks.metadata.mockImplementation(async ([id]: string[]) => {
        const group = imported.get(id)
        if (!group) return []
        return [
          {
            revision: 3,
            metadata: {
              mode: 'csv',
              userMapping: summary,
              projectPermissions: summary,
              host: group.host,
              group: { id: group.id, path: group.path, includeSubgroups: false },
              projects: [{ id: 42, path: `${group.path}/repo` }],
            },
          },
        ]
      })
      client.json.mockImplementation(
        async (path: string, options?: { query?: Record<string, string> }) => {
          const searched = /^\/api\/v4\/groups\/(\d+)\/search$/.exec(path)
          if (searched) {
            const groupId = Number(searched[1])
            const forks = options?.query?.exclude_forks !== undefined
            sent.set(groupId, [...(sent.get(groupId) ?? []), forks])
            if (forks) throw new NativeSearchError('unavailable', 'Rejected (400).', undefined, 400)
            return []
          }
          const group = [...imported.values()].find(({ id }) => path === `/api/v4/groups/${id}`)
          if (group) return { id: group.id, full_path: group.path }
          return path === '/api/v4/user' ? tokenUser : project
        }
      )
    })
    /** Searches one group source's code and returns whether each of its group's searches sent the fork option. */
    const searchCode = async (
      sourceId: string,
      group: { id: number; path: string },
      host: string,
      owner: { organizationId?: string } = { organizationId: 'org' }
    ) => {
      imported.set(sourceId, { ...group, host })
      await (
        await createAdminGitLabSession({
          owner,
          userId: 'reader',
          source: { id: sourceId, config: { ...groupConfig, host, group: group.path } },
          token: 'admin-token',
          client,
          signal: AbortSignal.timeout(5000),
        })
      ).search({
        query: 'atlas',
        limit: 10,
        scopes: [],
        native: { provider: 'gitlab', query: 'atlas', kind: 'code' },
      })
      return sent.get(group.id)
    }

    it('leaves out the fork option for another subgroup once one under the same top-level group refused it', async () => {
      expect(await searchCode('source-a', { id: 7, path: 'Team/a' }, 'one.example.com')).toEqual([
        true,
        false,
      ])
      expect(await searchCode('source-b', { id: 8, path: 'team/b' }, 'one.example.com')).toEqual([
        false,
      ])
    })
    it('still asks for a group under another top-level group', async () => {
      await searchCode('source-c', { id: 7, path: 'team/a' }, 'two.example.com')
      expect(await searchCode('source-d', { id: 8, path: 'ops/a' }, 'two.example.com')).toEqual([
        true,
        false,
      ])
    })
    it('still asks for another owner’s group on a host of the same name', async () => {
      await searchCode('source-e', { id: 7, path: 'team/a' }, 'three.example.com')
      expect(
        await searchCode('source-f', { id: 8, path: 'team/b' }, 'three.example.com', {
          organizationId: 'other-org',
        })
      ).toEqual([true, false])
    })
    it('remembers a refusal only for the source when the owner is unknown', async () => {
      await searchCode('source-g', { id: 7, path: 'team/a' }, 'four.example.com', {})
      expect(
        await searchCode('source-h', { id: 8, path: 'team/b' }, 'four.example.com', {})
      ).toEqual([true, false])
    })
  })
  const groupSearch = async (config: Record<string, unknown> = groupConfig) =>
    (await session(config)).search({ query: 'atlas', limit: 10, scopes: [] })
  let imports = 100
  /** A fresh import of the group, since a group found moved is remembered per import. */
  const reimport = async (group: { path: string } = { path: 'team' }) => {
    const [listed] = await mocks.metadata()
    mocks.metadata.mockResolvedValue([
      {
        revision: (imports += 1),
        metadata: {
          ...listed.metadata,
          group: { ...listed.metadata.group, path: group.path },
          projects: [{ id: 42, path: `${group.path}/repo` }],
        },
      },
    ])
  }
  const kindOf = (input: unknown) => (input as { native: { kind: string } }).native.kind
  const hit = (kind: string) => ({ documents: [{ id: `${kind}-1`, container: '42', kind }] })
  describe('opening a project for a read', () => {
    const issue = { id: '7', container: '42', kind: 'issues' }
    const issuePath = '/api/v4/projects/42/issues/7'
    beforeEach(() => {
      mocks.acl.mockImplementation(async (_token, _config, docs) =>
        Object.fromEntries(
          docs.map((doc: { externalId: string }) => [
            doc.externalId,
            [gitLabCsvGroupToken('source-a')],
          ])
        )
      )
    })
    it('asks GitLab about the group alongside the project, not one round trip before', async () => {
      const answers = createDeferred<void>()
      const started: string[] = []
      client.json.mockImplementation(async (path: string) => {
        started.push(path)
        await answers.promise
        return path === '/api/v4/groups/7'
          ? { id: 7, full_path: 'team' }
          : path === '/api/v4/user'
            ? tokenUser
            : project
      })
      const verifying = session(groupConfig).then((current) => current.verify(file))
      await flushMacrotask()
      expect(started).toEqual(['/api/v4/groups/7', '/api/v4/user', '/api/v4/projects/42'])
      answers.resolve()
      expect(await verifying).toBe(true)
    })
    it('sends GitLab nothing for a project the viewer is no longer granted', async () => {
      mocks.grant.mockResolvedValue(false)
      await expect((await session(groupConfig)).read(issue)).rejects.toThrow('not available')
      expect(client.json).not.toHaveBeenCalled()
    })
    it('still refuses reads, searches and activity once GitLab has moved the group', async () => {
      mocks.search.mockResolvedValue(hit('issues'))
      client.json.mockImplementation(async (path: string) =>
        path === '/api/v4/groups/7'
          ? { id: 7, full_path: 'elsewhere' }
          : path === '/api/v4/user'
            ? tokenUser
            : project
      )
      type Session = Awaited<ReturnType<typeof session>>
      const operations: Array<(current: Session) => Promise<unknown>> = [
        (current) => current.read(issue),
        (current) => current.verify(file),
        (current) => current.search({ query: 'atlas', limit: 10, scopes: [] }),
        (current) =>
          current.activity({
            start: '2026-11-01T00:00:00.000Z',
            end: '2026-11-03T00:00:00.000Z',
            windowEnd: '2026-11-03T00:00:00.000Z',
            limit: 10,
            scopes: [],
          }),
      ]
      for (const operation of operations) {
        await reimport()
        await expect(session(groupConfig).then(operation)).rejects.toThrow('refresh')
      }
      // The search ran alongside the check, and the check's refusal replaced what it found.
      expect(mocks.search).toHaveBeenCalled()
    })
    it('fetches an issue once for the check before a read, the read, and the check after it', async () => {
      const { readGitLab } = await vi.importActual<typeof import('@/lib/knowledge/live/gitlab')>(
        '@/lib/knowledge/live/gitlab'
      )
      mocks.read.mockImplementation(readGitLab)
      client.json.mockImplementation(async (path: string) => {
        if (path === '/api/v4/groups/7') return { id: 7, full_path: 'team' }
        if (path === '/api/v4/user') return tokenUser
        if (path === issuePath)
          return { project_id: 42, iid: 7, title: 'Launch', confidential: false, author: { id: 8 } }
        if (path === `${issuePath}/discussions`) return []
        return project
      })
      const current = await createAdminGitLabSession({
        owner: { organizationId: 'org' },
        userId: 'reader',
        source: { ...source, config: groupConfig },
        token: 'admin-token',
        client: withJsonMemo(client),
        signal: AbortSignal.timeout(5000),
      })
      expect(await current.verify(issue)).toBe(true)
      expect((await current.read(issue)).title).toBe('Launch')
      expect(client.json.mock.calls.filter(([path]) => path === issuePath)).toHaveLength(1)
    })
  })
  describe('a search naming a project', () => {
    const named = async (project: string, config: Record<string, unknown> = groupConfig) =>
      signalsOf(async () =>
        (await session(config)).search({
          query: 'atlas',
          limit: 10,
          scopes: [],
          native: { provider: 'gitlab', query: 'atlas', project, kind: 'issues' },
        })
      )
    it.each([
      'team/repo',
      'Team/REPO',
      'https://gitlab.example.com:8443/team/repo',
      'https://GITLAB.example.com:8443/Team/Repo/-/issues/3',
      'team/repo.git/',
    ])('searches the group’s project it names as %s', async (project) => {
      mocks.search.mockResolvedValue(hit('issues'))
      const { result, signals } = await named(project)
      expect(result.documents).toHaveLength(1)
      expect(mocks.search.mock.calls[0]?.[1].native.project).toBe('42')
      expect(signals).toMatchObject({ 'gitlab.project_scoped': 1, 'gitlab.kind.issues': 1 })
    })
    it('matches a project URL without the default port written in the source host', async () => {
      mocks.search.mockResolvedValue(hit('issues'))
      const [listed] = await mocks.metadata()
      mocks.metadata.mockResolvedValue([
        { ...listed, metadata: { ...listed.metadata, host: 'gitlab.example.com:443' } },
      ])
      const { result } = await named('https://gitlab.example.com/team/repo', {
        ...groupConfig,
        host: 'gitlab.example.com:443',
      })
      expect(result.documents).toHaveLength(1)
    })
    it.each([
      ['a project the group does not hold', 'team/other'],
      ['a URL on another host', 'https://gitlab.other.example/team/repo'],
    ])('says why it found nothing for %s, searching nothing', async (_case, project) => {
      const { result, signals } = await named(project)
      expect(result).toEqual({
        documents: [],
        outOfScope: true,
        message: expect.stringContaining('No GitLab group or project searched here'),
      })
      expect(mocks.search).not.toHaveBeenCalled()
      expect(signals).toMatchObject({ 'gitlab.skipped_project_not_covered': 1 })
    })
    it('asks GitLab about the group only when it holds the project named', async () => {
      const groupChecks = () =>
        client.json.mock.calls.filter(([path]) => path === '/api/v4/groups/7')

      await named('team/other')
      expect(groupChecks()).toHaveLength(0)

      mocks.search.mockResolvedValue(hit('issues'))
      await named('team/repo')
      expect(groupChecks()).toHaveLength(1)
    })
    it('still refuses a project the group holds once GitLab has moved the group', async () => {
      await reimport()
      client.json.mockImplementation(async (path: string) =>
        path === '/api/v4/groups/7' ? { id: 7, full_path: 'elsewhere' } : project
      )

      await expect(named('team/repo')).rejects.toThrow('refresh')
      expect(mocks.search).not.toHaveBeenCalled()
    })
    it('answers a project the viewer is not granted as one the group does not hold', async () => {
      mocks.grants.mockResolvedValue(new Set())
      const denied = await named('team/repo')
      const absent = await named('team/other')
      expect(denied.result).toEqual(absent.result)
      expect(mocks.search).not.toHaveBeenCalled()
    })
  })
  describe('a group search alongside its group check', () => {
    const moved = { id: 7, full_path: 'elsewhere' }
    /** Answers the group check with `group`, and every other request as usual. */
    const groupAnswers = (group: () => Promise<unknown>) =>
      client.json.mockImplementation(async (path: string) =>
        path === '/api/v4/groups/7' ? group() : path === '/api/v4/user' ? tokenUser : project
      )
    const groupRequests = () =>
      client.json.mock.calls.filter(([path]) => path === '/api/v4/groups/7')
    it('starts the searches before GitLab answers the group check', async () => {
      const answer = createDeferred<void>()
      groupAnswers(async () => {
        await answer.promise
        return { id: 7, full_path: 'team' }
      })
      mocks.search.mockImplementation(async (_client, input) => hit(kindOf(input)))
      const searching = groupSearch()
      await flushMacrotask()
      expect(groupRequests()).toHaveLength(1)
      expect(mocks.search).toHaveBeenCalled()
      answer.resolve()
      expect((await searching).documents.length).toBeGreaterThan(0)
    })
    it.each([
      [
        'is rate limited',
        () =>
          mocks.search.mockRejectedValue(
            new NativeSearchError('rate_limited', 'Slow down', 30, 429)
          ),
      ],
      ['finds results', () => mocks.search.mockImplementation(async (_c, i) => hit(kindOf(i)))],
    ])('refuses a moved group the same way when its search %s', async (_case, searches) => {
      await reimport()
      const answer = createDeferred<void>()
      groupAnswers(async () => {
        await answer.promise
        return moved
      })
      searches()
      const searching = groupSearch()
      searching.catch(() => {})
      await flushMacrotask()
      expect(mocks.search).toHaveBeenCalled()
      answer.resolve()
      await expect(searching).rejects.toMatchObject({ refusal: 'group_moved' })
    })
    it('holds a search that fails before the group check, and reports it once the check passes', async () => {
      const answer = createDeferred<void>()
      groupAnswers(async () => {
        await answer.promise
        return { id: 7, full_path: 'team' }
      })
      const limited = new NativeSearchError('rate_limited', 'Slow down', 30, 429)
      mocks.search.mockRejectedValue(limited)
      let settled = false
      const searching = groupSearch()
      searching.then(
        () => {
          settled = true
        },
        () => {
          settled = true
        }
      )
      await flushMacrotask()
      expect(settled).toBe(false)
      answer.resolve()
      await expect(searching).rejects.toBe(limited)
    })
    it('cancels the searches still waiting on GitLab once the group check fails', async () => {
      await reimport()
      const answer = createDeferred<void>()
      const searches: AbortSignal[] = []
      client.json.mockImplementation(async (path: string, options?: { signal?: AbortSignal }) => {
        if (path === '/api/v4/groups/7') {
          await answer.promise
          return moved
        }
        const signal = options?.signal
        if (!signal) return path === '/api/v4/user' ? tokenUser : project
        searches.push(signal)
        return new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason))
        )
      })
      mocks.search.mockImplementation(async (scoped) => {
        await scoped.json('/api/v4/groups/7/search', { query: {} })
        return { documents: [] }
      })
      const searching = groupSearch()
      searching.catch(() => {})
      await flushMacrotask()
      expect(searches.length).toBeGreaterThan(0)
      expect(searches.some((signal) => signal.aborted)).toBe(false)
      answer.resolve()
      await expect(searching).rejects.toMatchObject({ refusal: 'group_moved' })
      expect(searches.every((signal) => signal.aborted)).toBe(true)
    })
    it('refuses a moved group’s next searches without asking GitLab, until it is imported again', async () => {
      await reimport()
      groupAnswers(async () => moved)
      await expect(groupSearch()).rejects.toMatchObject({ refusal: 'group_moved' })
      client.json.mockClear()
      mocks.search.mockClear()

      await expect(groupSearch()).rejects.toMatchObject({ refusal: 'group_moved' })
      expect(client.json).not.toHaveBeenCalled()
      expect(mocks.search).not.toHaveBeenCalled()

      await reimport({ path: 'elsewhere' })
      mocks.search.mockImplementation(async (_client, input) => hit(kindOf(input)))
      const page = await groupSearch({ ...groupConfig, group: 'elsewhere' })
      expect(page.documents.length).toBeGreaterThan(0)
    })
    it('answers a failed group check with its own error, and asks GitLab again next time', async () => {
      await reimport()
      const failure = new NativeSearchError('unavailable', 'GitLab failed', undefined, 500)
      groupAnswers(async () => {
        throw failure
      })
      mocks.search.mockRejectedValue(new NativeSearchError('rate_limited', 'Slow down', 30, 429))
      await expect(groupSearch()).rejects.toBe(failure)

      groupAnswers(async () => ({ id: 7, full_path: 'team' }))
      mocks.search.mockImplementation(async (_client, input) => hit(kindOf(input)))
      expect((await groupSearch()).documents.length).toBeGreaterThan(0)
      expect(groupRequests()).toHaveLength(2)
    })
  })
  it('says it does not search a collection the group source does not serve', async () => {
    const { result, signals } = await signalsOf(async () =>
      (await session({ ...groupConfig, contentTypes: 'both' })).search({
        query: 'atlas',
        limit: 10,
        scopes: [],
        native: { provider: 'gitlab', query: 'atlas', kind: 'code' },
      })
    )
    expect(result).toEqual({
      documents: [],
      outOfScope: true,
      message: expect.stringContaining('does not search code'),
    })
    expect(mocks.search).not.toHaveBeenCalled()
    expect(signals).toMatchObject({ 'gitlab.skipped_kind_not_served': 1, 'gitlab.kind.code': 1 })
  })
  it('searches every collection on the first page, even when the first one has results', async () => {
    mocks.search.mockImplementation(async (_client, input) => hit(kindOf(input)))
    const page = await groupSearch()
    const kinds = mocks.search.mock.calls.map(([, input]) => kindOf(input))
    expect(kinds.length).toBeGreaterThan(1)
    expect(page.documents.map((document) => document.kind).sort()).toEqual([...kinds].sort())
    expect(page.partial).toBe(false)
  })
  /** Every collection answers with as many results as it was asked for, and more pages. */
  const fullPages = () =>
    mocks.search.mockImplementation(async (_client, input) => ({
      documents: Array.from({ length: (input as { limit: number }).limit }, (_, n) => ({
        id: `${kindOf(input)}-${n}`,
        container: '42',
        kind: kindOf(input),
      })),
      nextCursor: '2',
    }))
  it.each([10, 2])(
    'never returns more than the page size (%i) and keeps every collection continuable',
    async (limit) => {
      fullPages()
      const page = await (await session(groupConfig)).search({ query: 'atlas', limit, scopes: [] })
      expect(page.documents.length).toBeGreaterThan(0)
      expect(page.documents.length).toBeLessThanOrEqual(limit)
      expect(page.nextCursor).toBeDefined()
    }
  )
  it('refuses a cursor whose collection page size exceeds the page', async () => {
    const forged = {
      revision: 3,
      pageSize: 10,
      collectionPageSize: 100,
      kinds: ['issues'],
      nextKind: 0,
      capped: false,
      positions: [{ mode: 'group', projectIndex: 0 }],
    }
    await expect(
      (await session(groupConfig)).search({
        query: 'atlas',
        limit: 10,
        scopes: [],
        native: {
          provider: 'gitlab',
          query: 'atlas',
          kind: 'issues',
          cursor: `g1.${Buffer.from(JSON.stringify(forged)).toString('base64url')}`,
        },
      })
    ).rejects.toThrow('Restart the search')
    expect(mocks.search).not.toHaveBeenCalled()
  })
  it('keeps each collection’s page size on later pages', async () => {
    fullPages()
    const sources = await session(groupConfig)
    const first = await sources.search({ query: 'atlas', limit: 10, scopes: [] })
    const sizes = mocks.search.mock.calls.map(([, input]) => input.limit)
    mocks.search.mockClear()
    await sources.search({
      query: 'atlas',
      limit: 10,
      scopes: [],
      native: { provider: 'gitlab', query: 'atlas', cursor: first.nextCursor },
    })
    expect(mocks.search.mock.calls.map(([, input]) => input.limit)).toEqual(sizes)
  })
  it('keeps the other collections’ results when one group search fails', async () => {
    mocks.search.mockImplementation(async (_client, input) => {
      if (kindOf(input) === 'code')
        throw new NativeSearchError('unavailable', 'GitLab code search failed.', undefined, 500)
      return hit(kindOf(input))
    })
    const page = await groupSearch()
    expect(page.documents.length).toBeGreaterThan(0)
    expect(page.documents.map((document) => document.kind)).not.toContain('code')
    expect(page.partial).toBe(true)
    expect(page.message).toContain('GitLab code search failed.')
  })
  it('leaves a failing collection out of later pages and ends paging cleanly', async () => {
    mocks.search.mockImplementation(async (_client, input) => {
      const kind = kindOf(input)
      if (kind === 'code')
        throw new NativeSearchError('unavailable', 'GitLab code search failed.', undefined, 500)
      const cursor = (input as { native: { cursor?: string } }).native.cursor
      return kind === 'issues' && !cursor ? { ...hit(kind), nextCursor: '2' } : hit(kind)
    })
    const sources = await session(groupConfig)
    const first = await sources.search({ query: 'atlas', limit: 10, scopes: [] })
    const second = await sources.search({
      query: 'atlas',
      limit: 10,
      scopes: [],
      native: { provider: 'gitlab', query: 'atlas', cursor: first.nextCursor },
    })
    expect(second.documents.map((document) => document.kind)).toEqual(['issues'])
    expect(second.partial).toBe(true)
    expect(second.nextCursor).toBeUndefined()
    expect(mocks.search.mock.calls.filter(([, input]) => kindOf(input) === 'code')).toHaveLength(1)
  })
  it('reports the failure when no collection actually searched', async () => {
    mocks.grants.mockResolvedValue(new Set())
    mocks.search.mockImplementation(async (_client, input) => {
      if (kindOf(input) === 'merge_requests')
        throw new NativeSearchError(
          'unavailable',
          'GitLab merge request search failed.',
          undefined,
          500
        )
      throw new NativeSearchError('unavailable', 'Group search refused.', undefined, 400)
    })
    await expect(groupSearch()).rejects.toThrow('GitLab merge request search failed.')
  })
  it('runs the project searches of refused collections before reporting another collection’s failure', async () => {
    mocks.search.mockImplementation(async (_client, input, scope) => {
      const kind = kindOf(input)
      if (groupScope(scope) === undefined) return hit(kind)
      if (kind === 'merge_requests')
        throw new NativeSearchError(
          'unavailable',
          'GitLab merge request search failed.',
          undefined,
          500
        )
      throw new NativeSearchError('unavailable', 'Group search refused.', undefined, 400)
    })
    const page = await groupSearch()
    expect(page.documents.length).toBeGreaterThan(0)
    expect(page.partial).toBe(true)
    expect(page.message).toContain('GitLab merge request search failed.')
  })
  it('keeps the other collections’ results when one is rate limited, and retries it on the next page', async () => {
    mocks.search.mockImplementation(async (_client, input) => {
      if (kindOf(input) === 'merge_requests')
        throw new NativeSearchError('rate_limited', 'Slow down.', 60)
      return hit(kindOf(input))
    })
    const sources = await session(groupConfig)
    const first = await sources.search({ query: 'atlas', limit: 10, scopes: [] })
    expect(first.documents.length).toBeGreaterThan(0)
    expect(first.partial).toBe(true)
    expect(first.message).toContain('Slow down.')
    mocks.search.mockClear()
    await expect(
      sources.search({
        query: 'atlas',
        limit: 10,
        scopes: [],
        native: { provider: 'gitlab', query: 'atlas', cursor: first.nextCursor },
      })
    ).rejects.toThrow('Slow down.')
    expect(mocks.search.mock.calls.map(([, input]) => kindOf(input))).toEqual(['merge_requests'])
  })
  it('fails the search when a rate limit leaves the page with nothing found', async () => {
    mocks.search.mockImplementation(async (_client, input) => {
      if (kindOf(input) === 'merge_requests')
        throw new NativeSearchError('rate_limited', 'Slow down.', 60)
      return { documents: [] }
    })
    await expect(groupSearch()).rejects.toThrow('Slow down.')
  })
  describe('a collection whose group search GitLab refuses', () => {
    /** Each search request's path and scope, in order. */
    const searched: string[] = []
    const groupWikiSearches = () =>
      searched.filter((request) => request === '/api/v4/groups/7/search:wiki_blobs').length
    /**
     * GitLab answering every group search with nothing but refusing the group wiki search with
     * `wikiStatus`, or every group search with a 400 when `badQuery`; a project's wiki holds a page.
     */
    const gitlab = async ({
      wikiStatus = 400,
      badQuery = false,
      refusedScope = 'wiki_blobs',
    } = {}) => {
      const actual = await vi.importActual<typeof import('@/lib/knowledge/live/gitlab')>(
        '@/lib/knowledge/live/gitlab'
      )
      mocks.search.mockImplementation(actual.searchGitLab)
      searched.length = 0
      client.json.mockImplementation(
        async (path: string, options?: { query?: Record<string, string> }) => {
          if (path === '/api/v4/groups/7') return { id: 7, full_path: 'team' }
          if (path === '/api/v4/user') return tokenUser
          if (!path.endsWith('/search')) return project
          const scope = options?.query?.scope ?? ''
          searched.push(`${path}:${scope}`)
          if (path.startsWith('/api/v4/groups/')) {
            if (badQuery) throw new NativeSearchError('unavailable', 'Refused', undefined, 400)
            if (scope === refusedScope)
              throw new NativeSearchError('unavailable', 'Refused', undefined, wikiStatus)
            return []
          }
          return scope === 'wiki_blobs'
            ? [{ project_id: 42, path: 'ops.md', filename: 'ops.md', data: 'atlas' }]
            : []
        }
      )
    }
    const search = async (owner = { organizationId: `org-${testIndex}` }, query = 'atlas') =>
      (
        await createAdminGitLabSession({
          owner,
          userId: 'reader',
          source: { ...source, config: groupConfig },
          token: 'admin-token',
          client,
          signal: AbortSignal.timeout(5000),
        })
      ).search({ query, limit: 10, scopes: [] })
    /** Two different questions, which a refusal of the backend's survives and a query's does not. */
    const twoQuestions = async (owner?: { organizationId: string }) => {
      await search(owner, 'atlas').catch(() => {})
      await search(owner, 'orbit').catch(() => {})
      searched.length = 0
    }
    const ids = (page: { documents: { kind?: string; id: string }[] }) =>
      page.documents.map(({ kind, id }) => `${kind}:${id}`)

    it('searches it project by project once a second question confirms it, finding the same results', async () => {
      await gitlab()
      const first = await search()
      expect(groupWikiSearches()).toBe(1)
      expect(ids(first)).toEqual(['wiki:ops.md'])
      searched.length = 0
      await search(undefined, 'orbit')
      expect(groupWikiSearches()).toBe(1)
      searched.length = 0
      const next = await search()
      expect(groupWikiSearches()).toBe(0)
      expect(searched).toContain('/api/v4/projects/42/search:wiki_blobs')
      expect(ids(next)).toEqual(ids(first))
      expect(next.message).toContain('Some scopes require project-by-project search')
    })
    it('counts the query GitLab was sent, not the question around it', async () => {
      await gitlab()
      const sent = (question: string) =>
        createAdminGitLabSession({
          owner: { organizationId: `org-${testIndex}` },
          userId: 'reader',
          source: { ...source, config: groupConfig },
          token: 'admin-token',
          client,
          signal: AbortSignal.timeout(5000),
        }).then((session) =>
          session.search({
            query: question,
            limit: 10,
            scopes: [],
            native: { provider: 'gitlab', query: 'atlas' },
          })
        )
      await sent('first question')
      await sent('second question')
      searched.length = 0
      await search()
      expect(groupWikiSearches()).toBe(1)
    })
    it.each([
      ['syntax characters', '"atlas runbook"', 'atlas | orbit*'],
      ['word operators', 'rotate OR billing', 'atlas AND orbit'],
      ['excluded terms', 'rotate billing -credentials', 'atlas -orbit'],
    ])(
      'asks the group again when the refused questions used %s, which GitLab may refuse itself',
      async (_case, first, second) => {
        await gitlab()
        await search(undefined, first)
        await search(undefined, second)
        searched.length = 0
        await search()
        expect(groupWikiSearches()).toBe(1)
      }
    )
    it('asks the group again when only one question was refused, since that query may be at fault', async () => {
      await gitlab()
      await search()
      await search()
      searched.length = 0
      await search()
      expect(groupWikiSearches()).toBe(1)
    })
    it('asks the group again for issues, which basic search answers, so their refusal is the query’s', async () => {
      await gitlab({ refusedScope: 'issues' })
      await twoQuestions()
      await search()
      expect(searched).toContain('/api/v4/groups/7/search:issues')
    })
    it('asks the group again when no other collection answered, since the query may be at fault', async () => {
      await gitlab({ badQuery: true })
      await twoQuestions()
      await search()
      expect(groupWikiSearches()).toBe(1)
    })
    it.each([500, 429])('asks the group again after a %i', async (wikiStatus) => {
      await gitlab({ wikiStatus })
      await twoQuestions()
      await search().catch(() => {})
      expect(groupWikiSearches()).toBe(1)
    })
    it('asks the group again for another backend', async () => {
      await gitlab()
      await twoQuestions()
      await search({ organizationId: `other-${testIndex}` })
      expect(groupWikiSearches()).toBe(1)
    })
  })
  describe('when no result holds every word', () => {
    const question = 'rotate the billing credentials runbook'
    /**
     * GitLab's search over one issue, one merge request and one wiki page that each lack a word of
     * the question, with a group wiki search refused unless advanced search runs.
     */
    const text = 'Rotate billing credentials'
    const issue = (iid: number, row: Record<string, unknown> = {}) => ({
      project_id: 42,
      iid,
      title: text,
      state: 'opened',
      confidential: false,
      web_url: `https://gitlab.example.com/i/${iid}`,
      ...row,
    })
    const gitlab = async ({
      advanced = true,
      strict = [],
      partial,
      relaxedFailure,
    }: {
      advanced?: boolean
      /** Issues holding every word. */
      strict?: Record<string, unknown>[]
      /** The only results holding some of the words, in place of the standard ones. */
      partial?: Record<string, unknown>[]
      relaxedFailure?: string
    } = {}) => {
      const actual = await vi.importActual<typeof import('@/lib/knowledge/live/gitlab')>(
        '@/lib/knowledge/live/gitlab'
      )
      mocks.search.mockImplementation(actual.searchGitLab)
      const permissions = await vi.importActual<typeof import('@/connectors/gitlab/permissions')>(
        '@/connectors/gitlab/permissions'
      )
      mocks.acl.mockImplementation(permissions.getGitLabDocumentAcls)
      const rows: Record<string, Record<string, unknown>[]> = partial
        ? { issues: partial }
        : {
            issues: [issue(1), issue(2, { project_id: 99 }), issue(3, { title: 'Billing page' })],
            wiki_blobs: [{ project_id: 42, path: 'ops.md', filename: 'ops.md', data: text }],
          }
      const searches: { scope: string; search: string }[] = []
      client.json.mockImplementation(
        async (path: string, options?: { query?: Record<string, string> }) => {
          if (path === '/api/v4/groups/7') return { id: 7, full_path: 'team' }
          if (path === '/api/v4/user') return tokenUser
          if (!path.endsWith('/search')) return project
          const { scope = '', search = '' } = options?.query ?? {}
          searches.push({ scope, search })
          if (!path.startsWith('/api/v4/groups/')) return []
          if (scope === 'wiki_blobs' && !advanced)
            throw new NativeSearchError('unavailable', 'Refused', undefined, 400)
          const alternatives = search.split(' | ')
          if (alternatives.length === 1) return scope === 'issues' ? strict.splice(0, 2) : []
          if (scope === relaxedFailure)
            throw new NativeSearchError('unavailable', 'Failed', undefined, 500)
          // GitLab answers a query of more than five alternatives with nothing.
          return advanced && alternatives.length <= 5 ? (rows[scope] ?? []) : []
        }
      )
      return {
        /** The scopes searched for any of the words, in order. */
        relaxed: () =>
          searches.flatMap(({ scope, search }) => (search.includes(' | ') ? [scope] : [])),
      }
    }
    const ask = async (
      query: string,
      config: Record<string, unknown> = groupConfig,
      emptyRetryUntil: number | undefined = Date.now() + 20_000
    ) => (await session(config, emptyRetryUntil)).search({ query, limit: 10, scopes: [] })
    const found = (page: { documents: { kind?: string; id: string }[] }) =>
      page.documents.map(({ kind, id }) => `${kind}:${id}`).sort()

    /** Grants the reader more projects of the group, returning their IDs. */
    const grantOthers = async (count: number) => {
      const others = Array.from({ length: count }, (_, n) => 101 + n)
      const [stored] = await mocks.metadata()
      mocks.metadata.mockResolvedValue([
        {
          ...stored,
          metadata: {
            ...stored.metadata,
            projects: [
              ...stored.metadata.projects,
              ...others.map((id) => ({ id, path: `team/other-${id}` })),
            ],
          },
        },
      ])
      mocks.grants.mockResolvedValue(new Set([42, ...others].map((id) => `project:${id}`)))
      return others
    }

    it('adds results holding most words, only from granted projects, for three more searches', async () => {
      const { relaxed } = await gitlab()
      const page = await ask(question)
      expect(found(page)).toEqual(['issues:1', 'wiki:ops.md'])
      expect(page.documents.find(({ kind }) => kind === 'wiki')?.url).toBe(
        'https://gitlab.example.com:8443/team/repo/-/wikis/ops.md'
      )
      expect(page.message).toContain('Few results contained every search term')
      expect(relaxed().sort()).toEqual(['issues', 'merge_requests', 'wiki_blobs'])
    })
    it('keeps a long question within the alternatives GitLab accepts', async () => {
      await gitlab()
      const page = await ask('rotate billing credentials runbook quarterly schedule')
      expect(found(page)).toEqual(['issues:1', 'wiki:ops.md'])
    })
    it('leaves a page with a cursor alone, since full matches may follow on later pages', async () => {
      const { relaxed } = await gitlab({
        strict: Array.from({ length: 10 }, (_, n) => issue(n + 1, { project_id: 99 })),
      })
      const page = await ask(question)
      expect(page.nextCursor).toMatch(/^g1\./)
      expect(page.documents).toEqual([])
      expect(page.message).not.toContain('Few results')
      expect(relaxed()).toEqual([])
    })
    it('answers a page without a cursor the same whether a hidden issue matches all, some or none of the words', async () => {
      const closedOnly = { ...groupConfig, issueState: 'closed' }
      const hidden = issue(1, { confidential: true })
      for (const [config, row] of [
        [groupConfig, hidden],
        [closedOnly, issue(1)],
      ] as const) {
        await gitlab({ partial: [] })
        const nothing = await ask(question, config)
        await gitlab({ partial: [row] })
        expect(await ask(question, config)).toEqual(nothing)
        await gitlab({ strict: [row], partial: [] })
        expect(await ask(question, config)).toEqual(nothing)
      }
    })
    it('answers the same as no match when the matching project can no longer be read', async () => {
      await gitlab({ partial: [] })
      const nothing = await ask(question)
      await gitlab({ partial: [issue(1)] })
      const answer = client.json.getMockImplementation()
      client.json.mockImplementation(async (path: string, options?: unknown) =>
        path === '/api/v4/projects/42'
          ? { id: 42, path_with_namespace: 'elsewhere/repo' }
          : answer?.(path, options)
      )
      expect(await ask(question)).toEqual(nothing)
    })
    it.each([
      ['outlasts its time', undefined],
      ['is rate limited', new NativeSearchError('rate_limited', 'Slow down', 30, 429)],
      ['fails', new NativeSearchError('unavailable', 'Failed', undefined, 503)],
    ])('says results are incomplete when opening a granted project %s', async (_case, failure) => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      try {
        const { relaxed } = await gitlab({ partial: [issue(1), issue(2)] })
        const answer = client.json.getMockImplementation()
        client.json.mockImplementation(async (path: string, options?: unknown) => {
          if (path !== '/api/v4/projects/42') return answer?.(path, options)
          if (failure) throw failure
          return new Promise(() => {})
        })
        const asked = ask(question)
        await vi.waitFor(() => expect(relaxed()).toHaveLength(3))
        await vi.advanceTimersByTimeAsync(2000)
        const page = await asked
        expect(page.documents).toEqual([])
        expect(page.partial).toBe(true)
        expect(page.message).toContain('could not be searched for results containing only some')
      } finally {
        vi.useRealTimers()
      }
    })
    it('gives hidden issues none of the places partial matches have', async () => {
      const others = await grantOthers(8)
      const hidden = others.map((id) =>
        issue(1, { project_id: id, confidential: true, title: question })
      )
      await gitlab({ partial: [...hidden, issue(1)] })
      expect(found(await ask(question))).toEqual(['issues:1'])
    })
    it('says results are incomplete when it stops before a project that may hold one', async () => {
      const moved = await grantOthers(5)
      await gitlab({ partial: [...moved.map((id) => issue(1, { project_id: id })), issue(1)] })
      const page = await ask(question)
      expect(page.documents).toEqual([])
      expect(page.partial).toBe(true)
    })
    it('keeps what the other collections found when one outlasts its time', async () => {
      const expiry = new AbortController()
      const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(expiry.signal)
      try {
        await gitlab()
        const answer = client.json.getMockImplementation()
        client.json.mockImplementation(
          async (path: string, options?: { query?: Record<string, string> }) => {
            const { scope, search } = options?.query ?? {}
            if (scope !== 'wiki_blobs' || !search?.includes(' | ')) return answer?.(path, options)
            setImmediate(() => expiry.abort(new DOMException('Expired', 'TimeoutError')))
            return new Promise(() => {})
          }
        )
        const current = await session(
          groupConfig,
          Date.now() + 20_000,
          new AbortController().signal
        )
        const page = await current.search({ query: question, limit: 10, scopes: [] })
        expect(found(page)).toEqual(['issues:1'])
        expect(page.partial).toBe(true)
      } finally {
        timeout.mockRestore()
      }
    })
    it('stays partial, saying so, when a collection fails and the others add nothing', async () => {
      await gitlab({ partial: [], relaxedFailure: 'issues' })
      const page = await ask(question)
      expect(page.documents).toEqual([])
      expect(page.partial).toBe(true)
      expect(page.message).toContain('could not be searched for results containing only some')
    })
    it('never sends an operator to an instance without advanced search', async () => {
      const { relaxed } = await gitlab({ advanced: false })
      const page = await ask(question, { ...groupConfig, contentTypes: 'both' })
      expect(page.documents).toEqual([])
      expect(page.nextCursor).toBeUndefined()
      expect(relaxed()).toEqual([])
    })
    it.each([
      '"rotate billing" credentials',
      'rotate billing path:docs/',
      'rotate billing -credentials',
      'rotate billing cred*',
      'rotate OR billing',
    ])('searches a query written in GitLab syntax only as written: %s', async (query) => {
      const { relaxed } = await gitlab()
      expect((await ask(query)).documents).toEqual([])
      expect(relaxed()).toEqual([])
    })
    it.each([
      [2500, 0],
      [10_000, 3],
    ])('with %i ms left before the deadline makes %i more searches', async (left, searches) => {
      const { relaxed } = await gitlab()
      await ask(question, groupConfig, Date.now() + left)
      expect(relaxed()).toHaveLength(searches)
    })
    describe('reports whether it looked again', () => {
      const anyTermSignals = (signals: Record<string, number>) =>
        Object.keys(signals).filter((key) => key.startsWith('gitlab.any_term'))
      it('counts each step when it looks again', async () => {
        await gitlab()
        const { result, signals } = await signalsOf(() => ask(question))
        expect(found(result)).toEqual(['issues:1', 'wiki:ops.md'])
        expect(signals).toMatchObject({
          'gitlab.kind.default': 1,
          'gitlab.rows_returned': 0,
          'gitlab.rows_granted': 0,
          'gitlab.rows_visible': 0,
          'gitlab.any_term_ran': 1,
          'gitlab.any_term_rows_returned': 4,
          'gitlab.any_term_matches': 2,
          'gitlab.rows_page': 2,
        })
      })
      it.each([
        ['the caller allows none', undefined, 'gitlab.any_term_not_allowed'],
        ['too little time is left', 2500, 'gitlab.any_term_skipped_no_time'],
      ])('says it did not when %s', async (_case, left, signal) => {
        const { relaxed } = await gitlab()
        const { signals } = await signalsOf(async () =>
          (await session(groupConfig, left === undefined ? undefined : Date.now() + left)).search({
            query: question,
            limit: 10,
            scopes: [],
          })
        )
        expect(relaxed()).toEqual([])
        expect(anyTermSignals(signals)).toEqual([signal])
      })
      const cursorPage = {
        strict: Array.from({ length: 10 }, (_, n) => issue(n + 1, { project_id: 99 })),
      }
      it.each([
        ['a page with a cursor', cursorPage, undefined, undefined],
        ['a page with a cursor', cursorPage, undefined, 2500],
        ['a page with a cursor', cursorPage, undefined, 20_000],
        ['a native query', {}, { provider: 'gitlab' as const, query: question }, undefined],
        ['a native query', {}, { provider: 'gitlab' as const, query: question }, 2500],
      ])(
        'reports nothing for %s, which is never searched again (%#)',
        async (_case, options, native, left) => {
          const { relaxed } = await gitlab(options)
          const { signals } = await signalsOf(async () =>
            (await session(groupConfig, left === undefined ? undefined : Date.now() + left)).search(
              { query: question, limit: 10, scopes: [], native }
            )
          )
          expect(relaxed()).toEqual([])
          expect(anyTermSignals(signals)).toEqual([])
        }
      )
    })
    it('looks again only when the caller allows it', async () => {
      const { relaxed } = await gitlab()
      const sources = await session(groupConfig)
      expect((await sources.search({ query: question, limit: 10, scopes: [] })).documents).toEqual(
        []
      )
      expect(relaxed()).toEqual([])
    })
  })
  it('adds no search when some result holds every word', async () => {
    mocks.search.mockImplementation(async (_client, input) =>
      kindOf(input) === 'issues' ? hit('issues') : { documents: [] }
    )
    await (
      await session(groupConfig, Date.now() + 20_000)
    ).search({
      query: 'rotate billing credentials',
      limit: 10,
      scopes: [],
    })
    expect(mocks.search).toHaveBeenCalledTimes(4)
  })
  it('continues a group page from a cursor issued before collection cursors, at its page', async () => {
    const legacy = {
      revision: 3,
      pageSize: 10,
      kinds: ['issues'],
      nextKind: 0,
      capped: false,
      positions: [{ mode: 'group', projectIndex: 0, page: 3 }],
    }
    await (
      await session(groupConfig)
    ).search({
      query: 'fix',
      limit: 10,
      scopes: [],
      native: {
        provider: 'gitlab',
        query: 'fix',
        kind: 'issues',
        cursor: `g1.${Buffer.from(JSON.stringify(legacy)).toString('base64url')}`,
      },
    })
    expect(
      mocks.search.mock.calls.map(([, input, scope]) => [
        input.native.cursor,
        input.limit,
        groupScope(scope),
      ])
    ).toEqual([['3', 10, 7]])
  })
})

describe('administrator-managed GitLab source listing', () => {
  it('lists every source when its grants cannot be checked, leaving the session to refuse it', async () => {
    queueTableRows(schemaMock.knowledgeConnector, [
      { id: 'source-a', config: source.config, encryptedApiKey: 'sealed' },
    ])
    mocks.metadata.mockRejectedValue(new Error('connection reset'))

    const accounts = await listAdminGitLabAccounts({ organizationId: 'org' }, 'reader')

    expect(accounts.map((account) => account.id)).toEqual(['gitlab-source:source-a'])
  })
})

describe('administrator GitLab sources holding a linked project', () => {
  const listed = (id: string, members?: string[]) => ({
    id: `gitlab-source:${id}`,
    provider: 'gitlab' as const,
    providerId: 'gitlab',
    displayName: 'GitLab',
    type: 'admin_source' as const,
    scopes: [],
    ...(members ? { memberAccountIds: members.map((member) => `gitlab-source:${member}`) } : {}),
  })
  const linked = [{ host: 'gitlab.example.com', path: 'team/repo' }]
  const group = (host: string, paths: string[]) => ({
    host,
    group: { id: 7, path: 'team', includeSubgroups: false },
    projects: paths.map((path, index) => ({ id: index + 1, path })),
  })
  it('names the sources that imported the project on the link’s host, matching paths in any case', async () => {
    mocks.metadata.mockResolvedValue([
      { connectorId: 'a', revision: 1, metadata: group('gitlab.example.com', ['team/other']) },
      { connectorId: 'b', revision: 1, metadata: group('gitlab.other.com', ['team/repo']) },
      { connectorId: 'c', revision: 1, metadata: group('gitlab.example.com:443', ['Team/Repo']) },
      {
        connectorId: 'd',
        revision: 1,
        metadata: { host: 'gitlab.example.com', projectId: 42, projectPath: 'team/repo' },
      },
      { connectorId: 'f', revision: 1, metadata: group('gitlab.example.com', ['team/repo']) },
    ])
    const accounts = [
      listed('a'),
      listed('b'),
      listed('c'),
      listed('d'),
      listed('e', ['e', 'f']),
      { ...listed('x'), id: 'oauth-gitlab', type: 'oauth' as const },
    ]
    const holding = await adminGitLabAccountsHolding(accounts, linked)
    expect([...holding].sort()).toEqual(['gitlab-source:c', 'gitlab-source:d', 'gitlab-source:e'])
    expect(mocks.metadata).toHaveBeenCalledOnce()
    expect(mocks.metadata.mock.calls[0]?.[0]).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })
  it('names none when the catalogs cannot be read, so a link read keeps the listing order', async () => {
    mocks.metadata.mockRejectedValue(new Error('connection reset'))
    expect(await adminGitLabAccountsHolding([listed('a'), listed('b')], linked)).toEqual(new Set())
  })
})

describe('GitLab group sources searched together', () => {
  const summary = { filename: 'grants.csv', uploadedAt: '2026-11-01T00:00:00.000Z', rowCount: 1 }
  const groupSource = (id: string, config: Record<string, unknown> = {}) => ({
    id,
    config: {
      host: 'gitlab.example.com',
      scope: 'group',
      group: id,
      includeSubgroups: 'false',
      contentTypes: 'all',
      ...config,
    },
  })
  interface Group {
    id: number
    path: string
    includeSubgroups?: boolean
    projects: Array<{ id: number; path: string }>
  }
  let groups: Record<string, Group>
  const projectPath = (id: number) =>
    Object.values(groups)
      .flatMap((group) => group.projects)
      .find((project) => project.id === id)?.path
  let revisions: Record<string, number>
  let granted: Record<string, string[]>
  const member = (id: string) =>
    groupSource(id, {
      group: groups[id]?.path,
      includeSubgroups: groups[id]?.includeSubgroups ? 'true' : 'false',
    })
  const combined = (dropped: string[] = []) =>
    createAdminGitLabSession({
      owner: { organizationId: 'org' },
      userId: 'reader',
      source: member('source-a'),
      combined: { accountId: 'gitlab-source:source-a', sources: [member('source-b')], dropped },
      token: 'admin-token',
      client,
      signal: AbortSignal.timeout(5000),
    })
  const requested = () => client.json.mock.calls.map(([path]) => path)

  describe('listing', () => {
    const list = async (rows: Array<ReturnType<typeof groupSource> & { token: string }>) => {
      queueTableRows(
        schemaMock.knowledgeConnector,
        rows.map(({ id, config, token }) => ({ id, config, encryptedApiKey: token }))
      )
      return listAdminGitLabAccounts({ organizationId: 'org' }, 'reader')
    }
    const rows = () => [
      { ...groupSource('source-a'), token: 'token-a' },
      { ...groupSource('source-b'), token: 'token-a' },
      { ...groupSource('source-c', { host: 'https://GitLab.example.com/' }), token: 'token-a' },
      { ...groupSource('source-d'), token: 'token-b' },
      { ...groupSource('source-e', { ref: 'main' }), token: 'token-a' },
      { ...groupSource('source-f'), token: 'token-a' },
      {
        ...groupSource('source-g', { scope: 'project', group: '', project: 'team/repo' }),
        token: 'token-a',
      },
      { ...groupSource('source-h', { ref: 'main' }), token: 'token-a' },
      { ...groupSource('source-j', { ref: 'main' }), token: 'token-a' },
      { ...groupSource('source-i', { host: 'bad host' }), token: 'token-a' },
      { ...groupSource('source-k'), token: 'token-a' },
      { ...groupSource('source-l'), token: 'token-a' },
      { ...groupSource('source-m'), token: 'token-a' },
    ]
    /** The sources that share a host, token and settings. */
    const shared = () =>
      rows().filter(({ id }) =>
        ['source-a', 'source-b', 'source-c', 'source-k', 'source-l', 'source-m'].includes(id)
      )
    beforeEach(() => {
      mocks.metadata.mockImplementation(async (ids: string[]) =>
        ids.map((connectorId) => ({
          connectorId,
          revision: 1,
          metadata:
            connectorId === 'source-f'
              ? { mode: 'administrator', userMapping: null, projectPermissions: null }
              : { mode: 'csv', userMapping: summary, projectPermissions: summary },
        }))
      )
      mocks.granting.mockImplementation(async (ids: string[]) => new Set(ids))
      mocks.imported.mockImplementation(async (ids: string[]) => new Map(ids.map((id) => [id, 10])))
      mocks.granted.mockImplementation(async (ids: string[]) => ids.length * 10)
    })
    it('lists CSV group sources sharing a host, token and settings as one account', async () => {
      const accounts = await list(rows())

      expect(accounts.map(({ id, memberAccountIds }) => [id, memberAccountIds])).toEqual([
        [
          'gitlab-source:source-a',
          [
            'gitlab-source:source-a',
            'gitlab-source:source-b',
            'gitlab-source:source-c',
            'gitlab-source:source-k',
            'gitlab-source:source-l',
            'gitlab-source:source-m',
          ],
        ],
        ['gitlab-source:source-d', undefined],
        ['gitlab-source:source-e', undefined],
        ['gitlab-source:source-f', undefined],
        ['gitlab-source:source-g', undefined],
        ['gitlab-source:source-h', undefined],
        ['gitlab-source:source-j', undefined],
        ['gitlab-source:source-i', undefined],
      ])
    })
    it('leaves a source that grants the viewer nothing out of the account', async () => {
      mocks.granting.mockResolvedValue(
        new Set(['source-a', 'source-c', 'source-k', 'source-l', 'source-m'])
      )

      const accounts = await list(shared())

      expect(accounts.map(({ memberAccountIds }) => memberAccountIds)).toEqual([
        ['source-a', 'source-c', 'source-k', 'source-l', 'source-m'].map(
          (id) => `gitlab-source:${id}`
        ),
      ])
    })
    it('lists each source on gitlab.com alone, since one instance-wide search there spans every public project', async () => {
      const onGitLabCom = shared().map((row) => ({
        ...row,
        config: { ...row.config, host: 'https://GitLab.com:0443/' },
      }))

      const accounts = await list(onGitLabCom)

      expect(accounts.map(({ id, memberAccountIds }) => [id, memberAccountIds])).toEqual(
        onGitLabCom.map(({ id }) => [`gitlab-source:${id}`, undefined])
      )
    })
    it('lists fewer than five sources the viewer is granted one by one, as each searches its own group exactly', async () => {
      mocks.granting.mockResolvedValue(new Set(['source-a', 'source-c', 'source-k', 'source-l']))

      const accounts = await list(shared())

      expect(accounts.map(({ id, memberAccountIds }) => [id, memberAccountIds])).toEqual(
        ['source-a', 'source-c', 'source-k', 'source-l'].map((id) => [
          `gitlab-source:${id}`,
          undefined,
        ])
      )
    })
    it.each([
      { granted: 999, combined: false },
      { granted: 1000, combined: true },
    ])(
      'combines sources granting the viewer $granted of the host’s 10,000 imported projects: $combined',
      async ({ granted, combined }) => {
        const ids = shared().map(({ id }) => id)
        mocks.granting.mockResolvedValue(new Set(ids))
        mocks.imported.mockResolvedValue(
          new Map([...ids.map((id): [string, number] => [id, 200]), ['source-big', 8800]])
        )
        mocks.granted.mockResolvedValue(granted)

        const accounts = await list([
          ...shared(),
          { ...groupSource('source-big'), token: 'token-a' },
        ])

        expect(accounts.map(({ id, memberAccountIds }) => [id, memberAccountIds])).toEqual(
          combined
            ? [['gitlab-source:source-a', ids.map((id) => `gitlab-source:${id}`)]]
            : ids.map((id) => [`gitlab-source:${id}`, undefined])
        )
      }
    )
    it('counts a project granted through several overlapping groups once toward the viewer’s share', async () => {
      const ids = shared().map(({ id }) => id)
      mocks.granting.mockResolvedValue(new Set(ids))
      mocks.imported.mockResolvedValue(
        new Map([...ids.map((id): [string, number] => [id, 100]), ['source-big', 4400]])
      )
      mocks.granted.mockResolvedValue(100)

      const accounts = await list([...shared(), { ...groupSource('source-big'), token: 'token-a' }])

      expect(mocks.granted.mock.calls).toEqual([[ids, own]])
      expect(accounts.map(({ id, memberAccountIds }) => [id, memberAccountIds])).toEqual(
        ids.map((id) => [`gitlab-source:${id}`, undefined])
      )
    })
    it('lists each source alone while any group source on the host has no known catalog size', async () => {
      const ids = shared().map(({ id }) => id)
      mocks.granting.mockResolvedValue(new Set(ids))
      mocks.imported.mockResolvedValue(new Map(ids.map((id): [string, number] => [id, 200])))
      mocks.granted.mockResolvedValue(1000)

      const accounts = await list([...shared(), { ...groupSource('source-big'), token: 'token-a' }])

      expect(accounts.map(({ id, memberAccountIds }) => [id, memberAccountIds])).toEqual(
        ids.map((id) => [`gitlab-source:${id}`, undefined])
      )
    })
    it.each([0, 10])(
      'lists each source alone when the host’s snapshots report no imported projects, granting the viewer %i each',
      async (granted) => {
        mocks.imported.mockImplementation(
          async (ids: string[]) => new Map(ids.map((id) => [id, 0]))
        )
        mocks.granted.mockImplementation(async (ids: string[]) => ids.length * granted)

        const accounts = await list(shared())

        expect(accounts.map(({ id, memberAccountIds }) => [id, memberAccountIds])).toEqual(
          shared().map(({ id }) => [`gitlab-source:${id}`, undefined])
        )
      }
    )
  })

  describe('resolution', () => {
    const account = {
      id: 'gitlab-source:source-a',
      provider: 'gitlab' as const,
      providerId: 'gitlab',
      displayName: 'GitLab',
      type: 'admin_source' as const,
      scopes: [],
      memberAccountIds: ['gitlab-source:source-a', 'gitlab-source:source-b'],
    }
    const resolve = (tokenB: string) => {
      queueTableRows(schemaMock.knowledgeConnector, [
        { ...groupSource('source-b'), encryptedApiKey: tokenB },
        { ...groupSource('source-a'), encryptedApiKey: 'token-a' },
      ])
      return resolveAdminGitLabAccount({ organizationId: 'org' }, account)
    }
    it('opens every source of the account with their one token', async () => {
      expect(await resolve('token-a')).toMatchObject({
        accessToken: 'token-a',
        origin: 'https://gitlab.example.com',
        adminSource: { id: 'source-a' },
        combined: {
          accountId: 'gitlab-source:source-a',
          sources: [{ id: 'source-b' }],
          dropped: [],
        },
      })
    })
    it('opens the account without a source removed since it was listed', async () => {
      queueTableRows(schemaMock.knowledgeConnector, [
        { ...groupSource('source-b'), encryptedApiKey: 'token-a' },
      ])

      expect(await resolveAdminGitLabAccount({ organizationId: 'org' }, account)).toMatchObject({
        adminSource: { id: 'source-b' },
        combined: { accountId: 'gitlab-source:source-a', sources: [], dropped: ['source-a'] },
      })
    })
    it('refuses the account once its sources no longer share a token', async () => {
      await expect(resolve('token-b')).rejects.toThrow('check the GitLab connection')
    })
  })

  describe('session', () => {
    beforeEach(() => {
      groups = {
        'source-a': { id: 7, path: 'team', projects: [{ id: 42, path: 'team/repo-42' }] },
        'source-b': {
          id: 8,
          path: 'ops',
          projects: [
            { id: 43, path: 'ops/repo-43' },
            { id: 44, path: 'ops/repo-44' },
          ],
        },
      }
      revisions = { 'source-a': 3, 'source-b': 5 }
      granted = { 'source-a': ['project:42'], 'source-b': ['project:43'] }
      mocks.metadata.mockImplementation(async (ids: string[]) =>
        ids.flatMap((connectorId) => {
          const group = groups[connectorId]
          const revision = revisions[connectorId]
          return group && revision !== undefined
            ? [
                {
                  connectorId,
                  revision,
                  metadata: {
                    mode: 'csv',
                    userMapping: summary,
                    projectPermissions: summary,
                    host: 'gitlab.example.com',
                    group: {
                      id: group.id,
                      path: group.path,
                      includeSubgroups: Boolean(group.includeSubgroups),
                    },
                    projects: group.projects,
                  },
                },
              ]
            : []
        })
      )
      mocks.grants.mockImplementation(
        async (connectorId: string, revision: number, keys: string[]) =>
          new Set(
            revision === revisions[connectorId]
              ? keys.filter((key) => granted[connectorId]?.includes(key))
              : []
          )
      )
      mocks.grant.mockImplementation(async (connectorId: string, key: string) =>
        Boolean(granted[connectorId]?.includes(key))
      )
      mocks.acl.mockImplementation(async (_token, _config, docs) =>
        Object.fromEntries(
          docs.map((doc: { externalId: string }) => [
            doc.externalId,
            [gitLabCsvGroupToken('source-a'), gitLabCsvGroupToken('source-b')],
          ])
        )
      )
      client.json.mockImplementation(async (path: string) => {
        const group = Object.values(groups).find(({ id }) => path === `/api/v4/groups/${id}`)
        if (group) return { id: group.id, full_path: group.path }
        if (path === '/api/v4/user') return tokenUser
        const id = Number(path.split('/').at(-1))
        return { id, path_with_namespace: projectPath(id) }
      })
    })
    const results = (...containers: string[]) => ({
      documents: containers.map((container) => ({
        id: `${container}-1`,
        container,
        kind: 'issues',
        url: `https://gitlab.example.com/${projectPath(Number(container))}/-/issues/1`,
      })),
    })
    const searchIssues = (page: { documents: unknown[] }) =>
      mocks.search.mockImplementation(async (_client, input) =>
        (input as { native: { kind: string } }).native.kind === 'issues'
          ? { documents: [...page.documents] }
          : { documents: [] }
      )
    const containers = (page: { documents: Array<{ container?: string }> }) =>
      page.documents.map((document) => document.container).sort()
    const issues = { query: 'atlas', limit: 10, scopes: [] }

    it('searches each collection once across the whole instance, not once per group', async () => {
      await (await combined()).search(issues)

      const scopes = mocks.search.mock.calls.map(([, input, scope]) => [
        (input as { native: { kind: string } }).native.kind,
        scope,
      ])
      expect(scopes).toHaveLength(4)
      for (const [, scope] of scopes) {
        expect(scope).toMatchObject({ instance: true })
        expect(scope).not.toHaveProperty('groupId')
      }
    })
    it('keeps a result only through the group whose catalog holds its project and whose grants allow it', async () => {
      mocks.search.mockImplementation(async (_client, input) =>
        (input as { native: { kind: string } }).native.kind === 'issues'
          ? results('42', '43', '44', '99')
          : { documents: [] }
      )

      const page = await (await combined()).search(issues)

      expect(page.documents.map((document) => document.container).sort()).toEqual(['42', '43'])
    })
    it('checks a group with GitLab only once its projects are about to be returned', async () => {
      mocks.search.mockImplementation(async (_client, input) =>
        (input as { native: { kind: string } }).native.kind === 'issues'
          ? results('43')
          : { documents: [] }
      )
      const current = await combined()
      expect(requested().filter((path) => path.startsWith('/api/v4/groups/'))).toEqual([])

      await current.search(issues)

      expect(requested().filter((path) => path.startsWith('/api/v4/groups/'))).toEqual([
        '/api/v4/groups/8',
      ])
    })
    it('opens a project through the group holding it and refuses projects no group holds', async () => {
      const current = await combined()
      const document = { id: 'src/a.ts', kind: 'code', revision: 'main' }

      expect(await current.verify({ ...document, container: '43' })).toBe(true)
      expect(mocks.grant).toHaveBeenCalledWith('source-b', 'project:43', own)
      // A link names its project by path, in whatever case its author wrote it.
      expect(await current.verify({ ...document, container: 'OPS/Repo-43' })).toBe(true)
      expect(await current.verify({ ...document, container: 'OPS/Repo-44' })).toBe(false)
      expect(await current.verify({ ...document, container: '44' })).toBe(false)
      expect(await current.verify({ ...document, container: '99' })).toBe(false)
      await expect(current.read({ ...document, container: '99' })).rejects.toThrow('not available')
    })
    it('ends a continuation when any group’s permissions are imported again', async () => {
      mocks.search.mockResolvedValue({ ...results('42'), nextCursor: '2' })
      const page = await (await combined()).search(issues)
      expect(page.nextCursor).toMatch(/^g1\./)
      const next = {
        ...issues,
        native: { provider: 'gitlab' as const, query: 'atlas', cursor: page.nextCursor },
      }
      await expect((await combined()).search(next)).resolves.toBeDefined()

      revisions['source-b'] = 6

      await expect((await combined()).search(next)).rejects.toThrow('Restart the search')
    })
    it('leaves out a group whose permissions no longer match, saying so, and searches the rest', async () => {
      revisions = { 'source-a': 3 }
      searchIssues(results('42', '43'))

      const page = await (await combined()).search(issues)

      expect(containers(page)).toEqual(['42'])
      expect(page.partial).toBe(true)
      expect(page.message).toContain('need an admin to update them')
    })
    it('still refuses when no group’s permissions match', async () => {
      revisions = {}
      await expect(combined()).rejects.toThrow('update this GitLab group connection')
    })
    it('leaves out only a group GitLab has moved, from results and reads', async () => {
      const resolveGroup = client.json.getMockImplementation()
      client.json.mockImplementation(async (path: string, options?: unknown) =>
        path === '/api/v4/groups/8'
          ? { id: 8, full_path: 'archive/ops' }
          : resolveGroup?.(path, options)
      )
      searchIssues(results('42', '43'))
      const current = await combined()

      const page = await current.search(issues)

      expect(containers(page)).toEqual(['42'])
      expect(page.partial).toBe(true)
      expect(page.message).toContain('need an admin to update them')
      const code = { id: 'src/a.ts', kind: 'code', revision: 'main' }
      await expect(current.read({ ...code, container: '43' })).rejects.toThrow('refresh')
      expect(await current.verify({ ...code, container: '42' })).toBe(true)
    })
    it('adds no row beyond a share from a group GitLab has moved, so it waits for the next page', async () => {
      const resolveGroup = client.json.getMockImplementation()
      client.json.mockImplementation(async (path: string, options?: unknown) =>
        path === '/api/v4/groups/8'
          ? { id: 8, full_path: 'archive/ops' }
          : resolveGroup?.(path, options)
      )
      searchIssues({
        documents: results('42', '43', '43', '42').documents.map((document, row) => ({
          ...document,
          id: String(row + 1),
        })),
      })
      const current = await combined()

      const first = await current.search(issues)
      const second = await current.search({
        ...issues,
        native: { provider: 'gitlab', query: 'atlas', cursor: first.nextCursor },
      })

      expect([first, second].map((page) => page.documents.map(({ id }) => id))).toEqual([
        ['1'],
        ['4'],
      ])
    })
    it('drops an issue whose project has moved out of its group since the import', async () => {
      const moved = results('43').documents.map((document) => ({
        ...document,
        url: 'https://gitlab.example.com/elsewhere/repo-43/-/issues/1',
      }))
      searchIssues({ documents: [...results('42').documents, ...moved] })

      const page = await (await combined()).search(issues)

      expect(containers(page)).toEqual(['42'])
    })
    it('lists dated issues across the instance rather than project by project', async () => {
      await (
        await combined()
      ).search({
        ...issues,
        filters: { startDate: '2026-11-01T00:00:00Z' },
        native: { provider: 'gitlab', query: 'atlas', kind: 'issues' },
      })

      expect(
        mocks.search.mock.calls.map(([, input, scope]) => [input.native.project, scope])
      ).toEqual([[undefined, expect.objectContaining({ instance: true })]])
    })
    it('leaves undated code and wiki out of a dated search without a kind, saying so', async () => {
      mocks.search.mockImplementation(searchRefusingUndated)
      const page = await (await combined()).search({ ...issues, filters: dated })

      expect(
        mocks.search.mock.calls.map(
          ([, input]) => (input as { native: { kind: string } }).native.kind
        )
      ).toEqual(['issues', 'merge_requests'])
      expect(page.partial).toBeFalsy()
      expect(page.message).toContain('no dates')
    })
    it('keeps a project two groups hold through the one that grants it', async () => {
      groups['source-a'] = {
        id: 7,
        path: 'team',
        includeSubgroups: true,
        projects: [{ id: 45, path: 'team/sub/repo-45' }],
      }
      groups['source-b'] = {
        id: 8,
        path: 'team/sub',
        projects: [{ id: 45, path: 'team/sub/repo-45' }],
      }
      granted = { 'source-a': [], 'source-b': ['project:45'] }
      searchIssues(results('45'))
      const current = await combined()

      expect(containers(await current.search(issues))).toEqual(['45'])
      expect(
        await current.verify({ id: 'src/a.ts', kind: 'code', revision: 'main', container: '45' })
      ).toBe(true)
      expect(mocks.grant).toHaveBeenCalledWith('source-b', 'project:45', own)
    })
    it('names the group each of the viewer’s events came through', async () => {
      const resolveRest = client.json.getMockImplementation()
      client.json.mockImplementation(async (path: string, options?: unknown) => {
        if (path === '/api/v4/users')
          return [
            { id: 5, email: 'reader@example.com', state: 'active', confirmed_at: '2026-01-01' },
          ]
        if (path === '/api/v4/users/5/emails') return []
        if (path === '/api/v4/users/5/events')
          return [42, 43].map((project) => ({
            id: project,
            created_at: '2026-11-02T00:00:00.000Z',
            action_name: 'opened',
            target_type: 'Issue',
            target_iid: 1,
            target_title: 'Atlas',
            project_id: project,
          }))
        return resolveRest?.(path, options)
      })

      const page = await (
        await combined()
      ).activity({
        start: '2026-11-01T00:00:00.000Z',
        end: '2026-11-03T00:00:00.000Z',
        windowEnd: '2026-11-03T00:00:00.000Z',
        limit: 10,
        scopes: [],
      })

      expect(
        page.streams.flatMap(({ events }) =>
          events.map(({ document }) => [document.container, document.accountId])
        )
      ).toEqual([
        ['42', 'gitlab-source:source-a'],
        ['43', 'gitlab-source:source-b'],
      ])
    })
    it('reads a project again after a failure GitLab may not repeat', async () => {
      const resolveRest = client.json.getMockImplementation()
      let failures = 1
      client.json.mockImplementation(async (path: string, options?: unknown) => {
        if (path === '/api/v4/projects/43' && failures-- > 0)
          throw new NativeSearchError('rate_limited', 'Slow down', 30, 429)
        return resolveRest?.(path, options)
      })
      mocks.read.mockImplementation(async () => ({
        id: 'src/a.ts',
        kind: 'code',
        revision: 'main',
        container: '43',
        title: 'a.ts',
        url: '',
        content: '',
      }))
      const code = { id: 'src/a.ts', kind: 'code', revision: 'main', container: '43' }
      const current = await combined()

      await expect(current.read(code)).rejects.toMatchObject({ status: 'rate_limited' })
      expect(await current.read(code)).toMatchObject({ container: '43' })
    })
    it('opens the project of an issue whose URL names none before keeping it', async () => {
      const resolveRest = client.json.getMockImplementation()
      client.json.mockImplementation(async (path: string, options?: unknown) =>
        path === '/api/v4/projects/43'
          ? { id: 43, path_with_namespace: 'elsewhere/repo-43' }
          : resolveRest?.(path, options)
      )
      searchIssues({
        documents: results('42', '43').documents.map((document) => ({ ...document, url: '' })),
      })

      expect(containers(await (await combined()).search(issues))).toEqual(['42'])
    })
    describe('a project two granting groups hold', () => {
      const code = { id: 'src/a.ts', kind: 'code', revision: 'main', container: '45' }
      beforeEach(() => {
        groups['source-a'] = {
          id: 7,
          path: 'team',
          includeSubgroups: true,
          projects: [{ id: 45, path: 'team/sub/repo-45' }],
        }
        groups['source-b'] = {
          id: 8,
          path: 'team/sub',
          projects: [{ id: 45, path: 'team/sub/repo-45' }],
        }
        granted = { 'source-a': ['project:45'], 'source-b': ['project:45'] }
        mocks.read.mockImplementation(async () => ({
          ...code,
          title: 'a.ts',
          url: '',
          content: '',
        }))
      })
      it('is searched and read through the second when the first group has moved', async () => {
        const resolveGroup = client.json.getMockImplementation()
        client.json.mockImplementation(async (path: string, options?: unknown) =>
          path === '/api/v4/groups/7'
            ? { id: 7, full_path: 'archive/team' }
            : resolveGroup?.(path, options)
        )
        searchIssues(results('45'))
        const current = await combined()

        const page = await current.search(issues)
        expect(page.documents.map(({ container, accountId }) => [container, accountId])).toEqual([
          ['45', 'gitlab-source:source-b'],
        ])
        expect(await current.read(code)).toMatchObject({ accountId: 'gitlab-source:source-b' })
      })
      it('places a row beyond a share under the first group granting it, as a row within one is', async () => {
        groups['source-b']?.projects.push({ id: 46, path: 'team/sub/repo-46' })
        granted['source-b']?.push('project:46')
        searchIssues({
          documents: [46, 46, 45].map((container, row) => ({
            id: String(row + 1),
            container: String(container),
            kind: 'issues',
            url: `https://gitlab.example.com/${projectPath(container)}/-/issues/${row + 1}`,
          })),
        })
        const current = await combined()

        const first = await current.search(issues)
        const second = await current.search({
          ...issues,
          native: { provider: 'gitlab', query: 'atlas', cursor: first.nextCursor },
        })

        expect(
          [first, second].map((page) =>
            page.documents.map(({ container, accountId }) => [container, accountId])
          )
        ).toEqual([
          [
            ['46', 'gitlab-source:source-b'],
            ['46', 'gitlab-source:source-b'],
          ],
          [['45', 'gitlab-source:source-a']],
        ])
      })
      it('is opened through the second when the first no longer opens it', async () => {
        mocks.grant.mockImplementation(async (connectorId: string) => connectorId === 'source-b')
        mocks.search.mockImplementation(async (_client, input) =>
          (input as { native: { kind: string } }).native.kind === 'code'
            ? { documents: [{ ...code }] }
            : { documents: [] }
        )
        const current = await combined()

        const page = await current.search(issues)
        expect(page.documents.map(({ container, accountId }) => [container, accountId])).toEqual([
          ['45', 'gitlab-source:source-b'],
        ])
        expect(await current.read(code)).toMatchObject({ accountId: 'gitlab-source:source-b' })
      })
    })
    it('drops code from a project that has moved out of its group since the import', async () => {
      const resolveProject = client.json.getMockImplementation()
      client.json.mockImplementation(async (path: string, options?: unknown) =>
        path === '/api/v4/projects/43'
          ? { id: 43, path_with_namespace: 'elsewhere/repo-43' }
          : resolveProject?.(path, options)
      )
      mocks.search.mockImplementation(async (_client, input) =>
        (input as { native: { kind: string } }).native.kind === 'code'
          ? {
              documents: ['42', '43'].map((container) => ({
                id: 'src/a.ts',
                container,
                kind: 'code',
                revision: 'main',
              })),
            }
          : { documents: [] }
      )

      const page = await (await combined()).search(issues)

      expect(containers(page)).toEqual(['42'])
    })
    it('leaves out a group GitLab could not be asked about, and asks again on the next page', async () => {
      const resolveGroup = client.json.getMockImplementation()
      let refusals = 1
      client.json.mockImplementation(async (path: string, options?: unknown) => {
        if (path === '/api/v4/groups/8' && refusals-- > 0)
          throw new NativeSearchError('rate_limited', 'Slow down', 30)
        return resolveGroup?.(path, options)
      })
      searchIssues(results('42', '43'))
      const current = await combined()

      const first = await current.search(issues)
      expect(containers(first)).toEqual(['42'])
      expect(first.partial).toBe(true)

      const second = await current.search(issues)
      expect(containers(second)).toEqual(['42', '43'])
      expect(second.partial).toBeFalsy()
    })
    it('says a source the account could not open was left out, under the account’s own backend key', async () => {
      searchIssues(results('42'))

      const page = await (await combined(['source-c'])).search(issues)

      expect(containers(page)).toEqual(['42'])
      expect(page.partial).toBe(true)
      expect(page.message).toContain('need an admin to update them')
      expect(mocks.search.mock.calls[0]?.[2]).toMatchObject({
        backend: 'gitlab-source:source-a/instance',
      })
    })
    describe('when GitLab ranks issues the viewer cannot see first', () => {
      /** GitLab's issue rows: seventeen of the first page of twenty in projects no group grants, then visible ones. */
      const issuePages: Record<string, Array<[number, number]>> = {
        '1': [
          ...Array.from({ length: 17 }, (_, row): [number, number] => [
            row % 2 ? 99 : 44,
            101 + row,
          ]),
          [42, 6],
          [43, 7],
          [42, 8],
        ],
        '2': [[43, 9]],
      }
      /** A collection scope whose instance search GitLab refuses with a 400. */
      let refusedScope: string | undefined
      beforeEach(async () => {
        refusedScope = undefined
        const { searchGitLab } = await vi.importActual<
          typeof import('@/lib/knowledge/live/gitlab')
        >('@/lib/knowledge/live/gitlab')
        mocks.search.mockImplementation(searchGitLab)
        const resolveRest = client.json.getMockImplementation()
        client.json.mockImplementation(
          async (path: string, options?: { query?: Record<string, string> }) => {
            if (path !== '/api/v4/search') return resolveRest?.(path, options)
            if (options?.query?.scope === refusedScope)
              throw new NativeSearchError('unavailable', 'Refused', undefined, 400)
            if (options?.query?.scope !== 'issues') return []
            return (issuePages[options.query.page ?? ''] ?? []).map(([project, iid]) => ({
              iid,
              project_id: project,
              title: 'Atlas',
              confidential: false,
              web_url: `https://gitlab.example.com/${projectPath(project) ?? 'other/repo'}/-/issues/${iid}`,
            }))
          }
        )
      })
      const issueSearches = () =>
        client.json.mock.calls.flatMap(([path, options]) =>
          path === '/api/v4/search' && options?.query?.scope === 'issues' ? [options.query] : []
        )
      const ids = (page: { documents: Array<{ container?: string; id: string }> }) =>
        page.documents.map(({ container, id }) => `${container}#${id}`)

      it('fills the page from one larger request per collection, never a second page', async () => {
        const page = await (await combined()).search(issues)

        expect(ids(page)).toEqual(['42#6', '43#7', '42#8'])
        expect(issueSearches()).toEqual([expect.objectContaining({ per_page: '20', page: '1' })])
      })
      it('asks for no more rows than the response size allows, however large the page', async () => {
        await (await combined()).search({ ...issues, limit: 50 })

        expect(issueSearches()).toEqual([expect.objectContaining({ per_page: '40', page: '1' })])
      })
      it('reads a page already larger than the ceiling as before, and continues it', async () => {
        const firstPage = issuePages['1']
        issuePages['1'] = Array.from({ length: 50 }, (_, row): [number, number] => [42, 200 + row])
        onTestFinished(() => {
          issuePages['1'] = firstPage
        })
        const single = {
          ...issues,
          limit: 50,
          native: { provider: 'gitlab' as const, query: 'atlas', kind: 'issues' as const },
        }
        const page = await (await combined()).search(single)
        await (
          await combined()
        ).search({
          ...single,
          native: { ...single.native, cursor: page.nextCursor },
        })

        expect(issueSearches().map(({ page, per_page }) => [page, per_page])).toEqual([
          ['1', '50'],
          ['2', '50'],
        ])
      })
      it('continues where the page stopped in GitLab’s rows, skipping and repeating none', async () => {
        const current = await combined()
        const pages = []
        let cursor: string | undefined
        do {
          const page = await current.search({
            ...issues,
            native: { provider: 'gitlab', query: 'atlas', cursor },
          })
          pages.push(ids(page))
          cursor = page.nextCursor
        } while (cursor && pages.length < 5)

        expect(pages).toEqual([['42#6', '43#7', '42#8'], ['43#9']])
        expect(issueSearches().map(({ page, per_page }) => [page, per_page])).toEqual([
          ['1', '20'],
          ['2', '20'],
        ])
      })
      it.each([
        ['asks for no more rows than its share', { fetchSize: 2, positionSkip: undefined }],
        ['skips past the rows it asked for', { positionSkip: 20 }],
        ['skips rows of a page it read in full', { fetchSize: undefined, positionSkip: 1 }],
      ])('refuses a continuation that %s', async (_case, change) => {
        const page = await (await combined()).search(issues)
        const cursor = JSON.parse(
          Buffer.from(String(page.nextCursor).slice('g1.'.length), 'base64url').toString()
        )
        if ('fetchSize' in change) cursor.fetchSize = change.fetchSize
        if ('positionSkip' in change)
          cursor.positions.find((position: unknown) => position !== null).skip = change.positionSkip
        const forged = `g1.${Buffer.from(JSON.stringify(cursor)).toString('base64url')}`

        await expect(
          (await combined()).search({
            ...issues,
            native: { provider: 'gitlab', query: 'atlas', cursor: forged },
          })
        ).rejects.toThrow('Restart the search')
      })
      describe('with more rows the viewer may see than one collection’s share', () => {
        /** GitLab's first page: every fourth row in a project no group grants; its second page holds three more. */
        const firstPage = Array.from({ length: 20 }, (_, row): [number, number] => [
          row % 4 === 3 ? 99 : row % 2 ? 43 : 42,
          300 + row,
        ])
        const secondPage: Array<[number, number]> = [
          [43, 330],
          [99, 331],
          [42, 332],
        ]
        /** Every row the viewer may see, in GitLab's order. */
        const visible = [...firstPage, ...secondPage]
          .filter(([project]) => project !== 99)
          .map(([project, iid]) => `${project}#${iid}`)
        beforeEach(() => {
          const saved = { ...issuePages }
          issuePages['1'] = firstPage
          issuePages['2'] = secondPage
          onTestFinished(() => {
            Object.assign(issuePages, saved)
          })
        })
        const searchScopes = () =>
          client.json.mock.calls.flatMap(([path, options]) =>
            path === '/api/v4/search' ? [options?.query?.scope] : []
          )
        const next = (current: Awaited<ReturnType<typeof combined>>, cursor?: string) =>
          current.search({ ...issues, native: { provider: 'gitlab', query: 'atlas', cursor } })

        it('fills the slots of a collection GitLab refuses from rows another already fetched and checked', async () => {
          refusedScope = 'merge_requests'

          const page = await (await combined()).search(issues)

          expect(ids(page)).toEqual(visible.slice(0, 10))
          const scopes = searchScopes()
          expect(new Set(scopes).size).toBe(scopes.length)
          expect(scopes).toContain('merge_requests')
        })
        it('walks every row the viewer may see exactly once, with no more than one search per collection a round', async () => {
          const current = await combined()
          const pages: string[][] = []
          let cursor: string | undefined
          do {
            const page = await next(current, cursor)
            pages.push(ids(page))
            cursor = page.nextCursor
          } while (cursor && pages.length < 10)

          expect(pages.flat()).toEqual(visible)
          expect(pages.map((page) => page.length)).toEqual([10, 5, 2])
          expect(issueSearches().map(({ page, per_page }) => [page, per_page])).toEqual([
            ['1', '20'],
            ['1', '20'],
            ['2', '20'],
          ])
        })
        it('continues a cursor that kept only its share of GitLab’s page, filling from where it stopped', async () => {
          const current = await combined()
          const first = await current.search(issues)
          const cursor = JSON.parse(
            Buffer.from(String(first.nextCursor).slice('g1.'.length), 'base64url').toString()
          )
          // Where a page that kept only its share of the issues, from one row on, left each collection.
          cursor.positions = cursor.kinds.map((kind: string) =>
            kind === 'issues' ? { mode: 'group', projectIndex: 0, skip: 1 } : null
          )
          const earlier = `g1.${Buffer.from(JSON.stringify(cursor)).toString('base64url')}`

          const page = await next(current, earlier)

          expect(ids(page)).toEqual(visible.slice(1, 11))
        })
        it('leaves a row whose group the page did not check, and those after it, to the next page', async () => {
          issuePages['1'] = [
            [42, 1],
            [42, 2],
            [42, 3],
            [43, 4],
            [42, 5],
          ]
          const current = await combined()

          const first = await next(current)
          const groupChecks = requested().filter((path) => path.startsWith('/api/v4/groups/'))
          const second = await next(current, first.nextCursor)

          expect([ids(first), ids(second)]).toEqual([
            ['42#1', '42#2', '42#3'],
            ['43#4', '42#5'],
          ])
          expect(groupChecks).toEqual(['/api/v4/groups/7'])
          expect(second.nextCursor).toBeUndefined()
        })
        it('advances each of two collections past only the rows of its own the page took', async () => {
          issuePages['1'] = Array.from({ length: 8 }, (_, row): [number, number] => [42, 400 + row])
          const resolveRest = client.json.getMockImplementation()
          client.json.mockImplementation(
            async (path: string, options?: { query?: Record<string, string> }) =>
              path === '/api/v4/search' && options?.query?.scope === 'merge_requests'
                ? Array.from({ length: 8 }, (_, row) => ({
                    iid: 500 + row,
                    project_id: 42,
                    title: 'Atlas',
                    web_url: `https://gitlab.example.com/team/repo-42/-/merge_requests/${500 + row}`,
                  }))
                : resolveRest?.(path, options)
          )
          const current = await combined()
          const pages: string[][] = []
          let cursor: string | undefined
          do {
            const page = await current.search({
              ...issues,
              limit: 9,
              native: { provider: 'gitlab', query: 'atlas', cursor },
            })
            pages.push(page.documents.map(({ kind, id }) => `${kind}:${id}`))
            cursor = page.nextCursor
          } while (cursor && pages.length < 10)

          expect(pages[0]).toHaveLength(9)
          expect(pages.flat().sort()).toEqual(
            [
              ...Array.from({ length: 8 }, (_, row) => `issues:${400 + row}`),
              ...Array.from({ length: 8 }, (_, row) => `merge_requests:${500 + row}`),
            ].sort()
          )
        })
      })
    })
    describe('code from projects that must be opened to check', () => {
      const codeIn = (...projects: number[]) =>
        mocks.search.mockImplementation(async (_client, input) =>
          (input as { native: { kind: string } }).native.kind === 'code'
            ? {
                documents: projects.map((project) => ({
                  id: 'src/a.ts',
                  container: String(project),
                  kind: 'code',
                  revision: 'main',
                })),
              }
            : { documents: [] }
        )
      const failProject = (id: number, error: Error) => {
        const resolveRest = client.json.getMockImplementation()
        let failures = 1
        client.json.mockImplementation(async (path: string, options?: unknown) => {
          if (path === `/api/v4/projects/${id}` && failures-- > 0) throw error
          return resolveRest?.(path, options)
        })
      }
      it('drops the results of a project that was deleted, as of one that moved', async () => {
        failProject(43, new NativeSearchError('unavailable', 'Not found', undefined, 404))
        codeIn(42, 43)

        const page = await (await combined()).search(issues)

        expect(containers(page)).toEqual(['42'])
        expect(page.partial).toBeFalsy()
      })
      it.each([
        ['a refused project', new NativeSearchError('reconnect', 'Forbidden', undefined, 403)],
        ['a server error', new NativeSearchError('unavailable', 'Server error', undefined, 500)],
      ])('drops only the results of %s, and says the page is partial', async (_, error) => {
        failProject(43, error)
        codeIn(42, 43)

        const page = await (await combined()).search(issues)

        expect(containers(page)).toEqual(['42'])
        expect(page.partial).toBe(true)
        expect(page.message).toContain('projects could not be checked')
      })
      it.each([
        ['rate_limited', new NativeSearchError('rate_limited', 'Slow down', 30, 429)],
        ['reconnect', new NativeSearchError('reconnect', 'Token revoked', undefined, 401)],
      ])(
        'answers %s when opening a project meets it, and opens it again next time',
        async (status, error) => {
          failProject(43, error)
          codeIn(42, 43)
          const current = await combined()

          await expect(current.search(issues)).rejects.toMatchObject({ status })
          const retried = await current.search(issues)

          expect(containers(retried)).toEqual(['42', '43'])
          expect(
            client.json.mock.calls.filter(([path]) => path === '/api/v4/projects/43')
          ).toHaveLength(2)
        }
      )
      it('opens at most a page’s budget of projects across its collections', async () => {
        const many = [60, 61, 62, 63, 64, 65, 66, 67]
        groups['source-b'] = {
          id: 8,
          path: 'ops',
          projects: many.map((id) => ({ id, path: `ops/repo-${id}` })),
        }
        granted['source-b'] = many.map((id) => `project:${id}`)
        mocks.search.mockImplementation(async (_client, input) => {
          const kind = (input as { native: { kind: string } }).native.kind
          const projects = kind === 'code' ? many.slice(0, 4) : kind === 'wiki' ? many.slice(4) : []
          return {
            documents: projects.map((project) => ({
              id: 'home.md',
              container: String(project),
              kind,
            })),
          }
        })

        const page = await (await combined()).search({ ...issues, limit: 20 })

        expect(requested().filter((path) => /^\/api\/v4\/projects\/\d+$/.test(path))).toHaveLength(
          5
        )
        expect(page.documents).toHaveLength(5)
        expect(page.partial).toBe(true)
      })
      it('adds code beyond its share only from a project the page already opened', async () => {
        mocks.search.mockImplementation(async (_client, input) =>
          (input as { native: { kind: string } }).native.kind === 'code'
            ? {
                documents: [
                  [42, 'a'],
                  [42, 'b'],
                  [42, 'c'],
                  [43, 'd'],
                  [42, 'e'],
                ].map(([project, file]) => ({
                  id: `src/${file}.ts`,
                  container: String(project),
                  kind: 'code',
                  revision: 'main',
                })),
              }
            : { documents: [] }
        )
        const current = await combined()

        const first = await current.search(issues)
        const opened = requested().filter((path) => /^\/api\/v4\/projects\/\d+$/.test(path))
        const second = await current.search({
          ...issues,
          native: { provider: 'gitlab', query: 'atlas', cursor: first.nextCursor },
        })

        expect([first, second].map((page) => page.documents.map(({ id }) => id))).toEqual([
          ['src/a.ts', 'src/b.ts', 'src/c.ts'],
          ['src/d.ts', 'src/e.ts'],
        ])
        expect(opened).toEqual(['/api/v4/projects/42'])
      })
      it('opens a project that failed once again for a later read', async () => {
        failProject(43, new NativeSearchError('unavailable', 'Server error', undefined, 500))
        codeIn(43)
        const current = await combined()

        expect(containers(await current.search(issues))).toEqual([])
        expect(
          await current.verify({ id: 'src/a.ts', kind: 'code', revision: 'main', container: '43' })
        ).toBe(true)
      })
    })
  })
})
