import { createLogger } from '@sim/logger'
import {
  checkDatabase,
  checkMigrations,
  checkRealtime,
  checkRedis,
} from '@/lib/self-check/infrastructure'
import { errorCode } from '@/lib/self-check/outcome'
import { checkSandbox } from '@/lib/self-check/sandbox'
import type { SelfCheckReport, SelfCheckResult } from '@/lib/self-check/types'

const logger = createLogger('SelfCheck')

/** Starting sandboxes is the expensive part, so repeated calls inside this window reuse it. */
const SANDBOX_RESULT_TTL_MS = 30_000

interface SelfCheckOptions {
  sandbox: boolean
  realtime: boolean
}

const inFlight = new Map<string, Promise<SelfCheckReport>>()
/** The sandbox run in progress, or the last one until its result goes stale. */
let sandboxRun: { checks: Promise<SelfCheckResult[]>; settledAt: number | null } | null = null

function sandboxChecks(): Promise<SelfCheckResult[]> {
  const current = sandboxRun
  if (
    current &&
    (current.settledAt === null || Date.now() - current.settledAt < SANDBOX_RESULT_TTL_MS)
  ) {
    return current.checks
  }
  // checkSandbox reports its own failures; this catches a throw it did not anticipate, so the
  // report says so instead of the route answering 500.
  const checks = checkSandbox().catch((error): SelfCheckResult[] => [
    {
      name: 'sandbox.execution',
      status: 'fail',
      durationMs: 0,
      detail: `error: ${errorCode(error)}`,
    },
  ])
  const entry: { checks: Promise<SelfCheckResult[]>; settledAt: number | null } = {
    checks,
    settledAt: null,
  }
  const settle = () => {
    entry.settledAt = Date.now()
  }
  entry.checks.then(settle, settle)
  sandboxRun = entry
  return entry.checks
}

async function run(options: SelfCheckOptions): Promise<SelfCheckReport> {
  const groups = await Promise.all([
    checkDatabase().then((database) => [database]),
    checkMigrations().then((migrations) => [migrations]),
    checkRedis().then((redis) => [redis]),
    options.realtime
      ? checkRealtime().then((realtime) => [realtime])
      : Promise.resolve<SelfCheckResult[]>([
          { name: 'realtime', status: 'skip', durationMs: 0, detail: 'not requested' },
        ]),
    options.sandbox
      ? sandboxChecks()
      : Promise.resolve<SelfCheckResult[]>([
          { name: 'sandbox.execution', status: 'skip', durationMs: 0, detail: 'not requested' },
        ]),
  ])
  const checks = groups.flat()
  const report = { ok: checks.every((check) => check.status !== 'fail'), checks }
  logger.info('Self-check completed', {
    ok: report.ok,
    failed: checks.filter((check) => check.status === 'fail').map((check) => check.name),
  })
  return report
}

/**
 * Checks that this deployment works end to end: the database is reachable and migrated, Redis
 * answers, and, when asked, realtime is up and a sandbox runs user code confined. Concurrent
 * callers with the same options share one run, so a retrying client never stacks sandbox starts.
 * Every check bounds itself; no caller's request signal governs a run others may be waiting on.
 */
export function runSelfCheck(options: SelfCheckOptions): Promise<SelfCheckReport> {
  const key = `${options.sandbox}:${options.realtime}`
  const existing = inFlight.get(key)
  if (existing) return existing
  const running = run(options).finally(() => inFlight.delete(key))
  inFlight.set(key, running)
  return running
}
