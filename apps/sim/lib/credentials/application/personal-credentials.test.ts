import type { SubjectDelegatedPrincipal } from '@sim/auth/principal'

type CopilotPrincipalOverrides = Partial<
  Extract<SubjectDelegatedPrincipal, { serviceId: 'copilot' }>
>
import { resetDbChainMock } from '@sim/testing'
import {
  createDelegatedPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  listPersonal: vi.fn(),
  listTokens: vi.fn(),
}))

vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/credentials/personal', () => ({
  getPersonalOAuthCredentials: hoisted.listPersonal,
}))

vi.mock('@/lib/credentials/personal-tokens', () => ({
  getPersonalTokenCredentials: hoisted.listTokens,
}))

import {
  authorizePersonalCredential,
  listPersonalCredentials,
} from '@/lib/credentials/application/personal-credentials'

const mocks = {
  ...hoisted,
  resolvePermission: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  loadWorkspace: workspaceContextMockFns.mockLoadActiveWorkspaceApplicationContext,
}

const workspaceContext = {
  workspaceId: 'workspace-1',
  workspaceOrganizationId: null,
  allowPersonalApiKeys: true,
  billedAccountUserId: 'billing-owner',
}
const principal = createSessionPrincipal()
const personalCredential = {
  id: 'credential-1',
  providerId: 'google-drive',
  displayName: 'My Drive account',
  type: 'oauth' as const,
}
const authorizationInput = {
  workspaceId: 'workspace-1',
  credentialId: personalCredential.id,
  expectedProviderId: 'google-drive',
}

function delegatedPrincipal(overrides: CopilotPrincipalOverrides = {}) {
  return createDelegatedPrincipal({
    delegationId: 'assistant-turn-1',
    audience: 'sim:credentials',
    ...overrides,
  })
}

describe('personal credential application access', () => {
  beforeEach(() => {
    resetDbChainMock()
    mocks.loadWorkspace.mockResolvedValue(workspaceContext)
    mocks.resolvePermission.mockResolvedValue('read')
    mocks.listPersonal.mockResolvedValue([personalCredential])
    mocks.listTokens.mockResolvedValue([])
  })

  it('discovers only the acting user account without substituting the billing owner', async () => {
    const result = await listPersonalCredentials.execute({
      principal,
      input: { workspaceId: 'workspace-1' },
    })

    expect(result).toEqual({ credentials: [personalCredential] })
    expect(mocks.listPersonal).toHaveBeenCalledWith('workspace-1', 'user-1')
    expect(mocks.listTokens).toHaveBeenCalledWith('workspace-1', 'user-1')
  })

  it('carries the delegated person through discovery and token authorization', async () => {
    const delegated = delegatedPrincipal()
    await listPersonalCredentials.execute({
      principal: delegated,
      input: { workspaceId: 'workspace-1' },
    })
    await authorizePersonalCredential.execute({ principal: delegated, input: authorizationInput })

    expect(mocks.listPersonal).toHaveBeenCalledTimes(2)
    expect(mocks.listPersonal).toHaveBeenNthCalledWith(1, 'workspace-1', 'user-1')
    expect(mocks.listPersonal).toHaveBeenNthCalledWith(
      2,
      'workspace-1',
      'user-1',
      personalCredential.id
    )
  })

  it('accepts an alternate authorization server for the same OAuth service', async () => {
    const sandbox = { ...personalCredential, providerId: 'salesforce-sandbox' }
    mocks.listPersonal.mockResolvedValue([sandbox])
    await expect(
      authorizePersonalCredential.execute({
        principal,
        input: { ...authorizationInput, expectedProviderId: 'salesforce' },
      })
    ).resolves.toEqual(sandbox)
  })

  it('refuses a different person account even when the caller is a workspace administrator', async () => {
    mocks.resolvePermission.mockResolvedValue('admin')

    await expect(
      authorizePersonalCredential.execute({
        principal,
        input: { ...authorizationInput, credentialId: 'another-person-account' },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('refuses a personal account belonging to a different provider', async () => {
    await expect(
      authorizePersonalCredential.execute({
        principal,
        input: { ...authorizationInput, expectedProviderId: 'slack' },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('refuses removed workspace membership before looking up personal accounts', async () => {
    mocks.resolvePermission.mockResolvedValue(null)

    await expect(
      authorizePersonalCredential.execute({ principal, input: authorizationInput })
    ).rejects.toThrow()
    expect(mocks.listPersonal).not.toHaveBeenCalled()
  })

  it.each([
    ['another workspace', { workspaceId: 'workspace-2' }],
    ['no person', { subjectUserId: undefined }],
  ] satisfies Array<[string, CopilotPrincipalOverrides]>)(
    'refuses %s delegations',
    async (_, overrides) => {
      await expect(
        authorizePersonalCredential.execute({
          principal: delegatedPrincipal(overrides),
          input: authorizationInput,
        })
      ).rejects.toThrow()
      expect(mocks.listPersonal).not.toHaveBeenCalled()
    }
  )
})
