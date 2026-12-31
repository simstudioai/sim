import { reconcileOAuthProviderLifecycleMigration } from '@sim/db/script-migrations/0012_reconcile_oauth_provider_lifecycle'
import { backfillLegacyKnowledgeBaseWorkspacesMigration } from '@sim/db/script-migrations/0013_backfill_legacy_knowledge_base_workspaces'
import { requireKnowledgeBaseOwnerMigration } from '@sim/db/script-migrations/0014_require_knowledge_base_owner'
import { backfillSearchVectorsMigration } from '@sim/db/script-migrations/0016_backfill_search_vectors'
import { indexSearchDocumentsMigration } from '@sim/db/script-migrations/0017_index_search_documents'
import { repairWorkspaceFileContentRevisionMigration } from '@sim/db/script-migrations/0018_repair_workspace_file_content_revision'
import { projectionSourceAclBackfillMigration } from '@sim/db/script-migrations/0022_projection_source_acl_backfill'
import { projectionAclSkipUnfilledMigration } from '@sim/db/script-migrations/0023_projection_acl_skip_unfilled'
import { knowledgeProjectionAsyncMigration } from '@sim/db/script-migrations/0024_knowledge_projection_async'
import { userTableSchemaForWriteMigration } from '@sim/db/script-migrations/0026_user_table_schema_for_write'
import { retireKeywordWritersMigration } from '@sim/db/script-migrations/0030_retire_keyword_writers'
import { dropKeywordTinMigration } from '@sim/db/script-migrations/0031_drop_keyword_tin'
import { projectMembershipMigration } from '@sim/db/script-migrations/0032_project_membership'
import { validateFileOwnershipMigration } from '@sim/db/script-migrations/0033_validate_file_ownership'
import { backfillPublicShareEntitiesMigration } from '@sim/db/script-migrations/0034_backfill_public_share_entities'
import { validateFileWorkspaceBindingMigration } from '@sim/db/script-migrations/0035_validate_file_workspace_binding'
import { archiveLegacyScheduledJobsMigration } from '@sim/db/script-migrations/0036_archive_legacy_scheduled_jobs'
import { sealAccountTokensMigration } from '@sim/db/script-migrations/0037_seal_account_tokens'
import { backfillIssuedSubscriptionOffersMigration } from '@sim/db/script-migrations/0038_backfill_issued_subscription_offers'
import { encryptLegacyDeploymentPasswordsMigration } from '@sim/db/script-migrations/0039_encrypt_legacy_deployment_passwords'
import { sealIdTokensAndInboxSecretsMigration } from '@sim/db/script-migrations/0040_seal_id_tokens_and_inbox_secrets'
import { sealWebhookConfigsMigration } from '@sim/db/script-migrations/0041_seal_webhook_configs'
import { sealMcpHeadersAndSsoConfigsMigration } from '@sim/db/script-migrations/0042_seal_mcp_headers_and_sso_configs'
import { fillAuditOrganizationsMigration } from '@sim/db/script-migrations/0043_fill_audit_organizations'
import { markStandInWorkflowOwnersMigration } from '@sim/db/script-migrations/0044_mark_stand_in_workflow_owners'
import { createLogger } from '@sim/logger'
import type { Sql } from 'postgres'
import { backfillTableOrderKeys } from './0001_backfill_table_order_keys'
import { backfillPausedBillingAttribution } from './0002_backfill_paused_billing_attribution'
import { backfillWorkspaceStorageUsage } from './0003_backfill_workspace_storage_usage'
import { backfillForkKnowledgeBaseFileOwnership } from './0004_backfill_fork_kb_file_ownership'
import { repairUnknownTableRowProvenance } from './0005_repair_unknown_table_row_provenance'
import { repairUnknownTableRowProvenanceSecondPass } from './0006_repair_unknown_table_row_provenance_second_pass'
import { repairUnknownWorkspaceFileProvenance } from './0007_repair_unknown_workspace_file_provenance'
import { backfillCredentialGroupResourcePolicies } from './0010_backfill_credential_group_resource_policies'
import { remapLegacyKnowledgeConnectorCredentialsMigration } from './0011_remap_legacy_knowledge_connector_credentials'
import { type ScriptMigration, ScriptMigrationDeferred } from './types'

export type { ScriptMigration } from './types'

/** The migrations container's progress log, which operators read on every upgrade. */
const logger = createLogger('ScriptMigrations', { enabled: true, logLevel: 'INFO' })

/**
 * Ordered, append-only registry of script migrations. An entry may be deleted
 * once a later migration supersedes it (accepting that deployments which
 * never ran it skip the backfill) — never renamed or reordered.
 */
