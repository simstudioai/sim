import { resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import { db } from '@sim/db'
import { copilotChats, workspace } from '@sim/db/schema'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
  queueTableRows,
  resetDbChainMock,
} from '@sim/testing'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)

import {
  createCopilotResourceApplicationPrincipal,
  requireTrustedCopilotResourceExecutionContext,
} from '@/lib/mothership/auth/application-delegation'
import { sandboxCallbackContext } from '@/lib/mothership/tools/sandbox-callback'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { requireCurrentCopilotProjectInvocation } from '@/lib/projects/files/application/authorization'

function callbackPrincipal(userIsActing: boolean) {
  const context = sandboxCallbackContext({
    toolCallId: 'call-1',
    runId: 'run-1',
    userId: 'user-1',
    ownerToken: 'owner',
    chatId: 'chat-1',
    workspaceId: 'ws-1',
    apiKeyHash: 'hash',
    authority: {
      secretActorUserId: 'user-1',
      secretMountPolicy: { secretScope: 'all', mountedSecrets: [] },
      userIsActing,
    },
  })
  return createCopilotResourceApplicationPrincipal(
    requireTrustedCopilotResourceExecutionContext(context),
    {
      audience: 'sim:test',
      ttlMs: 60_000,
      createDelegationId: () => 'delegation-1',
      scope: { kind: 'project_discovery' },
    }
  )
}

describe('code calling Sim from the sandbox', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it.each([
    ['the person whose turn runs it', true, 'user-1'],
    ['no one for a stand-in turn', false, null],
  ])('is audited as %s', (_label, userIsActing, actorId) => {
    expect(resolvePrincipalAuditAttribution(callbackPrincipal(userIsActing)).actorId).toBe(actorId)
  })

  it.each([
    ['reaches what only the person acting was granted', true],
    ["refuses a stand-in turn its user's grant", false],
  ])('%s', async (_label, userIsActing) => {
    queueTableRows(copilotChats, [
      { userId: 'user-1', workspaceId: 'ws-1', organizationId: null, type: 'mothership' },
    ])
    queueTableRows(workspace, [
      { workspaceId: 'ws-1', workspaceOrganizationId: 'org-1', allowPersonalApiKeys: true },
    ])
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockImplementation(
      async (_userId, _workspaceId, _organizationId, { grants }) => ({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        hideCopilot: !grants,
      })
    )

    const authorized = requireCurrentCopilotProjectInvocation(
      db as never,
      callbackPrincipal(userIsActing),
      { record: { organizationId: 'org-1' } } as never,
      { organizationId: 'org-1', workspaceId: 'ws-1' },
      'snapshot'
    )

    if (userIsActing) await expect(authorized).resolves.toBeUndefined()
    else
      await expect(authorized).rejects.toMatchObject({
        detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      })
  })
})
