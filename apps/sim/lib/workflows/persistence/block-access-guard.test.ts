import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

import {
  assertNoWithheldBlockType,
  findWithheldBlockType,
} from '@/lib/workflows/persistence/block-access-guard'

const mockGetUserPermissionConfig = permissionGroupsResolveMockFns.mockGetUserPermissionConfig

const PARAMS = { userId: 'user-1', workspaceId: 'workspace-1' }

describe('findWithheldBlockType', () => {
  beforeEach(() => {
    mockGetUserPermissionConfig.mockResolvedValue(null)
  })

  it('permits every block type when no permission group governs the workspace', async () => {
    await expect(
      findWithheldBlockType({
        grants: true,
        ...PARAMS,
        blocks: [{ type: 'gmail' }, { type: 'slack' }],
      })
    ).resolves.toBeNull()
  })

  it('names the first block type the allowlist withholds', async () => {
    mockGetUserPermissionConfig.mockResolvedValue({ allowedIntegrations: ['slack'] })

    await expect(
      findWithheldBlockType({
        grants: true,
        ...PARAMS,
        blocks: [{ type: 'slack' }, { type: 'gmail' }, { type: 'notion' }],
      })
    ).resolves.toBe('gmail')
  })

  /**
   * Containers resolve to no integration, so an allowlist naming every
   * permitted one would still withhold them — and a graph the editor happily
   * builds could never be written back.
   */
  it('does not withhold loop and parallel containers', async () => {
    mockGetUserPermissionConfig.mockResolvedValue({ allowedIntegrations: ['slack'] })

    await expect(
      findWithheldBlockType({
        grants: true,
        ...PARAMS,
        blocks: [{ type: 'loop' }, { type: 'parallel' }, { type: 'slack' }],
      })
    ).resolves.toBeNull()
  })
})

describe('assertNoWithheldBlockType', () => {
  beforeEach(() => {
    mockGetUserPermissionConfig.mockResolvedValue({ allowedIntegrations: ['slack'] })
  })

  it("refuses a keyless writer the workspace's group withholds, with no one's grants", async () => {
    await expect(
      assertNoWithheldBlockType(
        { workspaceId: 'workspace-1', subjectUserId: null, subjectHoldsGrants: false },
        [{ type: 'gmail' }]
      )
    ).rejects.toMatchObject({ code: 'forbidden', detailCode: 'INTEGRATION_NOT_ALLOWED' })
    expect(mockGetUserPermissionConfig).toHaveBeenCalledWith(null, 'workspace-1', {
      grants: false,
    })
  })

  it('does not judge a platform write, which names no workspace', async () => {
    await expect(
      assertNoWithheldBlockType(
        { workspaceId: null, subjectUserId: null, subjectHoldsGrants: false },
        [{ type: 'gmail' }]
      )
    ).resolves.toBeUndefined()
    expect(mockGetUserPermissionConfig).not.toHaveBeenCalled()
  })
})
