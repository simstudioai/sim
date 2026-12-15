import { vi } from 'vitest'

/**
 * Mirrors `OrganizationMembershipNotFoundError` from
 * `@/lib/core/application/organization-authorization`: same `name` (`OrchestrationError`), `code`
 * (`not_found`) and message. It extends plain `Error`, not the real `OrchestrationError`, so
 * `instanceof OrchestrationError` in unmocked code is false.
 */
export class MockOrganizationMembershipNotFoundError extends Error {
  readonly code = 'not_found' as const

  constructor() {
    super('Organization not found')
    this.name = 'OrchestrationError'
  }
}

/**
 * Mirrors `OrganizationDelegationAuthorizationError`: same `name` (`OrchestrationError`), `code`
 * (`forbidden`) and message, extending plain `Error` like the class above.
 */
class MockOrganizationDelegationAuthorizationError extends Error {
  readonly code = 'forbidden' as const

  constructor() {
    super('Organization delegation is no longer valid')
    this.name = 'OrchestrationError'
  }
}

/**
 * Controllable mock functions for `@/lib/core/application/organization-authorization`.
 * All are bare `vi.fn()`s (resolve `undefined`); set the membership context per test.
 * `mockAuthorizeOrganizationAuthority` is what `defineAuthorizedOrganizationUseCase` calls.
 *
 * @example
 * ```ts
 * import { organizationAuthorizationMockFns } from '@sim/testing/mocks/organization-authorization.mock'
 *
 * organizationAuthorizationMockFns.mockAuthorizeOrganizationOperation.mockResolvedValue({
 *   organizationId: 'org-1', userId: 'user-1', role: 'admin',
 * })
 * ```
 */
export const organizationAuthorizationMockFns = {
  mockRequireOrganizationMembership: vi.fn(),
  mockAuthorizeOrganizationOperation: vi.fn(),
  mockAuthorizeOrganizationAuthority: vi.fn(),
  mockRequireAllowedOrganizationPrincipal: vi.fn(),
}

/**
 * Static mock module for `@/lib/core/application/organization-authorization`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/core/application/organization-authorization', () => organizationAuthorizationMock)
 * ```
 */
export const organizationAuthorizationMock = {
  OrganizationMembershipNotFoundError: MockOrganizationMembershipNotFoundError,
  OrganizationDelegationAuthorizationError: MockOrganizationDelegationAuthorizationError,
  requireOrganizationMembership: organizationAuthorizationMockFns.mockRequireOrganizationMembership,
  authorizeOrganizationOperation:
    organizationAuthorizationMockFns.mockAuthorizeOrganizationOperation,
  authorizeOrganizationAuthority:
    organizationAuthorizationMockFns.mockAuthorizeOrganizationAuthority,
  requireAllowedOrganizationPrincipal:
    organizationAuthorizationMockFns.mockRequireAllowedOrganizationPrincipal,
}
