import { existsSync, readFileSync } from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import tls from 'node:tls'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import postgres from 'postgres'
import { ROOT } from './env-files'

export interface PgProbeResult {
  ok: boolean
  error?: string
  pgvectorAvailable?: boolean
  migrations?: { applied: number | null; journal: number | null }
}

function journalMigrationCount(): number | null {
  const journalPath = path.join(ROOT, 'packages/db/migrations/meta/_journal.json')
  if (!existsSync(journalPath)) return null
  const journal = JSON.parse(readFileSync(journalPath, 'utf8')) as { entries: unknown[] }
  return journal.entries.length
}

export async function pgProbe(dsn: string): Promise<PgProbeResult> {
  const sql = postgres(dsn, { max: 1, connect_timeout: 5, onnotice: () => {} })
  try {
    await sql`select 1`
    const vector = await sql`select 1 from pg_available_extensions where name = 'vector'`
    let applied: number | null = null
    try {
      const rows = await sql`select count(*)::int as n from drizzle.__drizzle_migrations`
      applied = rows[0].n as number
    } catch {
      applied = null
    }
    return {
      ok: true,
      pgvectorAvailable: vector.length > 0,
      migrations: { applied, journal: journalMigrationCount() },
    }
  } catch (error) {
    return { ok: false, error: getErrorMessage(error, 'connection failed') }
  } finally {
    await sql.end({ timeout: 1 })
  }
}

/** A RESP command, so an argument holding spaces or quotes reaches Redis unchanged. */
function respCommand(...args: string[]): string {
  return `*${args.length}\r\n${args.map((arg) => `$${Buffer.byteLength(arg)}\r\n${arg}\r\n`).join('')}`
}

export function redisPing(url: string, timeoutMs = 2000): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve) => {
    let parsed: URL
    let username: string
    let password: string
    try {
      parsed = new URL(url)
      // URL keeps credentials percent-encoded; ioredis, which the app connects with, decodes them.
      username = decodeURIComponent(parsed.username)
      password = decodeURIComponent(parsed.password)
    } catch {
      resolve({ ok: false, error: 'invalid REDIS_URL' })
      return
    }
    const port = Number(parsed.port || 6379)
    const secure = parsed.protocol === 'rediss:'
    const socket = secure
      ? tls.connect({
          host: parsed.hostname,
          port,
          servername: process.env.REDIS_TLS_SERVERNAME || parsed.hostname,
        })
      : net.connect({ host: parsed.hostname, port })
    let buffer = ''
    const done = (result: { ok: boolean; error?: string }) => {
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(timeoutMs, () => done({ ok: false, error: 'timeout' }))
    socket.once('error', (error) => done({ ok: false, error: getErrorMessage(error) }))
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      const credentials = username ? [username, password] : [password]
      const auth = password ? respCommand('AUTH', ...credentials) : ''
      socket.write(`${auth}PING\r\n`)
    })
    socket.on('data', (chunk) => {
      buffer += chunk.toString()
      if (buffer.includes('+PONG')) done({ ok: true })
      else if (
        buffer.includes('-ERR') ||
        buffer.includes('-NOAUTH') ||
        buffer.includes('-WRONGPASS')
      )
        done({ ok: false, error: buffer.split('\r\n')[0] })
    })
  })
}

/**
 * The running app's self-check report (`GET /api/cron/self-check`, the one `helm test` runs) with
 * realtime included, or `null` when the app does not answer.
 */
export async function selfCheckReport(
  cronSecret: string,
  timeoutMs = 15_000
): Promise<{ status: number; body: unknown } | null> {
  try {
    const res = await fetch('http://localhost:3000/api/cron/self-check?realtime=1', {
      headers: { authorization: `Bearer ${cronSecret}` },
      signal: AbortSignal.timeout(timeoutMs),
    })
    return { status: res.status, body: await res.json().catch(() => null) }
  } catch {
    return null
  }
}

export async function httpHealth(url: string, timeoutMs = 3000): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    return res.ok
  } catch {
    return false
  }
}

/** Polls a probe until it succeeds or the window elapses. */
export async function waitFor(
  probe: () => Promise<boolean>,
  totalMs: number,
  intervalMs = 2000
): Promise<boolean> {
  const deadline = Date.now() + totalMs
  while (Date.now() < deadline) {
    if (await probe()) return true
    await sleep(intervalMs)
  }
  return probe()
}
