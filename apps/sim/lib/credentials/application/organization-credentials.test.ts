import type { Principal } from '@sim/auth/principal'
import { credential } from '@sim/db/schema'
import { auditMock, dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import {
  credentialsManagedOauthMock,
  credentialsManagedOauthMockFns,
} from '@sim/testing/mocks/credentials-managed-oauth.mock'
import { oauthUtilsMock, oauthUtilsMockFns } from '@sim/testing/mocks/oauth-utils.mock'
import {
  organizationAuthorizationMock,
  organizationAuthorizationMockFns,
} from '@sim/testing/mocks/organization-authorization.mock'
import { and, eq, isNull, notInArray, or } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const hoisted = vi.hoisted(() => ({
  catalog: vi.fn(),
  requireOAuth: vi.fn(),
  requireService: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  draft: vi.fn(),
  getDraft: vi.fn(),
  getCredential: vi.fn(),
  ownedManaged: vi.fn(),
}))
vi.mock('@/lib/core/application/refusal-audit', () => ({ recordOperationRefusal: vi.fn() }))
vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/core/application/organization-authorization', () => organizationAuthorizationMock)
vi.mock('@/lib/credentials/application/provider-catalog', () => ({
  listCredentialProviderCatalog: hoisted.catalog,
  requireAvailableOAuthCredentialProvider: hoisted.requireOAuth,
  requireAvailableServiceAccountCredentialProvider: hoisted.requireService,
}))
vi.mock('@/lib/credentials/application/crud', () => ({
  throwCredentialMutationFailure: (result: { error?: string }) => {
    throw new Error(result.error)
  },
}))
vi.mock('@/lib/credentials/orchestration/credential-create', () => ({
  createCredentialRecord: hoisted.create,
}))
vi.mock('@/lib/credentials/orchestration', () => ({ updateCredentialRecord: hoisted.update }))
vi.mock('@/lib/credentials/connect-draft', () => ({
  createConnectDraft: hoisted.draft,
  getActiveConnectDraft: hoisted.getDraft,
}))
vi.mock('@/lib/credentials/organization', () => ({
  getOrganizationCredential: hoisted.getCredential,
}))
vi.mock('@/lib/credentials/organization-managed', () => ({
  getOwnOrganizationManagedOAuthCredentials: hoisted.ownedManaged,
}))
vi.mock('@/lib/credentials/managed-oauth', () => credentialsManagedOauthMock)
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/lib/oauth/utils', () => oauthUtilsMock)

import {
  createOrganizationCredential,
  launchOrganizationCredentialConnection,
  listOrganizationCredentials,
  listOrganizationOAuthCredentials,
  organizationCredentialOperations,
  resolveOrganizationCredentialTokenBundle,
  saveOrganizationCredentialDraft,
  updateOrganizationCredential,
} from '@/lib/credentials/application/organization-credentials'

const mocks = {
  ...hoisted,
  resolveToken: authOAuthUtilsMockFns.mockResolveCredentialTokenBundle,
  resolveManaged: credentialsManagedOauthMockFns.mockResolveManagedOAuthToken,
  authorize: organizationAuthorizationMockFns.mockAuthorizeOrganizationOperation,
}

oauthUtilsMockFns.mockGetServiceConfigByProviderId.mockReturnValue({
  serviceAccountProviderId: 'google-service-account',
})

const principal = createSessionPrincipal({ userId: 'admin-1' })
const row = {
  id: 'credential-1',
  organizationId: 'org-1',
  workspaceId: null,
  type: 'service_account',
  providerId: 'google-service-account',
  displayName: 'Drive service account',
  createdBy: 'admin-1',
}

describe('organization connection application boundary', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.authorize.mockResolvedValue({ organizationId: 'org-1', userId: 'admin-1', role: 'admin' })
    mocks.catalog.mockResolvedValue([])
    mocks.ownedManaged.mockResolvedValue([])
    mocks.resolveManaged.mockResolvedValue({ accessToken: 'managed-token', refreshed: false })
    mocks.getCredential.mockResolvedValue(row)
    mocks.draft.mockResolvedValue({ id: 'draft-1' })
    mocks.resolveToken.mockResolvedValue({ accessToken: 'token' })
  })

  it('lists each linked OAuth account’s granted scopes without combining provider grants', async () => {
    mocks.catalog.mockResolvedValue([
      {
        type: 'oauth',
        available: true,
        authorizationOptions: [{ providerId: 'google-drive' }],
      },
    ])
    queueTableRows(credential, [
      {
        ...row,
        id: 'credential-full',
        accountId: 'account-full',
        type: 'oauth',
        providerId: 'google-drive',
        accountScope: ' drive.readonly\t drive.metadata.readonly,openid ',
      },
      {
        ...row,
        id: 'credential-limited',
        accountId: 'account-limited',
        type: 'oauth',
        providerId: 'google-drive',
        accountScope: 'openid',
      },
    ])

    const input = { organizationId: 'org-1', type: 'oauth' as const, providerId: 'google-drive' }
    const result = await listOrganizationCredentials.execute({ principal, input })

    expect(result.credentials.map(({ id, scopes }) => ({ id, scopes }))).toEqual([
      {
        id: 'credential-full',
        scopes: ['drive.readonly', 'drive.metadata.readonly', 'openid'],
      },
      { id: 'credential-limited', scopes: ['openid'] },
    ])
    expect(result.credentials.every((item) => !Object.hasOwn(item, 'accountScope'))).toBe(true)
    expect(dbChainMockFns.where).toHaveBeenCalledWith(
      and(
        and(eq(credential.organizationId, 'org-1'), isNull(credential.workspaceId)),
        or(
          and(
            eq(credential.type, 'service_account'),
            or(
              eq(credential.createdBy, 'admin-1'),
              notInArray(credential.providerId, ['jama-service-account', 'flow-service-account'])
            )
          ),
          and(eq(credential.type, 'oauth'), eq(credential.createdBy, 'admin-1'))
        ),
        eq(credential.type, 'oauth'),
        eq(credential.providerId, 'google-drive')
      )
    )
  })

  it('keeps service accounts in the general list and excludes unavailable providers', async () => {
    mocks.catalog.mockResolvedValue([
      { type: 'service_account', available: true, providerId: 'google-service-account' },
      { type: 'oauth', available: false, authorizationOptions: [{ providerId: 'google-drive' }] },
    ])
    queueTableRows(credential, [
      { ...row, accountScope: null },
      { ...row, id: 'hidden', type: 'oauth', providerId: 'google-drive', accountScope: 'openid' },
      { ...row, id: 'unknown', providerId: null, accountScope: null },
    ])

    const result = await listOrganizationCredentials.execute({
      principal,
      input: { organizationId: 'org-1' },
    })

    expect(result.credentials).toEqual([{ ...row, scopes: [] }])
  })

  it('refuses an unauthorized organization list before reading accounts or provider availability', async () => {
    mocks.authorize.mockRejectedValue(
      new OrchestrationError('forbidden', 'Organization administrator access is required')
    )

    await expect(
      listOrganizationCredentials.execute({ principal, input: { organizationId: 'org-1' } })
    ).rejects.toThrow('administrator')

    expect(dbChainMockFns.select).not.toHaveBeenCalled()
    expect(mocks.catalog).not.toHaveBeenCalled()
  })
  it('denies an ordinary member before checking provider secrets or writing a credential', async () => {
    mocks.authorize.mockRejectedValue(
      new OrchestrationError('forbidden', 'Organization administrator access is required')
    )
    await expect(
      createOrganizationCredential.execute({
        principal,
        input: {
          organizationId: 'org-1',
          type: 'service_account',
          providerId: 'google-service-account',
        },
      })
    ).rejects.toThrow('administrator')
    expect(mocks.create).not.toHaveBeenCalled()
    expect(mocks.catalog).not.toHaveBeenCalled()
  })
  it('creates a draft bound to the acting admin and the organization', async () => {
    const input = { organizationId: 'org-1', providerId: 'google-drive', displayName: 'Drive' }
    await saveOrganizationCredentialDraft.execute({ principal, input })
    expect(mocks.draft).toHaveBeenCalledWith({ ...input, userId: 'admin-1' })
  })
  it('does not reconnect another member OAuth identity even for an organization admin', async () => {
    mocks.getCredential.mockResolvedValue({
      ...row,
      type: 'oauth',
      providerId: 'google-drive',
      createdBy: 'other-user',
    })
    await expect(
      saveOrganizationCredentialDraft.execute({
        principal,
        input: {
          organizationId: 'org-1',
          providerId: 'google-drive',
          displayName: 'Drive',
          credentialId: 'credential-1',
        },
      })
    ).rejects.toThrow('not found')
    expect(mocks.draft).not.toHaveBeenCalled()
  })
  it('rechecks role at launch rather than trusting a draft created before demotion', async () => {
    mocks.getDraft.mockResolvedValue({
      id: 'draft-1',
      organizationId: 'org-1',
      workspaceId: null,
      providerId: 'google-drive',
    })
    mocks.authorize.mockRejectedValue(new OrchestrationError('forbidden', 'Admin role was removed'))
    await expect(launchOrganizationCredentialConnection(principal, 'draft-1')).rejects.toThrow(
      'removed'
    )
    expect(mocks.catalog).not.toHaveBeenCalled()
  })
  it('refuses a missing cross-organization credential before resolving a token', async () => {
    mocks.getCredential.mockResolvedValue(null)
    await expect(
      resolveOrganizationCredentialTokenBundle({
        principal,
        organizationId: 'org-1',
        credentialId: 'other-org-credential',
        requestId: 'test',
      })
    ).rejects.toThrow('not found')
    expect(mocks.resolveToken).not.toHaveBeenCalled()
  })
  it('does not use another person’s ordinary OAuth credential for central indexing', async () => {
    mocks.getCredential.mockResolvedValue({
      ...row,
      type: 'oauth',
      providerId: 'jira',
      createdBy: 'other-user',
    })
    await expect(
      resolveOrganizationCredentialTokenBundle({
        principal,
        organizationId: 'org-1',
        credentialId: 'credential-1',
        requestId: 'test',
        expectedProviderId: 'jira',
      })
    ).rejects.toThrow('not found')
    expect(mocks.resolveToken).not.toHaveBeenCalled()
  })
})

