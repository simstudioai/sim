/**
 * Environment contract for the real-infrastructure test layer (`*.integration.ts`).
 *
 * `TEST_DATABASE_URL` names a disposable PostgreSQL database and `TEST_REDIS_URL` a disposable
 * Redis (optional locally, required in CI). Both must use a loopback host, and the database name
 * must contain a `test` segment (`sim_test`, `sim_test_knowledge`, `sim_workflow_test`), so a stray
 * shell variable can never point destructive fixtures at a real database. Every integration run's
 * setup file calls these readers before any suite loads.
 *
 * Files run in parallel, one Vitest worker per core. `TEST_DATABASE_URL` names the provisioned
 * template: each worker runs against its own clone of it and its own Redis database
 * (`isolateIntegrationWorker`), so a file only ever shares state with the files that ran
 * before it on the same worker.
 */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
const DISPOSABLE_DATABASE_NAME = /(^|_)test(_|$)/

/** Rejects a PostgreSQL URL that is not a loopback, disposable test database. */
export function assertDisposableTestDatabaseUrl(value: string): URL {
  const url = new URL(value)
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) {
    throw new Error('TEST_DATABASE_URL must be a postgres:// or postgresql:// URL')
  }
  if (!LOOPBACK_HOSTS.has(url.hostname)) {
    throw new Error('TEST_DATABASE_URL must use a loopback host (localhost, 127.0.0.1, [::1])')
  }
  const database = decodeURIComponent(url.pathname.slice(1))
  if (!DISPOSABLE_DATABASE_NAME.test(database)) {
    throw new Error(
      `TEST_DATABASE_URL must name a disposable database with a "test" segment, got "${database}"`
    )
  }
  return url
}

/** Returns the validated `TEST_DATABASE_URL`, failing loudly when it is missing. */
export function readTestDatabaseUrl(): string {
  const value = process.env.TEST_DATABASE_URL
  if (!value) {
    throw new Error('Set TEST_DATABASE_URL to a disposable local PostgreSQL test database')
  }
  assertDisposableTestDatabaseUrl(value)
  return value
}

/**
 * Deletes every inherited database URL. `@sim/db` prefers a role-specific `DATABASE_URL_<ROLE>`
 * over `DATABASE_URL`, so one left in the shell would bypass the test database.
 */
export function clearInheritedDatabaseUrls(): void {
  for (const key of Object.keys(process.env)) {
    if (
      key.startsWith('DATABASE_URL') ||
      key.startsWith('DATABASE_REPLICA_URL') ||
      key === 'MIGRATION_DATABASE_URL'
    ) {
      delete process.env[key]
    }
  }
}

/**
 * The database Vitest worker `poolId` (1..maxWorkers) runs against: `<base>_w<poolId>`, a clone of
 * the provisioned `TEST_DATABASE_URL` database that `testing/worker-databases.ts` makes before any
 * worker starts. The clone keeps the base name's `test` segment and passes the same checks.
 */
export function workerTestDatabaseUrl(baseUrl: string, poolId: number): string {
  const url = assertDisposableTestDatabaseUrl(baseUrl)
  const base = decodeURIComponent(url.pathname.slice(1))
  url.pathname = `/${encodeURIComponent(`${base}_w${poolId}`)}`
  assertDisposableTestDatabaseUrl(url.toString())
  return url.toString()
}

/**
 * The Redis database Vitest worker `poolId` uses: `TEST_REDIS_URL` selects the first one, and
 * worker N gets the index N-1 above it (`/1` gives workers 1..8 the databases 1..8). Keys are
 * scoped per database, so one worker's `FLUSHDB` never reaches another's; pub/sub channels are
 * not, so a subscriber must filter what it hears by its own IDs. The server needs enough databases
 * (Redis defaults to 16): a missing one fails the worker's first command.
 */
function workerTestRedisUrl(baseUrl: string, poolId: number): string {
  const url = new URL(baseUrl)
  const first = Number(url.pathname.slice(1) || '0')
  if (!Number.isSafeInteger(first) || first < 0) {
    throw new Error(`TEST_REDIS_URL must select a numeric database, got "${url.pathname}"`)
  }
  url.pathname = `/${first + poolId - 1}`
  return url.toString()
}

/**
 * Points this Vitest worker's `TEST_DATABASE_URL` and `TEST_REDIS_URL` at its own database clone
 * and Redis database, so integration files run in parallel without sharing state. Every
 * integration setup file calls this first; everything after it, including a child process a suite
 * spawns with `process.env`, sees only the worker's URLs.
 */
export function isolateIntegrationWorker(): void {
  const poolId = Number(process.env.VITEST_POOL_ID)
  if (!Number.isSafeInteger(poolId) || poolId < 1) {
    throw new Error('Integration setup must run inside a Vitest worker (VITEST_POOL_ID is unset)')
  }
  process.env.TEST_DATABASE_URL = workerTestDatabaseUrl(readTestDatabaseUrl(), poolId)
  process.env.TEST_REDIS_URL = workerTestRedisUrl(readTestRedisUrl(), poolId)
}

/**
 * Returns the validated `TEST_REDIS_URL`, and throws when it is missing: Redis is required, so
 * every integration run needs a disposable one.
 *
 * Any query string is rejected, not just `username`/`password` params: Redis clients read
 * connection options (credentials, TLS, sentinels) from it, so an allowlist would have to track
 * each client's option set, and a local disposable Redis never needs one.
 */
export function readTestRedisUrl(): string {
  const value = process.env.TEST_REDIS_URL
  if (!value) {
    throw new Error(
      'Set TEST_REDIS_URL: Redis is required. `bun run test:integration` provisions a disposable one.'
    )
  }
  const url = new URL(value)
  if (
    url.protocol !== 'redis:' ||
    !LOOPBACK_HOSTS.has(url.hostname) ||
    url.username ||
    url.password ||
    url.search
  ) {
    throw new Error(
      'TEST_REDIS_URL must be a credential-free redis:// URL on a loopback host with no query string'
    )
  }
  return value
}
