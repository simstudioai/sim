import { ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js'
import { createDeferred, dbChainMockFns, resetDbChainMock } from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { setEnv } from '@sim/testing/mocks/env.mock'
import {
  inputValidationMock,
  inputValidationMockFns,
} from '@sim/testing/mocks/input-validation.mock'
import {
  knowledgeContextsMock,
  knowledgeContextsMockFns,
} from '@sim/testing/mocks/knowledge-contexts.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  accounts: vi.fn(),
  approvals: vi.fn(),
  providerEnabled: vi.fn(),
  resolveAccount: vi.fn(),
  search: vi.fn(),
  mcpCall: vi.fn(),
  mcpClose: vi.fn(async () => {}),
  read: vi.fn(),
  admin: vi.fn(),
  adminSearch: vi.fn(),
  adminRead: vi.fn(),
  adminVerify: vi.fn(),
  holding: vi.fn(),
  json: vi.fn(),
  service: vi.fn(),
  destroyPool: vi.fn(),
  requiresEveryTerm: vi.fn(),
  preview: vi.fn(),
  recordSearchActivity: vi.fn(async () => {}),
  /** Replaces the search of Sim's own sources when set; the real one runs otherwise. */
  firstPartySearch: { value: null as null | (() => Promise<unknown>) },
}))
vi.mock('@/lib/knowledge/live/first-party', async (original) => {
  const actual = await original<typeof import('@/lib/knowledge/live/first-party')>()
  return {
    ...actual,
    searchFirstParty: (...args: Parameters<typeof actual.searchFirstParty>) =>
      mocks.firstPartySearch.value?.() ?? actual.searchFirstParty(...args),
  }
})
vi.mock('@/lib/core/security/input-validation.server', () => inputValidationMock)
vi.mock('@/lib/organizations/member-activity/record', () => ({
  recordSearchActivity: mocks.recordSearchActivity,
}))
vi.mock('@/lib/knowledge/live/service-session', () => ({
  createLiveServiceSession: mocks.service,
}))
vi.mock('@/lib/knowledge/live/http', async (original) => ({
  ...(await original<typeof import('@/lib/knowledge/live/http')>()),
  createNativeClient: () => ({
    json: mocks.json,
    text: vi.fn(async () => 'Original document text'),
    bytes: vi.fn(),
  }),
}))
vi.mock('@/lib/knowledge/live/gitlab-admin', () => ({
  createAdminGitLabSession: mocks.admin,
  adminGitLabAccountsHolding: mocks.holding,
}))
vi.mock('@/lib/knowledge/live/policy-store', () => ({
  loadLiveSearchPolicies: vi.fn(async () => ({})),
  livePolicyFor: vi.fn(() => defaultLiveSearchPolicy()),
}))
vi.mock('@/lib/knowledge/live/managed-mcp', () => ({
  createManagedSearchMcpClient: async () => ({ call: mocks.mcpCall, close: mocks.mcpClose }),
}))
vi.mock('@/lib/knowledge/live/coda-mcp', () => ({
  searchCodaMcp: vi.fn(),
  readCodaMcp: vi.fn(),
}))
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/knowledge/application/contexts', () => knowledgeContextsMock)
vi.mock('@/lib/knowledge/live/provider-rollout', () => ({
  isSearchProviderEnabled: mocks.providerEnabled,
}))
vi.mock('@/lib/knowledge/live/accounts', () => ({
  listLiveAccounts: mocks.accounts,
  loadSearchApprovals: mocks.approvals,
  resolveLiveAccount: mocks.resolveAccount,
  resolveListedLiveAccount: async (owner: unknown, userId: string, listed: { id: string }) => ({
    ...(await mocks.resolveAccount(owner, userId, listed.id)),
    account: listed,
  }),
}))
vi.mock('@/lib/knowledge/live/providers', async (original) => ({
  hasModifiedDate: (await original<typeof import('@/lib/knowledge/live/providers')>())
    .hasModifiedDate,
  searchesWithoutTerms: (await original<typeof import('@/lib/knowledge/live/providers')>())
    .searchesWithoutTerms,
  filtersByPerson: (provider: string) => provider !== 'notion',
  liveSearchGuidance: (providers: string[]) => `Live coverage: ${[...new Set(providers)]}`,
  searchNativeProvider: mocks.search,
  readNativeProvider: mocks.read,
  requiresEveryTerm: mocks.requiresEveryTerm,
  previewNativeText: mocks.preview,
}))
vi.mock('@/executor/utils/resolved-secret-content-projection', () => ({
  projectResolvedSecretModelContent: (value: string) => ({ safe: true, value }),
}))