describe('personal organization service-account isolation', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.authorize.mockResolvedValue({ organizationId: 'org-1', userId: 'admin-1', role: 'admin' })
    mocks.catalog.mockResolvedValue([])
    mocks.resolveToken.mockResolvedValue({ accessToken: 'private-token' })
    mocks.create.mockResolvedValue({ success: true, created: true, credential: row })
    mocks.update.mockResolvedValue({ success: true, updatedFields: ['displayName'] })
  })

  it.each(['jama-service-account', 'flow-service-account'])(
    'does not let an admin use another member’s %s connection',
    async (providerId) => {
      mocks.getCredential.mockResolvedValue({ ...row, providerId, createdBy: 'other-member' })
      await expect(
        resolveOrganizationCredentialTokenBundle({
          principal,
          organizationId: 'org-1',
          credentialId: row.id,
          expectedProviderId: providerId,
          requestId: 'test',
          purpose: 'browsing',
        })
      ).rejects.toMatchObject({ code: 'not_found' })
    }
  )

  it.each(['jama-service-account', 'flow-service-account'])(
    'requires the personal connection flow when creating %s',
    async (providerId) => {
      await expect(
        createOrganizationCredential.execute({
          principal,
          input: {
            organizationId: 'org-1',
            type: 'service_account',
            providerId,
          },
        })
      ).rejects.toMatchObject({ code: 'validation' })
    }
  )

  it.each([
    { owner: 'other-member', code: 'not_found' },
    { owner: 'admin-1', code: 'validation' },
  ])(
    'keeps personal credential updates in the identity-verified flow for $owner',
    async ({ owner, code }) => {
      mocks.getCredential.mockResolvedValue({
        ...row,
        providerId: 'jama-service-account',
        createdBy: owner,
      })
      await expect(
        updateOrganizationCredential.execute({
          principal,
          input: {
            organizationId: 'org-1',
            credentialId: row.id,
            displayName: 'Renamed',
          },
        })
      ).rejects.toMatchObject({ code })
    }
  )

  it('still lets the owner browse using their personal credential', async () => {
    mocks.getCredential.mockResolvedValue({ ...row, providerId: 'jama-service-account' })
    await expect(
      resolveOrganizationCredentialTokenBundle({
        principal,
        organizationId: 'org-1',
        credentialId: row.id,
        expectedProviderId: 'jama-service-account',
        requestId: 'test',
        purpose: 'browsing',
      })
    ).resolves.toMatchObject({ accessToken: 'private-token' })
  })
})

