import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/stores/identity-boundary`. `follow` returns an unsubscribe and
 * `sessionEndedElsewhere` returns `false` until a test says otherwise.
 *
 * @example
 * ```ts
 * import { identityBoundaryMockFns } from '@sim/testing/mocks/identity-boundary.mock'
 *
 * identityBoundaryMockFns.mockIsSessionEndedElsewhere.mockReturnValue(true)
 * ```
 */
export const identityBoundaryMockFns = {
  mockAnnounceIdentityBoundary: vi.fn(),
  mockFollowIdentityBoundariesInOtherTabs: vi.fn(() => () => {}),
  mockIsSessionEndedElsewhere: vi.fn(() => false),
}

/**
 * Static mock module for `@/stores/identity-boundary`.
 *
 * @example
 * ```ts
 * vi.mock('@/stores/identity-boundary', () => identityBoundaryMock)
 * ```
 */
export const identityBoundaryMock = {
  announceIdentityBoundary: identityBoundaryMockFns.mockAnnounceIdentityBoundary,
  followIdentityBoundariesInOtherTabs:
    identityBoundaryMockFns.mockFollowIdentityBoundariesInOtherTabs,
  isSessionEndedElsewhere: identityBoundaryMockFns.mockIsSessionEndedElsewhere,
}
