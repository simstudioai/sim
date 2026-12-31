import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import { createWorkspaceApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { envFlagsMockFns } from '@sim/testing/mocks/env-flags.mock'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import {
  permissionGroupLocksMock,
  permissionGroupLocksMockFns,
} from '@sim/testing/mocks/permission-group-locks.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { workspaceAuthzMock } from '@sim/testing/mocks/workspace-authz.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  load: vi.fn(),
  workspaces: vi.fn(),
  invalidWorkspaces: vi.fn(),
}))
vi.mock('@/lib/core/application/refusal-audit', () => ({ recordOperationRefusal: vi.fn() }))
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)
vi.mock('@/lib/permission-groups/locks', () => permissionGroupLocksMock)
vi.mock('@/lib/permission-groups/repository', () => ({
  loadGroupInOrganization: hoisted.load,
  getGroupWorkspaces: hoisted.workspaces,
  findWorkspacesNotInOrganization: hoisted.invalidWorkspaces,
  getWorkspacesForGroups: vi.fn(),
  listOrganizationWorkspaces: vi.fn(),
}))
vi.mock('@sim/audit', () => auditMock)

import {
  getPermissionGroup,
  updatePermissionGroup,
} from '@/lib/permission-groups/application/use-cases'

const mocks = {
  ...hoisted,
  lock: permissionGroupLocksMockFns.mockAcquirePermissionGroupOrgLock,
  governed: permissionGroupsResolveMockFns.mockIsOrganizationPermissionRegimeActive,
  audit: auditMockFns.mockRecordAudit,
}

