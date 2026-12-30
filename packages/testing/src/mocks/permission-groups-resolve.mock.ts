import { vi } from 'vitest'

/** Shape of `UserAccessControlContext` from `@/lib/permission-groups/resolve.server`. */
export interface MockUserAccessControlContext {
  organizationId: string | null
  entitled: boolean
  permissionGroup: {
    id: string
    name: string
    resolution: 'workspace' | 'default'
  } | null
  config: Record<string, unknown> | null
  lifted: unknown
}

const mockGetUserPermissionConfig = vi.fn(async (..._args: unknown[]): Promise<unknown> => null)
const mockGetUserPermissionConfigForOrganization = vi.fn(
  async (..._args: unknown[]): Promise<unknown> => null
)
const mockGetEntitledOrganizationPermissionConfig = vi.fn(
  async (..._args: unknown[]): Promise<unknown> => null
)

/** The access lookup beside a config lookup: whatever config it is set to, with no exemption. */
function accessFrom(config: (...args: unknown[]) => Promise<unknown>) {
  return vi.fn(async (...args: unknown[]) => ({
    config: await config(...args),
    lifted: null as unknown,
  }))
}

/**
 * Controllable mock functions for `@/lib/permission-groups/resolve.server`.
 *
 * Defaults model "no permission group governs this user" (the unrestricted state):
 * every config/group lookup resolves `null` (per workspace for
 * `resolveUserPermissionConfigsForWorkspaces`), `isOrganizationPermissionRegimeActive` resolves
 * `false`, `resolvePersonalKeyAccess` grants with no config, `loadGroupAndGrants`
 * resolves no group and no grants, `resolveVerifiedUserAccessControlContext` resolves an unentitled context with no group,
 * each access lookup follows the config lookup beside it, and `mergeEnvAllowlist` returns its input (the real behavior when no env allowlist is set).
 *
 * @example
 * ```ts
 * import { permissionGroupsResolveMockFns } from '@sim/testing/mocks/permission-groups-resolve.mock'
 *
 * permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization.mockResolvedValue({
 *   ...DEFAULT_PERMISSION_GROUP_CONFIG,
 *   disableMcpTools: true,
 * })
 * ```
 */
export const permissionGroupsResolveMockFns = {
  mockMergeEnvAllowlist: vi.fn(<T>(config: T): T => config),
  mockResolveDefaultGroup: vi.fn(
    async (_organizationId: string, _executor?: unknown): Promise<unknown> => null
  ),
  mockResolveWorkspaceGroup: vi.fn(async (..._args: unknown[]): Promise<unknown> => null),
  mockResolveVerifiedUserAccessControlContext: vi.fn(
    async (..._args: unknown[]): Promise<MockUserAccessControlContext> => ({
      organizationId: null,
      entitled: false,
      permissionGroup: null,
      config: null,
      lifted: null,
    })
  ),
  mockGetUserPermissionConfig,
  mockGetUserPermissionAccess: accessFrom(mockGetUserPermissionConfig),
  mockResolveUserPermissionConfigsForWorkspaces: vi.fn(
    async (
      _userId: string,
      _organizationId: string,
      workspaceIds: readonly string[]
    ): Promise<Map<string, unknown>> => new Map(workspaceIds.map((id) => [id, null]))
  ),
  mockGetUserPermissionConfigForOrganization,
  mockGetUserPermissionAccessForOrganization: accessFrom(
    mockGetUserPermissionConfigForOrganization
  ),
  mockIsOrganizationPermissionRegimeActive: vi.fn(
    async (..._args: unknown[]): Promise<boolean> => false
  ),
  mockGetEntitledOrganizationPermissionConfig,
  mockGetEntitledOrganizationPermissionAccess: accessFrom(
    mockGetEntitledOrganizationPermissionConfig
  ),
  mockLoadGroupAndGrants: vi.fn(
    async (
      ..._args: unknown[]
    ): Promise<{ group: unknown; grantItems: unknown[]; exempt: boolean; lifted: unknown }> => ({
      group: null,
      grantItems: [],
      exempt: false,
      lifted: null,
    })
  ),
  mockResolvePersonalKeyAccess: vi.fn(
    async (
      ..._args: unknown[]
    ): Promise<{ config: unknown; searchApiGranted: boolean; generalScopesGranted: boolean }> => ({
      config: null,
      searchApiGranted: true,
      generalScopesGranted: true,
    })
  ),
}

/**
 * Static mock module for `@/lib/permission-groups/resolve.server`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)
 * ```
 */
export const permissionGroupsResolveMock = {
  mergeEnvAllowlist: permissionGroupsResolveMockFns.mockMergeEnvAllowlist,
  ungoverned: () => ({
    config: permissionGroupsResolveMockFns.mockMergeEnvAllowlist(null),
    lifted: null,
  }),
  resolveDefaultGroup: permissionGroupsResolveMockFns.mockResolveDefaultGroup,
  resolveWorkspaceGroup: permissionGroupsResolveMockFns.mockResolveWorkspaceGroup,
  resolveVerifiedUserAccessControlContext:
    permissionGroupsResolveMockFns.mockResolveVerifiedUserAccessControlContext,
  getUserPermissionConfig: permissionGroupsResolveMockFns.mockGetUserPermissionConfig,
  getUserPermissionAccess: permissionGroupsResolveMockFns.mockGetUserPermissionAccess,
  getUserPermissionAccessForOrganization:
    permissionGroupsResolveMockFns.mockGetUserPermissionAccessForOrganization,
  getEntitledOrganizationPermissionAccess:
    permissionGroupsResolveMockFns.mockGetEntitledOrganizationPermissionAccess,
  resolveUserPermissionConfigsForWorkspaces:
    permissionGroupsResolveMockFns.mockResolveUserPermissionConfigsForWorkspaces,
  getUserPermissionConfigForOrganization:
    permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization,
  isOrganizationPermissionRegimeActive:
    permissionGroupsResolveMockFns.mockIsOrganizationPermissionRegimeActive,
  getEntitledOrganizationPermissionConfig:
    permissionGroupsResolveMockFns.mockGetEntitledOrganizationPermissionConfig,
  loadGroupAndGrants: permissionGroupsResolveMockFns.mockLoadGroupAndGrants,
  resolvePersonalKeyAccess: permissionGroupsResolveMockFns.mockResolvePersonalKeyAccess,
}
