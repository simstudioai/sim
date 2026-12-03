import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/execution/remote-sandbox/provider`.
 *
 * Default: `mockResolveProvider` returns a fresh `{ id: 'e2b' }` — the provider id every local
 * stub agreed on, with no adapter methods — and `mockGetSandboxProvider(id)` a bare `{ id }`.
 * Give it the methods a test exercises (`create`, `findSessionSandbox`, `stopSessionProcess`,
 * `resolveLifetimeMs`, `dependencyStrategy`, `images`).
 *
 * @example
 * ```ts
 * import { remoteSandboxProviderMockFns } from '@sim/testing/mocks/remote-sandbox-provider.mock'
 *
 * remoteSandboxProviderMockFns.mockResolveProvider.mockReturnValue({
 *   id: 'e2b',
 *   findSessionSandbox: mockFind,
 * })
 * ```
 */
export const remoteSandboxProviderMockFns = {
  mockResolveProvider: vi.fn((): Record<string, unknown> => ({ id: 'e2b' })),
  mockGetSandboxProvider: vi.fn((id: string): Record<string, unknown> | undefined => ({ id })),
}

/**
 * Static mock module for `@/lib/execution/remote-sandbox/provider`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/execution/remote-sandbox/provider', () => remoteSandboxProviderMock)
 * ```
 */
export const remoteSandboxProviderMock = {
  resolveProvider: remoteSandboxProviderMockFns.mockResolveProvider,
  getSandboxProvider: remoteSandboxProviderMockFns.mockGetSandboxProvider,
}
