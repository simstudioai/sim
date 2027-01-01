import type { Principal } from '@sim/auth/principal'
import { member, organization } from '@sim/db/schema'
import { flushMacrotask, queueTableRows, resetDbChainMock } from '@sim/testing'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

import { defineAuthorizedWorkspaceUseCase, defineWorkspaceOperation } from '@/lib/core/application'
import { withRefusalAudit } from '@/lib/core/application/attempt-authorization'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import { OrchestrationError } from '@/lib/core/orchestration/types'

const { mockRecordAccessDenied } = auditMockFns
const mockPermission = workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission

const execute = vi.fn(async (): Promise<string> => 'done')
const renameWidget = defineAuthorizedWorkspaceUseCase({
  operation: defineWorkspaceOperation({
    id: 'widgets.rename',
    minimumRole: 'write',
    workspaceApiKey: 'allow',
    principalKinds: ['session', 'personal_api_key', 'workspace_api_key'],
    capability: 'none',
  }),
  resolveContext: () => ({
    workspaceId: 'ws-target',
    workspaceOrganizationId: 'org-target',
    allowPersonalApiKeys: true,
  }),
  authorizationOptions: {},
  execute,
})
const readOrganization = defineAuthorizedOrganizationUseCase({
  operation: defineOrganizationOperation({
    id: 'organizations.read_widgets',
    minimumRole: 'member',
    principalKinds: ['session'],
    capability: 'none',
  }),
  execute: async (): Promise<string> => 'done',
})

async function refuse(principal: Principal) {
  await expect(renameWidget.execute({ principal, input: {} })).rejects.toBeInstanceOf(
    OrchestrationError
  )
  await flushMacrotask()
}

function recordedParams() {
  expect(mockRecordAccessDenied).toHaveBeenCalledOnce()
  return mockRecordAccessDenied.mock.calls[0][0].params
}

