import { vi } from 'vitest'
import { envMockFns } from './env.mock'
import { createMockRedis } from './redis.mock'

/**
 * Mirrors the real `resolveRedisTlsOptions`: `rediss://` URLs targeting a raw
 * IPv4 host require `REDIS_TLS_SERVERNAME` (cert hostname verification cannot
 * match an IP) and yield a `tls.servername`; DNS hosts and plain `redis://`
 * URLs add no TLS options.
 */
function resolveTlsOptionsImpl(url: string | undefined): { servername: string } | undefined {
  if (!url) return undefined
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'rediss:') return undefined
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(parsed.hostname)) return undefined
  const servername = envMockFns.getEnv('REDIS_TLS_SERVERNAME')
  if (!servername) {
    throw new Error(
      'REDIS_TLS_SERVERNAME must be set when REDIS_URL targets an IP over rediss://. ' +
        'TLS cert hostname verification cannot match an IP — set REDIS_TLS_SERVERNAME ' +
        'to the DNS name the cert was issued for (the ElastiCache primary endpoint).'
    )
  }
  return { servername }
}

/**
 * An ioredis connector that never finishes connecting. The real one would retry a refused connection
 * forever, setting timers in the later test files that share the worker. Queued commands never
 * settle, even after `disconnect()`; mock `ioredis` itself to test a failure.
 */
class NeverConnects {
  connect() {
    return new Promise<never>(() => {})
  }
  disconnect() {}
}

/** The real defaults, plus {@link NeverConnects}. */
function getRedisConnectionDefaultsImpl(url?: string): {
  keepAlive: number
  connectTimeout: number
  disconnectTimeout: number
  enableOfflineQueue: boolean
  Connector: typeof NeverConnects
  tls?: { servername: string }
} {
  const tls = resolveTlsOptionsImpl(url)
  return {
    keepAlive: 1000,
    connectTimeout: 10000,
    disconnectTimeout: 2000,
    enableOfflineQueue: true,
    Connector: NeverConnects,
    ...(tls ? { tls } : {}),
  }
}

const DEFAULT_REDIS_URL = 'redis://localhost:6379'

/**
 * Mirrors the real `describeRedisConnection` for the default mock client: a
 * ready connection to a DNS-named, non-TLS host with no lifecycle history.
 */
function describeRedisConnectionImpl() {
  return {
    status: 'ready',
    clientAgeMs: null,
    readyAgeMs: null,
    msSinceLastPingOk: null,
    connects: 0,
    reconnects: 0,
    errors: 0,
    lastErrorMessage: null,
    hostKind: 'dns' as const,
    tls: false,
    sniOverride: false,
  }
}

/**
 * Controllable mock functions for `@/lib/core/config/redis`.
 * Redis is required, so by default `getConfiguredRedisUrl` returns a local URL
 * and `getRedisClient` returns one {@link createMockRedis} client (the same
 * instance on every call until {@link resetRedisConfigMock} replaces it). Tests
 * that assert on Redis traffic override it with their own client.
 * `acquireLock`/`releaseLock`/`extendLock` default to succeeding (`true`): the
 * lock is acquired, still owned, and released.
 * {@link resetRedisConfigMock} restores the default behaviors.
 *
 * @example
 * ```ts
 * import { redisConfigMockFns } from '@sim/testing/mocks/redis-config.mock'
 *
 * redisConfigMockFns.mockGetRedisClient.mockReturnValue(myFakeRedis)
 * ```
 */
export const redisConfigMockFns = {
  mockGetConfiguredRedisUrl: vi.fn().mockReturnValue(DEFAULT_REDIS_URL),
  mockGetRedisClient: vi.fn().mockReturnValue(createMockRedis()),
  mockGetRedisConnectionDefaults: vi.fn(getRedisConnectionDefaultsImpl),
  mockOnRedisReconnect: vi.fn(),
  mockAcquireLock: vi.fn().mockResolvedValue(true),
  mockReleaseLock: vi.fn().mockResolvedValue(true),
  mockExtendLock: vi.fn().mockResolvedValue(true),
  mockCloseRedisConnection: vi.fn().mockResolvedValue(undefined),
  mockResetForTesting: vi.fn(),
  mockDescribeRedisConnection: vi.fn(describeRedisConnectionImpl),
  mockWarmRedisConnection: vi.fn().mockResolvedValue(false),
  mockSharedReconnectDelayMs: vi.fn().mockReturnValue(1_000),
}

/**
 * Restores every redis-config mock function to its default behavior.
 */
export function resetRedisConfigMock(): void {
  redisConfigMockFns.mockGetConfiguredRedisUrl.mockReset().mockReturnValue(DEFAULT_REDIS_URL)
  redisConfigMockFns.mockGetRedisClient.mockReset().mockReturnValue(createMockRedis())
  redisConfigMockFns.mockGetRedisConnectionDefaults
    .mockReset()
    .mockImplementation(getRedisConnectionDefaultsImpl)
  redisConfigMockFns.mockOnRedisReconnect.mockReset()
  redisConfigMockFns.mockAcquireLock.mockReset().mockResolvedValue(true)
  redisConfigMockFns.mockReleaseLock.mockReset().mockResolvedValue(true)
  redisConfigMockFns.mockExtendLock.mockReset().mockResolvedValue(true)
  redisConfigMockFns.mockCloseRedisConnection.mockReset().mockResolvedValue(undefined)
  redisConfigMockFns.mockResetForTesting.mockReset()
  redisConfigMockFns.mockWarmRedisConnection.mockReset().mockResolvedValue(false)
  redisConfigMockFns.mockSharedReconnectDelayMs.mockReset().mockReturnValue(1_000)
  redisConfigMockFns.mockDescribeRedisConnection
    .mockReset()
    .mockImplementation(describeRedisConnectionImpl)
}

/**
 * Complete mock module for `@/lib/core/config/redis`, installed globally in
 * `apps/sim/vitest.setup.ts`. Every export of the real module is present.
 *
 * @example
 * ```ts
 * vi.mock('@/lib/core/config/redis', () => redisConfigMock)
 * ```
 */
export const redisConfigMock = {
  CONNECT_TIMEOUT_MS: 10_000,
  DISCONNECT_TIMEOUT_MS: 2_000,
  SHARED_COMMAND_TIMEOUT_MS: 5_000,
  getConfiguredRedisUrl: redisConfigMockFns.mockGetConfiguredRedisUrl,
  getRedisClient: redisConfigMockFns.mockGetRedisClient,
  getRedisConnectionDefaults: redisConfigMockFns.mockGetRedisConnectionDefaults,
  onRedisReconnect: redisConfigMockFns.mockOnRedisReconnect,
  acquireLock: redisConfigMockFns.mockAcquireLock,
  releaseLock: redisConfigMockFns.mockReleaseLock,
  extendLock: redisConfigMockFns.mockExtendLock,
  closeRedisConnection: redisConfigMockFns.mockCloseRedisConnection,
  resetForTesting: redisConfigMockFns.mockResetForTesting,
  describeRedisConnection: redisConfigMockFns.mockDescribeRedisConnection,
  warmRedisConnection: redisConfigMockFns.mockWarmRedisConnection,
  sharedReconnectDelayMs: redisConfigMockFns.mockSharedReconnectDelayMs,
}