import { classifyFailure } from '@/lib/core/errors/failure-log'
import { resourceScopeFromOwner, resourceScopeKey } from '@/lib/core/resource-scope'
import {
  createLiveReadBatch,
  LIVE_DATE_ORDER_MESSAGE,
  matchesLiveFilters,
  readLiveDocument,
  searchLiveKnowledge,
} from '@/lib/knowledge/live/application'
import { readDrive } from '@/lib/knowledge/live/google'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { createPolicyVerifier } from '@/lib/knowledge/live/policy'
import { defaultLiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
import { livePolicyFor, loadLiveSearchPolicies } from '@/lib/knowledge/live/policy-store'
import { withSearchDiagnostics } from '@/lib/knowledge/search/diagnostics'
import {
  decodeLiveReference,
  encodeLiveReference,
  liveReferenceOwner,
} from '@/lib/knowledge/search/live-reference'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

workspaceAuthzMockFns.mockPermissionSatisfies.mockImplementation(
  (actual: string | null) => actual !== null
)
inputValidationMockFns.mockCreatePinnedConnectionPool.mockImplementation(() => ({
  agent: vi.fn(),
  destroy: mocks.destroyPool,
}))

const diagnosticsLogger = getMockLogger('KnowledgeSearchDiagnostics')
const principal = createSessionPrincipal({ userId: 'reader', sessionId: 's' })
const input = { workspaceId: 'workspace', query: 'launch', topK: 20 }
const account = {
  id: 'account',
  provider: 'google_drive',
  providerId: 'google-drive',
  displayName: 'My Drive',
  type: 'oauth',
  scopes: [],
}
const document = {
  id: 'doc',
  title: 'Launch',
  content: 'Evidence',
  url: 'https://docs.google.com/document/d/doc/edit',
  modifiedAt: '2026-09-01T00:00:00Z',
}

describe('authorized live retrieval', () => {
  beforeEach(() => {
    resetDbChainMock()
    vi.mocked(livePolicyFor).mockReset()
    vi.mocked(livePolicyFor).mockReturnValue(defaultLiveSearchPolicy())
    mocks.service.mockResolvedValue(undefined)
    knowledgeContextsMockFns.mockResolveKnowledgeOwnerContext.mockResolvedValue({
      workspaceId: 'workspace',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'payer',
    })
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('read')
    mocks.accounts.mockResolvedValue([account])
    mocks.approvals.mockResolvedValue(null)
    mocks.providerEnabled.mockResolvedValue(true)
    mocks.resolveAccount.mockResolvedValue({ account, accessToken: 'secret' })
    mocks.search.mockResolvedValue({ documents: [document] })
    mocks.read.mockResolvedValue(document)
    mocks.admin.mockResolvedValue({
      search: mocks.adminSearch,
      read: mocks.adminRead,
      verify: mocks.adminVerify,
    })
    mocks.adminSearch.mockResolvedValue({
      documents: [{ ...document, id: 'src/a.ts', container: '42', kind: 'code' }],
    })
    mocks.adminVerify.mockResolvedValue(true)
    mocks.holding.mockReset().mockResolvedValue(new Set())
    mocks.requiresEveryTerm.mockReset().mockReturnValue(false)
    mocks.preview.mockReset().mockResolvedValue(undefined)
  })
  it.each([
    [['gitlab', 'gitlab'], true],
    [['gitlab', 'google_drive'], false],
  ])('lets an empty search of %j look again: %s', async (providers, allowed) => {
    const accounts = providers.map((provider, index) => ({ ...account, id: `a${index}`, provider }))
    mocks.accounts.mockResolvedValue(accounts)
    mocks.resolveAccount.mockImplementation(async (_owner, _userId, id) => ({
      account: accounts.find((listed) => listed.id === id),
      accessToken: 'token',
      origin: 'https://gitlab.example.com',
      ...(accounts.find((listed) => listed.id === id)?.provider === 'gitlab'
        ? { adminSource: { id: 's1', config: {} } }
        : {}),
    }))
    mocks.admin.mockClear()
    await searchLiveKnowledge.execute({ principal, input })
    expect(mocks.admin.mock.calls.map(([opened]) => opened.emptyRetryUntil !== undefined)).toEqual(
      providers.filter((provider) => provider === 'gitlab').map(() => allowed)
    )
  })
  describe('Zoom continuation integrity', () => {
    const connected = {
      ...account,
      provider: 'zoom' as const,
      providerId: 'mcp:zoom',
      type: 'managed_mcp' as const,
      displayName: 'Fixture meetings',
    }
    const ids = {
      first: '00000000-0000-4000-8000-000000000001',
      prior: '00000000-0000-4000-8000-000000000002',
      later: '00000000-0000-4000-8000-000000000003',
    }
    const listing = {
      ...input,
      query: '',
      topK: 2,
      filters: { sortBy: 'newest' as const },
      nativeQueries: [{ provider: 'zoom' as const, accountId: connected.id, query: '' }],
    }
    let providerUsesCutoff = true
    beforeEach(() => {
      providerUsesCutoff = true
      setEnv({ ZOOM_SEARCH: true })
      dbChainMockFns.limit.mockResolvedValue([{ organizationId: 'org' }])
      mocks.accounts.mockResolvedValue([connected])
      mocks.mcpCall.mockImplementation(async (name: string, args: Record<string, unknown>) => {
        if (name === 'search_meetings') {
          const pageIds = !args.next_page_token
            ? [ids.first]
            : providerUsesCutoff
              ? [
                  Date.parse(String(args.to)) <= Date.parse('2026-09-01T12:00:00Z')
                    ? ids.prior
                    : ids.later,
                ]
              : [ids.prior, ids.later]
          return {
            meetings: pageIds.map((id) => ({ meeting_uuid: id, meeting_category: 'history' })),
            next_page_token: args.next_page_token ? '' : 'fixture-second-page',
          }
        }
        if (name !== 'get_meeting_assets') throw new Error('Unexpected meeting tool')
        return {
          meeting_uuid: args.meetingId,
          meeting_category: 'history',
          topic: 'Fixture meeting',
          start_time:
            args.meetingId === ids.later ? '2026-09-01T12:30:00Z' : '2026-09-01T11:30:00Z',
          deep_url: 'https://zoom.us/meeting/insights/fixture',
        }
      })
    })
    it.each(['inferred cutoff', 'provider cursor'] as const)(
      'rejects a caller-edited %s from an otherwise valid continuation',
      async (changed) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
          vi.setSystemTime(new Date('2026-09-01T12:00:00Z'))
          const first = await searchLiveKnowledge.execute({ principal, input: listing })
          expect(first.results).toHaveLength(1)
          const cursor = first.live?.accounts[0]?.nextCursor
          expect(cursor).toBeTruthy()
          const payload = JSON.parse(Buffer.from(cursor!.slice(5), 'base64url').toString('utf8'))
          if (changed === 'inferred cutoff') payload.listingEndDate = '2026-09-01T14:00:00Z'
          else payload.cursor = 'different-second-page'
          const altered = `zoom:${Buffer.from(JSON.stringify(payload)).toString('base64url')}`
          const result = await searchLiveKnowledge.execute({
            principal,
            input: {
              ...listing,
              nativeQueries: [{ ...listing.nativeQueries[0]!, cursor: altered }],
            },
          })
          expect(result.results).toEqual([])
          expect(result.live?.accounts[0]).toMatchObject({ status: 'unavailable' })
        } finally {
          vi.useRealTimers()
        }
      }
    )
    it('names why it refuses a cursor it did not sign, or one issued for another search', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-09-01T12:00:00Z'))
        const first = await searchLiveKnowledge.execute({ principal, input: listing })
        const cursor = first.live?.accounts[0]?.nextCursor
        expect(cursor).toEqual(expect.any(String))
        /** The diagnostics a continuation of `query` from `continued` logs. */
        const loggedFor = async (query: string, continued: string) => {
          diagnosticsLogger.info.mockClear()
          await searchLiveKnowledge.execute({
            principal,
            input: {
              ...listing,
              nativeQueries: [
                { provider: 'zoom' as const, accountId: connected.id, query, cursor: continued },
              ],
            },
          })
          return JSON.stringify(diagnosticsLogger.info.mock.calls)
        }
        expect(await loggedFor('', `${cursor}x`)).toContain('"refusal":"invalid_cursor"')
        expect(await loggedFor('launch', String(cursor))).toContain('"refusal":"cursor_stale"')
      } finally {
        vi.useRealTimers()
      }
    })
    it.each(['provider window', 'local date filtering'] as const)(
      'continues the original inferred cutoff after time advances: %s',
      async (stage) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
          vi.setSystemTime(new Date('2026-09-01T12:00:00Z'))
          const first = await searchLiveKnowledge.execute({ principal, input: listing })
          expect(first.results).toHaveLength(1)
          const cursor = first.live?.accounts[0]?.nextCursor
          expect(cursor).toBeTruthy()
          providerUsesCutoff = stage === 'provider window'
          vi.setSystemTime(new Date('2026-09-01T13:00:00Z'))
          const result = await searchLiveKnowledge.execute({
            principal,
            input: { ...listing, nativeQueries: [{ ...listing.nativeQueries[0]!, cursor }] },
          })
          expect(result.results.map((row) => decodeLiveReference(row.documentId).id)).toEqual([
            ids.prior,
          ])
          expect(result.live?.accounts[0]?.status).not.toBe('unavailable')
        } finally {
          vi.useRealTimers()
        }
      }
    )
  })
  describe('a dated Zoom search whose first page holds no meeting inside the dates', () => {
    const zoom = {
      ...account,
      id: 'zoom-account',
      provider: 'zoom' as const,
      providerId: 'mcp:zoom',
      type: 'managed_mcp' as const,
      displayName: 'Meetings',
    }
    const outside = '00000000-0000-4000-8000-000000000011'
    const inside = '00000000-0000-4000-8000-000000000012'
    const dated = {
      ...input,
      filters: { startDate: '2026-11-01T00:00:00Z', endDate: '2026-11-02T00:00:00Z' },
    }
    const pagesSearched = () =>
      mocks.mcpCall.mock.calls.filter(([name]) => name === 'search_meetings').length
    beforeEach(() => {
      setEnv({ ZOOM_SEARCH: true })
      dbChainMockFns.limit.mockResolvedValue([{ organizationId: 'org' }])
      mocks.resolveAccount.mockImplementation(async (_owner, _userId, id) => ({
        account: id === zoom.id ? zoom : account,
        accessToken: 'token',
      }))
      mocks.mcpCall.mockReset().mockImplementation(async (name: string, args) => {
        if (name === 'search_meetings')
          return args.next_page_token
            ? { meetings: [{ meeting_uuid: inside, meeting_category: 'history' }] }
            : {
                meetings: [{ meeting_uuid: outside, meeting_category: 'history' }],
                next_page_token: 'fixture-second-page',
              }
        return {
          meeting_uuid: args.meetingId,
          meeting_category: 'history',
          topic: 'Fixture meeting',
          start_time: args.meetingId === inside ? '2026-11-01T12:00:00Z' : '2026-10-20T12:00:00Z',
          deep_url: 'https://zoom.us/meeting/insights/fixture',
        }
      })
    })
    it('reads on to the meeting inside the dates when the search covers Zoom alone', async () => {
      mocks.accounts.mockResolvedValue([zoom])
      const result = await searchLiveKnowledge.execute({ principal, input: dated })
      expect(result.results.map((row) => decodeLiveReference(row.documentId).id)).toEqual([inside])
      expect(result.live?.accounts.find((row) => row.accountId === zoom.id)?.status).toBe('ok')
      expect(pagesSearched()).toBe(2)
    })
    it('reads one page when the search covers another source too', async () => {
      mocks.accounts.mockResolvedValue([account, zoom])
      await searchLiveKnowledge.execute({ principal, input: dated })
      expect(pagesSearched()).toBe(1)
    })
  })
  describe('HubSpot continuation context', () => {
    const connected = {
      ...account,
      provider: 'hubspot' as const,
      providerId: 'mcp:hubspot',
      type: 'managed_mcp' as const,
      displayName: 'Fixture CRM',
    }
    const native = {
      provider: 'hubspot' as const,
      accountId: connected.id,
      kind: 'contacts' as const,
      query: 'launch',
    }
    const filters = { startDate: '2026-08-01T00:00:00Z', endDate: '2026-10-01T00:00:00Z' }
    const row = (id: number, date: string) => ({
      id,
      displayName: `Fixture ${id}`,
      properties: { name: `Fixture ${id}`, lastmodifieddate: date, hs_lastmodifieddate: date },
    })
    const response = (args: Record<string, unknown>, rows: unknown[], total: number) => ({
      results: rows,
      total,
      offset: Number(args.offset ?? 0) + rows.length,
      urlTemplate: `https://app.hubspot.com/contacts/12345/record/${args.objectType === 'COMPANY' ? '0-2' : '0-1'}/{id}`,
    })
    const details = { accountId: 12345 }
    beforeEach(() => {
      mocks.accounts.mockResolvedValue([connected, { ...connected, id: 'another-account' }])
      mocks.mcpCall.mockImplementation(async (name: string, args: Record<string, unknown>) => {
        if (name === 'get_user_details') return details
        if (name !== 'search_crm_objects') throw new Error('Unexpected CRM tool')
        return response(args, [row(args.offset ? 43 : 42, '2026-09-01T00:00:00Z')], 2)
      })
    })
    it.each([
      { name: 'query', native: { ...native, query: 'release' }, filters },
      { name: 'kind', native: { ...native, kind: 'companies' as const }, filters },
      { name: 'date', native, filters: { ...filters, endDate: '2026-09-30T00:00:00Z' } },
      { name: 'sort', native, filters: { ...filters, sortBy: 'oldest' as const } },
      { name: 'account', native: { ...native, accountId: 'another-account' }, filters },
    ])(
      'rejects a cursor replayed after changing $name while the fresh search remains valid',
      async (changed) => {
        const first = await searchLiveKnowledge.execute({
          principal,
          input: { ...input, topK: 1, filters, nativeQueries: [native] },
        })
        const cursor = first.live?.accounts[0]?.nextCursor
        expect(cursor).toBeTruthy()
        const fresh = await searchLiveKnowledge.execute({
          principal,
          input: { ...input, topK: 1, filters: changed.filters, nativeQueries: [changed.native] },
        })
        expect(fresh.results).toHaveLength(1)
        const replay = await searchLiveKnowledge.execute({
          principal,
          input: {
            ...input,
            topK: 1,
            filters: changed.filters,
            nativeQueries: [{ ...changed.native, cursor }],
          },
        })
        expect(replay.results).toEqual([])
        expect(replay.live?.accounts[0]).toMatchObject({
          status: 'unavailable',
          message: expect.stringMatching(/cursor|continuation|restart/i),
        })
      }
    )
    it.each([
      'remove implicit cutoff',
      'edit implicit cutoff',
      'override explicit cutoff',
    ] as const)('rejects a continuation that would %s', async (mode) => {
      const query = mode === 'override explicit cutoff' ? 'launch' : ''
      const searchInput = {
        ...input,
        query,
        topK: 1,
        filters: mode === 'override explicit cutoff' ? filters : { sortBy: 'newest' as const },
        nativeQueries: [{ ...native, query }],
      }
      const first = await searchLiveKnowledge.execute({ principal, input: searchInput })
      expect(first.results).toHaveLength(1)
      const cursor = first.live?.accounts[0]?.nextCursor
      expect(cursor).toBeTruthy()
      const payload = JSON.parse(Buffer.from(cursor!.slice(8), 'base64url').toString('utf8'))
      if (mode === 'remove implicit cutoff') payload.listingEndDate = undefined
      else payload.listingEndDate = '2026-11-01T00:00:00Z'
      const altered = `hubspot:${Buffer.from(JSON.stringify(payload)).toString('base64url')}`
      const result = await searchLiveKnowledge.execute({
        principal,
        input: { ...searchInput, nativeQueries: [{ ...native, query, cursor: altered }] },
      })
      expect(result.results).toEqual([])
      expect(result.live?.accounts[0]).toMatchObject({ status: 'unavailable' })
    })
    it.each(['provider window', 'local date filtering'] as const)(
      'keeps the original implicit listing boundary after time advances: %s',
      async (stage) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        try {
          vi.setSystemTime(new Date('2026-09-01T12:00:00Z'))
          const old = row(43, '2026-09-01T11:30:00Z')
          const later = row(44, '2026-09-01T12:30:00Z')
          mocks.mcpCall.mockImplementation(async (name: string, args: Record<string, unknown>) => {
            if (name === 'get_user_details') return details
            if (name !== 'search_crm_objects') throw new Error('Unexpected CRM tool')
            if (!args.offset) return response(args, [row(42, '2026-09-01T11:45:00Z')], 3)
            if (stage === 'local date filtering') return response(args, [old, later], 3)
            const groups = args.filterGroups as { filters: { operator: string; value: string }[] }[]
            const upper = Number(
              groups[0].filters.find((filter) => filter.operator === 'LT')?.value
            )
            return response(args, [upper <= Date.parse('2026-09-01T12:00:00Z') ? old : later], 2)
          })
          const listing = {
            ...input,
            query: '',
            topK: 1,
            filters: { sortBy: 'newest' as const },
            nativeQueries: [{ ...native, query: '' }],
          }
          const first = await searchLiveKnowledge.execute({ principal, input: listing })
          const cursor = first.live?.accounts[0]?.nextCursor
          expect(first.results).toHaveLength(1)
          expect(cursor).toBeTruthy()
          vi.setSystemTime(new Date('2026-09-01T13:00:00Z'))
          const continued = await searchLiveKnowledge.execute({
            principal,
            input: { ...listing, topK: 2, nativeQueries: [{ ...native, query: '', cursor }] },
          })
          expect(
            continued.results.map((result) => decodeLiveReference(result.documentId).id)
          ).toEqual(['hubspot:12345:contacts:43'])
          expect(continued.live?.accounts[0]?.status).not.toBe('unavailable')
        } finally {
          vi.useRealTimers()
        }
      }
    )
  })
  it.each([undefined, 'google_drive'])(
    'preserves date-only live results with source %s',
    async (source) => {
      const result = await searchLiveKnowledge.execute({
        principal,
        input: { ...input, query: '', filters: { source, startDate: '2026-08-01T00:00:00Z' } },
      })
      expect(result.results.map((row) => decodeLiveReference(row.documentId).id)).toEqual(['doc'])
      expect(result.live?.accounts[0]?.status).toBe('ok')
    }
  )
  it('filters admin-token GitLab results through the reader ACL before projection', async () => {
    const gitlab = {
      ...account,
      id: 'gitlab-source:source',
      provider: 'gitlab',
      type: 'admin_source',
    }
    mocks.accounts.mockResolvedValue([gitlab])
    mocks.resolveAccount.mockResolvedValue({
      account: gitlab,
      accessToken: 'admin-secret',
      origin: 'https://gitlab.company.com',
      adminSource: { id: 'source', config: { project: '42' } },
    })
    mocks.adminVerify.mockResolvedValue(false)
    const result = await searchLiveKnowledge.execute({ principal, input })
    expect(result.results).toEqual([])
    expect(mocks.search).not.toHaveBeenCalled()
    expect(mocks.admin).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'reader',
        source: { id: 'source', config: { project: '42' } },
      })
    )
    mocks.adminVerify.mockResolvedValue(true)
    const allowed = await searchLiveKnowledge.execute({ principal, input })
    expect(allowed.results).toHaveLength(1)
    mocks.adminVerify.mockResolvedValue(false)
    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: allowed.results[0].documentId,
          limit: 1,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
    ).rejects.toThrow('outside')
    expect(mocks.read).not.toHaveBeenCalled()
    expect(mocks.adminRead).not.toHaveBeenCalled()
  })
  describe('a GitLab query naming a project several accounts are asked about', () => {
    const notHeld = 'No GitLab group or project holds the project named.'
    const ask = async (holders: string[], found: boolean) => {
      const accounts = ['a', 'b'].map((id) => ({
        ...account,
        id: `gitlab-source:${id}`,
        provider: 'gitlab',
        type: 'admin_source',
      }))
      mocks.accounts.mockResolvedValue(accounts)
      mocks.resolveAccount.mockImplementation(async (_owner, _userId, id) => ({
        account: accounts.find((listed) => listed.id === id),
        accessToken: 'admin-secret',
        origin: 'https://gitlab.company.com',
        adminSource: { id: id.slice('gitlab-source:'.length), config: {} },
      }))
      mocks.admin.mockImplementation(async ({ source }: { source: { id: string } }) => ({
        search: async () =>
          holders.includes(source.id)
            ? {
                documents: found
                  ? [{ ...document, id: 'src/a.ts', container: '42', kind: 'code' }]
                  : [],
              }
            : { documents: [], outOfScope: true, message: notHeld },
        read: mocks.adminRead,
        verify: mocks.adminVerify,
      }))
      const result = await searchLiveKnowledge.execute({
        principal,
        input: {
          ...input,
          nativeQueries: [{ provider: 'gitlab', query: 'launch', project: 'team/repo' }],
        },
      })
      return (result.live?.accounts ?? []).filter(({ message }) => message?.includes(notHeld))
    }
    it.each([true, false])(
      'says nothing about it when another account searched it (results found: %s)',
      async (found) => {
        expect(await ask(['b'], found)).toEqual([])
      }
    )
    it('says once that no account holds it', async () => {
      expect(await ask([], false)).toHaveLength(1)
    })
  })
  it('searches a GitLab source named by its own account through the account now searching it', async () => {
    const gitlab = {
      ...account,
      id: 'gitlab-source:a',
      provider: 'gitlab',
      type: 'admin_source',
      memberAccountIds: ['gitlab-source:a', 'gitlab-source:b'],
    }
    mocks.accounts.mockResolvedValue([gitlab])
    mocks.resolveAccount.mockResolvedValue({
      account: gitlab,
      accessToken: 'admin-secret',
      origin: 'https://gitlab.company.com',
      adminSource: { id: 'a', config: {} },
    })
    const result = await searchLiveKnowledge.execute({
      principal,
      input: {
        ...input,
        nativeQueries: [{ provider: 'gitlab', accountId: 'gitlab-source:b', query: 'launch' }],
      },
    })
    expect(mocks.adminSearch).toHaveBeenCalled()
    expect(result.results).toHaveLength(1)
  })
  it('counts queries naming different sources of one GitLab account against that one account', async () => {
    const gitlab = {
      ...account,
      id: 'gitlab-source:a',
      provider: 'gitlab',
      type: 'admin_source',
      memberAccountIds: ['gitlab-source:a', 'gitlab-source:b'],
    }
    mocks.accounts.mockResolvedValue([gitlab])
    const named = (accountId: string) => ({
      provider: 'gitlab' as const,
      accountId,
      query: 'launch',
    })

    await expect(
      searchLiveKnowledge.execute({
        principal,
        input: { ...input, nativeQueries: [named('gitlab-source:a'), named('gitlab-source:b')] },
      })
    ).rejects.toMatchObject({ code: 'validation', message: 'Duplicate native query.' })
    expect(mocks.adminSearch).not.toHaveBeenCalled()
  })
  it('names the GitLab source a combined account found a document through, so it reads after that account changes', async () => {
    const combined = (id: string, members: string[]) => ({
      ...account,
      id,
      provider: 'gitlab',
      type: 'admin_source',
      memberAccountIds: members,
    })
    const before = combined('gitlab-source:a', ['gitlab-source:a', 'gitlab-source:b'])
    mocks.accounts.mockResolvedValue([before])
    mocks.resolveAccount.mockImplementation(async () => ({
      account: before,
      accessToken: 'admin-secret',
      origin: 'https://gitlab.company.com',
      adminSource: { id: 'a', config: {} },
    }))
    const found = { ...document, id: 'src/a.ts', container: '42', kind: 'code' }
    mocks.adminSearch.mockResolvedValue({
      documents: [{ ...found, accountId: 'gitlab-source:b' }],
    })
    const searched = await searchLiveKnowledge.execute({ principal, input })
    const { documentId } = searched.results[0]
    expect(decodeLiveReference(documentId).account).toBe('gitlab-source:b')

    const after = combined('gitlab-source:b', ['gitlab-source:b', 'gitlab-source:c'])
    mocks.resolveAccount.mockImplementation(async (_owner, _userId, accountId: string) => {
      if (accountId !== 'gitlab-source:b') throw new Error('No such account')
      return {
        account: after,
        accessToken: 'admin-secret',
        origin: 'https://gitlab.company.com',
        adminSource: { id: 'b', config: {} },
      }
    })
    mocks.adminRead.mockResolvedValue(found)
    await readLiveDocument.execute({
      principal,
      input: {
        workspaceId: 'workspace',
        documentId,
        limit: 1,
        resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
      },
    })
    expect(mocks.resolveAccount).toHaveBeenLastCalledWith(
      expect.anything(),
      'reader',
      'gitlab-source:b',
      expect.anything(),
      undefined
    )
    expect(mocks.adminRead).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'src/a.ts', container: '42', kind: 'code' })
    )
  })
  it('does not fall back to unrestricted GitLab search when permission discovery fails', async () => {
    const gitlab = {
      ...account,
      id: 'gitlab-source:source',
      provider: 'gitlab',
      type: 'admin_source',
    }
    mocks.accounts.mockResolvedValue([gitlab])
    mocks.resolveAccount.mockResolvedValue({
      account: gitlab,
      accessToken: 'admin-secret',
      origin: 'https://gitlab.company.com',
      adminSource: { id: 'source', config: {} },
    })
    mocks.admin.mockRejectedValue(new Error('Incomplete directory'))
    const result = await searchLiveKnowledge.execute({ principal, input })
    expect(result.results).toEqual([])
    expect(result.live?.accounts[0].status).toBe('unavailable')
    expect(mocks.search).not.toHaveBeenCalled()
    expect(mocks.adminSearch).not.toHaveBeenCalled()
  })
  it('reports candidates that could not be verified and keeps the verified ones', async () => {
    mocks.search.mockResolvedValue({
      documents: [document, { ...document, id: 'other', url: 'https://docs.google.com/other' }],
    })
    mocks.service.mockResolvedValue({
      policy: defaultLiveSearchPolicy(),
      partial: false,
      verify: async ({ id }: { id: string }) => {
        if (id === 'other') throw new NativeSearchError('unavailable', 'Budget')
        return true
      },
    })
    const result = await searchLiveKnowledge.execute({ principal, input })
    expect(result.results.map((row) => decodeLiveReference(row.documentId).id)).toEqual(['doc'])
    expect(result.live?.accounts[0]).toMatchObject({
      status: 'partial',
      message: expect.stringContaining('could not be verified'),
    })
  })
  it('fails the account when a grant is revoked during verification', async () => {
    mocks.service.mockResolvedValue({
      policy: defaultLiveSearchPolicy(),
      partial: false,
      verify: async () => {
        throw new NativeSearchError('reconnect', 'Revoked')
      },
    })
    const result = await searchLiveKnowledge.execute({ principal, input })
    expect(result.results).toEqual([])
    expect(result.live?.accounts[0]).toMatchObject({
      status: 'reconnect',
      message: 'Revoked',
      connect: {
        providerId: 'google-drive',
        url: expect.stringContaining('/workspace/workspace/integrations'),
      },
    })
  })
  it('reports undated exclusions only for documents the member may read', async () => {
    mocks.search.mockResolvedValue({
      documents: [{ ...document, id: 'hidden', modifiedAt: undefined }],
    })
    mocks.service.mockResolvedValue({
      policy: defaultLiveSearchPolicy(),
      partial: false,
      verify: async () => false,
    })
    const result = await searchLiveKnowledge.execute({
      principal,
      input: { ...input, filters: { modifiedAfter: '2026-01-01T00:00:00Z' } },
    })
    expect(result.live?.accounts[0]).toMatchObject({ status: 'ok' })
    expect(result.live?.accounts[0]?.message).toBeUndefined()
  })
  it('reports more matches without a cursor as more results, not incomplete coverage', async () => {
    mocks.search.mockResolvedValue({ documents: [document], hasMore: true })
    const result = await searchLiveKnowledge.execute({ principal, input })
    expect(result.retrieval.status).toBe('complete')
    expect(result.live?.accounts[0]).toMatchObject({
      status: 'ok',
      message: expect.stringContaining('More matches exist'),
    })
  })
  it('drops the cursor only for the account whose results were cut from the merge', async () => {
    const gmail = { ...account, id: 'mail', provider: 'gmail', displayName: 'Mail' }
    mocks.accounts.mockResolvedValue([account, gmail])
    mocks.search.mockImplementation(async (provider: string) => ({
      documents: (provider === 'gmail' ? [1, 2] : [1]).map((rank) => ({
        ...document,
        id: `${provider}-${rank}`,
        url: `https://docs.google.com/${provider}-${rank}`,
      })),
      nextCursor: 'next',
    }))
    const result = await searchLiveKnowledge.execute({ principal, input: { ...input, topK: 2 } })
    const statusOf = (id: string) => result.live?.accounts.find((row) => row.accountId === id)
    expect(result.results.map((row) => decodeLiveReference(row.documentId).id)).not.toContain(
      'gmail-2'
    )
    expect(statusOf('mail')?.nextCursor).toBeUndefined()
    expect(statusOf('account')).toMatchObject({ nextCursor: 'next' })
  })
  it('keeps every cursor and adds no ranked-below note when the caller ranks each account', async () => {
    const gmail = { ...account, id: 'mail', provider: 'gmail', displayName: 'Mail' }
    mocks.accounts.mockResolvedValue([account, gmail])
    mocks.search.mockImplementation(async (provider: string) => ({
      documents: (provider === 'gmail' ? [1, 2] : [1]).map((rank) => ({
        ...document,
        id: `${provider}-${rank}`,
        url: `https://docs.google.com/${provider}-${rank}`,
      })),
      nextCursor: 'next',
    }))
    const result = await searchLiveKnowledge.execute({
      principal,
      input: { ...input, topK: 2, rankedByAccount: true },
    })
    for (const status of result.live?.accounts ?? []) {
      expect(status).toMatchObject({ status: 'ok', nextCursor: 'next' })
      expect(status.message).toBeUndefined()
    }
  })
  describe('a newest-first search', () => {
    const newest = { ...input, filters: { sortBy: 'newest' as const } }
    const dated = (id: string, modifiedAt: string) => ({
      ...document,
      id,
      url: `https://docs.google.com/${id}`,
      modifiedAt,
    })
    const ordered = {
      documents: [dated('nov-3', '2026-11-03T00:00:00Z'), dated('nov-2', '2026-11-02T00:00:00Z')],
      nextCursor: 'next',
      dateOrdered: true as const,
    }
    const statusOf = (
      result: Awaited<ReturnType<typeof searchLiveKnowledge.execute>>,
      id = account.id
    ) => result.live?.accounts.find((row) => row.accountId === id)
    it('trusts a page the provider returned in date order, keeping its cursor', async () => {
      mocks.search.mockResolvedValue(ordered)
      const result = await searchLiveKnowledge.execute({
        principal,
        input: { ...newest, topK: ordered.documents.length },
      })
      expect(statusOf(result)).toMatchObject({ status: 'ok', nextCursor: 'next' })
      expect(statusOf(result)?.message ?? '').not.toContain(LIVE_DATE_ORDER_MESSAGE)
      expect(result.retrieval.status).toBe('complete')
    })
    it('marks a date-ordered account partial when its page leaves results short of topK', async () => {
      mocks.search.mockResolvedValue(ordered)
      const result = await searchLiveKnowledge.execute({
        principal,
        input: { ...newest, topK: ordered.documents.length + 3 },
      })
      expect(statusOf(result)).toMatchObject({
        status: 'partial',
        message: expect.stringContaining(LIVE_DATE_ORDER_MESSAGE),
      })
      expect(result.retrieval.status).toBe('partial')
    })
    it('marks a date-ordered account partial when a shown result is older than its page reaches', async () => {
      const mail = { ...account, id: 'mail', provider: 'gmail', displayName: 'Mail' }
      mocks.accounts.mockResolvedValue([account, mail])
      mocks.search.mockImplementation(async (provider: string) =>
        provider === 'gmail' ? { documents: [dated('oct-1', '2026-10-01T00:00:00Z')] } : ordered
      )
      const result = await searchLiveKnowledge.execute({ principal, input: newest })
      expect(statusOf(result)).toMatchObject({
        status: 'partial',
        message: expect.stringContaining(LIVE_DATE_ORDER_MESSAGE),
      })
      expect(result.retrieval.status).toBe('partial')
    })
    it('adds no date-order note to a page with nothing more to continue', async () => {
      mocks.search.mockResolvedValue({ documents: ordered.documents })
      const result = await searchLiveKnowledge.execute({ principal, input: newest })
      expect(statusOf(result)?.message ?? '').not.toContain(LIVE_DATE_ORDER_MESSAGE)
    })
  })
  it.each([
    ['the member’s own connection', 'oauth', [true, false]],
    ['a service account', 'service_account', [false, false]],
  ] as const)(
    'marks the contributor %s signs in as, and no one else',
    async (_label, type, marked) => {
      const github = { ...account, provider: 'github', providerId: 'github-repo', type }
      mocks.accounts.mockResolvedValue([github])
      mocks.resolveAccount.mockResolvedValue({ account: github, accessToken: 'secret' })
      mocks.json.mockResolvedValue({ login: 'Octo' })
      mocks.search.mockResolvedValue({
        documents: [
          {
            ...document,
            contributors: [
              { role: 'author', providerUserId: 'octo' },
              { role: 'author', providerUserId: 'someone' },
            ],
          },
        ],
      })
      const found: { self?: true }[] = []
      await searchLiveKnowledge.execute({
        principal,
        input: {
          ...input,
          onContributions: (items) => found.push(...items.flatMap((item) => item.contributors)),
        },
      })
      expect(found.map((contributor) => contributor.self === true)).toEqual(marked)
    }
  )
  it('keeps an account’s results, unlinked, when looking up its own user fails', async () => {
    const github = { ...account, provider: 'github', providerId: 'github-repo' }
    mocks.accounts.mockResolvedValue([github])
    mocks.resolveAccount.mockResolvedValue({ account: github, accessToken: 'secret' })
    mocks.json.mockRejectedValue(new TypeError('fetch failed'))
    mocks.search.mockResolvedValue({
      documents: [{ ...document, contributors: [{ role: 'author', providerUserId: 'octo' }] }],
    })
    const found: { self?: true }[] = []
    const result = await searchLiveKnowledge.execute({
      principal,
      input: {
        ...input,
        onContributions: (items) => found.push(...items.flatMap((item) => item.contributors)),
      },
    })
    expect(result.results).toHaveLength(1)
    expect(found).toEqual([{ role: 'author', providerUserId: 'octo' }])
  })
  it('admits one provider search per searched account before searching any', async () => {
    const gmail = { ...account, id: 'mail', provider: 'gmail', displayName: 'Mail' }
    mocks.accounts.mockResolvedValue([account, gmail])
    const admitted: number[] = []
    await expect(
      searchLiveKnowledge.execute({
        principal,
        input: {
          ...input,
          admitReads: async (accounts: number) => {
            admitted.push(accounts)
            throw new Error('over budget')
          },
        },
      })
    ).rejects.toThrow('over budget')
    expect(admitted).toEqual([2])
    expect(mocks.search).not.toHaveBeenCalled()
  })
  it('says a refused continuation cursor is invalid or expired, not that the query syntax is wrong', async () => {
    const gmail = { ...account, id: 'mail', provider: 'gmail', displayName: 'Mail' }
    mocks.accounts.mockResolvedValue([gmail])
    const refusal = new NativeSearchError(
      'unavailable',
      'The provider rejected this query (400). Check its native query syntax and supported search scope.',
      undefined,
      400
    )
    mocks.search.mockRejectedValue(refusal)
    const continued = await searchLiveKnowledge.execute({
      principal,
      input: {
        ...input,
        nativeQueries: [
          { provider: 'gmail', accountId: 'mail', query: 'launch', cursor: 'garbage' },
        ],
      },
    })
    expect(continued.live?.accounts[0]?.message).toContain('cursor; it is invalid or has expired')
    const fresh = await searchLiveKnowledge.execute({
      principal,
      input: {
        ...input,
        nativeQueries: [{ provider: 'gmail', accountId: 'mail', query: 'launch' }],
      },
    })
    expect(fresh.live?.accounts[0]?.message).toContain('native query syntax')
  })
  it("tells the caller why its own native query was refused, but not why Sim's own request was", async () => {
    mocks.accounts.mockResolvedValue([account])
    const refusal = new NativeSearchError(
      'unavailable',
      'The provider rejected this query (400).',
      undefined,
      400,
      'provider_http_error',
      ["Field 'sprintt' does not exist."]
    )
    const search = (error: NativeSearchError) => {
      mocks.search.mockRejectedValueOnce(error)
      return searchLiveKnowledge.execute({
        principal,
        input: {
          ...input,
          nativeQueries: [
            { provider: 'google_drive', accountId: account.id, query: 'sprintt = 5' },
          ],
        },
      })
    }
    expect((await search(refusal.refusing('sprintt = 5'))).live?.accounts[0]?.message).toBe(
      "The provider rejected this query (400). The provider said: Field 'sprintt' does not exist."
    )
    expect((await search(refusal)).live?.accounts[0]?.message).toBe(
      'The provider rejected this query (400).'
    )
  })
  it('ranks results across accounts by the query terms they hold, not by account order', async () => {
    const gmail = { ...account, id: 'mail', provider: 'gmail', displayName: 'Mail' }
    mocks.accounts.mockResolvedValue([account, gmail])
    const result = (id: string, title: string, content: string) => ({
      ...document,
      id,
      title,
      content,
      url: `https://docs.google.com/${id}`,
    })
    mocks.search.mockImplementation(async (provider: string) => ({
      documents:
        provider === 'gmail'
          ? [
              result('notes', 'Weekly notes', 'The merge train skipped two builds'),
              result('named', 'Merge Train', 'How builds queue'),
            ]
          : [result('sheet', 'Question bank', 'Questions')],
    }))
    const { results } = await searchLiveKnowledge.execute({
      principal,
      input: { ...input, query: 'merge train' },
    })
    expect(results.map((row) => decodeLiveReference(row.documentId).id)).toEqual([
      'named',
      'notes',
      'sheet',
    ])
  })
  it('counts two-letter query terms, so a page named for the query leads one sharing a word', async () => {
    mocks.search.mockResolvedValue({
      documents: [
        { ...document, id: 'generic', title: 'Agents', url: 'https://docs.google.com/generic' },
        { ...document, id: 'named', title: 'AI agents', url: 'https://docs.google.com/named' },
      ],
    })
    const { results } = await searchLiveKnowledge.execute({
      principal,
      input: { ...input, query: 'AI agents' },
    })
    expect(results.map((row) => decodeLiveReference(row.documentId).id)).toEqual([
      'named',
      'generic',
    ])
  })
  it('applies date filters before spending provider verification', async () => {
    const verify = vi.fn(async () => true)
    mocks.service.mockResolvedValue({ policy: defaultLiveSearchPolicy(), verify, partial: false })
    const outside = {
      ...document,
      id: 'outside',
      url: 'https://docs.google.com/outside',
      modifiedAt: '2026-01-01T00:00:00Z',
    }
    mocks.search.mockResolvedValue({ documents: [document, outside] })
    const result = await searchLiveKnowledge.execute({
      principal,
      input: {
        ...input,
        filters: { startDate: '2026-08-01T00:00:00Z', endDate: '2026-10-01T00:00:00Z' },
      },
    })
    expect(result.results.map((row) => decodeLiveReference(row.documentId).id)).toEqual(['doc'])
    expect(verify).toHaveBeenCalledExactlyOnceWith(document)
  })
  it('fuses alternative queries so a document several of them return ranks first', async () => {
    const slack = { ...account, id: 'slack-account', provider: 'slack', providerId: 'slack' }
    mocks.accounts.mockResolvedValue([slack])
    mocks.resolveAccount.mockResolvedValue({
      account: { ...slack, scopes: ['search:read.public'] },
      accessToken: 'secret',
    })
    const message = (id: string) => ({
      ...document,
      id,
      title: id,
      url: `https://example.slack.com/archives/C1/p${id}`,
    })
    mocks.search.mockImplementation(async (_provider, _client, search) => ({
      documents:
        search.native.query === 'trip'
          ? [message('1'), message('2')]
          : [message('3'), message('2')],
    }))
    const result = await searchLiveKnowledge.execute({
      principal,
      input: {
        ...input,
        query: '',
        nativeQueries: ['trip', 'travel'].map((query) => ({
          provider: 'slack' as const,
          accountId: 'slack-account',
          query,
        })),
      },
    })
    expect(mocks.search).toHaveBeenCalledTimes(2)
    expect(result.results.map((row) => decodeLiveReference(row.documentId).id)).toEqual([
      '2',
      '1',
      '3',
    ])
    expect(result.live?.accounts.map((status) => status.queryIndex)).toEqual([0, 1])
    expect(result.live?.guidance).toBe('Live coverage: slack')
  })
  it('reports a search that reached no account as nothing searched, not as no results', async () => {
    mocks.accounts.mockResolvedValue([])
    const result = await searchLiveKnowledge.execute({ principal, input })
    expect(mocks.search).not.toHaveBeenCalled()
    expect(result.results).toEqual([])
    expect(result.retrieval.status).toBe('partial')
    expect(result.live?.accounts).toEqual([])
    expect(result.live?.guidance).toMatch(
      /^Nothing was searched: you have no connected sources here\. Connect your accounts at \S*\/workspace\/workspace\/integrations,/
    )
  })
  describe('a native query that reaches no account', () => {
    const slackAccount = { ...account, id: 'slack-account', provider: 'slack' }
    const jiraAccount = { ...account, id: 'jira-account', provider: 'jira' }
    const cases = [
      {
        name: 'an approved source the caller never connected',
        query: { provider: 'jira' as const, query: 'launch' },
        accounts: [slackAccount],
        approvals: new Map([['jira', true]]),
        status: 'reconnect',
        message: 'you have not connected your jira account',
      },
      {
        name: 'a source outside any organization, which nobody has to approve',
        query: { provider: 'jira' as const, query: 'launch' },
        accounts: [slackAccount],
        approvals: null,
        status: 'reconnect',
        message: 'you have not connected your jira account',
      },
      {
        name: 'a source the organization has not approved',
        query: { provider: 'jira' as const, query: 'launch' },
        accounts: [slackAccount],
        approvals: new Map([['slack', true]]),
        status: 'unavailable',
        message: 'has not approved jira',
      },
      {
        name: 'a source not offered where they are searching',
        query: { provider: 'zoom' as const, query: 'launch' },
        accounts: [slackAccount],
        approvals: null,
        disabled: true,
        status: 'unavailable',
        message: 'zoom is not available for Search here',
      },
      {
        name: 'a source only admins connect',
        query: { provider: 'gitlab' as const, query: 'launch' },
        accounts: [slackAccount],
        approvals: new Map([['gitlab', true]]),
        status: 'unavailable',
        message: 'Admins manage the gitlab connection',
      },
      {
        name: 'an account ID the caller no longer has',
        query: { provider: 'jira' as const, query: 'launch', accountId: 'gone' },
        accounts: [slackAccount, jiraAccount],
        approvals: new Map([['jira', true]]),
        status: 'unavailable',
        message: 'No connected jira account has this account ID',
      },
      {
        name: 'a source the source filter excludes',
        query: { provider: 'jira' as const, query: 'launch' },
        accounts: [slackAccount, jiraAccount],
        approvals: new Map([['jira', true]]),
        source: 'slack',
        status: 'unavailable',
        message: 'The source filter leaves jira out',
      },
      {
        name: 'a source the source filter excludes, connected or not',
        query: { provider: 'jira' as const, query: 'launch' },
        accounts: [slackAccount],
        approvals: new Map([['jira', true]]),
        source: 'slack',
        status: 'unavailable',
        message: 'The source filter leaves jira out',
      },
    ]
    it.each(cases)(
      'tells the caller what to do about $name',
      async ({ query, accounts, approvals, disabled, source, status, message }) => {
        if (disabled) mocks.providerEnabled.mockResolvedValue(false)
        mocks.accounts.mockResolvedValue(accounts)
        mocks.approvals.mockResolvedValue(approvals)
        const result = await searchLiveKnowledge.execute({
          principal,
          input: {
            ...input,
            query: '',
            nativeQueries: [query],
            ...(source ? { filters: { source } } : {}),
          },
        })
        const [account] = result.live?.accounts ?? []
        expect(account).toMatchObject({ provider: query.provider, queryIndex: 0, status })
        expect(account?.message).toContain(message)
        expect(account?.connect?.url).toEqual(
          status === 'reconnect' ? expect.stringMatching(/\/integrations$/) : undefined
        )
        expect(result.live?.guidance).not.toContain('Nothing was searched')
      }
    )

    it('offers no link when approvals could not be read, and still answers', async () => {
      mocks.accounts.mockResolvedValue([slackAccount])
      mocks.approvals.mockRejectedValue(new Error('database unavailable'))
      const result = await searchLiveKnowledge.execute({
        principal,
        input: {
          ...input,
          query: '',
          nativeQueries: [
            { provider: 'slack', query: 'launch' },
            { provider: 'jira', query: 'launch' },
          ],
        },
      })
      expect(result.results).toHaveLength(1)
      const jira = result.live?.accounts.find(({ provider }) => provider === 'jira')
      expect(jira).toMatchObject({ status: 'unavailable' })
      expect(jira?.connect).toBeUndefined()
    })
  })
  describe('a caller with no connected source', () => {
    const summaries = () =>
      diagnosticsLogger.info.mock.calls
        .filter(([message]) => message === 'Knowledge search completed')
        .map(([, fields]) => fields)

    it('says why nothing was searched and where to connect, and logs it as nothing searched', async () => {
      mocks.accounts.mockResolvedValue([])
      diagnosticsLogger.info.mockClear()
      const result = await searchLiveKnowledge.execute({ principal, input })
      expect(result.retrieval).toEqual({
        status: 'partial',
        timedOutLegs: [],
        reason: 'no_connected_sources',
        connectUrl: expect.stringMatching(/\/workspace\/workspace\/integrations$/),
      })
      expect(summaries()).toEqual([
        expect.objectContaining({ outcome: 'nothing_searched', searchedAccountCount: 0 }),
      ])
    })

    it('says so for native queries too, which name sources it has none of', async () => {
      mocks.accounts.mockResolvedValue([])
      const result = await searchLiveKnowledge.execute({
        principal,
        input: {
          ...input,
          query: '',
          nativeQueries: [{ provider: 'slack' as const, query: 'launch' }],
        },
      })
      expect(result.retrieval.reason).toBe('no_connected_sources')
      expect(result.live?.guidance).toMatch(
        /^Nothing was searched: you have no connected sources here\. Connect your accounts at \S*\/integrations,/
      )
    })

    it('gives the reason but does not log nothing searched when Sim’s own sources were searched', async () => {
      mocks.accounts.mockResolvedValue([])
      mocks.firstPartySearch.value = async () => ({
        searched: ['sim_meetings'],
        documents: [],
        guidance: [],
        failed: [],
      })
      diagnosticsLogger.info.mockClear()
      try {
        const result = await searchLiveKnowledge.execute({ principal, input })
        expect(result.retrieval).toMatchObject({
          reason: 'no_connected_sources',
          connectUrl: expect.stringMatching(/\/integrations$/),
        })
        expect(summaries()).toEqual([expect.objectContaining({ outcome: 'partial' })])
      } finally {
        mocks.firstPartySearch.value = null
      }
    })

    it('gives no reason when Sim’s own sources answered, since connecting would not change the answer', async () => {
      mocks.accounts.mockResolvedValue([])
      mocks.firstPartySearch.value = async () => ({
        searched: ['sim_meetings'],
        documents: [
          { source: 'sim_meetings' as const, document: { ...document, id: 'meeting-1' } },
        ],
        guidance: [],
        failed: [],
      })
      try {
        const result = await searchLiveKnowledge.execute({ principal, input })
        expect(result.retrieval.reason).toBeUndefined()
        expect(result.retrieval.connectUrl).toBeUndefined()
      } finally {
        mocks.firstPartySearch.value = null
      }
    })

    it('still gives the reason when Sim’s own matches were all filtered out', async () => {
      mocks.accounts.mockResolvedValue([])
      mocks.firstPartySearch.value = async () => ({
        searched: ['sim_meetings'],
        documents: [
          { source: 'sim_meetings' as const, document: { ...document, id: 'meeting-1' } },
        ],
        guidance: [],
        failed: [],
      })
      try {
        const result = await searchLiveKnowledge.execute({
          principal,
          input: { ...input, filters: { documentIds: ['some-other-document'] } },
        })
        expect(result.retrieval.reason).toBe('no_connected_sources')
      } finally {
        mocks.firstPartySearch.value = null
      }
    })

    it('gives no reason for a search of one of Sim’s own sources, which no account serves', async () => {
      mocks.accounts.mockResolvedValue([])
      const result = await searchLiveKnowledge.execute({
        principal,
        input: { ...input, filters: { source: 'sim_meetings' } },
      })
      expect(result.retrieval.reason).toBeUndefined()
    })

    it('gives no reason when the caller has another source, only not the one filtered to', async () => {
      mocks.accounts.mockResolvedValue([account])
      diagnosticsLogger.info.mockClear()
      const result = await searchLiveKnowledge.execute({
        principal,
        input: { ...input, filters: { source: 'slack' } },
      })
      expect(result.retrieval).toEqual({ status: 'partial', timedOutLegs: [] })
      expect(summaries()).toEqual([expect.objectContaining({ outcome: 'partial' })])
    })
  })
  describe('result previews', () => {
    const excerpts = ['a', 'b', 'c', 'd'].map((id) => ({
      ...document,
      id,
      url: `https://docs.google.com/document/d/${id}/edit`,
      content: `Excerpt ${id}`,
    }))
    const contents = (result: Awaited<ReturnType<typeof searchLiveKnowledge.execute>>) =>
      result.results.map((row) => row.content)

    it('replaces the excerpts of an account’s top results with their full text', async () => {
      mocks.search.mockResolvedValue({ documents: excerpts })
      mocks.preview.mockImplementation(async (_provider, _client, { id }: { id: string }) =>
        id === 'a' ? undefined : `Full ${id} launch text`
      )
      const result = await searchLiveKnowledge.execute({ principal, input })
      expect(contents(result)).toEqual([
        'Excerpt a',
        'Full b launch text',
        'Full c launch text',
        'Excerpt d',
      ])
      expect(mocks.preview).toHaveBeenCalledTimes(3)
    })

    it('previews the passage around a match deep inside a long document', async () => {
      mocks.search.mockResolvedValue({ documents: excerpts.slice(0, 1) })
      mocks.preview.mockResolvedValue(`${'filler '.repeat(30_000)}the launch checklist`)
      const [row] = (await searchLiveKnowledge.execute({ principal, input })).results
      expect(row?.content).toContain('launch checklist')
    })

    it('keeps the provider excerpt when a preview read fails', async () => {
      mocks.search.mockResolvedValue({ documents: excerpts.slice(0, 2) })
      mocks.preview
        .mockRejectedValueOnce(new NativeSearchError('rate_limited', 'Slow down'))
        .mockResolvedValueOnce('Full b launch text')
      const result = await searchLiveKnowledge.execute({ principal, input })
      expect(contents(result)).toEqual(['Excerpt a', 'Full b launch text'])
      expect(result.live?.accounts[0]?.status).toBe('ok')
    })

    it('keeps the provider excerpt when a preview read misses its deadline', async () => {
      vi.useFakeTimers()
      try {
        mocks.search.mockResolvedValue({ documents: excerpts.slice(0, 1) })
        mocks.preview.mockReturnValue(new Promise(() => {}))
        const pending = searchLiveKnowledge.execute({ principal, input })
        await vi.advanceTimersByTimeAsync(2500)
        expect(contents(await pending)).toEqual(['Excerpt a'])
      } finally {
        vi.useRealTimers()
      }
    })

    it('does not read previews for a native query, whose operators would anchor the passage', async () => {
      mocks.search.mockResolvedValue({ documents: excerpts })
      await searchLiveKnowledge.execute({
        principal,
        input: {
          ...input,
          query: '',
          nativeQueries: [
            { provider: 'google_drive' as const, query: "fullText contains 'launch'" },
          ],
        },
      })
      expect(mocks.preview).not.toHaveBeenCalled()
    })

    it('does not read previews for a listing without search terms', async () => {
      mocks.search.mockResolvedValue({ documents: excerpts })
      await searchLiveKnowledge.execute({
        principal,
        input: { ...input, query: '', filters: { sortBy: 'newest' } },
      })
      expect(mocks.preview).not.toHaveBeenCalled()
    })

    it('reads a permitted result’s preview while others verify, and never a denied one’s', async () => {
      mocks.search.mockResolvedValue({ documents: excerpts })
      const pendingB = createDeferred<boolean>()
      mocks.service.mockResolvedValue({
        policy: defaultLiveSearchPolicy(),
        partial: false,
        verify: async ({ id }: { id: string }) => (id === 'b' ? pendingB.promise : id !== 'c'),
      })
      mocks.preview.mockImplementation(
        async (_provider, _client, { id }: { id: string }) => `Full ${id} launch text`
      )
      const previewedIds = () => mocks.preview.mock.calls.map(([, , { id }]) => id)
      const pending = searchLiveKnowledge.execute({ principal, input })
      await vi.waitFor(() => expect(previewedIds()).toEqual(['a', 'd']))
      pendingB.resolve(true)
      const result = await pending
      expect(contents(result)).toEqual([
        'Full a launch text',
        'Full b launch text',
        'Full d launch text',
      ])
      expect(previewedIds()).toEqual(['a', 'd', 'b'])
    })

    it('reads no preview until a verification that spends the same request budget finishes', async () => {
      const googleDoc = 'application/vnd.google-apps.document'
      vi.mocked(livePolicyFor).mockReturnValue({
        ...defaultLiveSearchPolicy(),
        fileTypes: [googleDoc],
      })
      mocks.search.mockResolvedValue({ documents: excerpts })
      const pendingB = createDeferred<unknown>()
      mocks.json.mockReset().mockImplementation(async (path: string) => {
        const id = path.split('/').at(-1)
        return id === 'b' ? pendingB.promise : { id, mimeType: googleDoc }
      })
      mocks.preview.mockImplementation(
        async (_provider, _client, { id }: { id: string }) => `Full ${id} launch text`
      )
      const pending = searchLiveKnowledge.execute({ principal, input })
      await vi.waitFor(() => expect(mocks.json).toHaveBeenCalledTimes(4))
      expect(mocks.preview).not.toHaveBeenCalled()
      pendingB.resolve({ id: 'b', mimeType: googleDoc })
      expect(contents(await pending)).toEqual([
        'Full a launch text',
        'Full b launch text',
        'Full c launch text',
        'Excerpt d',
      ])
    })

    it('never surfaces the preview text of a candidate verification denies', async () => {
      mocks.search.mockResolvedValue({ documents: excerpts })
      mocks.service.mockResolvedValue({
        policy: defaultLiveSearchPolicy(),
        partial: false,
        verify: async ({ id }: { id: string }) => id !== 'a',
      })
      mocks.preview.mockImplementation(async (_provider, _client, { id }: { id: string }) =>
        id === 'a' ? 'Private a launch text' : `Full ${id} launch text`
      )
      const result = await searchLiveKnowledge.execute({ principal, input })
      expect(contents(result)).toEqual([
        'Full b launch text',
        'Full c launch text',
        'Full d launch text',
      ])
      expect(JSON.stringify(result)).not.toContain('Private a')
    })
  })

  describe('when account token resolution never settles', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
        const controller = new AbortController()
        setTimeout(
          () => controller.abort(new DOMException('deadline', 'TimeoutError')),
          milliseconds
        )
        return controller.signal
      })
    })
    afterEach(() => {
      vi.mocked(AbortSignal.timeout).mockRestore()
      vi.useRealTimers()
    })

    it('reports the account timed out within the search deadline', async () => {
      mocks.resolveAccount.mockReturnValue(new Promise(() => {}))
      const pending = searchLiveKnowledge.execute({ principal, input })
      await vi.advanceTimersByTimeAsync(20_000)
      const result = await pending
      expect(result.live?.accounts[0]?.status).toBe('timeout')
      expect(mocks.search).not.toHaveBeenCalled()
    })

    it('fails a document read as retryable within the read deadline', async () => {
      const search = await searchLiveKnowledge.execute({ principal, input })
      mocks.resolveAccount.mockReturnValue(new Promise(() => {}))
      const read = readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: search.results[0]?.documentId ?? '',
          limit: 1,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
      const rejected = expect(read).rejects.toMatchObject({
        retryable: true,
        message: expect.stringContaining('took too long'),
      })
      await vi.advanceTimersByTimeAsync(15_000)
      await rejected
      expect(mocks.read).not.toHaveBeenCalled()
    })
  })

  it('retries an underfilled search with any term for providers that require every term', async () => {
    mocks.requiresEveryTerm.mockReturnValue(true)
    const loose = { ...document, id: 'loose', url: 'https://docs.google.com/document/d/loose/edit' }
    mocks.search.mockImplementation(async (_provider, _client, search) => ({
      documents: search.textMatch === 'any' ? [loose, document] : [document],
    }))
    const result = await searchLiveKnowledge.execute({
      principal,
      input: { ...input, query: 'launch checklist' },
    })
    expect(result.results.map((row) => decodeLiveReference(row.documentId).id)).toEqual([
      'doc',
      'loose',
    ])
    expect(mocks.search).toHaveBeenCalledTimes(2)
  })

  it('checks the service source before returning member-visible candidates', async () => {
    const verify = vi.fn().mockResolvedValue(false)
    mocks.service.mockResolvedValue({ policy: defaultLiveSearchPolicy(), verify, partial: false })
    const result = await searchLiveKnowledge.execute({ principal, input })
    expect(result.results).toEqual([])
    expect(verify).toHaveBeenCalledWith(document)
    expect(mocks.search).toHaveBeenCalledOnce()
  })
  it('checks service resource restrictions with the source credential rather than the member token', async () => {
    const verify = vi.fn(async () => true)
    mocks.service.mockResolvedValue({
      policy: { ...defaultLiveSearchPolicy(), fileTypes: ['text/plain'] },
      verify,
      partial: false,
    })
    const result = await searchLiveKnowledge.execute({ principal, input })
    expect(result.results).toHaveLength(1)
    expect(verify).toHaveBeenCalledExactlyOnceWith(document)
    expect(mocks.json).not.toHaveBeenCalled()
  })
  it('fails closed when the selected service credential cannot be resolved', async () => {
    mocks.service.mockRejectedValue(new NativeSearchError('unavailable', 'Source revoked'))
    const result = await searchLiveKnowledge.execute({ principal, input })
    expect(result.results).toEqual([])
    expect(result.live?.accounts[0]?.status).toBe('unavailable')
    expect(mocks.search).not.toHaveBeenCalled()
  })
  it('rechecks service scope after reading content and suppresses a revoked document', async () => {
    const search = await searchLiveKnowledge.execute({ principal, input })
    mocks.service.mockResolvedValueOnce({
      policy: defaultLiveSearchPolicy(),
      verify: vi.fn(async () => true),
      partial: false,
    })
    mocks.service.mockResolvedValueOnce({
      policy: defaultLiveSearchPolicy(),
      verify: vi.fn(async () => false),
      partial: false,
    })
    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: search.results[0]!.documentId,
          limit: 1,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
    ).rejects.toThrow('outside your organization')
    expect(mocks.read).toHaveBeenCalledOnce()
  })
  it('suppresses conversation content when a sibling leaves the current service source', async () => {
    const gmail = { ...account, provider: 'gmail', providerId: 'gmail', displayName: 'Mail' }
    mocks.accounts.mockResolvedValue([gmail])
    mocks.resolveAccount.mockResolvedValue({ account: gmail, accessToken: 'secret' })
    const search = await searchLiveKnowledge.execute({ principal, input })
    mocks.read.mockResolvedValue({
      ...document,
      content: 'Anchor evidence. Restricted sibling evidence.',
      accessDependencies: [{ id: 'sibling' }],
    })
    mocks.service.mockResolvedValueOnce({
      policy: defaultLiveSearchPolicy('gmail'),
      verify: async () => true,
      partial: false,
    })
    mocks.service.mockResolvedValueOnce({
      policy: defaultLiveSearchPolicy('gmail'),
      verify: async ({ id }: { id: string }) => id !== 'sibling',
      partial: false,
    })

    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: search.results[0]!.documentId,
          limit: 1,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
    ).rejects.toThrow('outside your organization')
  })
  it('ignores stale message labels when rechecking member access after a read', async () => {
    const gmail = { ...account, provider: 'gmail', providerId: 'gmail', displayName: 'Mail' }
    mocks.accounts.mockResolvedValue([gmail])
    mocks.resolveAccount.mockResolvedValue({ account: gmail, accessToken: 'secret' })
    const search = await searchLiveKnowledge.execute({ principal, input })
    vi.mocked(livePolicyFor).mockReturnValue({
      ...defaultLiveSearchPolicy('gmail'),
      mode: 'selected',
      included: ['INBOX'],
    })
    let readCompleted = false
    mocks.json.mockImplementation(async (path: string) => {
      if (path === '/gmail/v1/users/me/labels') return { labels: [{ id: 'INBOX', name: 'INBOX' }] }
      if (path === '/gmail/v1/users/me/messages/doc')
        return { id: 'doc', labelIds: readCompleted ? ['SENT'] : ['INBOX'] }
      throw new Error(`Unexpected Gmail resource: ${path}`)
    })
    mocks.read.mockImplementation(async () => {
      readCompleted = true
      return { ...document, accessMetadata: { id: 'doc', labelIds: ['INBOX'] } }
    })

    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: search.results[0]!.documentId,
          limit: 1,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
    ).rejects.toThrow('outside your organization')
  })
  it('rejects nonmembers before account discovery or provider calls', async () => {
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue(null)
    await expect(searchLiveKnowledge.execute({ principal, input })).rejects.toThrow(
      'Insufficient workspace'
    )
    expect(mocks.accounts).not.toHaveBeenCalled()
    expect(mocks.search).not.toHaveBeenCalled()
  })
  it('does not substitute the billing owner for an actorless workspace key', async () => {
    await expect(
      searchLiveKnowledge.execute({
        principal: { kind: 'workspace_api_key', workspaceId: 'workspace', apiKeyId: 'k' },
        input,
      })
    ).rejects.toThrow()
    expect(mocks.accounts).not.toHaveBeenCalled()
  })
  it('does not send a source-restricted query to other providers', async () => {
    await searchLiveKnowledge.execute({
      principal,
      input: { ...input, filters: { source: 'slack' } },
    })
    expect(mocks.resolveAccount).not.toHaveBeenCalled()
  })
  describe('person filter', () => {
    const notion = {
      ...account,
      id: 'notion-account',
      provider: 'notion' as const,
      providerId: 'mcp:notion',
      type: 'managed_mcp' as const,
      displayName: 'Notion',
    }
    it('never searches a source that cannot filter by person, so no result is unfiltered', async () => {
      mocks.accounts.mockResolvedValue([account, notion])
      const result = await searchLiveKnowledge.execute({
        principal,
        input: { ...input, involving: 'jane@example.com' },
      })
      expect(mocks.resolveAccount).toHaveBeenCalledTimes(1)
      expect(mocks.mcpCall).not.toHaveBeenCalled()
      expect(result.live?.accounts).toContainEqual(
        expect.objectContaining({
          accountId: 'notion-account',
          status: 'unavailable',
          message: expect.stringContaining('cannot filter by this person'),
        })
      )
      expect(result.live?.guidance).toBe('Live coverage: google_drive')
      expect(result.retrieval.status).toBe('partial')
    })
    it('rejects a person that is neither me nor an email before any account is opened', async () => {
      await expect(
        searchLiveKnowledge.execute({ principal, input: { ...input, involving: 'Jane Doe' } })
      ).rejects.toThrow()
      expect(mocks.resolveAccount).not.toHaveBeenCalled()
    })
  })
  describe('a search without terms reaching a source that needs them', () => {
    const lucid = {
      ...account,
      id: 'lucid-account',
      provider: 'lucid' as const,
      providerId: 'mcp:lucid',
      type: 'managed_mcp' as const,
      displayName: 'Diagrams',
    }
    const dated = { startDate: '2026-09-01T00:00:00Z', endDate: '2026-10-01T00:00:00Z' }
    beforeEach(() => {
      mocks.accounts.mockResolvedValue([account, lucid])
      mocks.resolveAccount.mockImplementation(async (_owner, _userId, id) => ({
        account: id === lucid.id ? lucid : account,
        accessToken: 'token',
      }))
      mocks.mcpCall.mockReset().mockResolvedValue({ results: [] })
    })
    it('skips it without a call, reports it not searched, and keeps the search partial', async () => {
      const result = await searchLiveKnowledge.execute({
        principal,
        input: { ...input, query: '', filters: dated },
      })
      expect(mocks.resolveAccount.mock.calls.map((call) => call[2])).not.toContain(lucid.id)
      expect(result.live?.accounts.find((row) => row.accountId === lucid.id)).toMatchObject({
        status: 'unavailable',
        message: expect.stringContaining('needs search terms'),
      })
      expect(result.retrieval.status).toBe('partial')
    })
  })
  describe('an updated-date filter reaching a source without updated dates', () => {
    const zoom = {
      ...account,
      id: 'zoom-account',
      provider: 'zoom' as const,
      providerId: 'mcp:zoom',
      type: 'managed_mcp' as const,
      displayName: 'Meetings',
    }
    const updatedSince = { modifiedAfter: '2026-01-01T00:00:00Z' }
    const zoomStatus = (result: Awaited<ReturnType<typeof searchLiveKnowledge.execute>>) =>
      result.live?.accounts.find((row) => row.accountId === zoom.id)
    beforeEach(() => {
      setEnv({ ZOOM_SEARCH: true })
      dbChainMockFns.limit.mockResolvedValue([{ organizationId: 'org' }])
      mocks.accounts.mockResolvedValue([account, zoom])
      mocks.resolveAccount.mockImplementation(async (_owner, _userId, id) => ({
        account: id === zoom.id ? zoom : account,
        accessToken: 'token',
      }))
      mocks.mcpCall.mockReset().mockResolvedValue({ meetings: [] })
    })
    it.each([
      ['an updated-after bound', updatedSince],
      ['an updated-before bound', { modifiedBefore: '2026-12-01T00:00:00Z' }],
      ['updated and start bounds', { ...updatedSince, startDate: '2026-01-01T00:00:00Z' }],
    ])(
      'reports no matches from it without searching it or marking the search partial: %s',
      async (_case, filters) => {
        const result = await searchLiveKnowledge.execute({
          principal,
          input: { ...input, filters },
        })
        expect(mocks.resolveAccount.mock.calls.map(([, , id]) => id)).toEqual([account.id])
        expect(mocks.mcpCall).not.toHaveBeenCalled()
        expect(zoomStatus(result)).toMatchObject({
          status: 'ok',
          message: expect.stringContaining('no updated date'),
        })
        expect(result.retrieval.status).toBe('complete')
      }
    )
    it('lists a source it skips for two reasons once, under the reason that already matches nothing', async () => {
      const airtable = { ...account, id: 'airtable-account', provider: 'airtable' as const }
      mocks.accounts.mockResolvedValue([account, airtable])
      const result = await searchLiveKnowledge.execute({
        principal,
        input: { ...input, query: '', filters: updatedSince },
      })
      const rows = result.live?.accounts.filter((row) => row.accountId === airtable.id) ?? []
      expect(rows).toEqual([
        expect.objectContaining({
          status: 'ok',
          message: expect.stringContaining('no updated date'),
        }),
      ])
    })
    it.each([
      ['names it as the source', { filters: { ...updatedSince, source: 'zoom' } }],
      [
        'sends it a native query',
        { filters: updatedSince, nativeQueries: [{ provider: 'zoom' as const, query: 'launch' }] },
      ],
    ])(
      'still tells a search that %s that it cannot filter by updated date',
      async (_case, aimed) => {
        const result = await searchLiveKnowledge.execute({
          principal,
          input: { ...input, ...aimed },
        })
        expect(mocks.mcpCall).not.toHaveBeenCalled()
        expect(zoomStatus(result)).toMatchObject({
          status: 'unavailable',
          message: expect.stringContaining('start dates'),
        })
        expect(result.retrieval.status).toBe('partial')
      }
    )
    it('still searches it by meeting start date', async () => {
      await searchLiveKnowledge.execute({
        principal,
        input: { ...input, filters: { startDate: '2026-01-01T00:00:00Z' } },
      })
      expect(mocks.mcpCall).toHaveBeenCalledWith('search_meetings', expect.anything())
    })
  })
  it('rechecks revoked account access on every document read', async () => {
    const search = await searchLiveKnowledge.execute({ principal, input })
    mocks.resolveAccount.mockRejectedValue(new NativeSearchError('reconnect', 'Revoked'))
    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: search.results[0].documentId,
          limit: 3,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
    ).rejects.toThrow('Revoked')
    expect(mocks.read).not.toHaveBeenCalled()
  })
  it.each([
    [
      'a missing or non-readable document',
      new NativeSearchError('unavailable', 'Provider request failed (404).', undefined, 404),
      { code: 'not_found', message: expect.stringContaining('Search again') },
    ],
    [
      'a revoked grant',
      new NativeSearchError('reconnect', 'The provider denied access.'),
      { code: 'unauthorized', message: expect.stringContaining('Reconnect Google Drive') },
    ],
    [
      'a provider rate limit',
      new NativeSearchError('rate_limited', 'Provider rate limit reached.', 30),
      { retryable: true, retryAfterSeconds: 30 },
    ],
    [
      'a provider outage',
      new NativeSearchError('unavailable', 'Provider request failed (503).', undefined, 503),
      { retryable: true, message: expect.stringContaining('Try again') },
    ],
    [
      'an MCP request timeout',
      new McpError(ErrorCode.RequestTimeout, 'TimeoutError'),
      { retryable: true, message: expect.stringContaining('took too long') },
    ],
    [
      'a provider request timeout response',
      new NativeSearchError('unavailable', 'Provider request failed (408).', undefined, 408),
      { retryable: true, message: expect.stringContaining('timed out') },
    ],
    [
      'a native request socket timeout',
      Object.assign(new Error('Request timed out after 10000ms'), { code: 'ETIMEDOUT' }),
      { retryable: true, message: expect.stringContaining('Try again') },
    ],
    [
      'a native request dispatcher timeout',
      Object.assign(new Error('Headers Timeout Error'), { code: 'UND_ERR_HEADERS_TIMEOUT' }),
      { retryable: true, message: expect.stringContaining('Try again') },
    ],
  ])('classifies %s during a read so the caller can act on it', async (_, failure, expected) => {
    const search = await searchLiveKnowledge.execute({ principal, input })
    mocks.read.mockRejectedValueOnce(failure)
    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: search.results[0]?.documentId ?? '',
          limit: 1,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
    ).rejects.toMatchObject(expected)
  })
  it("attributes a Drive owner's download block to Google, not Sim, when the read fails", async () => {
    const search = await searchLiveKnowledge.execute({ principal, input })
    mocks.read.mockImplementationOnce((_provider, client) => readDrive(client, 'doc'))
    mocks.json.mockImplementation(async (path: string) =>
      path.endsWith('/comments')
        ? { comments: [] }
        : {
            id: 'doc',
            name: 'Launch',
            mimeType: 'application/vnd.google-apps.document',
            webViewLink: document.url,
            capabilities: { canDownload: false },
          }
    )
    const failure = await readLiveDocument
      .execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: search.results[0]?.documentId ?? '',
          limit: 1,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
      .catch((error: unknown) => error)
    expect(failure).toMatchObject({
      retryable: false,
      message: 'The file owner has disabled downloading for viewers. Open the source.',
    })
    expect(classifyFailure(failure)).toBe('third_party_client')
  })
  it.each([
    ['a stop reason', 'user_stop:test'],
    ['an AbortError', new DOMException('The operation was aborted.', 'AbortError')],
    ['a TimeoutError', new DOMException('The operation timed out.', 'TimeoutError')],
  ])(
    'rejects a read cancelled with %s instead of returning partial discussion coverage',
    async (_, reason) => {
      const search = await searchLiveKnowledge.execute({ principal, input })
      const controller = new AbortController()
      mocks.read.mockImplementation((_provider, client) => readDrive(client, 'doc'))
      mocks.json.mockImplementation(async (path: string) => {
        if (!path.endsWith('/comments'))
          return {
            id: 'doc',
            name: 'Launch',
            mimeType: 'application/vnd.google-apps.document',
            webViewLink: document.url,
          }
        controller.abort(reason)
        throw controller.signal.reason
      })
      await expect(
        readLiveDocument.execute({
          principal,
          input: {
            workspaceId: 'workspace',
            documentId: search.results[0]!.documentId,
            limit: 1,
            resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
            signal: controller.signal,
          },
        })
      ).rejects.toBe(reason)
    }
  )
  it('rejects a read cancelled while its current scope was being verified', async () => {
    const search = await searchLiveKnowledge.execute({ principal, input })
    const controller = new AbortController()
    mocks.service.mockResolvedValueOnce(undefined)
    mocks.service.mockImplementationOnce(async () => {
      controller.abort('user_stop:test')
      return { policy: defaultLiveSearchPolicy(), verify: async () => true, partial: false }
    })
    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: search.results[0]!.documentId,
          limit: 1,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
          signal: controller.signal,
        },
      })
    ).rejects.toBe('user_stop:test')
  })
  describe('read diagnostics', () => {
    async function searchedDocumentId() {
      const [result] = (await searchLiveKnowledge.execute({ principal, input })).results
      if (!result) throw new Error('Expected the search fixture to return a result')
      diagnosticsLogger.info.mockClear()
      return result.documentId
    }
    const logged = (message: string) =>
      diagnosticsLogger.info.mock.calls.filter(([logged]) => logged === message).map(([, f]) => f)

    it('logs the source, kind, and size of each read without its title or text', async () => {
      const documentId = await searchedDocumentId()
      mocks.read.mockResolvedValue({
        ...document,
        kind: 'file',
        title: 'Private roadmap',
        content: 'private text '.repeat(2_500),
      })
      await readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          surface: 'mcp',
          documentId,
          limit: 3,
          scaledWindow: true,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
      expect(logged('Knowledge search completed')).toEqual([
        expect.objectContaining({
          operation: 'read_document',
          surface: 'mcp',
          continued: false,
          provider: 'google_drive',
          documentKind: 'file',
          contentCharacters: 32_500,
          returnedCharacters: 20_000,
          hasMore: true,
          outcome: 'success',
          stages: expect.objectContaining({
            document_read: expect.objectContaining({ count: 1 }),
          }),
        }),
      ])
      expect(logged('Live search provider completed')).toEqual([
        expect.objectContaining({ operation: 'read_document', provider: 'google_drive' }),
      ])
      const text = JSON.stringify(diagnosticsLogger.info.mock.calls)
      expect(text).not.toContain('Private roadmap')
      expect(text).not.toContain('private text')
    })
  })

  describe('reads batched in one call', () => {
    it('lists the accounts and loads the policies once, and a failed read leaves the others', async () => {
      const [result] = (await searchLiveKnowledge.execute({ principal, input })).results
      if (!result) throw new Error('Expected the search fixture to return a result')
      mocks.accounts.mockClear()
      vi.mocked(loadLiveSearchPolicies).mockClear()
      mocks.read
        .mockReset()
        .mockRejectedValueOnce(new NativeSearchError('unavailable', 'Gone', undefined, 404))
        .mockResolvedValue(document)
      const batch = createLiveReadBatch()
      const outcomes = await Promise.allSettled(
        [1, 2, 3].map(() =>
          readLiveDocument.execute({
            principal,
            input: {
              workspaceId: 'workspace',
              documentId: result.documentId,
              limit: 1,
              batch,
              resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
            },
          })
        )
      )
      expect(outcomes.map(({ status }) => status).sort()).toEqual([
        'fulfilled',
        'fulfilled',
        'rejected',
      ])
      expect(mocks.read).toHaveBeenCalledTimes(3)
      expect(mocks.accounts).toHaveBeenCalledOnce()
      // Once for the batch, then once more for each read's fresh check after it returns.
      expect(loadLiveSearchPolicies).toHaveBeenCalledTimes(3)
    })
  })

  describe('read window', () => {
    const content = 'x'.repeat(30_000)
    async function readWindow(extra: Record<string, unknown>, text = content) {
      const [result] = (await searchLiveKnowledge.execute({ principal, input })).results
      if (!result) throw new Error('Expected the search fixture to return a result')
      mocks.read.mockResolvedValue({ ...document, content: text })
      const read = await readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: result.documentId,
          limit: 3,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
          ...extra,
        },
      })
      const [chunk] = read.chunks
      if (!chunk) throw new Error('Expected the read to return a window')
      return {
        length: chunk.content.length,
        encoded: JSON.stringify(chunk.content).length - 2,
        next: read.next,
      }
    }

    it('returns a longer window to a scaling caller, whatever its chunk limit', async () => {
      for (const limit of [1, 3, 8]) {
        const { length, next } = await readWindow({ limit, scaledWindow: true })
        expect(length).toBe(20_000)
        expect(next).toEqual({ startChunkIndex: 0, startOffset: 20_000 })
      }
    })

    it('continues a longer window from where the previous one ended', async () => {
      const { length, next } = await readWindow({ scaledWindow: true, startOffset: 20_000 })
      expect(length).toBe(10_000)
      expect(next).toBeNull()
    })

    it('keeps a quote-heavy window within its size once JSON-encoded', async () => {
      const { length, encoded, next } = await readWindow({ scaledWindow: true }, '"'.repeat(30_000))
      expect(encoded).toBeLessThanOrEqual(20_000)
      expect(length).toBeGreaterThanOrEqual(8_000)
      expect(next).toEqual({ startChunkIndex: 0, startOffset: length })
    })

    it('keeps the standard window for a caller that does not scale', async () => {
      expect((await readWindow({ limit: 8 })).length).toBe(8_000)
    })
  })
  it('refuses a chunk index other than zero before reading the document from its provider', async () => {
    const [result] = (await searchLiveKnowledge.execute({ principal, input })).results
    if (!result) throw new Error('Expected the search fixture to return a result')
    mocks.read.mockClear()
    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: result.documentId,
          limit: 1,
          startChunkIndex: 3,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
    ).rejects.toMatchObject({ message: expect.stringContaining('next.startOffset') })
    expect(mocks.read).not.toHaveBeenCalled()
  })
  describe('pasted links', () => {
    const owner = liveReferenceOwner(
      'reader',
      resourceScopeKey(resourceScopeFromOwner({ workspaceId: 'workspace' }))
    )
    const read = (documentId: string) =>
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId,
          limit: 3,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
    const confluence = (id: string) => ({
      ...account,
      id,
      provider: 'confluence',
      providerId: 'confluence',
      displayName: id,
    })

    it('reads a Drive link and names it by the ID search mints, which reads back', async () => {
      mocks.read.mockResolvedValue({
        ...document,
        id: '1AbcDEFghijKLmn',
        kind: 'application/vnd.google-apps.document',
      })
      const result = await read('https://drive.google.com/file/d/1AbcDEFghijKLmn/view')
      expect(mocks.read).toHaveBeenCalledWith(
        'google_drive',
        expect.anything(),
        { id: '1AbcDEFghijKLmn' },
        expect.anything()
      )
      expect(decodeLiveReference(result.documentId)).toEqual({
        account: 'account',
        provider: 'google_drive',
        id: '1AbcDEFghijKLmn',
        kind: 'application/vnd.google-apps.document',
      })
      expect(result.chunks[0]?.content).toBe('Evidence')
      await expect(read(result.documentId)).resolves.toMatchObject({
        documentId: result.documentId,
      })
    })

    it('verifies a linked document before reading it, like a document ID', async () => {
      mocks.service.mockResolvedValue({
        policy: defaultLiveSearchPolicy(),
        verify: vi.fn(async () => false),
        partial: false,
      })
      await expect(read('https://drive.google.com/file/d/1AbcDEFghijKLmn/view')).rejects.toThrow(
        'outside your organization'
      )
      expect(mocks.read).not.toHaveBeenCalled()
    })

    it('reads an Atlassian link only from the account on its site', async () => {
      mocks.accounts.mockResolvedValue([confluence('site-a'), confluence('site-b')])
      mocks.json
        .mockResolvedValueOnce([{ id: 'cloud-a', url: 'https://a.atlassian.net' }])
        .mockResolvedValueOnce([{ id: 'cloud-b', url: 'https://b.atlassian.net' }])
      mocks.read.mockResolvedValue({ ...document, id: '12345', kind: 'page', container: 'cloud-b' })
      const result = await read('https://b.atlassian.net/wiki/spaces/ENG/pages/12345/Launch')
      expect(mocks.read).toHaveBeenCalledOnce()
      expect(mocks.read).toHaveBeenCalledWith(
        'confluence',
        expect.anything(),
        { id: '12345', kind: 'page', container: 'cloud-b' },
        expect.anything()
      )
      expect(result.documentId).toBe(
        encodeLiveReference(
          {
            account: 'site-b',
            provider: 'confluence',
            id: '12345',
            kind: 'page',
            container: 'cloud-b',
          },
          owner
        )
      )
    })

    it('reports one account’s specific reason over another account not finding the link', async () => {
      mocks.accounts.mockResolvedValue([confluence('site-a'), confluence('site-a-2')])
      mocks.json
        .mockResolvedValueOnce([{ id: 'cloud-a', url: 'https://a.atlassian.net' }])
        .mockResolvedValueOnce([{ id: 'cloud-a', url: 'https://a.atlassian.net' }])
      mocks.read
        .mockRejectedValueOnce(new NativeSearchError('unavailable', 'Gone', undefined, 404))
        .mockRejectedValueOnce(new NativeSearchError('reconnect', 'The provider denied access.'))
      await expect(read('https://a.atlassian.net/wiki/spaces/ENG/pages/7')).rejects.toMatchObject({
        code: 'unauthorized',
        message: expect.stringContaining('Reconnect Confluence'),
      })
    })

    it('says the same of a missing and a forbidden project on the account’s own GitLab host', async () => {
      mocks.accounts.mockResolvedValue([
        { ...account, id: 'gitlab-source:s1', provider: 'gitlab', type: 'admin_source' },
      ])
      mocks.resolveAccount.mockImplementation(async (_owner, _userId, _id) => ({
        account: { ...account, id: 'gitlab-source:s1', provider: 'gitlab', type: 'admin_source' },
        accessToken: 'admin-token',
        origin: 'https://gitlab.example.com',
        adminSource: { id: 's1', config: {} },
      }))
      mocks.adminVerify.mockResolvedValue(false)
      const failure = (link: string) =>
        read(link).then(
          () => 'read',
          (error: Error) => error.message
        )
      const file = 'https://gitlab.example.com/team/repo/-/blob/main/a.ts'
      mocks.json.mockResolvedValue({ id: 7, default_branch: 'main' })
      const forbidden = await failure(file)
      mocks.json.mockRejectedValue(
        new NativeSearchError('unavailable', 'Not found', undefined, 404)
      )
      expect(await failure(file)).toBe(forbidden)
      expect(await failure('https://gitlab.example.com/team/repo/-/issues/7')).toBe(forbidden)
      expect(forbidden).toContain('isn’t available to you in Search')
      expect(await failure('https://other.example.com/team/repo/-/issues/7')).toContain(
        'not on a site, workspace or host'
      )
    })

    it('says the same when the reader’s own GitLab account finds no project an organization source holds', async () => {
      const personal = { ...account, id: 'personal-gitlab', provider: 'gitlab', type: 'oauth' }
      const source = {
        ...account,
        id: 'gitlab-source:s1',
        provider: 'gitlab',
        type: 'admin_source',
      }
      mocks.accounts.mockResolvedValue([personal, source])
      mocks.holding.mockResolvedValue(new Set())
      mocks.resolveAccount.mockImplementation(async (_owner, _userId, id: string) =>
        id === personal.id
          ? { account: personal, accessToken: 'own-token', origin: 'https://gitlab.example.com' }
          : {
              account: source,
              accessToken: 'admin-token',
              origin: 'https://gitlab.example.com',
              adminSource: { id: 's1', config: {} },
            }
      )
      mocks.read.mockRejectedValue(
        new NativeSearchError('unavailable', 'Not found', undefined, 404)
      )
      mocks.adminVerify.mockResolvedValue(false)
      await expect(read('https://gitlab.example.com/team/repo/-/issues/7')).rejects.toMatchObject({
        code: 'not_found',
        message: expect.stringContaining('isn’t available to you in Search'),
      })
    })

    describe('a GitLab link with more sources than one read tries', () => {
      const personal = { ...account, id: 'personal-gitlab', provider: 'gitlab', type: 'oauth' }
      const sources = [
        ...['s1', 's2', 's3', 's4', 's5', 's6', 's7'].map((id) => ({
          ...account,
          id: `gitlab-source:${id}`,
          provider: 'gitlab',
          type: 'admin_source',
        })),
        personal,
      ]
      const link = 'https://gitlab.example.com/team/repo/-/issues/7'
      const opened = () => mocks.admin.mock.calls.map(([session]) => session.source.id)
      beforeEach(() => {
        mocks.accounts.mockResolvedValue(sources)
        mocks.resolveAccount.mockImplementation(async (_owner, _userId, id: string) =>
          id === personal.id
            ? { account: personal, accessToken: 'own-token', origin: 'https://gitlab.other.com' }
            : {
                account: sources.find((listed) => listed.id === id),
                accessToken: 'admin-token',
                origin: 'https://gitlab.example.com',
                adminSource: { id: id.slice('gitlab-source:'.length), config: {} },
              }
        )
        mocks.admin.mockImplementation(async ({ source }: { source: { id: string } }) => ({
          search: mocks.adminSearch,
          read: async () => ({ ...document, id: '7', container: '42', kind: 'issues' }),
          verify: async () => source.id === 's6',
        }))
      })
      const tried = () => mocks.resolveAccount.mock.calls.map(([, , id]) => id)
      it('reaches the sixth source when its imported projects hold the linked one, after the reader’s own account', async () => {
        mocks.holding.mockResolvedValue(new Set(['gitlab-source:s6']))
        const result = await read(link)
        expect(mocks.holding).toHaveBeenCalledWith(sources, [
          { host: 'gitlab.example.com', path: 'team/repo' },
        ])
        expect(tried()).toEqual(['personal-gitlab', 'gitlab-source:s6'])
        expect(opened()).toEqual(['s6'])
        expect(decodeLiveReference(result.documentId)).toMatchObject({
          account: 'gitlab-source:s6',
          id: '7',
        })
      })
      it('stops waiting for the source lookup once the caller cancels', async () => {
        mocks.holding.mockReturnValue(new Promise(() => {}))
        const cancel = new AbortController()
        const reading = readLiveDocument.execute({
          principal,
          input: {
            workspaceId: 'workspace',
            documentId: link,
            limit: 3,
            resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
            signal: cancel.signal,
          },
        })
        reading.catch(() => {})
        await vi.waitFor(() => expect(mocks.holding).toHaveBeenCalled())
        cancel.abort(new Error('cancelled'))
        await expect(reading).rejects.toThrow('cancelled')
        expect(mocks.resolveAccount).not.toHaveBeenCalled()
      })
      it('fails as retryable when the source lookup outlasts the read deadline', async () => {
        vi.useFakeTimers()
        vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
          const controller = new AbortController()
          setTimeout(
            () => controller.abort(new DOMException('deadline', 'TimeoutError')),
            milliseconds
          )
          return controller.signal
        })
        onTestFinished(() => {
          vi.mocked(AbortSignal.timeout).mockRestore()
          vi.useRealTimers()
        })
        mocks.holding.mockReturnValue(new Promise(() => {}))
        const reading = read(link)
        const rejected = expect(reading).rejects.toMatchObject({
          retryable: true,
          message: expect.stringContaining('took too long'),
        })
        await vi.advanceTimersByTimeAsync(15_000)
        await rejected
        expect(mocks.resolveAccount).not.toHaveBeenCalled()
      })
      it('tries the first sources in listing order when none imported the project', async () => {
        await expect(read(link)).rejects.toThrow('None of the first 5 of your 8')
        expect(opened()).toEqual(['s1', 's2', 's3', 's4', 's5'])
      })
    })

    it('names the source to connect when no account can open the link', async () => {
      await expect(read('https://acme.slack.com/archives/C0123/p1700000000123456')).rejects.toThrow(
        'No connected Slack account'
      )
      expect(mocks.resolveAccount).not.toHaveBeenCalled()
    })

    it('refuses a link it cannot read before listing any account', async () => {
      await expect(read('https://example.com/about')).rejects.toMatchObject({
        code: 'validation',
      })
      expect(mocks.accounts).not.toHaveBeenCalled()
    })
  })
  describe('live document IDs', () => {
    const workspaceScope = resourceScopeKey(resourceScopeFromOwner({ workspaceId: 'workspace' }))
    /** The earlier wire form, spelled out so these tests pin what older conversations hold. */
    const legacyId = (fields: Record<string, string>) =>
      `live:${Buffer.from(JSON.stringify({ v: 1, ...fields })).toString('base64url')}`
    const readerOwner = liveReferenceOwner('reader', workspaceScope)
    const fields = { account: 'account', provider: 'google_drive' as const, id: 'doc' }
    const read = (documentId: string, extra: Record<string, unknown> = {}, as = principal) =>
      readLiveDocument.execute({
        principal: as,
        input: {
          workspaceId: 'workspace',
          documentId,
          limit: 3,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
          ...extra,
        },
      })

    it('mints a compact ID naming no reader or scope that reads back', async () => {
      const search = await searchLiveKnowledge.execute({ principal, input })
      const [first] = search.results
      if (!first) throw new Error('Expected a search result')
      const { documentId } = first
      expect(documentId).toBe(encodeLiveReference(fields, readerOwner))
      expect(documentId).toMatch(/^live2:google_drive~account~doc~[0-9a-f]{6}$/)
      const result = await read(documentId)
      expect(result.documentId).toBe(documentId)
      expect(result.chunks[0]?.content).toBe('Evidence')
      expect(mocks.resolveAccount).toHaveBeenLastCalledWith(
        expect.objectContaining({ workspaceId: 'workspace' }),
        'reader',
        'account',
        expect.anything(),
        undefined
      )
    })
    it("refuses another member's personal account through the reader's own account list", async () => {
      mocks.resolveAccount.mockImplementation(async (_owner, _userId, accountId: string) => {
        if (accountId !== 'account')
          throw new NativeSearchError('reconnect', 'This search connection is no longer available.')
        return { account, accessToken: 'secret' }
      })
      const theirs = encodeLiveReference({ ...fields, account: 'their-account' }, readerOwner)
      await expect(read(theirs)).rejects.toMatchObject({ code: 'unauthorized' })
      expect(mocks.resolveAccount).toHaveBeenCalledWith(
        expect.anything(),
        'reader',
        'their-account',
        expect.anything(),
        undefined
      )
      expect(mocks.read).not.toHaveBeenCalled()
    })
    it.each([
      ['another member', 'other-reader', workspaceScope],
      [
        'another scope',
        'reader',
        resourceScopeKey(resourceScopeFromOwner({ workspaceId: 'other' })),
      ],
    ])(
      'refuses an ID minted for %s as not found before resolving any account',
      async (_case, user, scope) => {
        const theirs = encodeLiveReference(fields, liveReferenceOwner(user, scope))
        await expect(read(theirs)).rejects.toThrow('Document not found in this search scope')
        expect(mocks.resolveAccount).not.toHaveBeenCalled()
        expect(mocks.read).not.toHaveBeenCalled()
      }
    )
    it.each([
      ['a missing field', 'live2:google_drive~account'],
      ['an unknown provider', 'live2:nowhere~account~doc'],
      ['a broken escape', 'live2:google_drive~account~%E0%A4'],
      ['too many fields', 'live2:google_drive~a~b~c~d~e~f~g~h'],
      ['an unreadable earlier form', 'live:not-a-reference'],
      ['no prefix', 'google_drive~account~doc'],
    ])('asks the caller to search again for %s', async (_case, documentId) => {
      await expect(read(documentId)).rejects.toThrow('Search again')
      expect(mocks.resolveAccount).not.toHaveBeenCalled()
    })
    it('still reads an earlier-form ID minted for this reader and scope', async () => {
      const result = await read(legacyId({ user: 'reader', scope: workspaceScope, ...fields }))
      expect(result.chunks[0]?.content).toBe('Evidence')
    })
    it.each([
      ['reader', { user: 'someone-else', scope: workspaceScope }],
      ['scope', { user: 'reader', scope: 'workspace:elsewhere' }],
    ])(
      'rejects an earlier-form ID minted for another %s before token resolution',
      async (_case, binding) => {
        await expect(read(legacyId({ ...binding, ...fields }))).rejects.toThrow(
          'Document not found'
        )
        expect(mocks.resolveAccount).not.toHaveBeenCalled()
      }
    )
    it('matches a selected document across the earlier and current forms', async () => {
      const current = encodeLiveReference(fields, readerOwner)
      const earlier = legacyId({ user: 'reader', scope: workspaceScope, ...fields })
      await expect(read(current, { filters: { documentIds: [earlier] } })).resolves.toMatchObject({
        documentId: current,
      })
      await expect(read(earlier, { filters: { documentIds: [current] } })).resolves.toBeDefined()
      expect(
        matchesLiveFilters(document, current, 'google_drive', { documentIds: [earlier] })
      ).toBe(true)
      await expect(
        read(current, {
          filters: { documentIds: [encodeLiveReference({ ...fields, id: 'other' }, readerOwner)] },
        })
      ).rejects.toThrow('outside the selected search filters')
    })
  })
  it('rejects a document moved out of scope while its content was being read', async () => {
    const search = await searchLiveKnowledge.execute({ principal, input })
    const policy = {
      ...defaultLiveSearchPolicy(),
      mode: 'selected' as const,
      included: ['root'],
    }
    mocks.service.mockImplementation(async () => ({
      policy,
      verify: createPolicyVerifier(
        'google_drive',
        policy,
        { json: mocks.json, text: vi.fn(), bytes: vi.fn() },
        'https://www.googleapis.com'
      ),
      partial: false,
    }))
    let reads = 0
    mocks.json.mockImplementation(async (path) => {
      if (path.endsWith('/doc')) return { id: 'doc', parents: [++reads === 1 ? 'root' : 'private'] }
      return { id: path.endsWith('/root') ? 'root' : 'private', parents: [] }
    })
    await expect(
      readLiveDocument.execute({
        principal,
        input: {
          workspaceId: 'workspace',
          documentId: search.results[0]!.documentId,
          limit: 3,
          resultSecretRegistry: new ResolvedSecretTraceRegistry([]),
        },
      })
    ).rejects.toThrow('outside your organization')
    expect(mocks.read).toHaveBeenCalledOnce()
    expect(reads).toBe(2)
  })
  it('cannot widen date or selected-document filters', () => {
    expect(matchesLiveFilters(document, 'a', 'google_drive', { documentIds: ['b'] })).toBe(false)
    expect(
      matchesLiveFilters(document, 'a', 'google_drive', { modifiedAfter: '2026-09-02T00:00:00Z' })
    ).toBe(false)
    expect(
      matchesLiveFilters({ ...document, modifiedAt: undefined }, 'a', 'google_drive', {
        modifiedAfter: '2026-09-02T00:00:00Z',
      })
    ).toBe(false)
  })

  const accounts = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      ...account,
      id: `account-${String(index).padStart(2, '0')}`,
      displayName: `Drive ${String(index).padStart(2, '0')}`,
    }))

  it('reports each account beyond the search limit instead of omitting it', async () => {
    mocks.accounts.mockResolvedValue(accounts(21))
    const result = await searchLiveKnowledge.execute({ principal, input })
    const statuses = result.live?.accounts ?? []
    expect(statuses).toHaveLength(21)
    expect(new Set(statuses.map(({ accountId }) => accountId)).size).toBe(21)
    expect(statuses.at(-1)).toMatchObject({
      accountId: 'account-20',
      status: 'unavailable',
      message: expect.stringContaining('Not searched'),
    })
    expect(result.retrieval.status).toBe('partial')
  })

  describe('latency', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      vi.spyOn(AbortSignal, 'timeout').mockImplementation((milliseconds) => {
        const controller = new AbortController()
        setTimeout(
          () => controller.abort(new DOMException('deadline', 'TimeoutError')),
          milliseconds
        )
        return controller.signal
      })
    })
    afterEach(() => {
      vi.mocked(AbortSignal.timeout).mockRestore()
      vi.useRealTimers()
    })

    /** Settles after `ms` of fake time, like a provider round trip. */
    const delayed = <T>(ms: number, value: T) =>
      new Promise<T>((resolve) => setTimeout(() => resolve(value), ms))

    it('searches every account at once while bounding concurrent account resolution', async () => {
      mocks.accounts.mockResolvedValue(accounts(20))
      let resolving = 0
      let peak = 0
      mocks.resolveAccount.mockImplementation(async () => {
        peak = Math.max(peak, ++resolving)
        await delayed(50, undefined)
        resolving--
        return { account, accessToken: 'secret' }
      })
      mocks.search.mockImplementation(() => delayed(3000, { documents: [document] }))
      let result: Awaited<ReturnType<typeof searchLiveKnowledge.execute>> | undefined
      const pending = searchLiveKnowledge.execute({ principal, input }).then((value) => {
        result = value
      })
      await vi.advanceTimersByTimeAsync(3500)
      expect(result?.live?.accounts.map(({ status }) => status)).toEqual(
        Array.from({ length: 20 }, () => 'ok')
      )
      expect(peak).toBeLessThanOrEqual(6)
      await pending
    })

    it('times an account out at its deadline when its session never opens', async () => {
      mocks.service.mockReturnValue(new Promise(() => {}))
      let result: Awaited<ReturnType<typeof searchLiveKnowledge.execute>> | undefined
      void searchLiveKnowledge.execute({ principal, input }).then((value) => {
        result = value
      })
      await vi.advanceTimersByTimeAsync(12_000)
      expect(result?.live?.accounts[0]?.status).toBe('timeout')
      expect(mocks.search).not.toHaveBeenCalled()
    })

    it('gives each account its own deadline from its slot, and skips one the search left no time', async () => {
      mocks.accounts.mockResolvedValue(accounts(13))
      mocks.resolveAccount.mockImplementation(() =>
        delayed(9500, { account, accessToken: 'secret' })
      )
      mocks.search.mockImplementation(async (_provider, _client, search) => {
        search.signal?.throwIfAborted()
        return { documents: [document] }
      })
      const pending = withSearchDiagnostics({ surface: 'copilot' }, () =>
        searchLiveKnowledge.execute({ principal, input })
      )
      await vi.advanceTimersByTimeAsync(20_000)
      const statuses = (await pending).live?.accounts ?? []
      /** The second wave waits 9.5s for a slot, then still has its full account deadline. */
      expect(statuses.slice(0, 12).map(({ status }) => status)).toEqual(
        Array.from({ length: 12 }, () => 'ok')
      )
      expect(statuses[12]).toMatchObject({
        accountId: 'account-12',
        status: 'timeout',
        message: expect.stringContaining('Not searched before the search deadline'),
      })
      expect(mocks.resolveAccount).toHaveBeenCalledTimes(12)
      const skipped = diagnosticsLogger.info.mock.calls.find(
        ([message, fields]) =>
          message === 'Live search provider completed' && fields?.accountIndex === 12
      )
      expect(skipped?.[1]?.results).toEqual([
        expect.objectContaining({ status: 'timeout', failure: { reason: 'not_started' } }),
      ])
    })

    it('frees the slot of a session that never opens, so an account waiting on it still searches', async () => {
      mocks.accounts.mockResolvedValue(accounts(7))
      for (let index = 0; index < 6; index++)
        mocks.service.mockReturnValueOnce(new Promise(() => {}))
      let result: Awaited<ReturnType<typeof searchLiveKnowledge.execute>> | undefined
      void searchLiveKnowledge.execute({ principal, input }).then((value) => {
        result = value
      })
      await vi.advanceTimersByTimeAsync(20_000)
      expect(result?.live?.accounts.map(({ status }) => status)).toEqual([
        ...Array.from({ length: 6 }, () => 'timeout'),
        'ok',
      ])
    })

    it('closes a session that opens after its account stopped waiting for it', async () => {
      mocks.accounts.mockResolvedValue([
        { ...account, provider: 'coda', providerId: 'mcp:coda', type: 'managed_mcp' },
      ])
      const opening = createDeferred<undefined>()
      mocks.service.mockReturnValueOnce(opening.promise)
      let result: Awaited<ReturnType<typeof searchLiveKnowledge.execute>> | undefined
      void searchLiveKnowledge.execute({ principal, input }).then((value) => {
        result = value
      })
      await vi.advanceTimersByTimeAsync(12_000)
      expect(result?.live?.accounts[0]?.status).toBe('timeout')
      expect(mocks.mcpClose).not.toHaveBeenCalled()
      opening.resolve(undefined)
      await vi.waitFor(() => expect(mocks.mcpClose).toHaveBeenCalledOnce())
    })
  })
})
