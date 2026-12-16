import {
  BATCH_TIMEOUTS,
  deferDuringReaderRollout,
} from '@sim/db/script-migrations/0040_seal_id_tokens_and_inbox_secrets'
import { type ScriptMigration, ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import { workflowSecretSealingDisabledReason } from '@sim/db/sealed-json'
import { backfillSealedJsonColumn, WORKFLOW_SECRET_TARGETS } from '@sim/db/sealed-json-backfill'
import { readEncryptionKey } from '@sim/db/sealed-text'
import { createLogger } from '@sim/logger'
import { sealingKeyId } from '@sim/security/encryption'
import { getPostgresCancellationReason } from '@sim/utils/errors'

const logger = createLogger('WebhookConfigSealing', { enabled: true, logLevel: 'INFO' })

/**
 * How long one `migrate` run spends sealing webhook configs before deferring the rest to the next
 * run, so the backfill never holds up a deploy. The table is small; one run normally finishes.
 */
const MIGRATE_TIME_BUDGET_MS = 60_000

/**
 * During `migrate`: seals the secret keys of every stored webhook provider config. Defers,
 * unrecorded, while workflow secret sealing is off (`ENCRYPT_WORKFLOW_SECRETS=false`, or no usable
 * key), within the reader rollout grace, past its time budget, and when a batch times out on a
 * lock; the next run resumes. The larger workflow tables are sealed by the
 * `seal-workflow-secrets` task instead.
 */
export const sealWebhookConfigsMigration: ScriptMigration = {
  name: '0041_seal_webhook_configs',
  async up(sql) {
    const disabledReason = workflowSecretSealingDisabledReason()
    if (disabledReason) {
      throw new ScriptMigrationDeferred(`workflow secret writes are unsealed: ${disabledReason}`)
    }
    await deferDuringReaderRollout(sql)
    try {
      const result = await backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.webhook_configs, {
        mode: 'seal',
        expectedKeyId: sealingKeyId(readEncryptionKey()),
        deadline: Date.now() + MIGRATE_TIME_BUDGET_MS,
      })
      if (result.foreignKey > 0) {
        logger.warn('Webhook configs sealed under another key were left as they are', result)
      }
      if (!result.done) {
        throw new ScriptMigrationDeferred(
          `webhook config sealing used its ${MIGRATE_TIME_BUDGET_MS / 1000}s budget; the next run resumes`
        )
      }
      logger.info('Webhook config backfill finished', result)
    } catch (error) {
      if (error instanceof ScriptMigrationDeferred) throw error
      const reason = getPostgresCancellationReason(error)
      if (!reason || !BATCH_TIMEOUTS.has(reason)) throw error
      throw new ScriptMigrationDeferred(`a webhook config batch hit its ${reason}`)
    }
  },
}
