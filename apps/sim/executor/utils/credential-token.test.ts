import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ExecutorDelegationOrigin } from '@/executor/types'

const {
  mockBindExecutorManagedOAuthDelegation,
  mockCreateCopilotManagedOAuthPrincipal,
  mockResolveCredentialAccessToken,
  mockPersonalCredentialUseCase,
  mockOrganizationPersonalToken,
} = vi.hoisted(() => ({
  mockBindExecutorManagedOAuthDelegation: vi.fn(),
  mockCreateCopilotManagedOAuthPrincipal: vi.fn(),
  mockResolveCredentialAccessToken: vi.fn(),
  mockPersonalCredentialUseCase: vi.fn(),
  mockOrganizationPersonalToken: vi.fn(),
}))

vi.mock('@/lib/mothership/application/resolve-organization-personal-token', () => ({
  resolveCopilotOrganizationPersonalToken: mockOrganizationPersonalToken,
}))

vi.mock('@/lib/credentials/application/copilot-managed-oauth-delegation', () => ({
  createCopilotManagedOAuthPrincipal: mockCreateCopilotManagedOAuthPrincipal,
}))

vi.mock('@/lib/mothership/application/execute-credential-use-case', () => ({
  executeCopilotCredentialUseCase: mockPersonalCredentialUseCase,
}))
vi.mock('@/lib/oauth/token-resolution', () => ({
  resolveCredentialAccessToken: mockResolveCredentialAccessToken,
}))

vi.mock('@/lib/credentials/application/managed-oauth-delegation', () => ({
  bindExecutorManagedOAuthDelegation: mockBindExecutorManagedOAuthDelegation,
}))

import { UserFailure } from '@/lib/core/errors/user-failure'
import { resolveExecutorCredentialToken } from '@/executor/utils/credential-token'
import { getToolMetadata } from '@/tools/metadata'

vi.mocked(getToolMetadata).mockImplementation((id: string) =>
  id === 'gmail_read'
    ? ({ id, oauth: { required: true, provider: 'google-email' } } as ReturnType<
        typeof getToolMetadata
      >)
    : undefined
)

const ORIGIN: ExecutorDelegationOrigin = {
  subjectUserId: 'user-1',
  workflowId: 'wf-1',
  executionId: 'exec-1',
  currentWorkflow: { workflowId: 'wf-1' },
} as ExecutorDelegationOrigin