describe('organization member account browsing', () => {
  const managed = {
    ...row,
    id: 'managed-1',
    type: 'managed_oauth' as const,
    providerId: 'jira',
    displayName: 'My Jira',
    scopes: ['read:jira-work'],
  }
  beforeEach(() => {
    resetDbChainMock()
    mocks.authorize.mockResolvedValue({ organizationId: 'org-1', userId: 'admin-1', role: 'admin' })
    mocks.catalog.mockResolvedValue([
      { type: 'oauth', available: true, authorizationOptions: [{ providerId: 'jira' }] },
    ])
    mocks.ownedManaged.mockResolvedValue([managed])
    mocks.getCredential.mockResolvedValue(managed)
    mocks.resolveManaged.mockResolvedValue({ accessToken: 'managed-token', refreshed: false })
  })
  it('lists own enrolled accounts only when the caller requests browsing choices', async () => {
    const result = await listOrganizationOAuthCredentials.execute({
      principal,
      input: { organizationId: 'org-1', providerId: 'jira', purpose: 'browsing' },
    })
    expect(mocks.ownedManaged).toHaveBeenCalledWith({
      organizationId: 'org-1',
      userId: 'admin-1',
      providerId: 'jira',
    })
    expect(result.credentials).toEqual([
      {
        id: 'managed-1',
        name: 'My Jira',
        provider: 'jira',
        type: 'managed_oauth',
        scopes: ['read:jira-work'],
      },
    ])
    expect(result.credentials[0]).not.toHaveProperty('createdBy')
  })
  it.each<Principal>([createPersonalApiKeyPrincipal({ userId: 'key-user' })])(
    'keeps $kind browsing bound to its authorized user',
    async (userPrincipal) => {
      await listOrganizationOAuthCredentials.execute({
        principal: userPrincipal,
        input: { organizationId: 'org-1', providerId: 'jira', purpose: 'browsing' },
      })

      expect(mocks.authorize).toHaveBeenCalledWith(
        userPrincipal,
        organizationCredentialOperations.list,
        { organizationId: 'org-1', providerId: 'jira', type: 'oauth' }
      )
      expect(mocks.ownedManaged).toHaveBeenCalledWith({
        organizationId: 'org-1',
        userId: userPrincipal.kind === 'personal_api_key' ? 'key-user' : 'oauth-user',
        providerId: 'jira',
      })
    }
  )
  it.each<Principal>([createWorkspaceApiKeyPrincipal()])(
    'refuses actorless $kind browsing before any account lookup',
    async (actorlessPrincipal) => {
      await expect(
        listOrganizationOAuthCredentials.execute({
          principal: actorlessPrincipal,
          input: { organizationId: 'org-1', providerId: 'jira', purpose: 'browsing' },
        })
      ).rejects.toMatchObject({
        name: 'PrincipalKindAuthorizationError',
        code: 'forbidden',
      })
      expect(dbChainMockFns.select).not.toHaveBeenCalled()
      expect(mocks.catalog).not.toHaveBeenCalled()
      expect(mocks.ownedManaged).not.toHaveBeenCalled()
    }
  )
  it('keeps default OAuth choices free of managed credentials', async () => {
    const result = await listOrganizationOAuthCredentials.execute({
      principal,
      input: { organizationId: 'org-1', providerId: 'jira' },
    })
    expect(result.credentials).toEqual([])
    expect(mocks.ownedManaged).not.toHaveBeenCalled()
  })
  it('resolves an owned live member account through managed scope and refresh validation', async () => {
    await expect(
      resolveOrganizationCredentialTokenBundle({
        principal,
        organizationId: 'org-1',
        credentialId: 'managed-1',
        requestId: 'selector-execution',
        purpose: 'browsing',
        expectedProviderId: 'jira',
        requiredScopes: ['read:jira-work'],
      })
    ).resolves.toMatchObject({ accessToken: 'managed-token' })
    expect(mocks.ownedManaged).toHaveBeenCalledWith({
      organizationId: 'org-1',
      userId: 'admin-1',
      credentialId: 'managed-1',
    })
    expect(mocks.resolveManaged).toHaveBeenCalledWith({
      organizationId: 'org-1',
      credentialId: 'managed-1',
      expectedProviderId: 'jira',
      requiredScopes: ['read:jira-work'],
    })
    expect(mocks.resolveToken).not.toHaveBeenCalled()
  })
  it('does not enable managed accounts for normal credential use or central indexing', async () => {
    await expect(
      resolveOrganizationCredentialTokenBundle({
        principal,
        organizationId: 'org-1',
        credentialId: 'managed-1',
        requestId: 'test',
      })
    ).rejects.toThrow('not found')
    expect(mocks.resolveManaged).not.toHaveBeenCalled()
    expect(mocks.ownedManaged).not.toHaveBeenCalled()
  })
  it('does not use an account without its own live enrollment', async () => {
    mocks.ownedManaged.mockResolvedValue([])
    await expect(
      resolveOrganizationCredentialTokenBundle({
        principal,
        organizationId: 'org-1',
        credentialId: 'managed-1',
        requestId: 'test',
        purpose: 'browsing',
      })
    ).rejects.toThrow('not found')
    expect(mocks.resolveManaged).not.toHaveBeenCalled()
  })
  it('does not allow member account impersonation', async () => {
    await expect(
      resolveOrganizationCredentialTokenBundle({
        principal,
        organizationId: 'org-1',
        credentialId: 'managed-1',
        requestId: 'test',
        purpose: 'browsing',
        impersonateEmail: 'someone-else@example.com',
      })
    ).rejects.toThrow()
    expect(mocks.resolveManaged).not.toHaveBeenCalled()
  })
  it('refuses a different provider before using a token', async () => {
    await expect(
      resolveOrganizationCredentialTokenBundle({
        principal,
        organizationId: 'org-1',
        credentialId: 'managed-1',
        requestId: 'test',
        purpose: 'browsing',
        expectedProviderId: 'google-drive',
      })
    ).rejects.toThrow('provider')
    expect(mocks.resolveManaged).not.toHaveBeenCalled()
  })
  it('propagates managed scope/app/revocation failures without falling back to OAuth', async () => {
    const refusal = new Error('Required grants are missing')
    mocks.resolveManaged.mockRejectedValue(refusal)
    await expect(
      resolveOrganizationCredentialTokenBundle({
        principal,
        organizationId: 'org-1',
        credentialId: 'managed-1',
        requestId: 'test',
        purpose: 'browsing',
      })
    ).rejects.toBe(refusal)
    expect(mocks.resolveToken).not.toHaveBeenCalled()
  })
})
