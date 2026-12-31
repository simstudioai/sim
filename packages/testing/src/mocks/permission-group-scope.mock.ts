import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/permission-groups/config-scope.server`.
 *
 * `mockResolvePermissionGroupConfig` is the one seam every capability gate reads
 * — `assertWorkspaceCapability`, `isWorkspaceCapabilityWithheld`, and the
 * authorization funnel all resolve the governing config through it. Mock this
 * rather than `@/lib/permission-groups/permission-check`, which sits a layer
 * below the memo and is not what the gates call.
 *
 * Resolve `null` for the ungoverned case (a personal workspace, or any
 * non-enterprise organization) and a spread of `DEFAULT_PERMISSION_GROUP_CONFIG`
 * for a group that governs the user.
 *
 * @example
 * ```ts
 * import { permissionGroupScopeMock, permissionGroupScopeMockFns } from '@sim/testing/mocks/permission-group-scope.mock'
 *
 * vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
 *
 * permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
 *   ...DEFAULT_PERMISSION_GROUP_CONFIG,
 *   hideInboxTab: true,
 * })
 * ```
 */
const mockResolvePermissionGroupConfig = vi.fn()

export const permissionGroupScopeMockFns = {
  mockResolvePermissionGroupConfig,
  /** Follows `mockResolvePermissionGroupConfig` for a person no exemption covers. */
  mockResolvePermissionGroupAccess: vi.fn(async (...args: unknown[]) => ({
    config: await mockResolvePermissionGroupConfig(...args),
    lifted: null as unknown,
  })),
}

/**
 * Static mock module for `@/lib/permission-groups/config-scope.server`.
 *
 * Only the resolver lives there. `withPermissionGroupScope` — which
 * `withRouteHandler` calls to wrap every route handler — lives in the
 * import-free `@/lib/permission-groups/request-scope.server`, so mocking this
 * module leaves the real scope wrapper in place and there is nothing to stub.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
 * ```
 */
export const permissionGroupScopeMock = {
  resolvePermissionGroupConfig: permissionGroupScopeMockFns.mockResolvePermissionGroupConfig,
  resolvePermissionGroupAccess: permissionGroupScopeMockFns.mockResolvePermissionGroupAccess,
}

/** Restores the ungoverned default — no group governs the user. */
export function resetPermissionGroupScopeMock(): void {
  permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockReset()
  permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue(null)
  permissionGroupScopeMockFns.mockResolvePermissionGroupAccess.mockReset()
}
