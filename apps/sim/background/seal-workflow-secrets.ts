import { resolveDbUrl } from '@sim/db'
import { workflowSecretSealingDisabledReason } from '@sim/db/sealed-json'
import {
  backfillSealedJsonColumn,
  type SealedJsonBackfillResult,
} from '@sim/db/sealed-json-backfill'
import { readEncryptionKey } from '@sim/db/sealed-text'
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
/** A run stops this long before its `maxDuration` and returns where to resume. */
const RUN_BUDGET_MS = 2.5 * 60 * 60 * 1000

/** Stored hashes rewritten into the form this worker writes; `mode` does not apply to them. */
const DIGEST_TARGETS = {
  webhook_fingerprints: convertWebhookFingerprints,
  snapshot_hashes: convertSnapshotStateHashes,
} as const

export type SealWorkflowSecretsTarget =
  | keyof typeof SEALED_JSON_TARGETS
  | keyof typeof DIGEST_TARGETS

export interface SealWorkflowSecretsPayload {
  target: SealWorkflowSecretsTarget
  mode: 'seal' | 'unseal'
  dryRun: boolean
  /** The key id the fleet logs at startup (`Workflow secret sealing`); must match this worker's. */
  expectedKeyId: string
  batchSize?: number
  pauseMs?: number
  /** Resume after this row id: the `lastId` of a run that returned `done: false`. */
  afterId?: string
}

function assertIntegerInRange(name: string, value: number | undefined, min: number, max: number) {
  if (value === undefined) return
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} must be an integer between ${min} and ${max}`)
  }
}

/**
 * Seals the secrets stored in one workflow table (or rolls them back with `unseal`), or rewrites
 * one kind of stored hash into the form this worker writes. Resumable: a run stops before its
 * time limit and returns `lastId` with `done: false`; trigger it again with that `afterId`.
 * Refuses before connecting when the payload names a key id other than this worker's, and refuses
 * `seal` while this worker's writers still store plaintext (`ENCRYPT_WORKFLOW_SECRETS=false`).
 * An `unseal` (or a hash rewrite back to unkeyed) needs sealing turned off on every process first,
 * or writers reseal what it opens.
 */
export async function runSealWorkflowSecrets(
  payload: SealWorkflowSecretsPayload
): Promise<SealedJsonBackfillResult | StoredDigestBackfillResult> {
  const { target, mode, dryRun, expectedKeyId, batchSize, pauseMs, afterId } = payload
  if (mode !== 'seal' && mode !== 'unseal') throw new Error(`Unknown mode ${String(mode)}`)
  if (typeof dryRun !== 'boolean') throw new Error('dryRun must be a boolean')
  if (typeof expectedKeyId !== 'string') throw new Error('expectedKeyId must be a string')
  if (afterId !== undefined && typeof afterId !== 'string')
    throw new Error('afterId must be a string')
  assertIntegerInRange('batchSize', batchSize, 1, MAX_BATCH_SIZE)
  assertIntegerInRange('pauseMs', pauseMs, 0, MAX_PAUSE_MS)

  const keyId = sealingKeyId(readEncryptionKey())
  if (expectedKeyId !== keyId) {
    throw new Error(`ENCRYPTION_KEY has key id ${keyId}, not the expected ${expectedKeyId}`)
  }
  const disabledReason = workflowSecretSealingDisabledReason()
  if (mode === 'seal' && disabledReason) {
    throw new Error(
      `Refusing to seal: ${disabledReason} on this worker, so writers still store plaintext`
    )
  }
  if (mode === 'unseal' && !disabledReason) {
    throw new Error('Refusing to unseal: this worker still seals workflow secrets on write')
  }
  const deadline = Date.now() + RUN_BUDGET_MS
  const options = { dryRun, batchSize, pauseMs, afterId, deadline }

  if (Object.hasOwn(DIGEST_TARGETS, target)) {
    const result = await DIGEST_TARGETS[target as keyof typeof DIGEST_TARGETS](options)
    logger.info('Stored digest rewrite finished', { target, ...result })
    return result
  }
  if (!Object.hasOwn(SEALED_JSON_TARGETS, target))
    throw new Error(`Unknown target ${String(target)}`)
  const column = SEALED_JSON_TARGETS[target as keyof typeof SEALED_JSON_TARGETS]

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
    const result = await backfillSealedJsonColumn(sql, column, {
      mode,
      expectedKeyId,
      ...options,
    })
    if (result.foreignKey > 0) {
      logger.warn('Rows sealed under another key were left as they are', { target, ...result })
    }
    logger.info('Workflow secret sealing finished', { target, mode, dryRun, ...result })
    return result
  } finally {
    await sql.end({ timeout: 5 })
  }
}

/** Manual-only: never scheduled or dispatched by app code; trigger it from the dashboard or API. */
export const sealWorkflowSecretsTask = task({
  id: 'seal-workflow-secrets',
  machine: 'small-2x',
  maxDuration: 10_800,
  retry: { maxAttempts: 1 },
  queue: {
    name: 'seal-workflow-secrets',
    concurrencyLimit: 1,
  },
  run: (payload: SealWorkflowSecretsPayload) => runSealWorkflowSecrets(payload),
})
