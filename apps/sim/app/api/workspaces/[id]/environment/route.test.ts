import { authMockFns, createMockRequest, environmentUtilsMockFns } from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import {
  credentialsEnvironmentMock,
  credentialsEnvironmentMockFns,
} from '@sim/testing/mocks/credentials-environment.mock'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
} from '@sim/testing/mocks/permission-group-scope.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceUploadsMock,
  workspaceUploadsMockFns,
} from '@sim/testing/mocks/workspace-uploads.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/lib/uploads/contexts/workspace', () => workspaceUploadsMock)

const mockGetPersonalAndWorkspaceEnv = environmentUtilsMockFns.mockGetPersonalAndWorkspaceEnv

vi.mock('@/lib/credentials/environment', () => credentialsEnvironmentMock)

import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { GET } from '@/app/api/workspaces/[id]/environment/route'

const {
  mockGetWorkspaceEnvKeyAdminAccess,
  mockGetPersonalEnvKeyRawAccess,
  mockGetUnsetWorkspaceEnvKeys,
} = credentialsEnvironmentMockFns

const mockGetSession = authMockFns.mockGetSession
/** Makes the caller a member of the workspace with `permission`. */
function asMember(permission: 'read' | 'write' | 'admin') {
  workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue(permission)
  permissionsMockFns.mockCheckWorkspaceAccess.mockResolvedValue({
    exists: true,
    hasAccess: true,
    canWrite: permission !== 'read',
    canAdmin: permission === 'admin',
    workspace: { id: WORKSPACE_ID, organizationId: null },
    permission,
  })
}

const WORKSPACE_ID = 'ws-1'

function buildParams() {
  return createRouteContext({ id: WORKSPACE_ID })
}

async function callGet() {
  const request = createMockRequest('GET')
  const response = await GET(request, buildParams())
  return { status: response.status, body: await response.json() }
}

