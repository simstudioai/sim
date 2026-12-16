import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createLogger } from '@sim/logger'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'

/**
 * Runs the real-infrastructure test layer (`*.integration.ts`) locally: `bun run test:integration`.
 * Creates and removes its own Postgres and Redis containers, provisions the schema the way CI does,
 * and runs `vitest run --mode integration` in `packages/db`, `apps/sim`, and `apps/realtime` with `TEST_DATABASE_URL`
 * and `TEST_REDIS_URL`; it never reads an application DSN. Each run clones the provisioned database
 * once per Vitest worker (`packages/db/testing/worker-databases.ts`) and runs files in parallel.
 * Set INTEGRATION_DB_PROVISION=migrate to exercise the versioned SQL migration path.
 * Set KNOWLEDGE_SCALE_TEST=true for the opt-in scale suite; its JSON report is saved in tmpdir.
 * Optional positional `apps/sim` Vitest filename filters limit a diagnostic run (and skip
 * `packages/db` and `apps/realtime`); omit them for full validation.
 */
const logger = createLogger('IntegrationTests')
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const container = `sim-integration-test-${generateId()}`
const redisContainer = `${container}-redis`
const database = 'sim_test'
/** Matches the CI integration job's Postgres: one worker's pools can hold about 40 connections. */
const INTEGRATION_MAX_CONNECTIONS = 500
const provision = process.env.INTEGRATION_DB_PROVISION ?? 'push'
if (provision !== 'push' && provision !== 'migrate')
  throw new Error('INTEGRATION_DB_PROVISION must be push or migrate')
const scale = process.env.KNOWLEDGE_SCALE_TEST === 'true'
const searchPerformance = process.env.KNOWLEDGE_SEARCH_PERFORMANCE_TEST === 'true'
const testFilters = process.argv.slice(2)
if (testFilters.some((filter) => filter.startsWith('-')) || (scale && testFilters.length)) {
  throw new Error('Pass only filename filters, and do not combine them with the scale suite')
}
const keepDatabase =
  (scale && process.env.KNOWLEDGE_SCALE_KEEP_DATABASE === 'true') ||
  (process.env.KNOWLEDGE_SEARCH_PERFORMANCE_TEST === 'true' &&
    process.env.KNOWLEDGE_SEARCH_PERFORMANCE_KEEP_DATABASE === 'true')
const scaleReportFile =
  process.env.KNOWLEDGE_SCALE_REPORT_FILE ?? path.join(tmpdir(), `${container}.json`)

function run(
  command: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv; capture?: boolean } = {}
) {
  const result = spawnSync(command, args, {
    cwd: options.cwd ?? root,
    env: options.env ?? process.env,
    encoding: 'utf8',
    stdio: options.capture ? 'pipe' : 'inherit',
  })
  if (result.status !== 0)
    throw new Error(`${command} ${args[0]} failed (${result.status ?? result.error?.message})`)
  return result.stdout?.trim() ?? ''
}

