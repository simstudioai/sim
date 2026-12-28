import { dbChainMockFns, queueTableRows, resetDbChainMock, schemaMock } from '@sim/testing'
import { flushMacrotask } from '@sim/testing/helpers/async'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { credentialsManagedOauthMock } from '@sim/testing/mocks/credentials-managed-oauth.mock'
import {
  knowledgeContextsMock,
  knowledgeContextsMockFns,
} from '@sim/testing/mocks/knowledge-contexts.mock'
import {
  knowledgeSearchIntegrationPolicyMock,
  knowledgeSearchIntegrationPolicyMockFns,
} from '@sim/testing/mocks/knowledge-search-integration-policy.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  personal: vi.fn(),
  tokens: vi.fn(),
  visibility: vi.fn(),
  managed: vi.fn(),
  mcp: vi.fn(),
  admin: vi.fn(),
  resolveAdmin: vi.fn(),
  nativeClient: vi.fn(),
  identity: vi.fn(),
}))
vi.mock('@/lib/knowledge/live/http', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/live/http')>()),
  createNativeClient: hoisted.nativeClient,
}))
vi.mock('@/lib/knowledge/search/integration-policy', () => knowledgeSearchIntegrationPolicyMock)
vi.mock('@/lib/knowledge/live/gitlab-admin', () => ({
  isAdminGitLabAccountId: (accountId: string) => accountId.startsWith('gitlab-source:'),
  listAdminGitLabAccounts: hoisted.admin,
  resolveAdminGitLabAccount: hoisted.resolveAdmin,
}))
vi.mock('@/lib/knowledge/live/mcp-accounts', () => ({ listManagedMcpSearchAccounts: hoisted.mcp }))
vi.mock('@/lib/credentials/personal', () => ({ getPersonalOAuthCredentials: hoisted.personal }))
vi.mock('@/lib/credentials/personal-tokens', () => ({
  getPersonalTokenCredentials: hoisted.tokens,
  requirePersonalTokenEnrollment: vi.fn(),
}))
vi.mock('@/lib/credentials/organization-managed', () => ({
  getOwnOrganizationManagedOAuthCredentials: hoisted.managed,
}))
vi.mock('@/lib/credentials/application/workspace-account-visibility', () => ({
  filterWorkspaceAccountCredentials: hoisted.visibility,
}))
vi.mock('@/lib/knowledge/application/contexts', () => knowledgeContextsMock)
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/lib/credentials/managed-oauth', () => credentialsManagedOauthMock)

import {
  listLiveAccounts,
  resolveListedLiveAccount,
  resolveLiveAccount,
} from '@/lib/knowledge/live/accounts'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import type { LiveAccount } from '@/lib/knowledge/live/types'

const mocks = {
  ...hoisted,
  resolve: authOAuthUtilsMockFns.mockResolveCredentialTokenBundle,
}

const mockListOrganizationSearchApprovals =
  knowledgeSearchIntegrationPolicyMockFns.mockListOrganizationSearchApprovals

const owner = { workspaceId: 'workspace' }
const account = { id: 'mine', providerId: 'google-drive', displayName: 'My Drive', type: 'oauth' }
function metadata(revokedAt: Date | null = null) {
  mockListOrganizationSearchApprovals.mockResolvedValue(new Map([['google_drive', true]]))
  queueTableRows(schemaMock.credential, [])
  queueTableRows(schemaMock.credential, [
    { id: 'mine', scope: 'drive.readonly', grantedScopes: null, revokedAt },
  ])
}

