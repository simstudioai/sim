import { DB_POOL_PROFILES } from '@sim/db/pool-profiles'

/** Roles a whole process runs as (`SIM_DB_ROLE`); only these read a role-keyed replica URL. */
const PROCESS_ROLES = ['web', 'trigger', 'realtime'] as const

/**
 * Every variable `@sim/db` may open a connection from, derived as it derives them: the primary
 * and replica, `DATABASE_URL_<ROLE>` for every pool profile, and `DATABASE_REPLICA_URL_<ROLE>` for
 * the process roles. A new pool profile is covered without touching this file.
 */
const DATABASE_URL_NAMES = [
  'DATABASE_URL',
  'DATABASE_REPLICA_URL',
  ...Object.keys(DB_POOL_PROFILES).map((role) => `DATABASE_URL_${role.toUpperCase()}`),
  ...PROCESS_ROLES.map((role) => `DATABASE_REPLICA_URL_${role.toUpperCase()}`),
]

const DEFAULT_PORTS = { database: 5432, redis: 6379 } as const

interface DataStoreEndpoint {
  kind: keyof typeof DEFAULT_PORTS
  host: string
  port: number
}

function endpoint(
  kind: DataStoreEndpoint['kind'],
  url: string | undefined
): DataStoreEndpoint | null {
  if (!url) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '')
  if (!host) return null
  return { kind, host, port: Number(parsed.port) || DEFAULT_PORTS[kind] }
}

/**
 * The database and Redis endpoints the app is configured with, each once, read from the same
 * process environment `@sim/db` reads. Hosts stay unresolved:
 * the caller resolves them as the app does, since user code runs in another namespace.
 */
export function dataStoreEndpoints(
  values: Readonly<Record<string, string | undefined>>
): DataStoreEndpoint[] {
  const found = [
    ...DATABASE_URL_NAMES.map((name) => endpoint('database', values[name])),
    endpoint('redis', values.REDIS_URL),
  ]
  const seen = new Set<string>()
  return found.filter((entry): entry is DataStoreEndpoint => {
    if (!entry) return false
    const key = `${entry.kind}:${entry.host}:${entry.port}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}
