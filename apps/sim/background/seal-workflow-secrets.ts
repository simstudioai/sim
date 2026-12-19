import { resolveDbUrl } from '@sim/db'
import { readEncryptionKey } from '@sim/db/sealed-text'
import {
  isSealingTarget,
  runSealingTarget,
  SEALING_TARGETS,
  type SealingTarget,
} from '@sim/db/sealing-targets'
import { createLogger } from '@sim/logger'
import { sealingKeyId } from '@sim/security/encryption'
import { task } from '@trigger.dev/sdk'
import postgres from 'postgres'
import { convertWebhookFingerprints } from '@/lib/core/security/stored-digest-backfill'

const logger = createLogger('SealWorkflowSecretsTask')

const MAX_BATCH_SIZE = 1000
const MAX_PAUSE_MS = 10_000
const MIN_BATCH_BYTES = 1024 * 1024
const MAX_BATCH_BYTES = 256 * 1024 * 1024
/** A run stops this long before its `maxDuration` and returns where to resume. */
const RUN_BUDGET_MS = 2.5 * 60 * 60 * 1000
/**
 * A single stored row can run to the low hundreds of MB (a paused run's snapshot), and the write
 * sends it back for its compare-and-set, so a batch gets more time than `migrate` gives one.
 */
const STATEMENT_TIMEOUT = '120s'

/** Rewrites stored webhook fingerprints into the form this worker writes. */
const WEBHOOK_FINGERPRINTS = 'webhook_fingerprints'

type TaskTarget = SealingTarget | typeof WEBHOOK_FINGERPRINTS

/** The order `target: 'all'` runs: every sealing pass, fingerprints after the configs they cover. */
const ALL_TARGETS: readonly TaskTarget[] = SEALING_TARGETS.flatMap((target): TaskTarget[] =>
  target === 'webhook_configs' ? [target, WEBHOOK_FINGERPRINTS] : [target]
)

export interface SealWorkflowSecretsPayload {
  /** One pass, or `all` of them in order, stopping at the first that does not finish. */
  target: TaskTarget | 'all'
  dryRun: boolean
  /**
   * The key id the fleet logs at startup (`Secret sealing`); must match this worker's.
   * Optional for a dry run, whose result reports the worker's key id.
   */
  expectedKeyId?: string
  batchSize?: number
  /** Most stored (compressed) bytes one batch reads (default 8 MB); a larger row is read alone. */
  maxBatchBytes?: number
  pauseMs?: number
  /**
   * With `all`, the pass to start from: the `resume.from` of a run that did not finish. Earlier
   * passes are skipped.
   */
  from?: TaskTarget
  /**
   * Resume after this row id: the `lastId` (or `resume.afterId`) of a run that did not finish. Not
   * taken by the text passes, which rerun from the start.
   */
  afterId?: string
}

/** One pass's outcome. `pending` counts what a dry run would change (or a real run did). */
interface PassResult {
  target: TaskTarget
  done: boolean
  pending: number
  lastId?: string
  stoppedBy?: string
  counts: Record<string, unknown>
}

export interface SealWorkflowSecretsResult {
  keyId: string
  done: boolean
  passes: PassResult[]
  /** Where to trigger again from when `done` is false: `from` and `afterId` for the next payload. */
  resume?: { from: TaskTarget; afterId?: string }
}

