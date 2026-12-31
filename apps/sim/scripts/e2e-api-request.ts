import type { APIRequestContext } from '@playwright/test'

/**
 * Asks the server to close the connection after its response. Playwright pools a request
 * context's keep-alive connections, and `next start` on Node 24 closes one idle for 6 s
 * (keepAliveTimeout plus its 1 s buffer): a request sent on it as it closes is reset
 * (read ECONNRESET) before the server reads it. Merge into a `route.fetch` request's headers too,
 * since it shares the context's pool.
 */
export const CLOSE_CONNECTION = { connection: 'close' } as const

type ApiRequestOptions = NonNullable<Parameters<APIRequestContext['fetch']>[1]>

/** A direct API request through `request`'s cookies (its session) that never reuses a connection. */
export function requestOnOwnConnection(
  request: APIRequestContext,
  url: string,
  options: ApiRequestOptions = {}
) {
  return request.fetch(url, { ...options, headers: { ...options.headers, ...CLOSE_CONNECTION } })
}