describe('GET /api/workspaces/[id]/environment', () => {
  beforeEach(() => {
    mockGetSession.mockResolvedValue({ user: { id: 'u-1' }, session: { id: 'session-1' } })
    workspaceUploadsMockFns.mockLoadActiveWorkspaceContext.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      workspaceOrganizationId: null,
      allowPersonalApiKeys: true,
      billedAccountUserId: 'owner-1',
    })
    mockGetPersonalAndWorkspaceEnv.mockResolvedValue({
      workspaceDecrypted: { OPENAI_API_KEY: 'sk-secret', DATABASE_URL: 'postgres://secret' },
      personalDecrypted: { PERSONAL: 'personal-secret', SHARED_PERSONAL: 'shared-secret' },
      personalOwners: { PERSONAL: 'u-1', SHARED_PERSONAL: 'owner-2' },
      conflicts: [],
      workspaceUnredactedKeys: [],
    })
    mockGetPersonalEnvKeyRawAccess.mockResolvedValue({
      ownedKeys: new Set(['PERSONAL']),
      adminKeys: new Set<string>(),
    })
  })

  it('masks workspace secret values for a read-only member', async () => {
    asMember('read')
    mockGetWorkspaceEnvKeyAdminAccess.mockResolvedValue({
      adminKeys: new Set<string>(),
      knownKeys: new Set(['OPENAI_API_KEY', 'DATABASE_URL']),
    })

    const { status, body } = await callGet()

    expect(status).toBe(200)
    expect(Object.keys(body.data.workspace).sort()).toEqual(['DATABASE_URL', 'OPENAI_API_KEY'])
    expect(body.data.workspace.OPENAI_API_KEY).toBe('')
    expect(body.data.workspace.DATABASE_URL).toBe('')
  })

  it('reveals only the workspace values the caller is a credential admin of', async () => {
    asMember('write')
    mockGetWorkspaceEnvKeyAdminAccess.mockResolvedValue({
      adminKeys: new Set(['OPENAI_API_KEY']),
      knownKeys: new Set(['OPENAI_API_KEY', 'DATABASE_URL']),
    })

    const { body } = await callGet()

    expect(body.data.workspace.OPENAI_API_KEY).toBe('sk-secret')
    expect(body.data.workspace.DATABASE_URL).toBe('')
  })

  it('reveals an unredacted workspace value to a read-only credential member', async () => {
    asMember('read')
    mockGetWorkspaceEnvKeyAdminAccess.mockResolvedValue({
      adminKeys: new Set<string>(),
      knownKeys: new Set(['OPENAI_API_KEY', 'DATABASE_URL']),
    })
    mockGetPersonalAndWorkspaceEnv.mockResolvedValue({
      workspaceDecrypted: { OPENAI_API_KEY: 'sk-secret', DATABASE_URL: 'postgres://secret' },
      personalDecrypted: {},
      personalOwners: {},
      conflicts: [],
      workspaceUnredactedKeys: ['OPENAI_API_KEY'],
    })

    const { body } = await callGet()

    expect(body.data.workspace.OPENAI_API_KEY).toBe('sk-secret')
    expect(body.data.workspace.DATABASE_URL).toBe('')
  })

  it('reveals legacy keys (no per-secret ACL) only to workspace admins', async () => {
    asMember('admin')
    mockGetWorkspaceEnvKeyAdminAccess.mockResolvedValue({
      adminKeys: new Set<string>(),
      knownKeys: new Set(['OPENAI_API_KEY', 'DATABASE_URL']),
    })

    const { body } = await callGet()

    expect(body.data.workspace.OPENAI_API_KEY).toBe('sk-secret')
    expect(body.data.workspace.DATABASE_URL).toBe('postgres://secret')
  })

  it('does not reveal legacy keys to a non-admin member', async () => {
    asMember('write')
    mockGetWorkspaceEnvKeyAdminAccess.mockResolvedValue({
      adminKeys: new Set<string>(),
      knownKeys: new Set(['OPENAI_API_KEY', 'DATABASE_URL']),
    })

    const { body } = await callGet()

    expect(body.data.workspace.OPENAI_API_KEY).toBe('')
    expect(body.data.workspace.DATABASE_URL).toBe('')
  })

  it('reveals own personal values and masks shared personal values without an admin grant', async () => {
    asMember('read')
    mockGetWorkspaceEnvKeyAdminAccess.mockResolvedValue({
      adminKeys: new Set<string>(),
      knownKeys: new Set(['OPENAI_API_KEY', 'DATABASE_URL']),
    })

    const { body } = await callGet()

    expect(body.data.personal).toEqual({ PERSONAL: 'personal-secret', SHARED_PERSONAL: '' })
  })

  it('refuses a member whose permission group withholds secrets, and never decrypts a value', async () => {
    asMember('admin')
    workspaceUploadsMockFns.mockLoadActiveWorkspaceContext.mockResolvedValue({
      workspaceId: WORKSPACE_ID,
      workspaceOrganizationId: 'org-1',
      allowPersonalApiKeys: true,
      billedAccountUserId: 'owner-1',
    })
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideSecretsTab: true,
    })

    const { status, body } = await callGet()

    expect(status).toBe(403)
    expect(body).toEqual({
      error: "Managing secrets is not available under your organization's permission group",
    })
    expect(mockGetPersonalAndWorkspaceEnv).not.toHaveBeenCalled()
  })

  it('never lists a name with a value as having none, even if it was saved between the reads', async () => {
    asMember('write')
    mockGetWorkspaceEnvKeyAdminAccess.mockResolvedValue({
      adminKeys: new Set<string>(),
      knownKeys: new Set(['OPENAI_API_KEY', 'DATABASE_URL']),
    })
    mockGetUnsetWorkspaceEnvKeys.mockResolvedValueOnce(['OPENAI_API_KEY', 'RESERVED_KEY'])

    const { body } = await callGet()

    expect(body.data.unsetWorkspace).toEqual(['RESERVED_KEY'])
  })

  it('still returns the values when listing names with no value fails', async () => {
    asMember('admin')
    mockGetWorkspaceEnvKeyAdminAccess.mockResolvedValue({
      adminKeys: new Set<string>(),
      knownKeys: new Set(['OPENAI_API_KEY', 'DATABASE_URL']),
    })
    mockGetUnsetWorkspaceEnvKeys.mockRejectedValueOnce(new Error('connection reset'))

    const { status, body } = await callGet()

    expect(status).toBe(200)
    expect(body.data.workspace.OPENAI_API_KEY).toBe('sk-secret')
    expect(body.data.unsetWorkspace).toEqual([])
  })
})
