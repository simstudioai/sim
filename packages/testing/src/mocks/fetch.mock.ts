import { vi } from 'vitest'

/**
 * The fetch in place when this module loads, before any test stubs it. `data:` URLs never reach
 * the network, so the mock hands them to it: libraries that decode an inlined asset with fetch
 * (ssh2's WebAssembly Poly1305, under a DOM environment) otherwise get an empty body and fail
 * asynchronously after their file has finished.
 */
const realFetch = globalThis.fetch

function isDataUrl(url: string | URL | Request): boolean {
  const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url
  return href.startsWith('data:')
}

/**
 * Type for mock fetch response configuration.
 */
export interface MockFetchResponse {
  status?: number
  statusText?: string
  ok?: boolean
  headers?: Record<string, string>
  json?: any
  text?: string
  body?: any
}

/**
 * Creates a mock fetch function that returns configured responses.
 *
 * @example
 * ```ts
 * const mockFetch = createMockFetch({
 *   json: { data: 'test' },
 *   status: 200
 * })
 * global.fetch = mockFetch
 * ```
 */
export function createMockFetch(defaultResponse: MockFetchResponse = {}) {
  const mockFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if (isDataUrl(url)) return realFetch(url, init)
    return createMockResponse(defaultResponse)
  })

  return mockFn
}

/**
 * Creates a mock Response object.
 */
export function createMockResponse(config: MockFetchResponse = {}): Response {
  const status = config.status ?? 200
  const ok = config.ok ?? (status >= 200 && status < 300)

  return {
    status,
    statusText: config.statusText ?? (ok ? 'OK' : 'Error'),
    ok,
    headers: new Headers(config.headers ?? {}),
    json: vi.fn(async () => config.json ?? {}),
    text: vi.fn(async () => config.text ?? JSON.stringify(config.json ?? {})),
    body: config.body ?? null,
    bodyUsed: false,
    arrayBuffer: vi.fn(async () => new ArrayBuffer(0)),
    blob: vi.fn(async () => new Blob()),
    formData: vi.fn(async () => new FormData()),
    clone: vi.fn(function (this: Response) {
      return createMockResponse(config)
    }),
    redirected: false,
    type: 'basic' as ResponseType,
    url: '',
    bytes: vi.fn(async () => new Uint8Array()),
  } as Response
}

/**
 * Sets up global fetch mock.
 *
 * @example
 * ```ts
 * const mockFetch = setupGlobalFetchMock({ json: { success: true } })
 * // Later...
 * expect(mockFetch).toHaveBeenCalledWith('/api/test', expect.anything())
 * ```
 */
export function setupGlobalFetchMock(defaultResponse?: MockFetchResponse) {
  const mockFetch = createMockFetch(defaultResponse)
  vi.stubGlobal('fetch', mockFetch)
  return mockFetch
}
