import { vi } from 'vitest'

/**
 * Controllable mock functions for `@/lib/mothership/request/http`.
 * Response helpers default to returning minimal Response-like objects so
 * handler tests can assert `res.status` and `await res.json()`.
 * `createRequestTracker` returns a stable tracker with `requestId`,
 * `startTime`, and a `getDuration()` that always returns `0`.
 *
 * @example
 * ```ts
 * import { copilotHttpMockFns } from '@sim/testing/mocks/copilot-http.mock'
 *
 * copilotHttpMockFns.mockAuthenticateCopilotRequestSessionOnly.mockResolvedValue({
 *   userId: 'user-1',
 *   isAuthenticated: true,
 * })
 * ```
 */
export const copilotHttpMockFns = {
  mockCreateUnauthorizedResponse: vi.fn(() => ({
    status: 401,
    ok: false,
    json: async () => ({ error: 'Unauthorized' }),
  })),
  mockCreateBadRequestResponse: vi.fn((message: string) => ({
    status: 400,
    ok: false,
    json: async () => ({ error: message }),
  })),
  mockCreateForbiddenResponse: vi.fn((message: string) => ({
    status: 403,
    ok: false,
    json: async () => ({ error: message }),
  })),
  mockCreateNotFoundResponse: vi.fn((message: string) => ({
    status: 404,
    ok: false,
    json: async () => ({ error: message }),
  })),
  mockCreateInternalServerErrorResponse: vi.fn((message: string) => ({
    status: 500,
    ok: false,
    json: async () => ({ error: message }),
  })),
  mockCreateRequestTracker: vi.fn(() => ({
    requestId: 'test-req',
    startTime: 0,
    getDuration: () => 0,
  })),
  mockAuthenticateCopilotRequestSessionOnly: vi.fn(),
  mockCheckInternalApiKey: vi.fn(),
}

/**
 * Static mock module for `@/lib/mothership/request/http`.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/mothership/request/http', () => copilotHttpMock)
 * ```
 */
export const copilotHttpMock = {
  createUnauthorizedResponse: copilotHttpMockFns.mockCreateUnauthorizedResponse,
  createBadRequestResponse: copilotHttpMockFns.mockCreateBadRequestResponse,
  createForbiddenResponse: copilotHttpMockFns.mockCreateForbiddenResponse,
  createNotFoundResponse: copilotHttpMockFns.mockCreateNotFoundResponse,
  createInternalServerErrorResponse: copilotHttpMockFns.mockCreateInternalServerErrorResponse,
  createRequestTracker: copilotHttpMockFns.mockCreateRequestTracker,
  authenticateCopilotRequestSessionOnly:
    copilotHttpMockFns.mockAuthenticateCopilotRequestSessionOnly,
  checkInternalApiKey: copilotHttpMockFns.mockCheckInternalApiKey,
}
