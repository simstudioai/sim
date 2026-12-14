import { vi } from 'vitest'

const mockGetUserOrganization = vi.fn()

/**
 * Mirrors the real helper, a team-only read of `getUserOrganization`, so a test sets one membership
 * through `mockGetUserOrganization` for both.
 */
const mockGetUserTeamMembership = vi.fn(async (...args: unknown[]) => {
  const membership: { kind?: string } | null | undefined = await mockGetUserOrganization(...args)
  return membership?.kind === 'team' ? membership : null
})

/**
 * Controllable mock functions for `@/lib/billing/organizations/membership`.
 *
 * Every function but `mockGetUserTeamMembership` is a bare `vi.fn()` (resolves `undefined`). The
 * lock acquirers therefore behave as instant no-op locks, which is what nearly every consumer
 * wants; set return values for the lookups (`getUserOrganization`, `isSoleOwnerOfPaidOrganization`,
 * …) per test.
 *
 * @example
 * ```ts
 * import { organizationMembershipMockFns } from '@sim/testing/mocks/organization-membership.mock'
 *
 * organizationMembershipMockFns.mockGetUserOrganization.mockResolvedValue({
 *   organizationId: 'org-1', role: 'owner', memberId: 'member-1', kind: 'team',
 * })
 * ```
 */
export const organizationMembershipMockFns = {
  mockAcquireOrgMembershipLock: vi.fn(),
  mockAcquireOrganizationUserMutationLocks: vi.fn(),
  mockGetOrgMemberIds: vi.fn(),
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
  mockRemoveExternalUserFromOrganizationWorkspaces: vi.fn(),
  mockTransferOrganizationOwnership: vi.fn(),
  mockIsSoleOwnerOfPaidOrganization: vi.fn(),
  mockGetUserOrganization,
  mockGetUserTeamMembership,
  mockEnsureUserInOrganization: vi.fn(),
  mockAddUserToOrganization: vi.fn(),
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
  getOrgMemberIds: organizationMembershipMockFns.mockGetOrgMemberIds,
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
  removeExternalUserFromOrganizationWorkspaces:
    organizationMembershipMockFns.mockRemoveExternalUserFromOrganizationWorkspaces,
  transferOrganizationOwnership: organizationMembershipMockFns.mockTransferOrganizationOwnership,
  isSoleOwnerOfPaidOrganization: organizationMembershipMockFns.mockIsSoleOwnerOfPaidOrganization,
  getUserOrganization: organizationMembershipMockFns.mockGetUserOrganization,
  getUserTeamMembership: organizationMembershipMockFns.mockGetUserTeamMembership,
  ensureUserInOrganization: organizationMembershipMockFns.mockEnsureUserInOrganization,
  addUserToOrganization: organizationMembershipMockFns.mockAddUserToOrganization,
}