export const scriptMigrations: readonly ScriptMigration[] = [
  backfillTableOrderKeys,
  backfillPausedBillingAttribution,
  backfillWorkspaceStorageUsage,
  backfillForkKnowledgeBaseFileOwnership,
  repairUnknownTableRowProvenance,
  repairUnknownTableRowProvenanceSecondPass,
  repairUnknownWorkspaceFileProvenance,
  backfillCredentialGroupResourcePolicies,
  remapLegacyKnowledgeConnectorCredentialsMigration,
  reconcileOAuthProviderLifecycleMigration,
  backfillLegacyKnowledgeBaseWorkspacesMigration,
  requireKnowledgeBaseOwnerMigration,
  /** 0016 completes partially applied 0015 binary projections together with the new search vectors. */
  backfillSearchVectorsMigration,
  indexSearchDocumentsMigration,
  /** 0358 stops new sub-millisecond revisions; this retires the ones that predate it. */
  repairWorkspaceFileContentRevisionMigration,
  /** 0022 supersedes 0021, whose synchronous backfill could not finish inside a deploy. */
  projectionSourceAclBackfillMigration,
  /** 0023 stops document ACL changes from writing chunks the 0022 backfill has not filled. */
  projectionAclSkipUnfilledMigration,
  /** 0024 marks changed documents for the knowledge projector and lets writers defer to it. */
  knowledgeProjectionAsyncMigration,
  /** 0026 installs the schema guard every table row write takes before it validates. */
  userTableSchemaForWriteMigration,
  retireKeywordWritersMigration,
  dropKeywordTinMigration,
  projectMembershipMigration,
  validateFileOwnershipMigration,
  backfillPublicShareEntitiesMigration,
  validateFileWorkspaceBindingMigration,
  /** Scheduled jobs run again from the schedule tick; none written for the retired runner may start. */
  archiveLegacyScheduledJobsMigration,
  /** Defers until the migrations container has a usable `ENCRYPTION_KEY`; see its `up`. */
  sealAccountTokensMigration,
  /** Copies Enterprise owner claims into the offer table; rerun after the old release drains. */
  backfillIssuedSubscriptionOffersMigration,
  /** Defers until the migrations container has a usable `ENCRYPTION_KEY`; see its `up`. */
  encryptLegacyDeploymentPasswordsMigration,
  /** Records Shopify tenant domains, then seals id tokens and inbox secrets; defers like 0037. */
  sealIdTokensAndInboxSecretsMigration,
  /** Seals webhook config secrets within a time budget; the workflow tables use a task instead. */
  sealWebhookConfigsMigration,
  /** Seals SSO OIDC configs and MCP headers within a time budget; defers like 0041. */
  sealMcpHeadersAndSsoConfigsMigration,
  /** Never defers: the release that ships it reads the organization stored with each entry. */
  fillAuditOrganizationsMigration,
  markStandInWorkflowOwnersMigration,
]

/**
 * Applies pending script migrations in registry order, recording each by name.
 * Runs inside the migration advisory-lock session, immediately after drizzle's
 * SQL migrations succeed — so a script always sees the fully-migrated schema of
 * the release that ships it. The tracking table is runner-managed (like
 * drizzle's own `__drizzle_migrations`), not part of the app schema.
 *
 * Fails fast: a missing required env var or a throwing `up` aborts the run
 * before the name is recorded, so the migration retries on the next upgrade.
 * An `up` that throws `ScriptMigrationDeferred` is left unrecorded without
 * failing the run.
 *
 * `migrations` defaults to the registry; callers may supply a scoped list.
 */
export async function runScriptMigrations(
  sql: Sql,
  migrations: readonly ScriptMigration[] = scriptMigrations
): Promise<void> {
  const names = new Set<string>()
  for (const migration of migrations) {
    if (names.has(migration.name)) {
      throw new Error(`Duplicate script migration name: ${migration.name}`)
    }
    names.add(migration.name)
  }

  /**
   * The SQL-migration phase leaves `lock_timeout = '5s'` on this session (DDL
   * must fail fast rather than queue a table-wide stall). Script migrations
   * want the opposite: they block on app-held row/advisory locks (e.g. the
   * per-table insert lock in the order_key backfill) and must wait them out —
   * exactly like the standalone scripts they replace, which ran on fresh
   * connections with the Postgres defaults. `SET` cannot be parameterized,
   * hence `unsafe` with constants.
   */
  await sql.unsafe('SET statement_timeout = 0')
  await sql.unsafe('SET lock_timeout = 0')

  await sql`
    CREATE TABLE IF NOT EXISTS script_migrations (
      name text PRIMARY KEY,
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `
  const appliedRows = await sql<{ name: string }[]>`SELECT name FROM script_migrations`
  const applied = new Set(appliedRows.map((row) => row.name))

  const pending = migrations.filter((migration) => !applied.has(migration.name))
  if (pending.length === 0) {
    logger.info('No pending script migrations.')
    return
  }

  for (const migration of pending) {
    for (const key of migration.requiredEnv ?? []) {
      if (!process.env[key]) {
        throw new Error(
          `Script migration ${migration.name} requires env var ${key}; set it on the migrations container.`
        )
      }
    }
    logger.info(`Applying script migration ${migration.name}...`)
    const startedAt = Date.now()
    try {
      await migration.up(sql)
    } catch (error) {
      if (!(error instanceof ScriptMigrationDeferred)) throw error
      logger.info(
        `Script migration ${migration.name} deferred; it runs again on the next migrate.`,
        {
          reason: error.message,
        }
      )
      continue
    }
    await sql.begin(async (tx) => {
      for (const name of [migration.name, ...(migration.supersedes ?? [])]) {
        await tx`INSERT INTO script_migrations (name) VALUES (${name}) ON CONFLICT (name) DO NOTHING`
      }
    })
    logger.info(`Script migration ${migration.name} applied in ${Date.now() - startedAt}ms.`)
  }
}