/** Users differ per test because their membership is cached for the life of the process. */
describe('refusal audit', () => {
  beforeEach(() => {
    resetDbChainMock()
    execute.mockResolvedValue('done')
  })

  it('names a member refused in their own organization', async () => {
    mockPermission.mockResolvedValue(null)
    queueTableRows(member, [{ organizationId: 'org-target' }])
    await refuse(createSessionPrincipal({ userId: 'member-1' }))
    expect(recordedParams()).toMatchObject({
      workspaceId: 'ws-target',
      actorId: 'member-1',
      metadata: { operation: 'widgets.rename', reason: 'NO_ACCESS' },
    })
  })

  it.each([
    [
      'person',
      createPersonalApiKeyPrincipal({ userId: 'stranger-1', keyId: 'stranger-key' }),
      'personal_api_key',
    ],
    [
      'workspace key',
      createWorkspaceApiKeyPrincipal({ workspaceId: 'ws-stranger', keyId: 'stranger-key' }),
      'workspace_api_key',
    ],
  ])('tells the target only the kind of a %s from elsewhere', async (_label, principal, kind) => {
    mockPermission.mockResolvedValue(null)
    queueTableRows(member, [{ organizationId: 'org-stranger' }])
    await refuse(principal)
    const params = recordedParams()
    expect(params).toMatchObject({
      workspaceId: 'ws-target',
      actorId: null,
      metadata: { actor: { kind } },
    })
    expect(JSON.stringify(mockRecordAccessDenied.mock.calls[0])).not.toContain('stranger')
  })

  it('treats a caller whose membership cannot be read as an outsider', async () => {
    mockPermission.mockResolvedValue(null)
    await refuse(createSessionPrincipal({ userId: 'unknown-1' }))
    expect(recordedParams().actorId).toBeNull()
  })

  it('records an outsider for a real organization and nothing for one that does not exist', async () => {
    const read = (userId: string) =>
      readOrganization.execute({
        principal: createSessionPrincipal({ userId }),
        input: { organizationId: 'org-target' },
      })
    await expect(read('stranger-2')).rejects.toMatchObject({ code: 'not_found' })
    await flushMacrotask()
    expect(mockRecordAccessDenied).not.toHaveBeenCalled()

    queueTableRows(organization, [{ id: 'org-target' }])
    await expect(read('stranger-3')).rejects.toMatchObject({ code: 'not_found' })
    await flushMacrotask()
    expect(recordedParams()).toMatchObject({
      workspaceId: null,
      actorId: null,
      metadata: { organizationId: 'org-target', actor: { kind: 'session' } },
    })
  })

  it('never names an outsider to an organization, whatever the refusal says', async () => {
    queueTableRows(member, [{ organizationId: 'org-stranger' }])
    queueTableRows(organization, [{ id: 'org-target' }])
    const refusal = new OrchestrationError('forbidden', 'Permission denied')
    await expect(
      withRefusalAudit(
        {
          principal: createSessionPrincipal({ userId: 'stranger-4' }),
          operation: readOrganization.operation,
          target: { workspaceId: null, organizationId: 'org-target' },
        },
        () => Promise.reject(refusal)
      )
    ).rejects.toBe(refusal)
    await flushMacrotask()
    expect(recordedParams()).toMatchObject({
      actorId: null,
      metadata: { organizationId: 'org-target', actor: { kind: 'session' } },
    })
    expect(JSON.stringify(mockRecordAccessDenied.mock.calls[0])).not.toContain('stranger')
  })

  it.each([
    'CREDENTIAL_NOT_USABLE',
    'CONNECTION_MEMBERSHIP_REQUIRED',
    'INTEGRATION_NOT_ALLOWED',
  ] as const)('records a write refused with %s under that code', async (code) => {
    mockPermission.mockResolvedValue('write')
    queueTableRows(member, [{ organizationId: 'org-target' }])
    execute.mockRejectedValue(new ForbiddenOperationError(code, 'Refused'))
    await refuse(createSessionPrincipal({ userId: `member-${code}` }))
    expect(recordedParams()).toMatchObject({ metadata: { reason: code } })
  })

  it('records nothing for a probe, a missing resource, a plan limit, or a hidden block type', async () => {
    mockPermission.mockResolvedValue(null)
    const principal = createSessionPrincipal({ userId: 'member-2' })
    await expect(renameWidget.authorize({ principal, input: {} })).rejects.toThrow()

    mockPermission.mockResolvedValue('write')
    execute.mockRejectedValue(new OrchestrationError('not_found', 'Widget not found'))
    await refuse(principal)
    execute.mockRejectedValue(
      new ForbiddenOperationError('WORKSPACE_PLAN_CAPABILITY_REQUIRED', 'Upgrade')
    )
    await refuse(principal)
    execute.mockRejectedValue(
      new ForbiddenOperationError('BLOCK_TYPE_NOT_AVAILABLE', 'Block type "api" is not available')
    )
    await refuse(principal)
    expect(mockRecordAccessDenied).not.toHaveBeenCalled()
  })

  it('records a hidden feature read by a key, not one a page asked for as it loaded', async () => {
    const operation = defineWorkspaceOperation({
      id: 'widgets.list',
      minimumRole: 'read',
      workspaceApiKey: 'allow',
      principalKinds: ['session', 'personal_api_key', 'workspace_api_key'],
      capability: 'none',
    })
    const read = (principal: Principal) =>
      expect(
        withRefusalAudit(
          {
            principal,
            operation,
            target: { workspaceId: 'ws-target', organizationId: 'org-target' },
          },
          () =>
            Promise.reject(
              new ForbiddenOperationError('PERMISSION_GROUP_CAPABILITY_BLOCKED', 'Hidden')
            )
        )
      ).rejects.toThrow('Hidden')

    await read(createSessionPrincipal({ userId: 'member-4' }))
    await flushMacrotask()
    expect(mockRecordAccessDenied).not.toHaveBeenCalled()

    await read(createPersonalApiKeyPrincipal({ userId: 'member-5' }))
    await flushMacrotask()
    expect(recordedParams()).toMatchObject({ metadata: { operation: 'widgets.list' } })
  })

  it('records nothing when a run nobody signed in for uses an operation that admits no such run', async () => {
    const principal: Principal = {
      kind: 'system',
      serviceId: 'schedule',
      workspaceId: 'ws-target',
      workflowId: 'wf-1',
    }
    await refuse(principal)
    expect(mockRecordAccessDenied).not.toHaveBeenCalled()
  })

  it('records a refusal crossing nested use cases once', async () => {
    mockPermission.mockResolvedValue('write')
    const error = new ForbiddenOperationError('SECRET_ADMIN_ACCESS_REQUIRED', 'Not an admin')
    execute.mockRejectedValue(error)
    const outer = defineAuthorizedWorkspaceUseCase({
      operation: renameWidget.operation,
      resolveContext: () => ({
        workspaceId: 'ws-target',
        workspaceOrganizationId: 'org-target',
        allowPersonalApiKeys: true,
      }),
      authorizationOptions: {},
      execute: ({ principal }) => renameWidget.execute({ principal, input: {} }),
    })
    await expect(
      outer.execute({ principal: createSessionPrincipal({ userId: 'member-3' }), input: {} })
    ).rejects.toBe(error)
    await flushMacrotask()
    expect(recordedParams()).toMatchObject({ actorId: 'member-3' })
  })
})
