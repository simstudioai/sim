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
 * Every function is a bare `vi.fn()` except `mockLockCredentialGroupEnrollmentLifecycle` and
 * `mockRevokeCredentialGroupEnrollmentLinks`, which resolve `undefined`,
 * `mockGetCredentialGroupEnrollmentLinkOptionId`, which resolves `null` (an unfocused link), and
 * `mockLiveEnrollmentLinkCondition`, which returns a `{ type: 'liveEnrollmentLink', tokenHash }`
 * condition node a test can find in a WHERE tree, and `mockCreateUnissuedInvitationTokenHash`,
 * which returns a fixed unissued placeholder.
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
  mockLiveEnrollmentLinkCondition: vi.fn((tokenHash: string) => ({
    type: 'liveEnrollmentLink',
    tokenHash,
  })),
  mockRevokeCredentialGroupEnrollmentLinks: vi.fn(
    async (_executor: unknown, _enrollmentId: string, _now?: Date): Promise<void> => {}
  ),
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
  mockGetCredentialGroupEnrollmentLinkOptionId: vi.fn(
    async (_invitationTokenHash: string): Promise<string | null> => null
  ),
  mockIssueCredentialGroupConnectLink: vi.fn(),
  mockLoadCredentialGroupConnectSubject: vi.fn(),
  mockFindCredentialGroupEnrollmentLinkRecord: vi.fn(),
  mockCreateUnissuedInvitationTokenHash: vi.fn((): string => `unissued:${'0'.repeat(55)}`),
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
  liveEnrollmentLinkCondition: fns.mockLiveEnrollmentLinkCondition,
  revokeCredentialGroupEnrollmentLinks: fns.mockRevokeCredentialGroupEnrollmentLinks,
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
  getCredentialGroupEnrollmentLinkOptionId: fns.mockGetCredentialGroupEnrollmentLinkOptionId,
  issueCredentialGroupConnectLink: fns.mockIssueCredentialGroupConnectLink,
  loadCredentialGroupConnectSubject: fns.mockLoadCredentialGroupConnectSubject,
  findCredentialGroupEnrollmentLinkRecord: fns.mockFindCredentialGroupEnrollmentLinkRecord,
  createUnissuedInvitationTokenHash: fns.mockCreateUnissuedInvitationTokenHash,
}
