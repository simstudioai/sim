/**
 * Every variable the app may open a database connection from: the primary, the per-role and
 * per-pool overrides `@sim/db` resolves, and the replicas. User code must reach none of them.
 */
export const DATABASE_URL_NAMES = [
  'DATABASE_URL',
  'DATABASE_REPLICA_URL',
  'DATABASE_URL_WEB',
  'DATABASE_URL_TRIGGER',
  'DATABASE_URL_REALTIME',
  'DATABASE_URL_CLEANUP',
  'DATABASE_URL_EXEC',
  'DATABASE_URL_BILLING',
  'DATABASE_URL_AUTH',
  'DATABASE_REPLICA_URL_WEB',
  'DATABASE_REPLICA_URL_TRIGGER',
  'DATABASE_REPLICA_URL_REALTIME',
] as const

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
 * The database and Redis endpoints the app is configured with, each once. Hosts stay unresolved:
 * the caller resolves them as the app does, since user code runs in another namespace.
 */
export function dataStoreEndpoints(
  values: Partial<Record<(typeof DATABASE_URL_NAMES)[number] | 'REDIS_URL', string | undefined>>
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
