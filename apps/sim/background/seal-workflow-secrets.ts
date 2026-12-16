import { resolveDbUrl } from '@sim/db'
import { readEncryptionKey } from '@sim/db/sealed-text'
import {
  isSealingTarget,
  runSealingTarget,
  type SealingTarget,
  type SealingTargetResult,
} from '@sim/db/sealing-targets'
import { createLogger } from '@sim/logger'
import { sealingKeyId } from '@sim/security/encryption'
import { task } from '@trigger.dev/sdk'
import postgres from 'postgres'
import {
  convertSnapshotStateHashes,
  convertWebhookFingerprints,
  type StoredDigestBackfillResult,
} from '@/lib/core/security/stored-digest-backfill'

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

/** Stored hashes rewritten into the form this worker writes; `mode` does not apply to them. */
const DIGEST_TARGETS = {
  webhook_fingerprints: convertWebhookFingerprints,
  snapshot_hashes: convertSnapshotStateHashes,
} as const

type DigestTarget = keyof typeof DIGEST_TARGETS

export type SealWorkflowSecretsTarget = SealingTarget | DigestTarget

export interface SealWorkflowSecretsPayload {
  target: SealWorkflowSecretsTarget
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
   * Resume after this row id: the `lastId` of a run that returned `done: false`. Not taken by
   * `deployment_passwords` or `id_tokens_and_inbox_secrets`, which rerun from the start instead.
   */
  afterId?: string
  /**
   * Must be `sealed-readers-deployed` for any run that writes: the operator confirms every app,
   * realtime and worker deployment reads sealed workflow secrets, as the CLI's
   * `WORKFLOW_SECRET_SEALING_ACK` does.
   */
  acknowledgeReadersDeployed?: string
}

function assertIntegerInRange(name: string, value: number | undefined, min: number, max: number) {
  if (value === undefined) return
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`)
  }
}

function isDigestTarget(target: string): target is DigestTarget {
  return Object.hasOwn(DIGEST_TARGETS, target)
}

/**
 * Hosted Sim's path for every backfill that needs `ENCRYPTION_KEY`: its `migrate` runs without the
 * key, so those script migrations defer there. Seals the secrets of one workflow table (or rolls
 * them back with `unseal`), does the work of 0039/0040/0041 and records them once finished, or
 * rewrites one kind of stored hash into the form this worker writes. Resumable: a run that reaches
 * its time budget or a lock/statement timeout returns `done: false` with the last finished `lastId`;
 * trigger it again with that `afterId`. The two small migration targets, `deployment_passwords`
 * and `id_tokens_and_inbox_secrets`, instead rerun from the start, skipping rows already done. Refuses before connecting when the payload names a key id
 * other than this worker's, refuses `seal` while this worker still writes plaintext
 * (`ENCRYPT_WORKFLOW_SECRETS=false`), and refuses `unseal` while it still seals, since writers
 * would reseal what it opens: turn sealing off on every app, realtime and worker first.
 */
export async function runSealWorkflowSecrets(
  payload: SealWorkflowSecretsPayload
): Promise<SealingTargetResult | (StoredDigestBackfillResult & { keyId: string })> {
  const {
    target,
    mode,
    dryRun,
    expectedKeyId,
    batchSize,
    maxBatchBytes,
    pauseMs,
    afterId,
    acknowledgeReadersDeployed,
  } = payload
  if (mode !== 'seal' && mode !== 'unseal') throw new Error(`Unknown mode ${String(mode)}`)
  if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean')
  if (expectedKeyId !== undefined && typeof expectedKeyId !== 'string') {
    throw new Error('expectedKeyId must be a string')
  }
  if (!dryRun && expectedKeyId === undefined) {
    throw new Error('expectedKeyId is required unless dryRun is true')
  }
  if (afterId !== undefined && typeof afterId !== 'string') {
    throw new Error('afterId must be a string')
  }
  assertIntegerInRange('batchSize', batchSize, 1, MAX_BATCH_SIZE)
  assertIntegerInRange('maxBatchBytes', maxBatchBytes, MIN_BATCH_BYTES, MAX_BATCH_BYTES)
  assertIntegerInRange('pauseMs', pauseMs, 0, MAX_PAUSE_MS)

  const keyId = sealingKeyId(readEncryptionKey())
  if (expectedKeyId !== undefined && expectedKeyId !== keyId) {
    throw new Error(`ENCRYPTION_KEY has key id ${keyId}, not the expected ${expectedKeyId}`)
  }
  const deadline = Date.now() + RUN_BUDGET_MS
  if (
    !dryRun &&
    (mode === 'seal' || isDigestTarget(target)) &&
    acknowledgeReadersDeployed !== READERS_DEPLOYED_ACK
  ) {
    throw new Error(
      `Set acknowledgeReadersDeployed to "${READERS_DEPLOYED_ACK}" only once every app, realtime and worker runs a release that reads sealed workflow secrets`
    )
  }

  /** A hash rewrite converts to whichever form this worker writes, so `mode` does not apply. */
  if (isDigestTarget(target)) {
    const result = await DIGEST_TARGETS[target]({
      dryRun,
      batchSize,
      pauseMs,
      afterId,
      deadline,
      maxBatchBytes,
    })
    logger.info('Stored digest rewrite finished', { target, keyId, ...result })
    return { ...result, keyId }
  }

  if (!isSealingTarget(target)) throw new Error(`Unknown target ${String(target)}`)

  const role = process.env.SIM_DB_ROLE?.trim() || 'web'
  const url = resolveDbUrl('DATABASE_URL', role)
  if (!url) throw new Error('Missing DATABASE_URL environment variable')

  logger.info('Workflow secret sealing started', { target, mode, dryRun, keyId, afterId })
  const sql = postgres(url, {
    max: 1,
    prepare: false,
    connect_timeout: 30,
    idle_timeout: 20,
    onnotice: () => {},
    connection: { application_name: 'sim-workflow-secret-sealing' },
  })
  try {
    const result = await runSealingTarget(sql, target, {
      mode,
      expectedKeyId,
      dryRun,
      batchSize,
      maxBatchBytes,
      pauseMs,
      afterId,
      deadline,
      statementTimeout: STATEMENT_TIMEOUT,
      stopOnTimeout: true,
    })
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
