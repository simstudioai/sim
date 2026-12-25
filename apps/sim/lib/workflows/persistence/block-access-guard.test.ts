import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { authenticatedPerson, NO_PERSON } from '@/lib/permission-groups/governed-subject'

vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

import {
  assertNoWithheldBlockType,
  findWithheldBlockType,
} from '@/lib/workflows/persistence/block-access-guard'

const mockGetUserPermissionConfig = permissionGroupsResolveMockFns.mockGetUserPermissionConfig

const PARAMS = { subject: authenticatedPerson('user-1'), workspaceId: 'workspace-1' }

describe('findWithheldBlockType', () => {
  beforeEach(() => {
    mockGetUserPermissionConfig.mockResolvedValue(null)
  })

  it('permits every block type when no permission group governs the workspace', async () => {
    await expect(
      findWithheldBlockType({
        ...PARAMS,
        blocks: [{ type: 'gmail' }, { type: 'slack' }],
      })
    ).resolves.toBeNull()
  })

  it('names the first block type the allowlist withholds', async () => {
    mockGetUserPermissionConfig.mockResolvedValue({ allowedIntegrations: ['slack'] })

    await expect(
      findWithheldBlockType({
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
      assertNoWithheldBlockType({ workspaceId: 'workspace-1', subject: NO_PERSON }, [
        { type: 'gmail' },
      ])
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(mockGetUserPermissionConfig).toHaveBeenCalledWith(NO_PERSON, 'workspace-1', undefined)
  })

  it('does not judge a platform write, which names no workspace', async () => {
    await expect(
      assertNoWithheldBlockType({ workspaceId: null, subject: NO_PERSON }, [{ type: 'gmail' }])
    ).resolves.toBeUndefined()
    expect(mockGetUserPermissionConfig).not.toHaveBeenCalled()
  })
})
