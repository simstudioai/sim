import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/billing/organizations/identity-lock`.
 *
 * Every lock acquirer resolves `undefined` (an instant no-op lock, matching the real
 * `Promise<void>` signatures).
 *
 * @example
 * ```ts
 * import { billingIdentityLockMockFns } from '@sim/testing/mocks/billing-identity-lock.mock'
 *
 * expect(billingIdentityLockMockFns.mockAcquireUserBillingIdentityLock).toHaveBeenCalledWith(tx, 'user-1')
 * ```
 */
export const billingIdentityLockMockFns = {
  mockAcquireUserBillingIdentityLock: vi.fn(
    async (_tx: unknown, _userId: string): Promise<void> => undefined
  ),
  mockAcquireOrganizationMutationLock: vi.fn(
    async (_tx: unknown, _organizationId: string): Promise<void> => undefined
  ),
  mockAcquireSharedOrganizationMutationLock: vi.fn(
    async (_tx: unknown, _organizationId: string): Promise<void> => undefined
  ),
}

/**
 * Static mock module for `@/lib/billing/organizations/identity-lock`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/billing/organizations/identity-lock', () => billingIdentityLockMock)
 * ```
 */
export const billingIdentityLockMock = {
  acquireUserBillingIdentityLock: billingIdentityLockMockFns.mockAcquireUserBillingIdentityLock,
  acquireOrganizationMutationLock: billingIdentityLockMockFns.mockAcquireOrganizationMutationLock,
  acquireSharedOrganizationMutationLock:
    billingIdentityLockMockFns.mockAcquireSharedOrganizationMutationLock,
}
