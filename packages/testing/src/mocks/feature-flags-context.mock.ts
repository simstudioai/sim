import { vi } from 'vitest'

/**
 * Controllable mock for `@/lib/core/config/feature-flags-context`. Every flag reads as off
 * unless a test sets `featureFlagsContextMockFns.mockUseFeatureFlag`; the provider renders its
 * children unchanged.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/core/config/feature-flags-context', () => featureFlagsContextMock)
 * featureFlagsContextMockFns.mockUseFeatureFlag.mockImplementation((name) => name === 'x')
 * ```
 */
export const featureFlagsContextMockFns = {
  mockUseFeatureFlag: vi.fn((_name: string): boolean => false),
  mockFeatureFlagsProvider: vi.fn(({ children }: { children: unknown }) => children),
}

export const featureFlagsContextMock = {
  FeatureFlagsProvider: featureFlagsContextMockFns.mockFeatureFlagsProvider,
  useFeatureFlag: featureFlagsContextMockFns.mockUseFeatureFlag,
}
