import { resolveDbUrl } from '@sim/db'
import { readEncryptionKey } from '@sim/db/sealed-text'
import {
  isSealingTarget,
  runSealingTarget,
  type SealingTarget,
  sealingRefusal,
} from '@sim/db/sealing-targets'
import { createLogger } from '@sim/logger'
import { sealingKeyId } from '@sim/security/encryption'
import { task } from '@trigger.dev/sdk'
import postgres from 'postgres'
import { convertWebhookFingerprints } from '@/lib/core/security/stored-digest-backfill'

const logger = createLogger('SealWorkflowSecretsTask')

const MAX_BATCH_SIZE = 1000
const MAX_PAUSE_MS = 10_000
const READERS_DEPLOYED_ACK = 'sealed-readers-deployed'
const MIN_BATCH_BYTES = 1024 * 1024
const MAX_BATCH_BYTES = 256 * 1024 * 1024
/** A run stops this long before its `maxDuration` and returns where to resume. */
const RUN_BUDGET_MS = 2.5 * 60 * 60 * 1000
/**
 * A single stored row can run to the low hundreds of MB (a paused run's snapshot), and the write
 * sends it back for its compare-and-set, so a batch gets more time than `migrate` gives one.
 */
const STATEMENT_TIMEOUT = '120s'

/** Rewrites stored webhook fingerprints into the form this worker writes; `mode` does not apply. */
const WEBHOOK_FINGERPRINTS = 'webhook_fingerprints'

type TaskTarget = SealingTarget | typeof WEBHOOK_FINGERPRINTS

/**
 * The order `target: 'all'` runs: the runbook order. Fingerprints follow the webhook configs they
 * cover; live paused runs come before finished ones.
 */
const ALL_TARGETS: readonly TaskTarget[] = [
  'deployment_passwords',
  'id_tokens_and_inbox_secrets',
  'webhook_configs',
  WEBHOOK_FINGERPRINTS,
  'workflow_blocks',
  'deployment_versions',
  'checkpoints',
  'live_paused_executions',
  'paused_executions',
  'execution_snapshots',
]

export interface SealWorkflowSecretsPayload {
  /** One pass, or `all` of them in order (seal only), stopping at the first that does not finish. */
  target: TaskTarget | 'all'
  mode: 'seal' | 'unseal'
  dryRun: boolean
  /**
   * The key id the fleet logs at startup (`Workflow secret sealing`); must match this worker's.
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
   * taken by `deployment_passwords` or `id_tokens_and_inbox_secrets`, which rerun from the start.
   */
  afterId?: string
  /**
   * Must be `sealed-readers-deployed` for any run that writes: the operator confirms every app,
   * realtime and worker deployment reads sealed workflow secrets, as the CLI's
   * `WORKFLOW_SECRET_SEALING_ACK` does.
   */
  acknowledgeReadersDeployed?: string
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
 * key, so 0039/0040/0041 defer there and these passes do their work. Seals one workflow table (or
 * rolls it back with `unseal`), does 0039/0040/0041's work, or rewrites stored webhook fingerprints
 * into the form this worker writes; `all` runs every pass in order. Every pass is idempotent. A run
 * that reaches its time budget or a lock/statement timeout returns `done: false` and `resume`;
 * trigger it again with those. Refuses a key id other than this worker's, `seal` while this worker
 * writes plaintext (`ENCRYPT_WORKFLOW_SECRETS=false`, or `ENCRYPT_ACCOUNT_TOKENS=false` for
 * `id_tokens_and_inbox_secrets`), and `unseal` while it still seals, since writers would reseal
 * what it opens.
 */
export async function runSealWorkflowSecrets(
  payload: SealWorkflowSecretsPayload
): Promise<SealWorkflowSecretsResult> {
  const {
    target,
    mode,
    dryRun,
    expectedKeyId,
    batchSize,
    maxBatchBytes,
    pauseMs,
    from,
    afterId,
    acknowledgeReadersDeployed,
  } = payload
  if (target !== 'all' && !isTaskTarget(target)) throw new Error(`Unknown target ${String(target)}`)
  if (mode !== 'seal' && mode !== 'unseal') throw new Error(`Unknown mode ${String(mode)}`)
  if (target === 'all' && mode !== 'seal') throw new Error('target "all" only seals')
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
  if (
    !dryRun &&
    (mode === 'seal' || target === WEBHOOK_FINGERPRINTS) &&
    acknowledgeReadersDeployed !== READERS_DEPLOYED_ACK
  ) {
    throw new Error(
      `Set acknowledgeReadersDeployed to "${READERS_DEPLOYED_ACK}" only once every app, realtime and worker runs a release that reads sealed workflow secrets`
    )
  }

  const keyId = sealingKeyId(readEncryptionKey())
  const passes =
    target === 'all' ? ALL_TARGETS.slice(ALL_TARGETS.indexOf(from ?? ALL_TARGETS[0])) : [target]
  const firstPass = passes[0]
  /** A pass refused mid-way would fail the run after earlier passes wrote: refuse up front. */
  if (!dryRun) {
    for (const pass of passes) {
      const refused = pass === WEBHOOK_FINGERPRINTS ? null : sealingRefusal(pass, mode)
      if (refused) {
        throw new Error(
          `Refusing to ${mode} ${pass}: ${refused}. Start after it with "from", or fix the setting`
        )
      }
    }
  }
  const deadline = Date.now() + RUN_BUDGET_MS
  const result: SealWorkflowSecretsResult = { keyId, done: true, passes: [] }
  logger.info('Workflow secret sealing started', { target, mode, dryRun, keyId, from, afterId })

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
          mode,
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
    logger.info('Workflow secret sealing finished', { mode, dryRun, ...result })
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
