import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
} from '@sim/testing/mocks/permission-group-scope.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { describe, expect, it, vi } from 'vitest'
import {
  type ActingSubject,
  authenticatedPerson,
  NO_PERSON,
} from '@/lib/permission-groups/governed-subject'

vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { isModelVendorAllowed } from '@/lib/permission-groups/model-vendors.server'

const BLOCKS_COHERE = { ...DEFAULT_PERMISSION_GROUP_CONFIG, deniedModelVendors: ['cohere'] }

describe('isModelVendorAllowed', () => {
  it("applies the acting person's workspace group, to the named vendor only", async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockImplementation(
      async (subject: ActingSubject) => (subject.userId === 'restricted' ? BLOCKS_COHERE : null)
    )
    const scope = { workspaceId: 'workspace-1', organizationId: 'org-1' }

    expect(
      await isModelVendorAllowed('cohere', { subject: authenticatedPerson('restricted'), ...scope })
    ).toBe(false)
    expect(
      await isModelVendorAllowed('falai', { subject: authenticatedPerson('restricted'), ...scope })
    ).toBe(true)
    expect(
      await isModelVendorAllowed('cohere', { subject: authenticatedPerson('ungoverned'), ...scope })
    ).toBe(true)
  })

  it("holds a caller with no person to the workspace's group alone", async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue(BLOCKS_COHERE)

    expect(
      await isModelVendorAllowed('cohere', {
        subject: NO_PERSON,
        workspaceId: 'workspace-1',
      })
    ).toBe(false)
    expect(permissionGroupScopeMockFns.mockResolvePermissionGroupConfig).toHaveBeenCalledWith(
      NO_PERSON,
      'workspace-1',
      undefined
    )
  })

  it("applies the organization's policy where there is no workspace", async () => {
    permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization.mockResolvedValue(
      BLOCKS_COHERE
    )
    expect(
      await isModelVendorAllowed('cohere', {
        subject: authenticatedPerson('user-1'),
        organizationId: 'org-1',
      })
    ).toBe(false)
  })
})