const principal = {
  kind: 'organization_delegated',
  serviceId: 'copilot',
  userIsActing: true,
  subjectUserId: 'actor',
  organizationId: 'org',
  delegationId: 'management',
  audience: 'sim:settings',
  issuedAt: new Date(),
  expiresAt: new Date(Date.now() + 60_000),
  resourceScope: { chatId: 'chat' },
} as const
const scope = { organizationId: 'org', groupId: 'group' }
const group = {
  ...scope,
  id: 'group',
  name: 'Restricted',
  description: null,
  isDefault: false,
  config: {},
  createdBy: 'creator',
  createdAt: new Date('2026-01-01'),
  updatedAt: new Date('2026-01-01'),
}
beforeEach(() => {
  resetDbChainMock()
  mocks.governed.mockResolvedValue(true)
  mocks.load.mockResolvedValue(group)
  mocks.workspaces.mockResolvedValue([{ id: 'workspace', name: 'Workspace' }])
  mocks.invalidWorkspaces.mockResolvedValue([])
})
describe('permission group current organization authority', () => {
  it.each([
    { env: { BLACKLISTED_PROVIDERS: 'openai' }, defaultAgentModel: 'gpt-4o' },
    { env: { BLACKLISTED_MODELS: 'gpt-4*' }, defaultAgentModel: 'gpt-4o' },
    { env: { BLACKLISTED_MODELS: 'llama*' }, defaultAgentModel: 'ollama/llama3' },
    { env: { BLACKLISTED_MODELS: 'ollama/llama*' }, defaultAgentModel: 'ollama/llama3' },
  ])('refuses a deployment-blocked Agent default: %j', async ({ env, defaultAgentModel }) => {
    queueTableRows(member, [{ role: 'admin' }])
    dbChainMockFns.returning.mockResolvedValueOnce([{ ...group, config: { defaultAgentModel } }])
    setEnv(env)
    envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReturnValue(
      env.BLACKLISTED_PROVIDERS ? [env.BLACKLISTED_PROVIDERS] : []
    )
    try {
      await expect(
        updatePermissionGroup.execute({
          principal,
          input: { ...scope, changes: { config: { defaultAgentModel } } },
        })
      ).rejects.toMatchObject({ code: 'validation' })
    } finally {
      resetEnvMock()
      envFlagsMockFns.getBlacklistedProvidersFromEnv.mockReset()
    }
  })
  it.each(['gpt-5-chat-latest', 'unsupported-agent-model'])(
    'refuses an unavailable Agent default: %s',
    async (defaultAgentModel) => {
      queueTableRows(member, [{ role: 'admin' }])
      dbChainMockFns.returning.mockResolvedValueOnce([{ ...group, config: { defaultAgentModel } }])
      await expect(
        updatePermissionGroup.execute({
          principal,
          input: { ...scope, changes: { config: { defaultAgentModel } } },
        })
      ).rejects.toMatchObject({ code: 'validation' })
    }
  )
  it.each([{ allowedModelProviders: ['anthropic'] }, { deniedModels: ['GPT-4O'] }])(
    'refuses a partial update that blocks the stored Agent default: %j',
    async (config) => {
      queueTableRows(member, [{ role: 'admin' }])
      mocks.load.mockResolvedValue({ ...group, config: { defaultAgentModel: 'gpt-4o' } })
      dbChainMockFns.returning.mockResolvedValueOnce([
        { ...group, config: { defaultAgentModel: 'gpt-4o', ...config } },
      ])
      await expect(
        updatePermissionGroup.execute({ principal, input: { ...scope, changes: { config } } })
      ).rejects.toMatchObject({ code: 'validation' })
    }
  )
  it.each(['member', null])('refuses role %s before entitlement and group lookup', async (role) => {
    queueTableRows(member, role ? [{ role }] : [])
    await expect(getPermissionGroup.execute({ principal, input: scope })).rejects.toThrow()
    expect(mocks.governed).not.toHaveBeenCalled()
    expect(mocks.load).not.toHaveBeenCalled()
  })
  it.each<Principal>([
    { ...principal, organizationId: 'foreign' },
    { ...principal, audience: 'sim:search' },
    { ...principal, expiresAt: new Date(0) },
    { ...principal, resourceScope: { chatId: '' } },
    createWorkspaceApiKeyPrincipal({ workspaceId: 'workspace', keyId: 'key' }),
  ])('rejects invalid authority before canonical loading: %j', async (invalid) => {
    await expect(
      getPermissionGroup.execute({ principal: invalid, input: scope })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(dbChainMockFns.select).not.toHaveBeenCalled()
    expect(mocks.load).not.toHaveBeenCalled()
  })
  it('requires the permission regime after admin authority', async () => {
    queueTableRows(member, [{ role: 'admin' }])
    mocks.governed.mockResolvedValue(false)
    await expect(getPermissionGroup.execute({ principal, input: scope })).rejects.toMatchObject({
      detailCode: 'ENTERPRISE_PLAN_REQUIRED',
    })
    expect(mocks.load).not.toHaveBeenCalled()
  })
  it('conceals a group outside its canonical organization', async () => {
    queueTableRows(member, [{ role: 'admin' }])
    mocks.load.mockResolvedValue(null)
    await expect(getPermissionGroup.execute({ principal, input: scope })).rejects.toMatchObject({
      code: 'not_found',
    })
    expect(mocks.load).toHaveBeenCalledWith('group', 'org', expect.anything())
  })
})
describe('permission group locked scope changes', () => {
  it('reads the group under the organization lock and audits its authoritative name', async () => {
    queueTableRows(member, [{ role: 'admin' }])
    mocks.lock.mockClear()
    mocks.load.mockClear()
    dbChainMockFns.returning.mockResolvedValueOnce([{ ...group, name: 'Authoritative name' }])
    const result = await updatePermissionGroup.execute({
      principal,
      input: { ...scope, changes: { workspaceIds: ['workspace'] } },
    })
    expect(mocks.lock).toHaveBeenCalledBefore(mocks.load)
    expect(mocks.load).toHaveBeenLastCalledWith('group', 'org', db)
    expect(result.group.name).toBe('Authoritative name')
    expect(mocks.audit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: 'actor', resourceName: 'Authoritative name' })
    )
  })
})
