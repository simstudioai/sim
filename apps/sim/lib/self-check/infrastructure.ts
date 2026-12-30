import { db } from '@sim/db'
import journal from '@sim/db/migrations/meta/_journal.json'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { stripTrailingSlashes } from '@sim/utils/string'
import { sql } from 'drizzle-orm'
import { env } from '@/lib/core/config/env'
import { getRedisClient } from '@/lib/core/config/redis'
import { getSocketServerUrl } from '@/lib/core/utils/urls'
import { SIM_AGENT_API_URL } from '@/lib/mothership/constants'
import { timed, untilAborted } from '@/lib/self-check/outcome'
import type { SelfCheckResult } from '@/lib/self-check/types'

const DATABASE_TIMEOUT_MS = 5_000
const REDIS_TIMEOUT_MS = 5_000
const HEALTH_TIMEOUT_MS = 5_000

/** PostgreSQL's insufficient_privilege: the app's role may not read Drizzle's bookkeeping. */
const PG_INSUFFICIENT_PRIVILEGE = '42501'

export function checkDatabase(): Promise<SelfCheckResult> {
  return timed('database', async () => {
    await untilAborted(db.execute(sql`select 1`), AbortSignal.timeout(DATABASE_TIMEOUT_MS))
    return { status: 'pass', detail: 'connected' }
  })
}

/**
 * Compares the newest migration this build ships with the newest one applied. Drizzle records
 * each applied migration's journal `when` as `created_at`, so the two maxima line up exactly.
 */
export function checkMigrations(): Promise<SelfCheckResult> {
  return timed('migrations', async () => {
    const expected = Math.max(...journal.entries.map((entry) => entry.when))
    let applied: number
    try {
      const [row] = await untilAborted(
        db.execute<{ latest: string | number | null }>(
          sql`select max(created_at) as latest from drizzle.__drizzle_migrations`
        ),
        AbortSignal.timeout(DATABASE_TIMEOUT_MS)
      )
      applied = Number(row?.latest ?? 0)
    } catch (error) {
      if (getPostgresErrorCode(error) === PG_INSUFFICIENT_PRIVILEGE) {
        return { status: 'warn', detail: 'cannot read the migrations table: 42501' }
      }
      throw error
    }
    if (applied < expected) return { status: 'fail', detail: 'database is behind this build' }
    if (applied > expected) return { status: 'warn', detail: 'database is ahead of this build' }
    return { status: 'pass', detail: 'up to date' }
  })
}

export function checkRedis(): Promise<SelfCheckResult> {
  return timed('redis', async () => {
    // Redis is required: the app refuses to start without it, so an unset URL is a failure.
    if (!env.REDIS_URL) return { status: 'fail', detail: 'REDIS_URL is not set' }
    await untilAborted(getRedisClient().ping(), AbortSignal.timeout(REDIS_TIMEOUT_MS))
    return { status: 'pass', detail: 'ping answered' }
  })
}

/** Any answer but a 2xx fails; the body is discarded, since the report carries no remote content. */
function checkHealth(
  name: 'realtime' | 'mothership',
  origin: string,
  path: string
): Promise<SelfCheckResult> {
  return timed(name, async () => {
    const response = await fetch(`${stripTrailingSlashes(origin)}${path}`, {
      signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS),
    })
    await response.body?.cancel()
    return response.ok
      ? { status: 'pass', detail: 'health answered' }
      : { status: 'fail', detail: `health returned ${response.status}` }
  })
}

export function checkRealtime(): Promise<SelfCheckResult> {
  return checkHealth('realtime', getSocketServerUrl(), '/health')
}

/** The Mothership listens only after its license validates and its migrations apply. */
export function checkMothership(): Promise<SelfCheckResult> {
  if (!/^https?:\/\//i.test(SIM_AGENT_API_URL)) {
    return timed('mothership', async () => ({
      status: 'fail',
      detail: 'SIM_AGENT_API_URL must start with http:// or https://',
    }))
  }
  return checkHealth('mothership', SIM_AGENT_API_URL, '/healthz')
}
