import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
} from '@sim/testing/mocks/permission-group-scope.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { isModelVendorAllowed } from '@/lib/permission-groups/model-vendors.server'

const BLOCKS_COHERE = { ...DEFAULT_PERMISSION_GROUP_CONFIG, deniedModelVendors: ['cohere'] }

describe('isModelVendorAllowed', () => {
  it("applies the acting person's workspace group, to the named vendor only", async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockImplementation(
      async (userId: string) => (userId === 'restricted' ? BLOCKS_COHERE : null)
    )
    const scope = { workspaceId: 'workspace-1', organizationId: 'org-1', grants: true }

    expect(await isModelVendorAllowed('cohere', { userId: 'restricted', ...scope })).toBe(false)
    expect(await isModelVendorAllowed('falai', { userId: 'restricted', ...scope })).toBe(true)
    expect(await isModelVendorAllowed('cohere', { userId: 'ungoverned', ...scope })).toBe(true)
  })

  it("holds a caller with no person to the workspace's group and grants", async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue(BLOCKS_COHERE)

    expect(
      await isModelVendorAllowed('cohere', {
        userId: null,
        workspaceId: 'workspace-1',
        grants: false,
      })
    ).toBe(false)
    expect(permissionGroupScopeMockFns.mockResolvePermissionGroupConfig).toHaveBeenCalledWith(
      null,
      'workspace-1',
      undefined,
      { grants: false }
    )
  })

  it("applies the organization's policy where there is no workspace", async () => {
    permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization.mockResolvedValue(
      BLOCKS_COHERE
    )
    expect(
      await isModelVendorAllowed('cohere', {
        userId: 'user-1',
        organizationId: 'org-1',
        grants: true,
      })
    ).toBe(false)
  })
})
