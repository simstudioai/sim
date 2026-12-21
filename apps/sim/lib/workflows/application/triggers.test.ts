import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
  resetPermissionGroupScopeMock,
} from '@sim/testing/mocks/permission-group-scope.mock'
import {
  workflowContextMock,
  workflowContextMockFns,
} from '@sim/testing/mocks/workflow-context.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import type { LiveWorkflowTriggerRecord } from '@/lib/workflows/triggers/health'

const mocks = vi.hoisted(() => ({
  findLive: vi.fn(),
  setEnabled: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/workflows/application/context', () => workflowContextMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/lib/workflows/triggers/health', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/workflows/triggers/health')>()),
  findLiveBlockTriggers: mocks.findLive,
  setLiveTriggersEnabled: mocks.setEnabled,
}))

import { setWorkflowTriggerEnabled } from '@/lib/workflows/application/triggers'

function pausedWebhook(provider: string, triggerId: string): LiveWorkflowTriggerRecord {
  return {
    table: 'webhook',
    row: {
      id: `row-${provider}`,
      workflowId: 'workflow-1',
      blockId: 'trigger',
      provider,
      providerConfig: { triggerId },
      path: `path-${provider}`,
      isActive: false,
      failedCount: 0,
    },
  } as LiveWorkflowTriggerRecord
}

function resume() {
  return setWorkflowTriggerEnabled.execute({
    principal: createSessionPrincipal({ userId: 'member-1' }),
    input: {
      target: { kind: 'block', workflowId: 'workflow-1', blockId: 'trigger' },
      enabled: true,
    },
  })
}

/**
 * `disableWebhookTriggers` governs the Generic Webhook trigger only: resuming a
 * paused provider, polling or internal trigger is never refused by it.
 */
describe('resuming a trigger under a group that withholds webhook triggers', () => {
  beforeEach(() => {
    resetPermissionGroupScopeMock()
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      disableWebhookTriggers: true,
    })
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')
    workflowContextMockFns.mockResolveActiveWorkflowApplicationContext.mockResolvedValue({
      workflowId: 'workflow-1',
      workflow: { id: 'workflow-1', workspaceId: 'workspace-1', isDeployed: true },
      workspaceId: 'workspace-1',
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'billing-owner-1',
    })
    mocks.setEnabled.mockImplementation(async () => [])
  })

  it.each([
    ['provider', 'slack', 'slack_webhook'],
    ['polling', 'gmail', 'gmail_poller'],
    ['internal', 'table', 'table_new_row'],
  ])('resumes a %s trigger', async (_kind, provider, triggerId) => {
    mocks.findLive.mockResolvedValue([pausedWebhook(provider, triggerId)])

    await expect(resume()).resolves.toBeDefined()
    expect(mocks.setEnabled).toHaveBeenCalledWith(
      expect.objectContaining({ enabled: true, webhookIds: [`row-${provider}`] })
    )
  })

  it('refuses to resume a generic webhook trigger', async () => {
    mocks.findLive.mockResolvedValue([pausedWebhook('generic', 'generic_webhook')])

    await expect(resume()).rejects.toMatchObject({
      capability: 'triggers.webhook',
      message:
        "Creating a generic webhook trigger is not available under your organization's permission group",
    })
    expect(mocks.setEnabled).not.toHaveBeenCalled()
  })
})
