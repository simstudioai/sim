import { vi } from 'vitest'

const mockGetUserOrganization = vi.fn()

/** Filters `mockGetUserOrganization` by kind, as the real reads do: a test sets one membership. */
function byKind(kind: 'team' | 'personal') {
  return vi.fn(async (...args: unknown[]) => {
    const membership: { kind?: string } | null | undefined = await mockGetUserOrganization(...args)
    return membership?.kind === kind ? membership : null
  })
}

/**
 * Controllable mock functions for `@/lib/organizations/membership-read`.
 *
 * Set the user's one membership through `mockGetUserOrganization`; the team and personal reads
 * filter it by kind and `mockGetViewerOrganizationId` reads its id. `mockGetOrganizationMemberRole`
 * is a bare `vi.fn()` (resolves `undefined`).
 *
 * @example
 * ```ts
 * import { organizationMembershipReadMockFns } from '@sim/testing/mocks/organization-membership-read.mock'
 *
 * organizationMembershipReadMockFns.mockGetUserOrganization.mockResolvedValue({
 *   organizationId: 'org-1', role: 'owner', memberId: 'member-1', kind: 'team',
 * })
 * ```
 */
export const organizationMembershipReadMockFns = {
  mockGetUserOrganization,
  mockGetUserTeamMembership: byKind('team'),
  mockGetPersonalOrganizationMembership: byKind('personal'),
  mockGetOrganizationMemberRole: vi.fn(),
  mockGetViewerOrganizationId: vi.fn(async (...args: unknown[]) => {
    const membership: { organizationId?: string } | null | undefined =
      await mockGetUserOrganization(...args)
    return membership?.organizationId ?? null
  }),
}

/**
 * Static mock module for `@/lib/organizations/membership-read`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/organizations/membership-read', () => organizationMembershipReadMock)
 * ```
 */
export const organizationMembershipReadMock = {
  ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE:
    'User is already a member of another organization. Users can only belong to one organization at a time.',
  getUserOrganization: organizationMembershipReadMockFns.mockGetUserOrganization,
  getUserTeamMembership: organizationMembershipReadMockFns.mockGetUserTeamMembership,
  getPersonalOrganizationMembership:
    organizationMembershipReadMockFns.mockGetPersonalOrganizationMembership,
  getOrganizationMemberRole: organizationMembershipReadMockFns.mockGetOrganizationMemberRole,
  getViewerOrganizationId: organizationMembershipReadMockFns.mockGetViewerOrganizationId,
  /** Tests store only valid roles, so each reads as itself. */
  toOrganizationRole: (role: string) => role,
}
