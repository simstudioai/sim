import { createLogger } from '@sim/logger'
import {
  checkDatabase,
  checkMigrations,
  checkMothership,
  checkRealtime,
  checkRedis,
} from '@/lib/self-check/infrastructure'
import { failedWith } from '@/lib/self-check/outcome'
import { checkSandbox } from '@/lib/self-check/sandbox'
import type { SelfCheckReport, SelfCheckResult } from '@/lib/self-check/types'

const logger = createLogger('SelfCheck')

interface SelfCheckOptions {
  sandbox: boolean
  realtime: boolean
  mothership: boolean
}

/** The sandbox run in progress: concurrent callers share it rather than stack sandbox starts. */
let sandboxRun: Promise<SelfCheckResult[]> | null = null

function sandboxChecks(): Promise<SelfCheckResult[]> {
  if (sandboxRun) return sandboxRun
  // checkSandbox reports its own failures; this catches a throw it did not anticipate, so the
  // report says so instead of the route answering 500.
  const running = checkSandbox()
    .catch((error): SelfCheckResult[] => [
      { name: 'sandbox.execution', durationMs: 0, ...failedWith('sandbox.execution', error) },
    ])
    .finally(() => {
      sandboxRun = null
    })
  sandboxRun = running
  return running
}

/**
 * Checks that this deployment works end to end: the database is reachable and migrated, Redis
 * answers, and, when asked, realtime and the Mothership are up and a sandbox runs user code
 * confined. Every check bounds itself; no caller's request signal governs a sandbox run others may be waiting on.
 */
export async function runSelfCheck(options: SelfCheckOptions): Promise<SelfCheckReport> {
  const groups = await Promise.all([
    checkDatabase().then((database) => [database]),
    checkMigrations().then((migrations) => [migrations]),
    checkRedis().then((redis) => [redis]),
    options.realtime
      ? checkRealtime().then((realtime) => [realtime])
      : Promise.resolve<SelfCheckResult[]>([
          { name: 'realtime', status: 'skip', durationMs: 0, detail: 'not requested' },
        ]),
    options.mothership
      ? checkMothership().then((mothership) => [mothership])
      : Promise.resolve<SelfCheckResult[]>([
          { name: 'mothership', status: 'skip', durationMs: 0, detail: 'not requested' },
        ]),
    options.sandbox
      ? sandboxChecks()
      : Promise.resolve<SelfCheckResult[]>([
          { name: 'sandbox.execution', status: 'skip', durationMs: 0, detail: 'not requested' },
        ]),
  ])
  const checks = groups.flat()
  const report = { ok: checks.every((check) => check.status !== 'fail'), checks }
  // At error, so a failure reaches the app log under production's default LOG_LEVEL.
  const failed = checks.filter((check) => check.status === 'fail').map((check) => check.name)
  if (report.ok) logger.info('Self-check completed', { ok: true })
  else logger.error('Self-check found failures', { failed })
  return report
}
