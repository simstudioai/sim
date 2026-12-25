import { permissionGroupScopeMock, permissionGroupScopeMockFns } from '@sim/testing'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceUploadsMock,
  workspaceUploadsMockFns,
} from '@sim/testing/mocks/workspace-uploads.mock'
import { describe, expect, it, vi } from 'vitest'
import type { ActingSubject } from '@/lib/permission-groups/governed-subject'

vi.mock('@/tools', () => toolsMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/lib/uploads/contexts/workspace', () => workspaceUploadsMock)

import { readAvailableCustomToolByIdOrTitleAsCopilot } from '@/lib/internal/custom-tools/read-available-by-id-or-title'
import { executeTool } from '@/lib/mothership/tool-executor/executor'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'

describe('an app tool a Chat turn calls', () => {
  it.each([
    ['reaches what only the person acting was granted', true],
    ["refuses a stand-in turn its user's grant", false],
  ])('%s', async (_label, userIsActing) => {
    workspaceUploadsMockFns.mockLoadActiveWorkspaceContext.mockResolvedValue({
      workspaceId: 'ws-1',
      workspaceOrganizationId: 'org-1',
      allowPersonalApiKeys: true,
      billedAccountUserId: 'owner-1',
    })
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockImplementation(
      async (subject: ActingSubject) => ({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        disableCustomTools: !subject.isActing,
      })
    )
    toolsMockFns.mockExecuteTool.mockResolvedValue({ success: true, output: {} })

    await executeTool(
      'custom_lookup',
      {},
      {
        userId: 'user-1',
        workflowId: '',
        workspaceId: 'ws-1',
        toolCallId: 'call-1',
        copilotToolExecution: true,
        userIsActing,
      }
    )
    const { operationContext } = toolsMockFns.mockExecuteTool.mock.calls[0][2]
    const read = readAvailableCustomToolByIdOrTitleAsCopilot({
      context: operationContext,
      identifier: 'lookup',
      lookup: 'id_or_title',
    })

    if (userIsActing) await expect(read).resolves.not.toThrow()
    else
      await expect(read).rejects.toMatchObject({
        detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
      })
  })
})
