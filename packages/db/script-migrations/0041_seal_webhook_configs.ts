import { deferDuringReaderRollout, MIGRATE_TIME_BUDGET_MS } from '@sim/db/script-migrations/sealing'
import { type ScriptMigration, ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import { workflowSecretSealingDisabledReason } from '@sim/db/sealed-json'
import { backfillSealedJsonColumn, WORKFLOW_SECRET_TARGETS } from '@sim/db/sealed-json-backfill'
import { readEncryptionKey } from '@sim/db/sealed-text'
import { createLogger } from '@sim/logger'

const logger = createLogger('WebhookConfigSealing', { enabled: true, logLevel: 'INFO' })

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
    const result = await backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.webhook_configs, {
      mode: 'seal',
      key: readEncryptionKey(),
      deadline: Date.now() + MIGRATE_TIME_BUDGET_MS,
      stopOnTimeout: true,
    })
    if (result.foreignKey > 0) {
      logger.warn('Webhook configs sealed under another key were left as they are', result)
    }
    if (!result.done) {
      throw new ScriptMigrationDeferred(
        `webhook config sealing stopped (${result.stoppedBy}); the next run resumes`
      )
    }
    logger.info('Webhook config backfill finished', result)
  },
}
