import { DB_POOL_PROFILES } from '@sim/db/pool-profiles'
import { createLogger } from '@sim/logger'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { resolveDbUrl } from './connection-url'
import * as schema from './schema'
import { withUtcTimestamps } from './timestamps'
import { instrumentPoolClient } from './tx-tripwire'

const logger = createLogger('Db')

/** Roles a whole process runs as (via SIM_DB_ROLE). */
const PROCESS_ROLES = ['web', 'trigger', 'realtime'] as const

type ProcessDbRole = (typeof PROCESS_ROLES)[number]
type SubProcessDbRole = Exclude<keyof typeof DB_POOL_PROFILES, ProcessDbRole>

const roleEnv = process.env.SIM_DB_ROLE?.trim()
if (roleEnv && !PROCESS_ROLES.includes(roleEnv as ProcessDbRole)) {
  throw new Error(
    `Invalid SIM_DB_ROLE '${roleEnv}' — expected one of ${PROCESS_ROLES.join(', ')} (or unset for web)`
  )
}
const role = (roleEnv as ProcessDbRole) || 'web'
const profile = DB_POOL_PROFILES[role]

const connectionString = resolveDbUrl('DATABASE_URL', role)
if (!connectionString) {
  throw new Error('Missing DATABASE_URL environment variable')
}

/**
 * `fetch_types: false` skips postgres.js's `pg_catalog.pg_type` roundtrip, which it
 * otherwise runs on every new connection before that connection's first query.
 *
 * That roundtrip populates the array type map, which postgres.js uses in BOTH
 * directions, for every array type — not just `text[]`. Disabling it has two
 * consequences on every client built from these options (the primary, the replica,
 * and every `dbFor()` sub-pool):
 *
 * 1. Reads: a raw `db.execute` projecting an array column yields the wire form
 *    `'{a,b}'`, not `['a','b']`. Drizzle-typed selects and `.returning()` are
 *    unaffected — `PgArray.mapFromDriverValue` parses the wire form itself.
 * 2. Writes: a JS array bound as a SINGLE parameter fails at execution with
 *    `22P02 Array value must start with "{"` — there is no serializer to build the
 *    literal, and neither `prepare: false` nor `sql.array()` avoids it. Drizzle-typed
 *    column writes ARE safe (`PgArray.mapToDriverValue` stringifies first), as are
 *    `inArray`/`${jsArray}` in a drizzle `sql` template (both expand to scalar binds).
 *    Raw binds are NOT: never write `sql.param(someArray)`. Pass an expanded list
 *    (`IN ${ids}`) or an explicit `ARRAY[${sql.join(...)}]::text[]` of scalars.
 *
 * Scalar types — including `jsonb`, pgvector, enums and ranges — are unaffected.
 *
 * Note postgres.js's OWN `sql` tag has the opposite semantics: it binds `${array}`
 * as one array parameter. `packages/db/scripts/migrate.ts` deliberately omits
 * `fetch_types` for that reason; see the note there before sharing these options.
 *
 * Pinned by apps/sim/lib/execution/payloads/prune-metadata-sql.test.ts, which renders
 * the real statements and asserts no bind parameter is an array.
 */
const poolOptions = withUtcTimestamps({
  prepare: false,
  // Our own pools only, never a customer's database. Saves a round trip per query; a raw `sql`
  // bind is sent as text from its JavaScript type, so bind booleans as booleans, bytea as a Buffer.
  describe_unsafe: false,
  fetch_types: false,
  idle_timeout: 20,
  connect_timeout: 30,
  onnotice: () => {},
  connection: { application_name: process.env.DB_APP_NAME ?? profile.appName },
})

const postgresClient = instrumentPoolClient(
  postgres(connectionString, { ...poolOptions, max: profile.primaryMax }),
  'db'
)

export const db = drizzle(postgresClient, { schema })

/** Root clients connected to the primary: `db` and every `dbFor()` sub-pool. */
const primaryPoolClients = new WeakSet<object>([db])

/**
 * True for a root client on the primary — `db` or any `dbFor()` sub-pool — and
 * false for a transaction handle or `dbReplica`. A process-wide cache may only
 * serve and store reads made through such a client: a transaction can see its
 * own uncommitted writes, and the replica can lag.
 */
export function isPrimaryPoolClient(executor: object): boolean {
  return primaryPoolClients.has(executor)
}

/**
 * Opt-in read-replica client for reads that tolerate bounded staleness and have
 * no read-your-writes dependency (logs, exports, dashboard aggregations). Never
 * for auth, workflow state, or billing enforcement. Falls back to the primary
 * when `DATABASE_REPLICA_URL` is unset, so call sites never branch.
 */
const replicaUrl = resolveDbUrl('DATABASE_REPLICA_URL', role)
if (replicaUrl && !/^postgres(ql)?:\/\//.test(replicaUrl)) {
  throw new Error(
    'DATABASE_REPLICA_URL is set but is not a postgres:// DSN — fix the URL or unset the variable'
  )
}

export const dbReplica: typeof db = replicaUrl
  ? drizzle(
      instrumentPoolClient(
        postgres(replicaUrl, { ...poolOptions, max: profile.replicaMax }),
        'dbReplica'
      ),
      {
        schema,
      }
    )
  : db

if (!replicaUrl) {
  logger.info('Read replica URL is not configured; analytics reads use the primary', { role })
}

const subPoolClients = new Map<SubProcessDbRole, typeof db>()

/** Which env var the process connection came from — named in dbFor fallback logs. */
const processUrlEnvVar = process.env[`DATABASE_URL_${role.toUpperCase()}`]
  ? `DATABASE_URL_${role.toUpperCase()}`
  : 'DATABASE_URL'

/**
 * Per-workload drizzle client with its own pool, built lazily on first call and
 * cached per role. Unlike the process-wide `db` (selected by `SIM_DB_ROLE`),
 * these are selected per call-site so a workload running inside an existing
 * process — cleanup jobs in the trigger worker, inline execution log writes in
 * the web server — gets its own client connection budget. A separate PgBouncer
 * server pool additionally requires a distinct database/user pool configuration.
 *
 * Resolves `DATABASE_URL_<ROLE>` with fallback to the URL the process itself
 * resolved (`DATABASE_URL_<PROCESSROLE>`, then base `DATABASE_URL`), so an
 * unset sub-pool URL changes nothing about where this process's traffic lands.
 * Always uses the role profile's `appName` — the `DB_APP_NAME` override applies
 * only to the process-wide clients.
 */
export function dbFor(role: SubProcessDbRole): typeof db {
  const existing = subPoolClients.get(role)
  if (existing) return existing

  const keyedEnvVar = `DATABASE_URL_${role.toUpperCase()}`
  const keyedUrl = process.env[keyedEnvVar]
  const url = keyedUrl ?? connectionString
  if (!url) {
    throw new Error('Missing DATABASE_URL environment variable')
  }

  if (keyedUrl) {
    logger.info(`'${role}' pool using dedicated ${keyedEnvVar}`)
  } else {
    logger.info(
      `${keyedEnvVar} not set — '${role}' pool falling back to the process connection (${processUrlEnvVar})`
    )
  }

  const subProfile = DB_POOL_PROFILES[role]
  const client = drizzle(
    instrumentPoolClient(
      postgres(
        url,
        withUtcTimestamps({
          ...poolOptions,
          max: subProfile.primaryMax,
          connection: { application_name: subProfile.appName },
        })
      ),
      role
    ),
    { schema }
  )
  subPoolClients.set(role, client)
  primaryPoolClients.add(client)
  return client
}
