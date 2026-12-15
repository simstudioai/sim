import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/billing/organizations/membership`.
 *
 * Every function is a bare `vi.fn()` (resolves `undefined`). The lock acquirers therefore behave
 * as instant no-op locks, which is what nearly every consumer wants; set return values for the
 * lookups (`isSoleOwnerOfPaidOrganization`, …) per test. Membership reads live in
 * `organization-membership-read.mock`.
 *
 * @example
 * ```ts
 * import { organizationMembershipMockFns } from '@sim/testing/mocks/organization-membership.mock'
 *
 * organizationMembershipMockFns.mockIsSoleOwnerOfPaidOrganization.mockResolvedValue({
 *   isBlocker: false,
 * })
 * ```
 */
export const organizationMembershipMockFns = {
  mockAcquireOrgMembershipLock: vi.fn(),
  mockAcquireOrganizationUserMutationLocks: vi.fn(),
  mockAcquireOrganizationJoinLocksTx: vi.fn(),
  mockBlockOrgMembers: vi.fn(),
  mockUnblockOrgMembers: vi.fn(),
  mockRestoreUserProSubscription: vi.fn(),
  mockPauseProSubscriptionForOrgCoverage: vi.fn(),
  mockEnsureUserInOrganizationTx: vi.fn(),
  mockReapplyPaidOrgJoinBillingForExistingMemberTx: vi.fn(),
  mockWithInvitationSafeOrganizationAccessMutation: vi.fn(),
  mockGetOrganizationTransferCredentialDependencies: vi.fn(),
  mockTransferUserBetweenOrganizations: vi.fn(),
  mockRemoveUserFromOrganization: vi.fn(),
  mockTransferOwnershipAndLeave: vi.fn(),
  mockRemoveExternalUserFromOrganizationWorkspaces: vi.fn(),
  mockTransferOrganizationOwnership: vi.fn(),
  mockIsSoleOwnerOfPaidOrganization: vi.fn(),
  mockEnsureUserInOrganization: vi.fn(),
}

/**
 * Static mock module for `@/lib/billing/organizations/membership`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/billing/organizations/membership', () => organizationMembershipMock)
 * ```
 */
export const organizationMembershipMock = {
  acquireOrgMembershipLock: organizationMembershipMockFns.mockAcquireOrgMembershipLock,
  acquireOrganizationUserMutationLocks:
    organizationMembershipMockFns.mockAcquireOrganizationUserMutationLocks,
  acquireOrganizationJoinLocksTx: organizationMembershipMockFns.mockAcquireOrganizationJoinLocksTx,
  blockOrgMembers: organizationMembershipMockFns.mockBlockOrgMembers,
  unblockOrgMembers: organizationMembershipMockFns.mockUnblockOrgMembers,
  restoreUserProSubscription: organizationMembershipMockFns.mockRestoreUserProSubscription,
  pauseProSubscriptionForOrgCoverage:
    organizationMembershipMockFns.mockPauseProSubscriptionForOrgCoverage,
  ensureUserInOrganizationTx: organizationMembershipMockFns.mockEnsureUserInOrganizationTx,
  reapplyPaidOrgJoinBillingForExistingMemberTx:
    organizationMembershipMockFns.mockReapplyPaidOrgJoinBillingForExistingMemberTx,
  withInvitationSafeOrganizationAccessMutation:
    organizationMembershipMockFns.mockWithInvitationSafeOrganizationAccessMutation,
  getOrganizationTransferCredentialDependencies:
    organizationMembershipMockFns.mockGetOrganizationTransferCredentialDependencies,
  transferUserBetweenOrganizations:
    organizationMembershipMockFns.mockTransferUserBetweenOrganizations,
  removeUserFromOrganization: organizationMembershipMockFns.mockRemoveUserFromOrganization,
  transferOwnershipAndLeave: organizationMembershipMockFns.mockTransferOwnershipAndLeave,
  removeExternalUserFromOrganizationWorkspaces:
    organizationMembershipMockFns.mockRemoveExternalUserFromOrganizationWorkspaces,
  transferOrganizationOwnership: organizationMembershipMockFns.mockTransferOrganizationOwnership,
  isSoleOwnerOfPaidOrganization: organizationMembershipMockFns.mockIsSoleOwnerOfPaidOrganization,
  ensureUserInOrganization: organizationMembershipMockFns.mockEnsureUserInOrganization,
}