let started = false
let redisStarted = false
try {
  run(
    'docker',
    [
      'run',
      '--rm',
      '--detach',
      ...(scale
        ? ['--shm-size', '3g']
        : searchPerformance
          ? ['--cpus', '2', '--memory', '1g', '--shm-size', '512m']
          : []),
      '--name',
      container,
      '--env',
      'POSTGRES_HOST_AUTH_METHOD=trust',
      '--publish',
      '127.0.0.1::5432',
      process.env.KNOWLEDGE_TEST_POSTGRES_IMAGE ?? 'pgvector/pgvector:pg17',
      // Up to eight workers run files in parallel, each with its own connection pools.
      '-c',
      `max_connections=${INTEGRATION_MAX_CONNECTIONS}`,
      ...(searchPerformance
        ? ['-c', 'shared_buffers=256MB', '-c', 'work_mem=8MB', '-c', 'maintenance_work_mem=256MB']
        : []),
    ],
    { capture: true }
  )
  started = true
  let ready = false
  for (let attempt = 0; attempt < 60; attempt++) {
    /** The image's initialization server accepts Unix sockets before restarting into its final TCP server. */
    const result = spawnSync(
      'docker',
      ['exec', container, 'pg_isready', '-h', '127.0.0.1', '-U', 'postgres'],
      { stdio: 'ignore' }
    )
    if (result.status === 0) {
      ready = true
      break
    }
    await sleep(500)
  }
  if (!ready) throw new Error('Disposable Postgres did not become ready')
  run('docker', ['exec', container, 'createdb', '-U', 'postgres', database])
  run('docker', [
    'exec',
    container,
    'psql',
    '-U',
    'postgres',
    '-d',
    database,
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    'CREATE EXTENSION vector; CREATE EXTENSION btree_gin; CREATE EXTENSION pg_trgm',
  ])
  const endpoint = run('docker', ['port', container, '5432/tcp'], { capture: true })
  if (!/^127\.0\.0\.1:\d+$/.test(endpoint))
    throw new Error('Unexpected disposable Postgres endpoint')
  const databaseUrl = `postgresql://postgres@${endpoint}/${database}`
  if (keepDatabase)
    logger.info('Retaining disposable benchmark database for follow-up measurements', {
      container,
      /** The one worker's clone (`workerTestDatabaseUrl`), which holds the benchmark rows. */
      databaseUrl: `${databaseUrl}_w1`,
    })
  run(
    'docker',
    [
      'run',
      '--rm',
      '--detach',
      '--name',
      redisContainer,
      '--publish',
      '127.0.0.1::6379',
      'redis:8.2-alpine',
      'redis-server',
      '--save',
      '',
      '--appendonly',
      'no',
    ],
    { capture: true }
  )
  redisStarted = true
  let redisReady = false
  for (let attempt = 0; attempt < 60; attempt++) {
    const result = spawnSync('docker', ['exec', redisContainer, 'redis-cli', 'ping'], {
      stdio: 'ignore',
    })
    if (result.status === 0) {
      redisReady = true
      break
    }
    await sleep(500)
  }
  if (!redisReady) throw new Error('Disposable Redis did not become ready')
  const redisEndpoint = run('docker', ['port', redisContainer, '6379/tcp'], { capture: true })
  if (!/^127\.0\.0\.1:\d+$/.test(redisEndpoint))
    throw new Error('Unexpected disposable Redis endpoint')
  const environment = {
    ...process.env,
    DATABASE_URL: databaseUrl,
    MIGRATION_DATABASE_URL: databaseUrl,
    TEST_DATABASE_URL: databaseUrl,
    TEST_REDIS_URL: `redis://${redisEndpoint}/1`,
    ...(scale ? { KNOWLEDGE_SCALE_REPORT_FILE: scaleReportFile } : {}),
    ...(keepDatabase ? { INTEGRATION_KEEP_WORKER_DATABASES: 'true' } : {}),
  }
  run('bun', ['run', `db:${provision}`], { cwd: path.join(root, 'packages/db'), env: environment })
  run(
    'bun',
    [
      'run',
      'test',
      '--mode',
      'integration',
      // A retained benchmark runs on one worker, so its rows are all in that worker's clone.
      ...(keepDatabase ? ['--maxWorkers=1'] : []),
      ...(scale ? ['lib/knowledge/__integration__/scale.integration.ts'] : testFilters),
    ],
    {
      cwd: path.join(root, 'apps/sim'),
      env: environment,
    }
  )
  // The other workspaces would re-clone the worker database a retained benchmark wrote to.
  if (!scale && !keepDatabase && testFilters.length === 0) {
    run('bun', ['run', 'test', '--mode', 'integration'], {
      cwd: path.join(root, 'packages/db'),
      env: environment,
    })
    run('bun', ['run', 'test', '--mode', 'integration'], {
      cwd: path.join(root, 'apps/realtime'),
      env: environment,
    })
  }
  logger.info(
    scale
      ? 'Opt-in knowledge scale measurements passed'
      : testFilters.length > 0
        ? 'Selected disposable integration tests passed'
        : keepDatabase
          ? 'apps/sim integration tests passed; packages/db and apps/realtime skipped to keep the retained database'
          : 'Integration tests passed against disposable PostgreSQL and Redis'
  )
  if (scale) logger.info('Scale query plans and measurements', { reportFile: scaleReportFile })
} finally {
  try {
    if (redisStarted) run('docker', ['stop', redisContainer], { capture: true })
  } finally {
    if (started && !keepDatabase) run('docker', ['stop', container], { capture: true })
  }
}
