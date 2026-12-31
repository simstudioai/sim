/**
 * The password reveal is an adapter over `revealChatDeploymentPassword`, so the
 * seams mocked here are the canonical chat read, the workspace role resolver,
 * the governing permission-group config, and decryption.
 */
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { encryptionMock, encryptionMockFns } from '@sim/testing/mocks/encryption.mock'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
  resetPermissionGroupScopeMock,
} from '@sim/testing/mocks/permission-group-scope.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getChatDeploymentWithWorkspace: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/lib/core/security/encryption', () => encryptionMock)
vi.mock('@/lib/chat-deployments/queries', () => ({
  getChatDeploymentWithWorkspace: mocks.getChatDeploymentWithWorkspace,
  getChatDeploymentIdOwningIdentifier: vi.fn(),
  getLiveChatDeploymentForWorkflow: vi.fn(),
  listWorkspaceChatDeployments: vi.fn(),
  updateChatDeploymentRow: vi.fn(),
}))

import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { GET } from '@/app/api/chat/manage/[id]/password/route'

const CHAT_ID = 'chat-123'
const WORKSPACE_ID = 'workspace-1'

const passwordChat = {
  id: CHAT_ID,
  workflowId: 'workflow-1',
  identifier: 'support',
  title: 'Support chat',
  authType: 'password',
  password: 'encrypted-password',
}

function reveal() {
  return GET(
    createMockRequest({ url: `http://localhost:3000/api/chat/manage/${CHAT_ID}/password` }),
    { params: Promise.resolve({ id: CHAT_ID }) }
  )
}

describe('GET /api/chat/manage/[id]/password', () => {
  beforeEach(() => {
    resetPermissionGroupScopeMock()
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: 'admin-1', name: 'Admin', email: 'admin@example.com' },
      session: { id: 'session-1' },
    })
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('admin')
    workspaceContextMockFns.mockLoadActiveWorkspaceApplicationContext.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      workspaceOrganizationId: 'org-1',
      allowPersonalApiKeys: true,
      billedAccountUserId: 'billing-owner-1',
    })
    mocks.getChatDeploymentWithWorkspace.mockResolvedValue({
      chat: passwordChat,
      workspaceId: WORKSPACE_ID,
    })
    encryptionMockFns.mockDecryptSecret.mockResolvedValue({ decrypted: 'super-secret' })
  })

  it('reveals the password uncached and audits the reveal', async () => {
    const response = await reveal()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ password: 'super-secret' })
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledOnce()
  })

  it('refuses an admin whose permission group withholds chat deployment', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideDeployChatbot: true,
    })

    const response = await reveal()

    expect(response.status).toBe(403)
    expect(encryptionMockFns.mockDecryptSecret).not.toHaveBeenCalled()
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
  })

  it('refuses a workspace member below admin', async () => {
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')

    const response = await reveal()

    expect(response.status).toBe(403)
    expect(encryptionMockFns.mockDecryptSecret).not.toHaveBeenCalled()
  })

  it('tells an admin the chat has no password, without auditing a reveal', async () => {
    mocks.getChatDeploymentWithWorkspace.mockResolvedValue({
      chat: { ...passwordChat, authType: 'public', password: null },
      workspaceId: WORKSPACE_ID,
    })

    const response = await reveal()

    expect(response.status).toBe(409)
    expect((await response.json()).error).toBe('This chat does not have a password set')
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
  })

  it('answers a decryption failure with 500 without echoing the cause or auditing', async () => {
    encryptionMockFns.mockDecryptSecret.mockRejectedValue(
      new Error('Invalid encrypted value format. Expected "iv:encrypted:authTag"')
    )

    const response = await reveal()

    expect(response.status).toBe(500)
    expect((await response.json()).error).toBe('Failed to reveal chat password')
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
  })
})
