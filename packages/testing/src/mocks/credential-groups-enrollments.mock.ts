import { vi } from 'vitest'

/**
 * Stand-in for `CredentialGroupEnrollmentError` from `@/lib/credential-groups/enrollments`: same
 * `name`, message and `status` constructor argument.
 */
export class MockCredentialGroupEnrollmentError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 502
  ) {
    super(message)
    this.name = 'CredentialGroupEnrollmentError'
  }
}

/**
 * Controllable mock functions for `@/lib/credential-groups/enrollments`.
 *
 * Every function is a bare `vi.fn()` except `mockLockCredentialGroupEnrollmentLifecycle`, which
 * resolves `undefined`. Link storage lives in `@/lib/credential-groups/links`.
 *
 * @example
 * ```ts
 * import { credentialGroupsEnrollmentsMockFns } from '@sim/testing/mocks/credential-groups-enrollments.mock'
 *
 * expect(credentialGroupsEnrollmentsMockFns.mockLockCredentialGroupEnrollmentLifecycle)
 *   .toHaveBeenCalledWith(expect.anything(), 'enrollment-1')
 * ```
 */
export const credentialGroupsEnrollmentsMockFns = {
  mockLockCredentialGroupEnrollmentLifecycle: vi.fn(
    async (_executor: unknown, _enrollmentId: string): Promise<void> => {}
  ),
  mockLockCredentialGroupInvitationTarget: vi.fn(),
  mockFindOrCreateUnissuedEnrollment: vi.fn(),
  mockToCredentialGroupEnrollment: vi.fn(),
  mockIsFocusedConnectionComplete: vi.fn(),
  mockAuthenticatePublicCredentialGroupEnrollment: vi.fn(),
  mockBindCredentialGroupEnrollmentUser: vi.fn(),
  mockListCredentialGroupEnrollments: vi.fn(),
  mockInviteCredentialGroupEnrollments: vi.fn(),
  mockLoadCredentialGroupInviterIdentity: vi.fn(),
  mockInviteCredentialGroupEnrollment: vi.fn(),
  mockCreateCredentialGroupSelfEnrollmentLink: vi.fn(),
  mockResendCredentialGroupEnrollment: vi.fn(),
  mockDeleteCredentialGroupEnrollment: vi.fn(),
  mockRevokeCredentialGroupEnrollment: vi.fn(),
  mockGetAuthorizedPublicCredentialGroupEnrollment: vi.fn(),
  mockCompleteAuthorizedCredentialGroupEnrollment: vi.fn(),
  mockGetAuthorizedCredentialGroupOAuthContext: vi.fn(),
  mockGetCredentialGroupOAuthContextForEnrollment: vi.fn(),
  mockGetAuthorizedCredentialGroupMcpOAuthContext: vi.fn(),
  mockGetCredentialGroupMcpOAuthContextForEnrollment: vi.fn(),
}

const fns = credentialGroupsEnrollmentsMockFns

/**
 * Static mock module for `@/lib/credential-groups/enrollments`. Covers every runtime export.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/credential-groups/enrollments', () => credentialGroupsEnrollmentsMock)
 * ```
 */
export const credentialGroupsEnrollmentsMock = {
  CredentialGroupEnrollmentError: MockCredentialGroupEnrollmentError,
  lockCredentialGroupEnrollmentLifecycle: fns.mockLockCredentialGroupEnrollmentLifecycle,
  lockCredentialGroupInvitationTarget: fns.mockLockCredentialGroupInvitationTarget,
  findOrCreateUnissuedEnrollment: fns.mockFindOrCreateUnissuedEnrollment,
  toCredentialGroupEnrollment: fns.mockToCredentialGroupEnrollment,
  isFocusedConnectionComplete: fns.mockIsFocusedConnectionComplete,
  authenticatePublicCredentialGroupEnrollment: fns.mockAuthenticatePublicCredentialGroupEnrollment,
  bindCredentialGroupEnrollmentUser: fns.mockBindCredentialGroupEnrollmentUser,
  listCredentialGroupEnrollments: fns.mockListCredentialGroupEnrollments,
  inviteCredentialGroupEnrollments: fns.mockInviteCredentialGroupEnrollments,
  loadCredentialGroupInviterIdentity: fns.mockLoadCredentialGroupInviterIdentity,
  inviteCredentialGroupEnrollment: fns.mockInviteCredentialGroupEnrollment,
  createCredentialGroupSelfEnrollmentLink: fns.mockCreateCredentialGroupSelfEnrollmentLink,
  resendCredentialGroupEnrollment: fns.mockResendCredentialGroupEnrollment,
  deleteCredentialGroupEnrollment: fns.mockDeleteCredentialGroupEnrollment,
  revokeCredentialGroupEnrollment: fns.mockRevokeCredentialGroupEnrollment,
  getAuthorizedPublicCredentialGroupEnrollment:
    fns.mockGetAuthorizedPublicCredentialGroupEnrollment,
  completeAuthorizedCredentialGroupEnrollment: fns.mockCompleteAuthorizedCredentialGroupEnrollment,
  getAuthorizedCredentialGroupOAuthContext: fns.mockGetAuthorizedCredentialGroupOAuthContext,
  getCredentialGroupOAuthContextForEnrollment: fns.mockGetCredentialGroupOAuthContextForEnrollment,
  getAuthorizedCredentialGroupMcpOAuthContext: fns.mockGetAuthorizedCredentialGroupMcpOAuthContext,
  getCredentialGroupMcpOAuthContextForEnrollment:
    fns.mockGetCredentialGroupMcpOAuthContextForEnrollment,
}
