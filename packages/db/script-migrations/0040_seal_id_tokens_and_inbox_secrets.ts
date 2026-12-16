import { deferDuringReaderRollout, MIGRATE_TIME_BUDGET_MS } from '@sim/db/script-migrations/sealing'
import { type ScriptMigration, ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import { accountTokenSealingDisabledReason, readEncryptionKey } from '@sim/db/sealed-text'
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
 * and `mothership_inbox_webhook.secret`. Both columns follow `ENCRYPT_ACCOUNT_TOKENS`, so this
 * defers, unrecorded, while that opts out or no usable key is set; it also defers within the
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

    const disabledReason = accountTokenSealingDisabledReason()
    if (disabledReason) {
      throw new ScriptMigrationDeferred(`sealed text writes are unsealed: ${disabledReason}`)
    }
    await deferDuringReaderRollout(sql)
    const key = readEncryptionKey()
    const deadline = Date.now() + MIGRATE_TIME_BUDGET_MS
    for (const target of [ID_TOKEN_COLUMN, INBOX_SECRET_COLUMN]) {
      const result = await backfillSealedTextColumn(sql, target, {
        mode: 'seal',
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
