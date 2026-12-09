import { db } from '@sim/db'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { resetDbChainMock } from '@sim/testing/mocks/database.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import {
  workspaceAuthorizationMock,
  workspaceAuthorizationMockFns,
} from '@sim/testing/mocks/workspace-authorization.mock'
import { workspaceForkingAuthzMock } from '@sim/testing/mocks/workspace-forking-authz.mock'
import { workspaceForkingLineageMock } from '@sim/testing/mocks/workspace-forking-lineage.mock'
import { workspaceForkingMappingStoreMock } from '@sim/testing/mocks/workspace-forking-mapping-store.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hoistedMocks = vi.hoisted(() => ({
  rollback: vi.fn(),
  activity: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/core/application/workspace-authorization', () => workspaceAuthorizationMock)
vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)
vi.mock('@/ee/workspace-forking/lib/lineage/authz', () => workspaceForkingAuthzMock)
vi.mock('@/ee/workspace-forking/lib/lineage/lineage', () => workspaceForkingLineageMock)
vi.mock('@/ee/workspace-forking/lib/lineage/unlink', () => ({ unlinkForkEdge: vi.fn() }))
vi.mock('@/ee/workspace-forking/lib/mapping/dependent-value-store', () => ({
  reconcileForkDependentValues: vi.fn(),
}))
vi.mock('@/ee/workspace-forking/lib/mapping/mapping-service', () => ({
  applyForkMappingEntries: vi.fn(),
  overlayForkMappingEntries: vi.fn(),
  validateForkMappingTargets: vi.fn(),
}))
vi.mock('@/ee/workspace-forking/lib/mapping/mapping-store', () => workspaceForkingMappingStoreMock)
vi.mock('@/ee/workspace-forking/lib/promote/rollback', () => ({
  rollbackFork: hoistedMocks.rollback,
}))
vi.mock('@/ee/workspace-forking/lib/background-work/store', () => ({
  recordBackgroundWork: hoistedMocks.activity,
}))

import { rollbackWorkspaceFork } from '@/ee/workspace-forking/application/recovery-and-mappings'

const mocks = {
  ...hoistedMocks,
  audit: auditMockFns.mockRecordAudit,
  workspace: permissionsMockFns.mockGetWorkspaceWithOwner,
  authorize: workspaceAuthorizationMockFns.mockAuthorizeWorkspaceOperation,
}

const principal = createSessionPrincipal({ userId: 'actor-1' })
const rollbackResult = {
  restored: 2,
  archived: 1,
  unarchived: 0,
  skipped: 0,
  skippedIds: [],
  pendingActivations: [],
}

beforeEach(() => {
  resetDbChainMock()
  mocks.workspace.mockResolvedValue({
    id: 'target',
    name: 'Destination',
    organizationId: null,
    allowPersonalApiKeys: true,
  })
  mocks.authorize.mockResolvedValue(undefined)
  mocks.rollback.mockResolvedValue(rollbackResult)
  mocks.activity.mockResolvedValue(undefined)
})

describe('shared fork rollback effects', () => {
  it('keeps a committed rollback successful if activity recording fails', async () => {
    mocks.activity.mockRejectedValue(new Error('Activity storage unavailable'))
    await expect(
      rollbackWorkspaceFork.execute({
        principal,
        input: { workspaceId: 'target', otherWorkspaceId: 'source' },
      })
    ).resolves.toEqual(rollbackResult)
    expect(mocks.activity).toHaveBeenCalledWith(
      db,
      expect.objectContaining({
        message: 'Undid the last sync from "the source workspace"',
      })
    )
  })

  it('does not record activity or audit when rollback refuses before commit', async () => {
    mocks.rollback.mockRejectedValue(new Error('No rollback point'))
    await expect(
      rollbackWorkspaceFork.execute({
        principal,
        input: { workspaceId: 'target', otherWorkspaceId: 'source' },
      })
    ).rejects.toThrow('No rollback point')
    expect(mocks.activity).not.toHaveBeenCalled()
    expect(mocks.audit).not.toHaveBeenCalled()
  })
})
