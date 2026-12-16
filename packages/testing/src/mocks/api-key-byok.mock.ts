import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/api-key/byok`.
 *
 * Defaults: `mockGetBYOKKey` resolves `null` (no workspace or organization key configured),
 * `mockHasHostedModelKey` resolves `true` (the run can get a key for the model), and
 * `mockGetApiKeyWithBYOK` is a bare `vi.fn()`.
 *
 * @example
 * ```ts
 * import { apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
 *
 * apiKeyByokMockFns.mockGetBYOKKey.mockResolvedValue({ apiKey: 'sk-byok', isBYOK: true, scope: 'workspace' })
 * ```
 */
export const apiKeyByokMockFns = {
  mockGetBYOKKey: vi.fn(
    async (
      _workspaceId: string | undefined | null,
      _providerId: string,
      _options?: { signal?: AbortSignal }
    ): Promise<unknown> => null
  ),
  mockHasHostedModelKey: vi.fn(
    async (
      _provider: string,
      _model: string,
      _workspaceId: string,
      _options?: { billingAttribution?: unknown; signal?: AbortSignal }
    ): Promise<boolean> => true
  ),
  mockGetApiKeyWithBYOK: vi.fn(),
}

/** Stand-in for `MissingApiKeyError`, so `instanceof` checks against the mocked module work. */
class MockMissingApiKeyError extends Error {
  constructor(provider: string, model: string, providerName: string = provider) {
    super(`API key is required for ${providerName} ${model}`)
    this.name = 'MissingApiKeyError'
  }
}

/**
 * Static mock module for `@/lib/api-key/byok`. Covers every runtime export.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)
 * ```
 */
export const apiKeyByokMock = {
  getBYOKKey: apiKeyByokMockFns.mockGetBYOKKey,
  hasHostedModelKey: apiKeyByokMockFns.mockHasHostedModelKey,
  getApiKeyWithBYOK: apiKeyByokMockFns.mockGetApiKeyWithBYOK,
  MissingApiKeyError: MockMissingApiKeyError,
}
