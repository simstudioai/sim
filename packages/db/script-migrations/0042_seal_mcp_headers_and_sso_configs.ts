import {
  deferDuringReaderRollout,
  MIGRATE_TIME_BUDGET_MS,
  SEALED_MCP_SSO_READER_RELEASE_MIGRATION,
} from '@sim/db/script-migrations/sealing'
import { type ScriptMigration, ScriptMigrationDeferred } from '@sim/db/script-migrations/types'
import { backfillSealedJsonColumn, WORKFLOW_SECRET_TARGETS } from '@sim/db/sealed-json-backfill'
import { readEncryptionKeyOrNull, UNUSABLE_KEY_REASON } from '@sim/db/sealed-text'
import { backfillSealedTextColumn, OIDC_CONFIG_COLUMN } from '@sim/db/sealed-text-backfill'
import { createLogger } from '@sim/logger'

const logger = createLogger('SealMcpHeadersAndSsoConfigs', { enabled: true, logLevel: 'INFO' })

/**
 * During `migrate`: seals `sso_provider.oidc_config` and the header values of every MCP server.
 * Defers, unrecorded, while no usable key is set, within the rollout grace after an upgrade from a
 * release that cannot read them, past its time budget, and when a batch times out on a lock; the
 * next run resumes.
 */
export const sealMcpHeadersAndSsoConfigsMigration: ScriptMigration = {
  name: '0042_seal_mcp_headers_and_sso_configs',
  async up(sql) {
    const key = readEncryptionKeyOrNull()
    if (!key) throw new ScriptMigrationDeferred(UNUSABLE_KEY_REASON)
    await deferDuringReaderRollout(sql, SEALED_MCP_SSO_READER_RELEASE_MIGRATION)
    const deadline = Date.now() + MIGRATE_TIME_BUDGET_MS

    const oidc = await backfillSealedTextColumn(sql, OIDC_CONFIG_COLUMN, {
      key,
      deadline,
      stopOnTimeout: true,
    })
    if (!oidc.done) {
      throw new ScriptMigrationDeferred(
        `sealing SSO OIDC configs stopped (${oidc.stoppedBy}); the next run resumes`
      )
    }
    const headers = await backfillSealedJsonColumn(sql, WORKFLOW_SECRET_TARGETS.mcp_headers, {
      key,
      deadline,
      stopOnTimeout: true,
    })
    if (!headers.done) {
      throw new ScriptMigrationDeferred(
        `sealing MCP headers stopped (${headers.stoppedBy}); the next run resumes`
      )
    }
    if (oidc.foreignKey + headers.foreignKey > 0) {
      logger.warn('Values sealed under another key were left as they are', { oidc, headers })
    }
    logger.info('MCP header and SSO config backfill finished', { oidc, headers })
  },
}