describe('resolveExecutorCredentialToken', () => {
  beforeEach(() => {
    mockResolveCredentialAccessToken.mockResolvedValue({
      ok: true,
      token: { accessToken: 'fresh' },
    })
  })

  it('uses organization-native personal authority without reaching workspace token resolution', async () => {
    const context = {
      userId: 'user-1',
      organizationId: 'org',
      chatId: 'chat',
      toolCallId: 'call',
      copilotToolExecution: true,
      requestMode: 'assistant',
    }
    mockOrganizationPersonalToken.mockResolvedValue({
      accessToken: 'own-token',
      credentialType: 'managed_oauth',
    })
    const token = await resolveExecutorCredentialToken({
      requestId: 'req',
      credentialId: 'own',
      userId: 'user-1',
      toolId: 'gmail_read',
      scopes: ['read'],
      copilotExecutionContext: context,
    })
    expect(token.accessToken).toBe('own-token')
    expect(mockOrganizationPersonalToken).toHaveBeenCalledWith(context, {
      credentialId: 'own',
      expectedProviderId: 'google-email',
      requiredScopes: ['read'],
      toolId: 'gmail_read',
    })
    expect(mockPersonalCredentialUseCase).not.toHaveBeenCalled()
    expect(mockResolveCredentialAccessToken).not.toHaveBeenCalled()
  })

  it('asserts the caller only when the run enforces credential access', async () => {
    await resolveExecutorCredentialToken({
      requestId: 'req-1',
      credentialId: 'cred-1',
      userId: 'user-1',
    })
    expect(mockResolveCredentialAccessToken.mock.calls[0][0].callerUserId).toBeUndefined()

    await resolveExecutorCredentialToken({
      requestId: 'req-2',
      credentialId: 'cred-1',
      userId: 'user-1',
      enforceCredentialAccess: true,
    })
    expect(mockResolveCredentialAccessToken.mock.calls[1][0].callerUserId).toBe('user-1')
  })

  it.each([
    { refusal: 'an uncoded membership refusal', status: 403, code: undefined, user: true },
    {
      refusal: 'a wrong credential type',
      status: 400,
      code: 'CREDENTIAL_TYPE_MISMATCH',
      user: true,
    },
    {
      refusal: "another provider's credential",
      status: 400,
      code: 'CREDENTIAL_PROVIDER_MISMATCH',
      user: true,
    },
    {
      refusal: "an organization admin's workspace denial",
      status: 403,
      code: 'ORGANIZATION_ACCOUNTS_WORKSPACE_DENIED',
      user: true,
    },
    {
      refusal: 'any other managed-credential refusal',
      status: 403,
      code: 'MANAGED_CREDENTIAL_UNAUTHORIZED',
      user: false,
    },
    {
      refusal: 'a missing delegation',
      status: 403,
      code: 'MANAGED_CREDENTIAL_DELEGATION_REQUIRED',
      user: false,
    },
    { refusal: 'an unresolvable tool provider', status: 400, code: undefined, user: false },
  ])(
    'attributes $refusal to the caller only when they can fix it',
    async ({ status, code, user }) => {
      mockResolveCredentialAccessToken.mockResolvedValueOnce({
        ok: false,
        status,
        code,
        error: 'no',
      })
      const failure = await resolveExecutorCredentialToken({
        requestId: 'req',
        credentialId: 'cred-1',
        userId: 'user-1',
      }).catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(Error)
      expect(failure instanceof UserFailure).toBe(user)
    }
  )

  it('proves a Chat turn through the copilot principal when there is no workflow run', async () => {
    mockCreateCopilotManagedOAuthPrincipal.mockReturnValue({ kind: 'delegated' })
    const copilotExecutionContext = {
      userId: 'user-1',
      workspaceId: 'ws-1',
      chatId: 'chat-1',
      toolCallId: 'call-1',
      copilotToolExecution: true as const,
    }

    await resolveExecutorCredentialToken({
      requestId: 'req-1',
      credentialId: 'cred-1',
      userId: 'user-1',
      copilotExecutionContext,
    })

    const input = mockResolveCredentialAccessToken.mock.calls[0][0]
    await input.resolveManagedPrincipal('managed-1')
    expect(mockCreateCopilotManagedOAuthPrincipal).toHaveBeenCalledWith(
      copilotExecutionContext,
      'managed-1'
    )
    expect(mockBindExecutorManagedOAuthDelegation).not.toHaveBeenCalled()
  })

  it('leaves managed credentials unproven for a context that is not a trusted Chat call', async () => {
    for (const copilotExecutionContext of [
      { userId: 'user-1', workspaceId: 'ws-1' },
      { userId: 'user-1', workspaceId: 'ws-1', copilotToolExecution: true as const },
    ]) {
      mockResolveCredentialAccessToken.mockClear()
      await resolveExecutorCredentialToken({
        requestId: 'req-1',
        credentialId: 'cred-1',
        userId: 'user-1',
        copilotExecutionContext,
      })

      expect(
        mockResolveCredentialAccessToken.mock.calls[0][0].resolveManagedPrincipal
      ).toBeUndefined()
    }
  })

  it('fails before dispatch when the origin lacks current workflow authority', async () => {
    await expect(
      resolveExecutorCredentialToken({
        requestId: 'req-1',
        credentialId: 'cred-1',
        userId: 'user-1',
        executorDelegationOrigin: { ...ORIGIN, currentWorkflow: undefined },
      })
    ).rejects.toThrow('Managed credential delegation is missing current workflow authority')
    expect(mockResolveCredentialAccessToken).not.toHaveBeenCalled()
  })
})

describe('Assistant token boundary', () => {
  const context = {
    userId: 'user-1',
    workspaceId: 'ws-1',
    chatId: 'chat-1',
    toolCallId: 'tool-1',
    copilotToolExecution: true,
    requestMode: 'assistant',
  }
  const params = {
    requestId: 'req-1',
    credentialId: 'mine',
    userId: 'user-1',
    toolId: 'gmail_read',
    copilotExecutionContext: context,
  }
  beforeEach(() => {
    mockPersonalCredentialUseCase.mockResolvedValue({ id: 'mine' })
    mockResolveCredentialAccessToken.mockResolvedValue({
      ok: true,
      token: { accessToken: 'fresh' },
    })
  })
  it('checks the current personal account before using the shared refresh/audit resolver', async () => {
    await expect(resolveExecutorCredentialToken(params)).resolves.toEqual({ accessToken: 'fresh' })
    expect(mockPersonalCredentialUseCase).toHaveBeenCalledWith(context, expect.anything(), {
      workspaceId: 'ws-1',
      credentialId: 'mine',
      expectedProviderId: 'google-email',
    })
    expect(mockPersonalCredentialUseCase.mock.invocationCallOrder[0]).toBeLessThan(
      mockResolveCredentialAccessToken.mock.invocationCallOrder[0]
    )
  })
  it('refuses revocation after discovery or approval without resolving a token', async () => {
    mockPersonalCredentialUseCase.mockRejectedValue(new Error('Account disconnected'))
    await expect(resolveExecutorCredentialToken(params)).rejects.toThrow('Account disconnected')
    expect(mockResolveCredentialAccessToken).not.toHaveBeenCalled()
  })
  it.each([
    { userId: 'other-user' },
    { impersonateEmail: 'other@example.com' },
    { toolId: 'http_request' },
    { copilotExecutionContext: { ...context, workspaceId: undefined } },
    { executorDelegationOrigin: ORIGIN },
  ])('refuses invalid Assistant authority before token resolution', async (override) => {
    await expect(resolveExecutorCredentialToken({ ...params, ...override })).rejects.toThrow()
    expect(mockResolveCredentialAccessToken).not.toHaveBeenCalled()
  })
})
