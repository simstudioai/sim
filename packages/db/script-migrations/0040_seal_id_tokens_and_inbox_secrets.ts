import { deferDuringReaderRollout, MIGRATE_TIME_BUDGET_MS } from '@sim/db/script-migrations/sealing'
import { type ScriptMigration, ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import { readEncryptionKeyOrNull, UNUSABLE_KEY_REASON } from '@sim/db/sealed-text'
import {
  backfillSealedTextColumn,
  backfillShopifyTenantDomains,
  ID_TOKEN_COLUMN,
  INBOX_SECRET_COLUMN,
} from '@sim/db/sealed-text-backfill'
import { createLogger } from '@sim/logger'
import { isPostgresBatchTimeout } from '@sim/utils/errors'

const logger = createLogger('SealIdTokensAndInboxSecrets', { enabled: true, logLevel: 'INFO' })

/**
 * During `migrate`: records each Shopify install's `tenant_domain`, then seals `account.id_token`
 * and `mothership_inbox_webhook.secret`. Defers, unrecorded, while no usable key is set, within the
 * reader rollout grace, past its time budget, and when a batch times out on a lock, resuming on
 * the next run.
 */
export const sealIdTokensAndInboxSecretsMigration: ScriptMigration = {
  name: '0040_seal_id_tokens_and_inbox_secrets',
  async up(sql) {
    let shopifyDomains: number
    try {
      shopifyDomains = await backfillShopifyTenantDomains(sql)
    } catch (error) {
      if (!isPostgresBatchTimeout(error)) throw error
      throw new ScriptMigrationDeferred(
        'the Shopify tenant domain update hit its lock or statement timeout'
      )
    }
    if (shopifyDomains > 0) logger.info('Shopify tenant domains recorded', { shopifyDomains })

    const key = readEncryptionKeyOrNull()
    if (!key) throw new ScriptMigrationDeferred(UNUSABLE_KEY_REASON)
    await deferDuringReaderRollout(sql)
    const deadline = Date.now() + MIGRATE_TIME_BUDGET_MS
    for (const target of [ID_TOKEN_COLUMN, INBOX_SECRET_COLUMN]) {
      const result = await backfillSealedTextColumn(sql, target, {
        key,
        deadline,
        stopOnTimeout: true,
      })
      if (result.foreignKey > 0) {
        logger.warn('Values sealed under another key were left as they are', {
          ...target,
          ...result,
        })
      }
      if (!result.done) {
        throw new ScriptMigrationDeferred(
          `sealing ${target.table}.${target.column} stopped (${result.stoppedBy}); the next run resumes`
        )
      }
      logger.info('Sealed text backfill finished', { ...target, ...result })
    }
  },
}
