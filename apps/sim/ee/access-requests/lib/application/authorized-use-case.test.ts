import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import {
  authorizedWorkspaceUseCaseMock,
  authorizedWorkspaceUseCaseMockFns,
} from '@sim/testing/mocks/authorized-workspace-use-case.mock'
import {
  organizationMembershipMock,
  organizationMembershipMockFns,
} from '@sim/testing/mocks/organization-membership.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoistedMocks = vi.hoisted(() => ({
  authorize: vi.fn(),
  outbound: vi.fn(),
}))
vi.mock('@/ee/access-requests/lib/application/authorization', () => ({
  authorizeAccessRequestScope: hoistedMocks.authorize,
  authorizeAccessRequestAdministration: vi.fn(),
}))
vi.mock('@/lib/billing/organizations/membership', () => organizationMembershipMock)
/** The member-row lock runs on the fake transaction; the integration suites own its order. */
vi.mock('@/lib/organizations/members/locks', () => ({ lockOrganizationMemberRows: vi.fn() }))
vi.mock(
  '@/lib/core/application/authorized-workspace-use-case',
  () => authorizedWorkspaceUseCaseMock
)
vi.mock('@/lib/core/network/context.server', () => ({
  runWithOutboundOrganization: hoistedMocks.outbound,
}))

import type { AccessRequestScope } from '@/lib/api/contracts/access-requests'
import type { WorkspaceUseCaseAuditEntry } from '@/lib/core/application/authorized-workspace-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { defineAuthorizedAccessRequestUseCase } from '@/ee/access-requests/lib/application/authorized-use-case'
import { accessRequestOperations } from '@/ee/access-requests/lib/application/operations'

const mocks = {
  ...hoistedMocks,
  lock: organizationMembershipMockFns.mockAcquireOrganizationMutationLock,
  audit: authorizedWorkspaceUseCaseMockFns.mockRecordProjectedUseCaseAuditEntries,
}

const principal = createSessionPrincipal({ userId: 'requester', sessionId: 'session' })
const scope: AccessRequestScope = { kind: 'workspace', workspaceId: 'workspace' }
const context = {
  organizationId: 'org',
  workspaceId: 'workspace',
  membershipId: '["member","grant"]',
  role: 'read',
}
const authorization = {
  actor: { kind: 'user', userId: 'requester' },
  subjectUserId: 'requester',
  context,
}
const transaction = { select: vi.fn() } as unknown as DbOrTx
const input = { workspaceId: 'workspace' }

beforeEach(() => {
  mocks.authorize.mockResolvedValue(authorization)
  mocks.lock.mockResolvedValue(undefined)
  mocks.outbound.mockImplementation((_organizationId: string, run: () => Promise<unknown>) => run())
  vi.mocked(db.transaction).mockImplementation(async (run) => run(transaction as never))
})

