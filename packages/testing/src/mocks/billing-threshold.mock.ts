import { vi } from 'vitest'

/**
 * Stand-in for `ThresholdSettlementError` with the real `name`, constructor args, `code`, and
 * `retryable`. `instanceof` checks against the mocked export match it.
 */
export class MockThresholdSettlementError extends Error {
  get retryable(): boolean {
    return this.code !== 'billing_period_elapsed'
  }

  constructor(
    readonly code: string,
    message: string,
    options?: ErrorOptions
  ) {
    super(message, options)
    this.name = 'ThresholdSettlementError'
  }
}

/**
 * Controllable mock functions for `@/lib/billing/threshold-billing`. Both are bare
 * `vi.fn()`, which covers callers that only await the settlement.
 *
 * @example
 * ```ts
 * import { billingThresholdMockFns } from '@sim/testing/mocks/billing-threshold.mock'
 *
 * billingThresholdMockFns.mockCheckAndBillPayerOverageThreshold.mockRejectedValue(new Error('down'))
 * ```
 */
export const billingThresholdMockFns = {
  mockCheckAndBillPayerOverageThreshold: vi.fn(),
  mockCheckAndBillOverageThreshold: vi.fn(),
}

/**
 * Static mock module for `@/lib/billing/threshold-billing`. `ThresholdSettlementError` is
 * {@link MockThresholdSettlementError}.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/billing/threshold-billing', () => billingThresholdMock)
 * ```
 */
export const billingThresholdMock = {
  ThresholdSettlementError: MockThresholdSettlementError,
  checkAndBillPayerOverageThreshold: billingThresholdMockFns.mockCheckAndBillPayerOverageThreshold,
  checkAndBillOverageThreshold: billingThresholdMockFns.mockCheckAndBillOverageThreshold,
}
