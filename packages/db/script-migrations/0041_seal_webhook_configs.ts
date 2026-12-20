import { deferDuringReaderRollout, MIGRATE_TIME_BUDGET_MS } from '@sim/db/script-migrations/sealing'
import { type ScriptMigration, ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import { backfillSealedJsonColumn, WORKFLOW_SECRET_TARGETS } from '@sim/db/sealed-json-backfill'
import { readEncryptionKeyOrNull, UNUSABLE_KEY_REASON } from '@sim/db/sealed-text'
import { createLogger } from '@sim/logger'

const logger = createLogger('WebhookConfigSealing', { enabled: true, logLevel: 'INFO' })

/**
 * During `migrate`: seals the secret keys of every stored webhook provider config. Defers,
 * unrecorded, while no usable key is set, within the reader rollout grace, past its time budget,
 * and when a batch times out on a lock; the next run resumes. The larger workflow tables are
 * sealed by the `seal-workflow-secrets` task instead.
 */
export const sealWebhookConfigsMigration: ScriptMigration = {
  name: '0041_seal_webhook_configs',
  async up(sql) {
    const key = readEncryptionKeyOrNull()
    if (!key) throw new ScriptMigrationDeferred(UNUSABLE_KEY_REASON)
    await deferDuringReaderRollout(sql)
    const result = await backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.webhook_configs, {
      key,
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