describe('authorized access request execution', () => {
  it('refuses workspace keys before scope lookup or preparation', async () => {
    const prepare = vi.fn()
    const execute = vi.fn()
    const getScope = vi.fn().mockReturnValue(scope)
    const useCase = defineAuthorizedAccessRequestUseCase({
      operation: accessRequestOperations.create,
      scope: getScope,
      prepare,
      execute,
    })
    await expect(
      useCase.execute({
        principal: createWorkspaceApiKeyPrincipal({ workspaceId: 'workspace', keyId: 'key' }),
        input,
      })
    ).rejects.toMatchObject({ detailCode: 'WORKSPACE_KEY_OPERATION_NOT_PERMITTED' })
    expect(getScope).not.toHaveBeenCalled()
    expect(mocks.authorize).not.toHaveBeenCalled()
    expect(prepare).not.toHaveBeenCalled()
    expect(execute).not.toHaveBeenCalled()
  })

  it.each<Principal>([
    createPersonalApiKeyPrincipal({ userId: 'requester', keyId: 'key' }),
    {
      kind: 'oauth_access_token',
      userId: 'requester',
      tokenId: 'token',
      clientId: 'client',
      scopes: ['api:write'],
      expiresAt: new Date('2099-01-01'),
    },
  ])(
    'preserves the $kind actor through preparation, transactional reauthorization and audit',
    async (caller) => {
      const prepare = vi.fn().mockResolvedValue(true)
      const execute = vi.fn().mockResolvedValue('result')
      const audit: WorkspaceUseCaseAuditEntry[] = []
      const useCase = defineAuthorizedAccessRequestUseCase({
        operation: accessRequestOperations.create,
        scope: () => scope,
        mutation: true,
        prepare,
        execute,
        projectAudit: () => audit,
      })
      await expect(useCase.execute({ principal: caller, input })).resolves.toBe('result')
      expect(prepare).toHaveBeenCalledWith({
        principal: caller,
        ...authorization,
        input,
      })
      expect(mocks.authorize).toHaveBeenNthCalledWith(
        2,
        caller,
        accessRequestOperations.create,
        scope,
        undefined,
        transaction,
        true,
        authorization
      )
      expect(execute).toHaveBeenCalledWith({
        principal: caller,
        ...authorization,
        input,
        executor: transaction,
        prepared: true,
      })
      expect(mocks.audit).toHaveBeenCalledWith(
        accessRequestOperations.create,
        'workspace',
        caller,
        undefined,
        audit,
        'org'
      )
    }
  )

  it.each([
    { scopes: ['api:read'], expiresAt: new Date('2099-01-01'), code: 'forbidden' },
    { scopes: ['api:write'], expiresAt: new Date('2000-01-01'), code: 'unauthorized' },
  ])(
    'rejects an insufficient or expired OAuth grant before loading scope',
    async ({ scopes, expiresAt, code }) => {
      const useCase = defineAuthorizedAccessRequestUseCase({
        operation: accessRequestOperations.create,
        scope: () => scope,
        execute: vi.fn(),
      })
      await expect(
        useCase.execute({
          principal: {
            kind: 'oauth_access_token',
            userId: 'requester',
            tokenId: 'token',
            clientId: 'client',
            scopes,
            expiresAt,
          },
          input,
        })
      ).rejects.toMatchObject({ code })
      expect(mocks.authorize).not.toHaveBeenCalled()
    }
  )

  it('does not prepare or execute when the initial authorization fails', async () => {
    mocks.authorize.mockRejectedValue(new OrchestrationError('not_found', 'Workspace not found'))
    const prepare = vi.fn()
    const execute = vi.fn()
    const useCase = defineAuthorizedAccessRequestUseCase({
      operation: accessRequestOperations.create,
      scope: () => scope,
      mutation: true,
      prepare,
      execute,
    })
    await expect(useCase.execute({ principal, input })).rejects.toThrow('Workspace not found')
    expect(prepare).not.toHaveBeenCalled()
    expect(db.transaction).not.toHaveBeenCalled()
  })

  it('prepares outside locks, then rechecks the original scope and incarnation before mutating', async () => {
    const prepared = { catalog: ['governed-item'] }
    const prepare = vi.fn().mockResolvedValue(prepared)
    const execute = vi.fn().mockResolvedValue({ id: 'request' })
    const useCase = defineAuthorizedAccessRequestUseCase({
      operation: accessRequestOperations.create,
      scope: () => scope,
      mutation: true,
      prepare,
      execute,
    })
    await expect(useCase.execute({ principal, input })).resolves.toEqual({ id: 'request' })
    expect(prepare).toHaveBeenCalledExactlyOnceWith({
      principal,
      ...authorization,
      input,
    })
    expect(prepare.mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(db.transaction).mock.invocationCallOrder[0]
    )
    expect(mocks.lock).toHaveBeenCalledExactlyOnceWith(transaction, 'org')
    expect(mocks.authorize).toHaveBeenNthCalledWith(
      2,
      principal,
      accessRequestOperations.create,
      scope,
      undefined,
      transaction,
      true,
      authorization
    )
    expect(mocks.lock.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.authorize.mock.invocationCallOrder[1]
    )
    expect(execute).toHaveBeenCalledExactlyOnceWith({
      principal,
      ...authorization,
      input,
      executor: transaction,
      prepared,
    })
  })

  it('never executes or audits after membership is removed during preparation', async () => {
    mocks.authorize
      .mockResolvedValueOnce(authorization)
      .mockRejectedValueOnce(new OrchestrationError('not_found', 'Access request scope not found'))
    const execute = vi.fn()
    const projectAudit = vi.fn().mockReturnValue([])
    const useCase = defineAuthorizedAccessRequestUseCase({
      operation: accessRequestOperations.create,
      scope: () => scope,
      mutation: true,
      prepare: async () => true,
      execute,
      projectAudit,
    })
    await expect(useCase.execute({ principal, input })).rejects.toThrow(
      'Access request scope not found'
    )
    expect(execute).not.toHaveBeenCalled()
    expect(projectAudit).not.toHaveBeenCalled()
    expect(mocks.audit).not.toHaveBeenCalled()
  })
})