describe('live account discovery boundaries', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.personal.mockResolvedValue([account])
    mocks.tokens.mockResolvedValue([])
    mocks.managed.mockResolvedValue([])
    mocks.mcp.mockResolvedValue([])
    mocks.admin.mockResolvedValue([])
    mockListOrganizationSearchApprovals.mockResolvedValue(new Map())
    knowledgeContextsMockFns.mockResolveKnowledgeWorkspaceContext.mockResolvedValue({
      workspaceId: 'workspace',
      workspaceOrganizationId: 'org',
    })
    mocks.visibility.mockImplementation(async (_context, rows) => rows)
  })
  it('uses only administrator-managed GitLab sources, never personal GitLab tokens', async () => {
    mockListOrganizationSearchApprovals.mockResolvedValue(new Map([['gitlab', true]]))
    mocks.tokens.mockResolvedValue([
      {
        id: 'personal-gitlab',
        providerId: 'gitlab',
        displayName: 'personal',
        type: 'personal_token',
      },
    ])
    mocks.admin.mockResolvedValue([
      {
        id: 'gitlab-source:source',
        provider: 'gitlab',
        type: 'admin_source',
        displayName: 'GitLab',
      },
    ])
    expect(await listLiveAccounts(owner, 'reader')).toMatchObject([
      { id: 'gitlab-source:source', type: 'admin_source' },
    ])
  })
  it('opens a reference to a GitLab source through the account now searching it with others', async () => {
    mockListOrganizationSearchApprovals.mockResolvedValue(new Map([['gitlab', true]]))
    mocks.personal.mockResolvedValue([])
    const combined = {
      id: 'gitlab-source:a',
      provider: 'gitlab',
      providerId: 'gitlab',
      type: 'admin_source',
      displayName: 'GitLab',
      scopes: [],
      memberAccountIds: ['gitlab-source:a', 'gitlab-source:b'],
    }
    mocks.admin.mockResolvedValue([combined])
    mocks.resolveAdmin.mockImplementation(async (_owner, current) => ({ account: current }))

    await expect(resolveLiveAccount(owner, 'reader', 'gitlab-source:b')).resolves.toEqual({
      account: combined,
    })
    await expect(resolveLiveAccount(owner, 'reader', 'gitlab-source:c')).rejects.toMatchObject({
      status: 'unavailable',
    })
  })
  it('does not discover or decrypt admin-managed sources when GitLab is disabled', async () => {
    await listLiveAccounts(owner, 'reader')
    expect(mocks.admin).not.toHaveBeenCalled()
    expect(mocks.resolveAdmin).not.toHaveBeenCalled()
  })
  it('honors an organization provider denial even in workspace search', async () => {
    mockListOrganizationSearchApprovals.mockResolvedValue(new Map([['google_drive', false]]))
    expect(await listLiveAccounts(owner, 'reader')).toEqual([])
    expect(mocks.visibility).toHaveBeenCalledWith(expect.anything(), [])
  })
  it('does not expose grants hidden by the workspace sharing policy', async () => {
    mocks.visibility.mockResolvedValue([])
    expect(await listLiveAccounts(owner, 'reader')).toEqual([])
  })
  it('rechecks revocation before resolving or decrypting a token', async () => {
    metadata(new Date())
    await expect(resolveLiveAccount(owner, 'reader', 'mine')).rejects.toMatchObject({
      status: 'reconnect',
    })
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
  it('searches an organization only through its integrations page enrollments', async () => {
    mockListOrganizationSearchApprovals.mockResolvedValue(new Map([['jira', true]]))
    mocks.managed.mockResolvedValue([
      { id: 'enrolled', providerId: 'jira', displayName: 'Enrolled Jira' },
    ])
    const legacy = { id: 'legacy', providerId: 'jira', displayName: 'Legacy Jira' }
    mocks.personal.mockResolvedValue([legacy])
    const metadata = ['enrolled', 'legacy'].map((id) => ({
      id,
      scope: 'read:jira-work',
      grantedScopes: null,
      revokedAt: null,
    }))
    /** Saved credentials, then custom sources. */
    queueTableRows(schemaMock.credential, [])
    queueTableRows(schemaMock.credential, [])
    queueTableRows(schemaMock.credential, metadata)
    expect(
      (await listLiveAccounts({ organizationId: 'org' }, 'reader')).map((row) => row.id)
    ).toEqual(['enrolled'])
    expect(mocks.personal).not.toHaveBeenCalled()
  })
  it('loads credential metadata while the sharing policy is still deciding visibility', async () => {
    metadata()
    const visible = createDeferred<unknown[]>()
    mocks.visibility.mockReturnValue(visible.promise)
    const listing = listLiveAccounts(owner, 'reader')
    await flushMacrotask()
    expect(dbChainMockFns.leftJoin).toHaveBeenCalled()
    visible.resolve([{ ...account, provider: 'google_drive', scopes: [] }])
    expect(await listing).toMatchObject([{ id: 'mine', scopes: ['drive.readonly'] }])
  })
  it('reports the sharing policy failure even when the metadata read also fails', async () => {
    metadata()
    dbChainMockFns.leftJoin.mockReturnValueOnce({
      where: () => Promise.reject(new Error('metadata failed')),
    })
    mocks.visibility.mockImplementation(async () => {
      await flushMacrotask()
      throw new Error('visibility failed')
    })
    await expect(listLiveAccounts(owner, 'reader')).rejects.toThrow('visibility failed')
  })
  it('does not resolve another account even when the caller knows its ID', async () => {
    metadata()
    await expect(resolveLiveAccount(owner, 'reader', 'someone-else')).rejects.toMatchObject({
      status: 'reconnect',
    })
    expect(mocks.resolve).not.toHaveBeenCalled()
  })
})

describe('a saved provider credential', () => {
  const saved: LiveAccount = {
    id: 'coda-saved',
    provider: 'coda',
    providerId: 'coda-service-account',
    displayName: 'My Coda',
    type: 'service_account',
    scopes: [],
  }
  beforeEach(() => {
    resetDbChainMock()
    mocks.resolve.mockResolvedValue({ accessToken: 'coda-token' })
    mocks.nativeClient.mockReturnValue({ json: mocks.identity })
  })

  it('checks the provider identity while the member lookup is still running', async () => {
    const member = createDeferred<unknown[]>()
    dbChainMockFns.limit.mockReturnValueOnce(member.promise)
    mocks.identity.mockResolvedValue({ loginId: 'Reader@Example.com' })
    const pool = { agent: vi.fn(), destroy: vi.fn() }
    const resolving = resolveListedLiveAccount(owner, 'reader', saved, undefined, pool)
    await flushMacrotask()
    expect(mocks.identity).toHaveBeenCalledWith('/apis/v1/whoami')
    expect(mocks.nativeClient).toHaveBeenCalledWith(expect.objectContaining({ pool }))
    member.resolve([{ email: 'reader@example.com', verified: true }])
    await expect(resolving).resolves.toMatchObject({ account: saved, accessToken: 'coda-token' })
  })

  it('reports the member lookup failure even when the identity check also fails', async () => {
    dbChainMockFns.limit.mockReturnValueOnce(
      flushMacrotask().then(() => Promise.reject(new Error('member lookup failed')))
    )
    mocks.identity.mockRejectedValue(new NativeSearchError('reconnect', 'Coda denied access.'))
    await expect(resolveListedLiveAccount(owner, 'reader', saved)).rejects.toThrow(
      'member lookup failed'
    )
  })
})