function assertIntegerInRange(name: string, value: number | undefined, min: number, max: number) {
  if (value === undefined) return
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`)
  }
}

function isTaskTarget(target: string): target is TaskTarget {
  return target === WEBHOOK_FINGERPRINTS || isSealingTarget(target)
}

/**
 * Hosted Sim's path for every backfill that needs `ENCRYPTION_KEY`: its `migrate` runs without the
 * key, so the sealing script migrations defer there and these passes do their work. Seals one
 * column, or rewrites stored webhook fingerprints into the form this worker writes; `all` runs every
 * pass in order. Every pass is idempotent. A run that reaches its time budget or a lock/statement
 * timeout returns `done: false` and `resume`; trigger it again with those. Refuses a key id other
 * than this worker's.
 */
export async function runSealWorkflowSecrets(
  payload: SealWorkflowSecretsPayload
): Promise<SealWorkflowSecretsResult> {
  const { target, dryRun, expectedKeyId, batchSize, maxBatchBytes, pauseMs, from, afterId } =
    payload
  if (target !== 'all' && !isTaskTarget(target)) throw new Error(`Unknown target ${String(target)}`)
  if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean')
  if (expectedKeyId !== undefined && typeof expectedKeyId !== 'string') {
    throw new Error('expectedKeyId must be a string')
  }
  if (!dryRun && expectedKeyId === undefined) {
    throw new Error('expectedKeyId is required unless dryRun is true')
  }
  if (from !== undefined && (target !== 'all' || !ALL_TARGETS.includes(from))) {
    throw new Error('from names a pass, and only with target "all"')
  }
  if (afterId !== undefined && typeof afterId !== 'string') {
    throw new Error('afterId must be a string')
  }
  assertIntegerInRange('batchSize', batchSize, 1, MAX_BATCH_SIZE)
  assertIntegerInRange('maxBatchBytes', maxBatchBytes, MIN_BATCH_BYTES, MAX_BATCH_BYTES)
  assertIntegerInRange('pauseMs', pauseMs, 0, MAX_PAUSE_MS)

  const keyId = sealingKeyId(readEncryptionKey())
  const passes =
    target === 'all' ? ALL_TARGETS.slice(ALL_TARGETS.indexOf(from ?? ALL_TARGETS[0])) : [target]
  const firstPass = passes[0]
  const deadline = Date.now() + RUN_BUDGET_MS
  const result: SealWorkflowSecretsResult = { keyId, done: true, passes: [] }
  logger.info('Secret sealing started', { target, dryRun, keyId, from, afterId })

  const role = process.env.SIM_DB_ROLE?.trim() || 'web'
  const url = resolveDbUrl('DATABASE_URL', role)
  if (!url) throw new Error('Missing DATABASE_URL environment variable')
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    connect_timeout: 30,
    idle_timeout: 20,
    onnotice: () => {},
    connection: { application_name: 'sim-workflow-secret-sealing' },
  })
  try {
    for (const pass of passes) {
      const passAfterId = pass === firstPass ? afterId : undefined
      let passResult: PassResult
      if (pass === WEBHOOK_FINGERPRINTS) {
        if (expectedKeyId !== undefined && expectedKeyId !== keyId) {
          throw new Error(`ENCRYPTION_KEY has key id ${keyId}, not the expected ${expectedKeyId}`)
        }
        const { done, pending, lastId, stoppedBy, ...counts } = await convertWebhookFingerprints({
          dryRun,
          batchSize,
          pauseMs,
          afterId: passAfterId,
          deadline,
        })
        passResult = { target: pass, done, pending, lastId, stoppedBy, counts }
      } else {
        passResult = await runSealingTarget(sql, pass, {
          expectedKeyId,
          dryRun,
          batchSize,
          maxBatchBytes,
          pauseMs,
          afterId: passAfterId,
          deadline,
          statementTimeout: STATEMENT_TIMEOUT,
          stopOnTimeout: true,
        })
      }
      result.passes.push(passResult)
      if (!passResult.done) {
        result.done = false
        result.resume = { from: pass, afterId: passResult.lastId }
        break
      }
    }
    logger.info('Secret sealing finished', { dryRun, ...result })
    return result
  } finally {
    await sql.end({ timeout: 5 })
  }
}

/**
 * Manual-only: never scheduled or dispatched by app code; trigger it from the dashboard or API.
 * `large-1x` because one paused run's snapshot can be over a hundred MB of JSON, held several times
 * over while it is parsed, sealed and re-serialized.
 */
export const sealWorkflowSecretsTask = task({
  id: 'seal-workflow-secrets',
  machine: 'large-1x',
  maxDuration: 10_800,
  retry: { maxAttempts: 1 },
  queue: {
    name: 'seal-workflow-secrets',
    concurrencyLimit: 1,
  },
  run: (payload: SealWorkflowSecretsPayload) => runSealWorkflowSecrets(payload),
})
