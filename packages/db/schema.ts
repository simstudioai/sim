import { WHITESPACE_CHARACTER_CLASS } from '@sim/utils/string'
import { type SQL, sql } from 'drizzle-orm'
import {
  type AnyPgColumn,
  bigint,
  bit,
  boolean,
  check,
  customType,
  date,
  decimal,
  doublePrecision,
  foreignKey,
  halfvec,
  index,
  integer,
  json,
  jsonb,
  pgEnum,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core'
import {
  DEFAULT_FREE_CREDITS,
  type IMPORT_SOURCES,
  type MEETING_CALL_NOTICES,
  type MEETING_CALL_SURFACES,
  SOURCE_IMPORT_CHOICE_MODES,
  SOURCE_IMPORT_ITEM_STATUSES,
  type SOURCE_IMPORT_OBJECT_TYPES,
  SOURCE_IMPORT_RUN_STATUSES,
  SOURCE_IMPORT_SCOPES,
  SOURCE_IMPORT_UNFINISHED_RUN_STATUSES,
  TAG_SLOTS,
} from './constants'
import type { OrganizationApiKeyScope } from './organization-api-key-scopes'
import { sealedJson } from './sealed-json'
import { sealedText } from './sealed-text'

/**
 * Drizzle push compares index options as JSON, while Postgres introspection
 * returns strings. Normalize only dev pushes so unchanged HNSW indexes survive
 * the diff; versioned migration snapshots retain their original numeric values.
 */
function hnswIndexOptions() {
  return process.env.SIM_DEV_DB_PUSH === '1'
    ? { m: '16', ef_construction: '64' }
    : { m: 16, ef_construction: 64 }
}

/** Custom tsvector type for full-text search */
export const tsvector = customType<{
  data: string
}>({
  dataType() {
    return `tsvector`
  },
})

/** Raw binary column. Postgres `bytea` ↔ Node `Buffer` (the pg driver handles the encoding). */
export const bytea = customType<{
  data: Buffer
  driverData: Buffer
}>({
  dataType() {
    return 'bytea'
  },
})

/**
 * An email address reduced to the identity it names, in SQL. The one expression
 * every comparison of an address by identity must use — and the exact expression
 * `user_email_lower_idx` indexes, so a predicate written any other way silently
 * becomes a sequential scan. The TypeScript twin is `normalizeEmail` in
 * `@sim/utils/string`; the two must agree, and both are trim-and-lowercase.
 */
export function foldedEmail(column: AnyPgColumn | SQL): SQL<string> {
  return sql<string>`lower(btrim(${column}))`
}

/**
 * The Gmail mailbox an address delivers to, in SQL, or NULL for any other
 * domain. Gmail ignores dots and everything after `+` in the local part and
 * treats `googlemail.com` as `gmail.com`, so every such variant of one inbox
 * maps to the same `local@gmail.com`. It is the exact expression
 * `user_gmail_mailbox_idx` indexes; a predicate spelled any other way scans `user`.
 */
export function gmailMailbox(column: AnyPgColumn | SQL): SQL<string | null> {
  const address = foldedEmail(column)
  const isGmail = sql`split_part(${address}, '@', 2) IN ('gmail.com', 'googlemail.com')`
  const inbox = sql`replace(split_part(split_part(${address}, '@', 1), '+', 1), '.', '')`
  return sql<string | null>`(CASE WHEN ${isGmail} THEN ${inbox} || '@gmail.com' END)`
}

/**
 * A list of text values as SQL literals, for a CHECK or an index predicate whose values are also a
 * TypeScript list. Only for constants declared in code: nothing is escaped.
 */
function sqlTextList(values: readonly string[]): SQL {
  return sql.raw(values.map((value) => `'${value}'`).join(', '))
}

/**
 * A file name reduced to the VFS path segment it displays as, in SQL: NFC-composed, trimmed,
 * control characters removed, whitespace runs collapsed to one space. It is the exact
 * expression `workspace_files_workspace_display_name_idx` indexes, so a predicate spelled any
 * other way scans the workspace's files. The TypeScript twin is `normalizeDisplaySegment` in
 * `apps/sim/lib/vfs/path.ts`; the two must apply the same steps in the same order. Constants
 * are inlined with `sql.raw` because a bound parameter would not match the index expression.
 */
export function displaySegmentKey(column: AnyPgColumn | SQL): SQL<string> {
  const ws = sql.raw(WHITESPACE_CHARACTER_CLASS)
  return sql<string>`regexp_replace(regexp_replace(regexp_replace(normalize(${column}, NFC), '^${ws}+|${ws}+$', '', 'g'), '[\\x01-\\x1f\\x7f]', '', 'g'), '${ws}+', ' ', 'g')`
}

export const user = pgTable(
  'user',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    /**
     * Unique byte-for-byte only. The identity an address names is
     * `foldedEmail(email)`, which `user_email_lower_idx` indexes.
     */
    email: text('email').notNull().unique(),
    /**
     * Legacy signup normalization strips Gmail dots and tags and must never be
     * used for identity. Retained for Better Auth and full-row readers that
     * still select this column; removal needs a separate projection migration.
     */
    normalizedEmail: text('normalized_email').unique(),
    emailVerified: boolean('email_verified').notNull(),
    image: text('image'),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    stripeCustomerId: text('stripe_customer_id'),
    role: text('role').default('user'),
    banned: boolean('banned').default(false),
    banReason: text('ban_reason'),
    banExpires: timestamp('ban_expires'),
    /**
     * When set, the account is suspended: sign-in is refused and API keys stop
     * authenticating, while every resource the user owns is left untouched.
     *
     * Deliberately not `banned`. A ban is a platform-admin action whose
     * `user.update.after` hook runs `disableUserResources`, archiving every
     * workspace the user owns and deleting their API keys, and Sim has no
     * server-side unban to reverse it. SCIM `active: false` is a reversible
     * organization-level suspension that must preserve ownership for a later
     * reactivation, so it needs a state of its own.
     */
    suspendedAt: timestamp('suspended_at'),
    /**
     * Who suspended the account. Only `scim` exists today; a source only ever
     * lifts its own suspension, so a later source cannot have its suspensions
     * undone by a directory sync.
     */
    suspensionSource: text('suspension_source'),
    /**
     * Whether sign-in asks this user for a second factor. Written by Better Auth's two-factor
     * plugin, and true only once the user has proven a code from their authenticator app.
     */
    twoFactorEnabled: boolean('two_factor_enabled').notNull().default(false),
  },
  (table) => ({
    /**
     * The folded address, which is how every identity binding by email
     * compares — credential-group enrollments, the `u:` document access token,
     * the ambiguity check access resolution runs on every read. Without it
     * each of those is a sequential scan of `user`.
     *
     * Not unique. `email` is unique byte-for-byte only, and a small number of
     * historical accounts collide once folded; access resolution refuses to
     * bind an ambiguous address rather than let either account read the
     * other's documents. Follow-up, after those accounts are merged: promote to
     * UNIQUE so the state cannot arise at all.
     */
    emailLowerIdx: index('user_email_lower_idx').on(foldedEmail(table.email)),
    /**
     * Finds the other accounts on one Gmail inbox, so a dot or `+tag` variant
     * of an existing address does not get a second free allowance.
     */
    gmailMailboxIdx: index('user_gmail_mailbox_idx')
      .on(gmailMailbox(table.email))
      .where(sql`${gmailMailbox(table.email)} IS NOT NULL`),
    /** Resolves a Stripe webhook's customer to its user without a sequential scan of `user`. */
    stripeCustomerIdIdx: index('user_stripe_customer_id_idx')
      .on(table.stripeCustomerId)
      .concurrently(),
  })
)

export const session = pgTable(
  'session',
  {
    id: text('id').primaryKey(),
    expiresAt: timestamp('expires_at').notNull(),
    token: text('token').notNull().unique(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    activeOrganizationId: text('active_organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    impersonatedBy: text('impersonated_by'),
  },
  (table) => ({
    userIdIdx: index('session_user_id_idx').on(table.userId),
  })
)

export const account = pgTable(
  'account',
  {
    id: text('id').primaryKey(),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accessToken: sealedText('account', 'access_token'),
    refreshToken: sealedText('account', 'refresh_token'),
    /**
     * The provider's OIDC id token, sealed at rest. Shopify keeps its shop domain here, the value its
     * tools receive as `idToken`; installs are looked up by `tenant_domain`.
     */
    idToken: sealedText('account', 'id_token'),
    /**
     * The provider tenant's host the account is bound to, for a provider that addresses each
     * install by host (Shopify's `<shop>.myshopify.com`), stored lowercase. Not a secret, so
     * lookups may compare it in SQL.
     */
    tenantDomain: text('tenant_domain'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    oauthConfig: text('oauth_config'),
    /**
     * The provider rejected `refresh_token` as revoked (`invalid_grant` and kin). The marker holds
     * only while `refresh_revoked_token_hash` still fingerprints the stored refresh token, so any
     * writer that stores a new chain supersedes it; a reconnect clears it explicitly, since a
     * provider may reauthorize without issuing a new refresh token.
     */
    refreshRevokedAt: timestamp('refresh_revoked_at'),
    refreshRevokedCode: text('refresh_revoked_code'),
    refreshRevokedTokenHash: text('refresh_revoked_token_hash'),
    /**
     * The `refresh_revoked_token_hash` its owner was emailed a reconnect link for, so one revocation
     * is announced once however often it is re-probed. Cleared with the revocation.
     */
    refreshRevokedNotifiedHash: text('refresh_revoked_notified_hash'),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (table) => ({
    userIdIdx: index('account_user_id_idx').on(table.userId),
    accountProviderIdx: index('idx_account_on_account_id_provider_id').on(
      table.accountId,
      table.providerId
    ),
    /**
     * Serves lookups that fix the provider and match the account id by prefix, such as every
     * bot-token row of one Slack team (`account_id LIKE 'T123-%'`), which the
     * `(account_id, provider_id)` index can only answer by walking it whole. `text_pattern_ops`
     * because the database collation is not C: with the default opclass a `LIKE` prefix is only
     * a filter, with this one it is a range scan. Equality still uses it.
     */
    providerAccountIdx: index('idx_account_on_provider_id_account_id')
      .on(table.providerId, table.accountId.op('text_pattern_ops'))
      .concurrently(),
  })
)

export const verification = pgTable(
  'verification',
  {
    id: text('id').primaryKey(),
    identifier: text('identifier').notNull(),
    value: text('value').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at'),
    updatedAt: timestamp('updated_at'),
  },
  (table) => ({
    identifierIdx: index('verification_identifier_idx').on(table.identifier),
    expiresAtIdx: index('verification_expires_at_idx').on(table.expiresAt),
  })
)

/**
 * A user's authenticator-app secret and backup codes, owned by Better Auth's two-factor plugin.
 * Both are encrypted with the Better Auth secret. One row per user: enrolling again replaces it.
 * `verified` is false between starting enrollment and proving the first code, so a half-finished
 * enrollment never gates sign-in.
 */
export const twoFactor = pgTable(
  'two_factor',
  {
    id: text('id').primaryKey(),
    secret: text('secret').notNull(),
    backupCodes: text('backup_codes').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    verified: boolean('verified').notNull().default(true),
    /** Consecutive failed sign-in codes, across challenges; reaching the cap sets `lockedUntil`. */
    failedVerificationCount: integer('failed_verification_count').notNull().default(0),
    lockedUntil: timestamp('locked_until'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: uniqueIndex('two_factor_user_id_idx').on(table.userId),
  })
)

export const folderResourceTypeEnum = pgEnum('folder_resource_type', [
  'workflow',
  'file',
  'knowledge_base',
  'table',
])

/**
 * Generic folder hierarchy shared by workflows, files, knowledge bases, and tables.
 * Supersedes the resource-specific `workflow_folder` and `workspace_file_folders` tables,
 * dropped in migration 0276 once the cutover was verified against production.
 *
 * `resourceType` is a real `pgEnum` here — unlike `pinnedItem.resourceType` — because the
 * set of folder-bearing resources is small and fixed. A folder may only parent a folder
 * of the same `resourceType` in the same workspace; that invariant is enforced both in
 * the application layer and by the `folder_parent_resource_type_match` trigger, since a
 * plain FK cannot express it.
 *
 * `locked` carries over the existing workflow-folder lock feature verbatim. It is NOT
 * extended to the other resource types — file/knowledge_base/table folders leave it at
 * `false` and no lock cascade reads it for them. Dropping the column would regress
 * shipped workflow-folder locking.
 *
 * `color` and `isExpanded` from the old `workflow_folder` table are intentionally not
 * carried over:
 * `color` has no UI consumer, and `isExpanded`'s real state lives client-side in the
 * folders Zustand store and is never read back from the DB.
 */
export const folder = pgTable(
  'folder',
  {
    id: text('id').primaryKey(),
    /** File folders may belong to a Project; other resource folders remain workspace-owned. */
    projectId: text('project_id').references((): AnyPgColumn => project.id, {
      onDelete: 'restrict',
    }),
    resourceType: folderResourceTypeEnum('resource_type').notNull(),
    name: text('name').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    parentId: text('parent_id').references((): AnyPgColumn => folder.id, {
      onDelete: 'set null',
    }),
    locked: boolean('locked').notNull().default(false),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    deletedAt: timestamp('deleted_at'),
  },
  (table) => ({
    ownerCheck: check(
      'folder_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.projectId}) = 1 AND (${table.projectId} IS NULL OR ${table.resourceType} = 'file')`
    ),
    workspaceOwnerTypeUnique: unique('folder_workspace_owner_type_unique').on(
      table.id,
      table.workspaceId,
      table.resourceType
    ),
    workspaceParentOwnerFk: foreignKey({
      name: 'folder_workspace_parent_owner_fk',
      columns: [table.parentId, table.workspaceId, table.resourceType],
      foreignColumns: [table.id, table.workspaceId, table.resourceType],
    }),
    projectOwnerTypeUnique: unique('folder_project_owner_type_unique').on(
      table.id,
      table.projectId,
      table.resourceType
    ),
    projectParentOwnerFk: foreignKey({
      name: 'folder_project_parent_owner_fk',
      columns: [table.parentId, table.projectId, table.resourceType],
      foreignColumns: [table.id, table.projectId, table.resourceType],
    }),
    projectIdIdx: index('folder_project_id_idx').on(table.projectId, table.id).concurrently(),
    projectResourceParentNameActiveUnique: uniqueIndex(
      'folder_project_resource_parent_name_active_unique'
    )
      .on(table.projectId, table.resourceType, sql`coalesce(${table.parentId}, '')`, table.name)
      .concurrently()
      .where(sql`${table.deletedAt} IS NULL AND ${table.projectId} IS NOT NULL`),
    userIdx: index('folder_user_idx').on(table.userId),
    workspaceResourceParentIdx: index('folder_workspace_resource_parent_idx').on(
      table.workspaceId,
      table.resourceType,
      table.parentId
    ),
    parentSortIdx: index('folder_parent_sort_idx').on(table.parentId, table.sortOrder),
    /**
     * Partial so retention sweeps (`deleted_at < cutoff`) can use it while live listings
     * (`deleted_at IS NULL`) cannot: in a workspace whose folders are mostly deleted the planner
     * otherwise picks it and filters every live folder in the database.
     */
    deletedAtIdx: index('folder_deleted_at_partial_idx')
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`)
      .concurrently(),
    workspaceDeletedAtPartialIdx: index('folder_workspace_deleted_partial_idx')
      .on(table.workspaceId, table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    /**
     * Carries over the active-unique key the old `workspace_file_folders` table enforced,
     * and extends it to workflow folders, which never had one — 0272's backfill deduplicated
     * the 47 pre-existing violations it surfaced.
     */
    workspaceResourceParentNameActiveUnique: uniqueIndex(
      'folder_workspace_resource_parent_name_active_unique'
    )
      .on(table.workspaceId, table.resourceType, sql`coalesce(${table.parentId}, '')`, table.name)
      .where(sql`${table.deletedAt} IS NULL`),
  })
)

/**
 * Per-user pinning of workspace resources. Polymorphic on `resourceType`, following
 * the same shape as `publicShare.resourceType` below — deliberately plain `text`
 * rather than a `pgEnum`, because the set of pinnable kinds is expected to grow
 * (folders become pinnable alongside the generic-folder work) and widening a text
 * column costs nothing where widening an enum needs a migration.
 *
 * Pins are per-user, not per-workspace: two members of the same workspace pin
 * independently, which is why `userId` leads the unique index and every read path
 * filters on the session user.
 */
export const pinnedItem = pgTable(
  'pinned_item',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    /** 'workflow' | 'file' | 'knowledge_base' | 'table' | 'folder' | 'workspace' */
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    pinnedAt: timestamp('pinned_at').notNull().defaultNow(),
  },
  (table) => ({
    userWorkspaceIdx: index('pinned_item_user_workspace_idx').on(table.userId, table.workspaceId),
    resourceIdx: index('pinned_item_resource_idx').on(table.resourceType, table.resourceId),
    userResourceUnique: uniqueIndex('pinned_item_user_resource_unique').on(
      table.userId,
      table.resourceType,
      table.resourceId
    ),
  })
)

/**
 * When each user last opened each workspace. The workspace list returns these so
 * the switcher orders by recency on the server — every render agrees on the order,
 * and it follows the user across devices.
 */
export const workspaceVisit = pgTable(
  'workspace_visit',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    visitedAt: timestamp('visited_at').notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.workspaceId] }),
    workspaceIdx: index('workspace_visit_workspace_idx').on(table.workspaceId),
  })
)

export const workflow = pgTable(
  'workflow',
  {
    id: text('id').primaryKey(),
    /**
     * Creator and owner. Legitimate as ownership: it anchors personal
     * (workspace-less) workflows, cascades the workflow away with the account,
     * and names the owner for webhook config and deploy-as-block resolution.
     *
     * @deprecated As an execution identity. Do not use it to decide who a run
     * acts as, what it may read, or what it may authorize. The acting principal
     * is `ExecutionMetadata.userId`, which the principal layer
     * (`resolvePrincipalAttribution`) resolves to the caller for a session,
     * personal API key, or delegated run, and to the workspace billing account
     * for a workspace API key, schedule, or webhook.
     *
     * Exactly one execution use survives, carried as
     * `ExecutionMetadata.workflowUserId`: the personal-environment fallback in
     * `executeWorkflowCore`, for runs with no identifiable caller — workspace
     * API keys, schedules, webhooks, and unauthenticated public-API calls. Those
     * have nobody to resolve personal variables as, and a deployed workflow is
     * routinely authored against its owner's personal keys, so dropping the
     * fallback would break them. Workspace variables never fall back here; they
     * always authorize against the actor. {@link workflow.ownerIsStandIn} turns the
     * fallback off for an owner who authored nothing.
     */
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /**
     * True when Sim filled in `userId` itself: a workspace API key created the workflow, or its
     * author lost access and it was handed to the billing account. A stand-in made none of it, so
     * a run with no caller must not read their personal variables.
     */
    ownerIsStandIn: boolean('owner_is_stand_in').notNull().default(false),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    folderId: text('folder_id').references(() => folder.id, { onDelete: 'set null' }),
    sortOrder: integer('sort_order').notNull().default(0),
    name: text('name').notNull(),
    description: text('description'),
    lastSynced: timestamp('last_synced').notNull(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
    isDeployed: boolean('is_deployed').notNull().default(false),
    deployedAt: timestamp('deployed_at'),
    isPublicApi: boolean('is_public_api').notNull().default(false),
    locked: boolean('locked').notNull().default(false),
    forkSyncExcluded: boolean('fork_sync_excluded').notNull().default(false),
    runCount: integer('run_count').notNull().default(0),
    lastRunAt: timestamp('last_run_at'),
    variables: json('variables').default('{}'),
    archivedAt: timestamp('archived_at'),
  },
  (table) => ({
    workspaceIdIdx: index('workflow_workspace_id_idx').on(table.workspaceId),
    userWorkspaceIdx: index('workflow_user_workspace_idx').on(table.userId, table.workspaceId),
    workspaceFolderNameUnique: uniqueIndex('workflow_workspace_folder_name_active_unique')
      .on(table.workspaceId, sql`coalesce(${table.folderId}, '')`, table.name)
      .where(sql`${table.archivedAt} IS NULL`),
    folderSortIdx: index('workflow_folder_sort_idx').on(table.folderId, table.sortOrder),
    activeWorkspaceSortIdx: index('workflow_active_workspace_sort_idx')
      .on(table.workspaceId, table.sortOrder, table.createdAt, table.id)
      .where(sql`${table.archivedAt} IS NULL`),
    archivedAtIdx: index('workflow_archived_at_idx').on(table.archivedAt),
    workspaceArchivedAtPartialIdx: index('workflow_workspace_archived_partial_idx')
      .on(table.workspaceId, table.archivedAt)
      .where(sql`${table.archivedAt} IS NOT NULL`),
  })
)

/**
 * Source-form facts a workflow's graph does not hold (each block's TS binding, declaration order,
 * and comments), keyed by block id so canvas edits never orphan them. Shape and validator:
 * `WorkflowSourceMetaV1` / `parseSourceMeta` in `@sim/workflow-code/source-meta`. A side table rather
 * than a `workflow` column, so the hot workflow row (and every `select()` of it) never carries it;
 * only the source get/apply, copy and prune paths read it. Not part of the workflow state, so it
 * never counts as a deploy change. No row until a source is applied; an empty value deletes it.
 */
export const workflowSourceMeta = pgTable('workflow_source_meta', {
  workflowId: text('workflow_id')
    .primaryKey()
    .references(() => workflow.id, { onDelete: 'cascade' }),
  meta: jsonb('meta').notNull(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export const workflowBlocks = pgTable(
  'workflow_blocks',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),

    /** 'starter', 'agent', 'api', 'function' */
    type: text('type').notNull(),
    name: text('name').notNull(),

    positionX: decimal('position_x').notNull(),
    positionY: decimal('position_y').notNull(),

    enabled: boolean('enabled').notNull().default(true),
    horizontalHandles: boolean('horizontal_handles').notNull().default(true),
    isWide: boolean('is_wide').notNull().default(false),
    advancedMode: boolean('advanced_mode').notNull().default(false),
    triggerMode: boolean('trigger_mode').notNull().default(false),
    errorEnabled: boolean('error_enabled').notNull().default(false),
    /** Opt-in {@link BlockRetryConfig}; NULL means the block never retries. */
    retry: jsonb('retry'),
    locked: boolean('locked').notNull().default(false),
    height: decimal('height').notNull().default('0'),

    /** Typed secrets sealed at rest (`sealedJson`); reads open them. */
    subBlocks: sealedJson('sub_blocks', { dataType: 'jsonb', shape: 'subBlocks' })
      .notNull()
      .default('{}'),
    outputs: jsonb('outputs').notNull().default('{}'),
    data: jsonb('data').default('{}'),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workflowIdIdx: index('workflow_blocks_workflow_id_idx').on(table.workflowId),
    typeIdx: index('workflow_blocks_type_idx').on(table.type),
  })
)

export const workflowEdges = pgTable(
  'workflow_edges',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),

    sourceBlockId: text('source_block_id')
      .notNull()
      .references(() => workflowBlocks.id, { onDelete: 'cascade' }),
    targetBlockId: text('target_block_id')
      .notNull()
      .references(() => workflowBlocks.id, { onDelete: 'cascade' }),
    sourceHandle: text('source_handle'),
    targetHandle: text('target_handle'),

    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    workflowSourceIdx: index('workflow_edges_workflow_source_idx').on(
      table.workflowId,
      table.sourceBlockId
    ),
    workflowTargetIdx: index('workflow_edges_workflow_target_idx').on(
      table.workflowId,
      table.targetBlockId
    ),
    /**
     * Serve the `ON DELETE CASCADE` lookups (`WHERE source_block_id = $1`) Postgres runs once
     * per deleted `workflow_blocks` row; the composite indexes above lead with `workflow_id`
     * and cannot, so without these every deleted block seq-scans the whole edges table.
     */
    sourceBlockFkIdx: index('workflow_edges_source_block_fk_idx').on(table.sourceBlockId),
    targetBlockFkIdx: index('workflow_edges_target_block_fk_idx').on(table.targetBlockId),
  })
)

export const workflowSubflows = pgTable(
  'workflow_subflows',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),

    /** 'loop' or 'parallel' */
    type: text('type').notNull(),
    config: jsonb('config').notNull().default('{}'),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workflowTypeIdx: index('workflow_subflows_workflow_type_idx').on(table.workflowId, table.type),
  })
)

export const workflowExecutionSnapshots = pgTable(
  'workflow_execution_snapshots',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'set null' }),
    stateHash: text('state_hash').notNull(),
    /** Typed secrets sealed at rest (`sealedJson`); reads open them. */
    stateData: sealedJson('state_data', { dataType: 'jsonb', shape: 'workflowState' }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    stateHashIdx: index('workflow_snapshots_hash_idx').on(table.stateHash),
    workflowHashUnique: uniqueIndex('workflow_snapshots_workflow_hash_idx').on(
      table.workflowId,
      table.stateHash
    ),
    createdAtIdx: index('workflow_snapshots_created_at_idx').on(table.createdAt),
  })
)

export const workflowExecutionLogs = pgTable(
  'workflow_execution_logs',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'set null' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    executionId: text('execution_id').notNull(),
    stateSnapshotId: text('state_snapshot_id')
      .notNull()
      .references(() => workflowExecutionSnapshots.id),
    deploymentVersionId: text('deployment_version_id').references(
      () => workflowDeploymentVersion.id,
      { onDelete: 'set null' }
    ),

    /** 'info' | 'error' */
    level: text('level').notNull(),
    /** See `PERSISTED_WORKFLOW_EXECUTION_STATUSES` in `apps/sim/lib/logs/types.ts`. */
    status: text('status').notNull().default('running'),
    /** 'api' | 'webhook' | 'schedule' | 'manual' | 'chat' */
    trigger: text('trigger').notNull(),

    startedAt: timestamp('started_at').notNull(),
    /** Absolute deadline for the current active attempt; cleared while paused or terminal. */
    executionDeadlineAt: timestamp('execution_deadline_at'),
    endedAt: timestamp('ended_at'),
    /**
     * Wall clock from `started_at` for a terminal row; for a `pending` (paused)
     * row, the active duration recorded at the checkpoint, which excludes the
     * time the run sits waiting. Resuming leaves that checkpoint value in place
     * while the row accrues time again, so a `running` row's value is stale
     * until the next terminal write recomputes it.
     */
    totalDurationMs: integer('total_duration_ms'),

    /**
     * Heavy trace data (traceSpans, finalOutput, workflowInput, executionState)
     * is externalized to object storage; this column then holds a slim payload:
     * a `traceStoreRef` (__simLargeValueRef) pointer to the stored object plus
     * inline markers (hasTraceSpans, traceSpanCount, environment, trigger,
     * truncation flags). It also still holds the FULL payload inline for legacy
     * / not-yet-backfilled rows, for the storage-write-failure fallback, and for
     * job_execution_logs. Required — not droppable. Read it via
     * `materializeExecutionData`, which resolves the pointer.
     */
    executionData: jsonb('execution_data').notNull().default('{}'),
    /**
     * Faithful, write-once projection of the run's usage_log ledger sum (dollars). Backs list cost
     * display/filter/sort without live aggregation; never an independently-computed value
     * (cost_total == SUM(usage_log) for the run).
     */
    costTotal: decimal('cost_total'),
    /** Model names used by the run (incl. zero-cost/BYOK), for the v1 model filter. */
    modelsUsed: text('models_used').array(),
    /** File metadata for execution files */
    files: jsonb('files'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    stateSnapshotIdIdx: index('workflow_execution_logs_state_snapshot_id_idx').on(
      table.stateSnapshotId
    ),
    deploymentVersionIdIdx: index('workflow_execution_logs_deployment_version_id_idx').on(
      table.deploymentVersionId
    ),
    triggerIdx: index('workflow_execution_logs_trigger_idx').on(table.trigger),
    levelIdx: index('workflow_execution_logs_level_idx').on(table.level),
    startedAtIdx: index('workflow_execution_logs_started_at_idx').on(table.startedAt),
    executionIdUnique: uniqueIndex('workflow_execution_logs_execution_id_unique').on(
      table.executionId
    ),
    workflowStartedAtIdx: index('workflow_execution_logs_workflow_started_at_idx').on(
      table.workflowId,
      table.startedAt
    ),
    /**
     * Supports index-only activity summaries and breakdowns, and the logs dashboard
     * stats, which also read `level`.
     */
    workspaceActivityLevelIdx: index('workflow_execution_logs_workspace_activity_level_idx')
      .on(
        table.workspaceId,
        table.startedAt,
        table.status,
        table.totalDurationMs,
        table.workflowId,
        table.trigger,
        table.level
      )
      .concurrently(),
    workspaceStartedAtIdDescIdx: index(
      'workflow_execution_logs_workspace_started_at_id_desc_idx'
    ).on(table.workspaceId, sql`${table.startedAt} DESC NULLS LAST`, sql`${table.id} DESC`),
    workspaceCostTotalIdx: index('workflow_execution_logs_workspace_cost_total_idx').on(
      table.workspaceId,
      table.costTotal
    ),
    modelsUsedIdx: index('workflow_execution_logs_models_used_idx').using('gin', table.modelsUsed),
    workspaceEndedAtIdIdx: index('workflow_execution_logs_workspace_ended_at_id_idx').on(
      table.workspaceId,
      sql`date_trunc('milliseconds', ${table.endedAt})`,
      table.id
    ),
    runningStartedAtIdx: index('workflow_execution_logs_running_started_at_idx')
      .on(table.startedAt)
      .where(sql`status = 'running'`),
    runningExecutionDeadlineIdx: index('workflow_execution_logs_running_deadline_idx')
      .on(table.executionDeadlineAt)
      .where(sql`${table.status} = 'running' AND ${table.executionDeadlineAt} IS NOT NULL`),
    redactingStartedAtIdx: index('workflow_execution_logs_redacting_started_at_idx')
      .on(table.startedAt)
      .where(sql`status = 'redacting'`),
    redactingExecutionDeadlineIdx: index('workflow_execution_logs_redacting_deadline_idx')
      .on(table.executionDeadlineAt)
      .where(sql`${table.status} = 'redacting' AND ${table.executionDeadlineAt} IS NOT NULL`),
    completedEndedAtIdx: index('workflow_execution_logs_completed_ended_at_idx')
      .on(table.endedAt, table.workspaceId, table.executionId)
      .where(
        sql`${table.status} = 'completed' AND ${table.level} = 'info' AND ${table.endedAt} IS NOT NULL`
      ),
    /**
     * Runs that ended at least two hours after they started, by end. The activity rollup reads
     * new entries to recompute the hours they started in, which it computed before they ended.
     * The threshold must stay an hour below the rollup's settle lag (`ACTIVITY_ROLLUP_SETTLE_MS`).
     */
    lateEndIdx: index('workflow_execution_logs_late_end_idx')
      .on(table.endedAt)
      .where(sql`${table.endedAt} >= ${table.startedAt} + interval '2 hours'`)
      .concurrently(),
  })
)

/**
 * Workflow runs per UTC hour, workspace, workflow, and trigger, rolled up from
 * `workflow_execution_logs` for the organization activity summary and breakdown.
 *
 * Only the activity rollup pass writes it (`apps/sim/lib/billing/activity-rollup`), always by
 * recomputing whole cells from the source rows, so a cell is never incremented. It holds every
 * workspace, without an organization or foreign keys: reads join `workspace` for the current
 * organization and `workflow` for the current name, so moving a workspace or deleting a workflow
 * needs no write here.
 *
 * The pass finds old source rows that change by their late `ended_at` and by rechecking cells
 * that held unfinished runs. Deletes and runs reopened without an end are invisible to it: any
 * code that deletes execution log rows, or reopens a finished one, must call
 * `markWorkflowActivityDirty` in the same transaction.
 */
export const workflowActivityHourly = pgTable(
  'workflow_activity_hourly',
  {
    workspaceId: text('workspace_id').notNull(),
    /** The UTC hour, in the same `timestamp` domain as `started_at`. */
    bucketStart: timestamp('bucket_start').notNull(),
    /** `''` for runs whose workflow was already deleted when the cell was computed. */
    workflowId: text('workflow_id').notNull(),
    trigger: text('trigger').notNull(),
    runs: integer('runs').notNull(),
    completed: integer('completed').notNull(),
    failed: integer('failed').notNull(),
    cancelled: integer('cancelled').notNull(),
    /** Runs not yet completed, failed, or cancelled; the pass rechecks cells that hold any. */
    inFlight: integer('in_flight').notNull(),
    /** Completed and failed runs with a non-negative duration, which is what activity averages. */
    durationSumMs: bigint('duration_sum_ms', { mode: 'number' }).notNull(),
    durationCount: integer('duration_count').notNull(),
    /** When the cell last changed. */
    computedAt: timestamp('computed_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({
      name: 'workflow_activity_hourly_pk',
      columns: [table.workspaceId, table.bucketStart, table.workflowId, table.trigger],
    }),
    /** Index-only reads of an organization's workspaces over a range of hours. */
    readIdx: index('workflow_activity_hourly_read_idx').on(
      table.workspaceId,
      table.bucketStart,
      table.workflowId,
      table.trigger,
      table.runs,
      table.completed,
      table.failed,
      table.cancelled,
      table.inFlight,
      table.durationSumMs,
      table.durationCount
    ),
    bucketStartIdx: index('workflow_activity_hourly_bucket_start_idx').on(table.bucketStart),
  })
)

/**
 * The activity rollup's progress, one row per rollup (`'workflow'`). Every hour in
 * `[coverage_start, fresh_through)` is computed; reads use the rollup only when `version`
 * matches their code, and serve every instant outside that range from the source table.
 */
export const activityRollupState = pgTable('activity_rollup_state', {
  id: text('id').primaryKey(),
  version: integer('version').notNull(),
  coverageStart: timestamp('coverage_start'),
  freshThrough: timestamp('fresh_through'),
  /** Set once no source row is older than `coverage_start`. */
  backfillCompletedAt: timestamp('backfill_completed_at', { withTimezone: true }),
  /** The `ended_at` up to which late-ending runs have been marked dirty. */
  lastEndScan: timestamp('last_end_scan'),
  /** The pass holding the lease, so two passes never run at once. */
  leaseOwner: text('lease_owner'),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  housekeepingAt: timestamp('housekeeping_at', { withTimezone: true }),
  /**
   * When a pass last ran at this version past its reset decision (or started a coverage). Writers
   * mark changes only while this is recent, and a pass that finds it older than the maintenance gap
   * rebuilds the rollup.
   */
  maintainedAt: timestamp('maintained_at', { withTimezone: true }),
  /**
   * Passes in a row that failed after taking the lease, by throwing or by dying with it held;
   * reset by the next pass that completes.
   */
  failedPasses: integer('failed_passes').notNull().default(0),
  /**
   * When a pass last ran both correction queues (dirty marks and in-flight rechecks) to the end of
   * their step. Reads use the rollup only while this is recent, so cells nothing corrects any more
   * are never served. Seeded when a coverage starts.
   */
  correctionsAt: timestamp('corrections_at', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

/**
 * When content-use recording (`document_last_used`, `workspace_file_last_used`) began, one row per
 * tracker (`'content-use'`), written once by the first recorded use. An item with no use row is
 * unused only if it existed before this time; no tracker row means recording has not started.
 */
export const contentUseTracking = pgTable('content_use_tracking', {
  id: text('id').primaryKey(),
  trackingStartedAt: timestamp('tracking_started_at', { withTimezone: true }).notNull(),
})

/**
 * Hours no read could aggregate within its statement bounds, retried with backoff. Finalize and
 * backfill wait at a blocked hour until a retry reads it; the pass's other steps keep running.
 */
export const activityRollupBlocked = pgTable('activity_rollup_blocked', {
  bucketStart: timestamp('bucket_start').primaryKey(),
  attempts: integer('attempts').notNull(),
  retryAt: timestamp('retry_at', { withTimezone: true }).notNull(),
})

/** Rollup cells whose source rows were deleted or reopened, recomputed once due. */
export const activityRollupDirty = pgTable(
  'activity_rollup_dirty',
  {
    workspaceId: text('workspace_id').notNull(),
    bucketStart: timestamp('bucket_start').notNull(),
    /** Rewritten by every mark; the pass removes a mark only at the `due_at` it read. */
    dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
    /** Recomputes of this cell that failed, each pushing `due_at` out with backoff. */
    attempts: integer('attempts').notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.workspaceId, table.bucketStart] }),
    dueAtIdx: index('activity_rollup_dirty_due_at_idx').on(table.dueAt),
  })
)

/** Rollup cells computed while runs in them were unfinished, rechecked with backoff. */
export const activityRollupInflight = pgTable(
  'activity_rollup_inflight',
  {
    workspaceId: text('workspace_id').notNull(),
    bucketStart: timestamp('bucket_start').notNull(),
    nextCheckAt: timestamp('next_check_at', { withTimezone: true }).notNull(),
    attempts: integer('attempts').notNull().default(0),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.workspaceId, table.bucketStart] }),
    nextCheckAtIdx: index('activity_rollup_inflight_next_check_at_idx').on(table.nextCheckAt),
  })
)

export const executionLargeValueReferenceSourceEnum = pgEnum(
  'execution_large_value_reference_source',
  ['execution_log', 'paused_snapshot']
)

export const executionLargeValues = pgTable(
  'execution_large_values',
  {
    key: text('key').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'set null' }),
    ownerExecutionId: text('owner_execution_id').notNull(),
    size: integer('size').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    deletedAt: timestamp('deleted_at'),
  },
  (table) => ({
    ownerExecutionIdIdx: index('execution_large_values_owner_execution_id_idx').on(
      table.ownerExecutionId
    ),
    cleanupIdx: index('execution_large_values_cleanup_idx')
      .on(table.workspaceId, table.createdAt, table.key)
      .where(sql`${table.deletedAt} IS NULL`),
    tombstoneCleanupIdx: index('execution_large_values_tombstone_cleanup_idx')
      .on(table.workspaceId, table.deletedAt, table.key)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    /**
     * Backs the `ON DELETE SET NULL` referential trigger, which runs
     * `UPDATE ... WHERE workflow_id = $1` once per deleted workflow row and
     * would otherwise sequentially scan this table each time.
     */
    workflowIdIdx: index('execution_large_values_workflow_id_idx').on(table.workflowId),
    /**
     * Backs the `ON DELETE CASCADE` referential trigger. The cleanup indexes lead with
     * `workspace_id` but are partial, so the trigger's unqualified `workspace_id = $1` cannot use them.
     */
    workspaceIdIdx: index('execution_large_values_workspace_id_idx')
      .on(table.workspaceId)
      .concurrently(),
  })
)

export const executionLargeValueReferences = pgTable(
  'execution_large_value_references',
  {
    key: text('key').notNull(),
    executionId: text('execution_id').notNull(),
    source: executionLargeValueReferenceSourceEnum('source').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.key, table.executionId, table.source] }),
    workspaceExecutionSourceIdx: index(
      'execution_large_value_references_workspace_execution_source_idx'
    ).on(table.workspaceId, table.executionId, table.source),
    /** Backs the `ON DELETE SET NULL` referential trigger — see `executionLargeValues`. */
    workflowIdIdx: index('execution_large_value_references_workflow_id_idx').on(table.workflowId),
  })
)

export const executionLargeValueDependencies = pgTable(
  'execution_large_value_dependencies',
  {
    parentKey: text('parent_key').notNull(),
    childKey: text('child_key').notNull(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.parentKey, table.childKey] }),
    workspaceParentKeyIdx: index('execution_large_value_dependencies_workspace_parent_key_idx').on(
      table.workspaceId,
      table.parentKey
    ),
    workspaceChildKeyIdx: index('execution_large_value_dependencies_workspace_child_key_idx').on(
      table.workspaceId,
      table.childKey
    ),
  })
)

export const pausedExecutions = pgTable(
  'paused_executions',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    executionId: text('execution_id').notNull(),
    /** Typed secrets sealed at rest inside the snapshot (`sealedJson`); reads open them. */
    executionSnapshot: sealedJson('execution_snapshot', {
      dataType: 'jsonb',
      shape: 'pausedSnapshot',
    }).notNull(),
    pausePoints: jsonb('pause_points').notNull(),
    totalPauseCount: integer('total_pause_count').notNull(),
    resumedCount: integer('resumed_count').notNull().default(0),
    automaticResumeRetryCount: integer('automatic_resume_retry_count').notNull().default(0),
    status: text('status').notNull().default('paused'),
    metadata: jsonb('metadata')
      .notNull()
      .default(sql`'{}'::jsonb`),
    pausedAt: timestamp('paused_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    expiresAt: timestamp('expires_at'),
    /** Earliest `resumeAt` across this row's time-based pause points. NULL for human-only pauses. */
    nextResumeAt: timestamp('next_resume_at'),
  },
  (table) => ({
    workflowIdx: index('paused_executions_workflow_id_idx').on(table.workflowId),
    statusIdx: index('paused_executions_status_idx').on(table.status),
    executionUnique: uniqueIndex('paused_executions_execution_id_unique').on(table.executionId),
    /**
     * The time-pause resume poll, oldest due first. Partial on `next_resume_at` alone, not on
     * status: the poll binds its statuses as parameters, which a cached generic plan cannot match
     * against a status predicate, and only rows with a pending time pause carry `next_resume_at`.
     */
    nextResumeAtIdx: index('paused_executions_due_resume_idx')
      .on(table.nextResumeAt)
      .where(sql`${table.nextResumeAt} IS NOT NULL`)
      .concurrently(),
  })
)

export const resumeQueue = pgTable(
  'resume_queue',
  {
    id: text('id').primaryKey(),
    pausedExecutionId: text('paused_execution_id')
      .notNull()
      .references(() => pausedExecutions.id, { onDelete: 'cascade' }),
    parentExecutionId: text('parent_execution_id').notNull(),
    newExecutionId: text('new_execution_id').notNull(),
    contextId: text('context_id').notNull(),
    resumeInput: jsonb('resume_input'),
    status: text('status').notNull().default('pending'),
    queuedAt: timestamp('queued_at').notNull().defaultNow(),
    claimedAt: timestamp('claimed_at'),
    completedAt: timestamp('completed_at'),
    failureReason: text('failure_reason'),
    /**
     * A copy of `failure_reason` when Sim wrote that text itself. Older rows hold whatever the
     * resume threw, so readers return the reason only when the two match.
     */
    failureMessage: text('failure_message'),
  },
  (table) => ({
    parentStatusIdx: index('resume_queue_parent_status_idx').on(
      table.parentExecutionId,
      table.status,
      table.queuedAt
    ),
    newExecutionIdx: index('resume_queue_new_execution_idx').on(table.newExecutionId),
    pausedExecutionIdx: index('resume_queue_paused_execution_idx').on(table.pausedExecutionId),
  })
)

/** Durable encrypted application permissions and tokens, plus expiring token-exchange failures. */
export const clientCredentialToken = pgTable(
  'client_credential_token',
  {
    id: text('id').primaryKey(),
    encryptedValue: text('encrypted_value').notNull(),
    accessTokenDigest: text('access_token_digest'),
    expiresAt: timestamp('expires_at').notNull(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('client_credential_token_expires_at_idx')
      .on(table.expiresAt)
      .where(sql`${table.accessTokenDigest} IS NULL`),
    index('client_credential_token_access_token_digest_idx')
      .on(table.accessTokenDigest)
      .where(sql`${table.accessTokenDigest} IS NOT NULL`),
  ]
)

export const environment = pgTable('environment', {
  /** Use the user id as the key */
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' })
    .unique(),
  variables: json('variables').notNull(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

/** Generic Secrets source configuration, independent of indexed/searchable connectors. */
export const organizationSecretSource = pgTable(
  'organization_secret_source',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    mode: text('mode').$type<'organization' | 'member'>().notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('organization_secret_source_org_unique').on(table.organizationId),
    check(
      'organization_secret_source_mode_check',
      sql`${table.mode} IN ('organization', 'member')`
    ),
  ]
)

/** Ciphertext only; a null owner denotes the organization's shared environment. */
export const organizationSecret = pgTable(
  'organization_secret',
  {
    id: text('id').primaryKey(),
    sourceId: text('source_id')
      .notNull()
      .references(() => organizationSecretSource.id, { onDelete: 'cascade' }),
    ownerUserId: text('owner_user_id').references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    encryptedValue: text('encrypted_value').notNull(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('organization_secret_shared_unique')
      .on(table.sourceId, table.name)
      .where(sql`${table.ownerUserId} IS NULL`),
    uniqueIndex('organization_secret_member_unique')
      .on(table.sourceId, table.ownerUserId, table.name)
      .where(sql`${table.ownerUserId} IS NOT NULL`),
    index('organization_secret_owner_idx').on(table.ownerUserId),
  ]
)

/**
 * An organization's Sim links (go links): `sim/<name>` redirects members to `url`. Names match
 * case- and punctuation-insensitively through `normalized_name`. `{*}` in `url`
 * marks a variable link filled from the path after the name, and `default_url`
 * serves a variable link opened without values. `visit_count` counts redirects.
 */
export const simLink = pgTable(
  'sim_link',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    normalizedName: text('normalized_name').notNull(),
    url: text('url').notNull(),
    defaultUrl: text('default_url'),
    description: text('description'),
    unlisted: boolean('unlisted').notNull().default(false),
    restrictEdit: boolean('restrict_edit').notNull().default(false),
    visitCount: integer('visit_count').notNull().default(0),
    lastVisitedAt: timestamp('last_visited_at'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('sim_link_organization_name_unique').on(table.organizationId, table.normalizedName),
    index('sim_link_created_by_idx').on(table.createdBy),
  ]
)

export const workspaceEnvironment = pgTable(
  'workspace_environment',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    variables: json('variables').notNull().default('{}'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceUnique: uniqueIndex('workspace_environment_workspace_unique').on(table.workspaceId),
  })
)

/** Which principal a run resolved a secret under, and which surface asked for it. */
export const secretUsageScopeEnum = pgEnum('secret_usage_scope', ['workspace', 'personal'])
export const secretUsageSourceEnum = pgEnum('secret_usage_source', ['workflow', 'copilot', 'mcp'])

/**
 * Per-day rollup of which secrets a run actually resolved.
 *
 * Execution logs cannot answer this. They persist the whole *available* encrypted
 * environment rather than what a run referenced, they only evidence a secret where
 * value-matching redaction happened to fire, and they expire under
 * `DataRetentionSettings.logRetentionHours`. A secret's usage trail has to outlive its
 * runs' logs, so it is written here instead of derived from them.
 *
 * Rows are a rollup rather than one per run: a workflow on a one-minute schedule
 * touching three secrets would otherwise write thousands of rows a day, which is also
 * why this is not `audit_log` — that table is a human-scale compliance surface and
 * machine-scale rows would drown it.
 *
 * `secretScope` and `secretOwnerUserId` are part of the key because a workspace secret and a
 * personal secret can share a name — as can two people's personal secrets — and none of them
 * may merge. `lastTriggeredByUserId` is deliberately *not* in the key: a public endpoint
 * called by many people would otherwise fragment one bucket per caller.
 */
export const secretUsage = pgTable(
  'secret_usage',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    /** Matches `credential.envKey`; the trail is keyed by name, not by credential row. */
    secretName: text('secret_name').notNull(),
    secretScope: secretUsageScopeEnum('secret_scope').notNull(),
    /**
     * Whose personal secret this was; empty for a workspace one, which the workspace owns.
     *
     * Two people can hold personal secrets under the same name, and a personal secret shared
     * with the workspace resolves for callers who do not own it, so name and scope alone do
     * not identify a secret. Without this column one person's trail would show another's runs.
     * Not the same as `actorUserId`: a scheduled run resolves the workflow owner's personal
     * slice under the workspace's execution actor.
     */
    secretOwnerUserId: text('secret_owner_user_id').notNull().default(''),
    source: secretUsageSourceEnum('source').notNull(),
    /**
     * Empty for a Copilot or MCP resolution, which has no workflow.
     *
     * Empty string rather than null because both this and `actorUserId` sit inside the unique
     * key below, and Postgres treats nulls as distinct — two Copilot rows would never collide,
     * so the upsert would insert forever instead of incrementing. A sentinel keeps the upsert
     * identity explicit and null-free rather than relying on nullable uniqueness semantics.
     *
     * Deliberately not a foreign key, and neither is `actorUserId`. An `onDelete: 'set null'`
     * would rewrite a key column, so two rows differing only by the deleted id would collide
     * and an ordinary workflow or account deletion would fail on this constraint. They are
     * historical facts in a usage ledger rather than live references, so they are stored as
     * plain ids and joined leniently; a row outliving its workflow is the point of a trail.
     */
    workflowId: text('workflow_id').notNull().default(''),
    /** Whose access authorized the resolution — the run's actor; empty when there is none. */
    actorUserId: text('actor_user_id').notNull().default(''),
    /** UTC day bucket. */
    usageDate: date('usage_date').notNull(),
    useCount: integer('use_count').notNull().default(0),
    lastUsedAt: timestamp('last_used_at').notNull(),
    /** Deep-links the most recent run in Logs, where the block and its code are visible. */
    lastExecutionId: text('last_execution_id'),
    /**
     * The surface the most recent run came in through (`api`, `webhook`, `schedule`,
     * `manual`, `chat`, `copilot`). There is deliberately no separate "triggered by" column:
     * for every trigger kind the executor can name a caller, that caller *is* `actorUserId`,
     * and for the rest (schedule, webhook, workspace key) no human triggered the run at all.
     */
    lastTrigger: text('last_trigger'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    /** Every column is non-null, so ordinary unique semantics make the upsert increment. */
    bucketUnique: uniqueIndex('secret_usage_bucket_unique').on(
      table.workspaceId,
      table.secretName,
      table.secretScope,
      table.secretOwnerUserId,
      table.source,
      table.workflowId,
      table.actorUserId,
      table.usageDate
    ),
    secretRecentIdx: index('secret_usage_secret_recent_idx').on(
      table.workspaceId,
      table.secretName,
      table.secretScope,
      table.secretOwnerUserId,
      table.lastUsedAt.desc()
    ),
  })
)

export const workspaceBYOKKeys = pgTable(
  'workspace_byok_keys',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    encryptedApiKey: text('encrypted_api_key').notNull(),
    /** OpenAI-compatible server root for endpoint providers (`litellm`); null for every other provider. */
    baseUrl: text('base_url'),
    name: text('name'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceProviderIdx: index('workspace_byok_workspace_provider_idx').on(
      table.workspaceId,
      table.providerId
    ),
  })
)

export const organizationBYOKKeys = pgTable(
  'organization_byok_keys',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    encryptedApiKey: text('encrypted_api_key').notNull(),
    /** OpenAI-compatible server root for endpoint providers (`litellm`); null for every other provider. */
    baseUrl: text('base_url'),
    name: text('name'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    organizationProviderIdx: index('organization_byok_organization_provider_idx').on(
      table.organizationId,
      table.providerId
    ),
  })
)

export const settings = pgTable('settings', {
  /** Use the user id as the key */
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' })
    .unique(),

  theme: text('theme').notNull().default('system'),
  autoConnect: boolean('auto_connect').notNull().default(true),

  telemetryEnabled: boolean('telemetry_enabled').notNull().default(true),

  emailPreferences: json('email_preferences').notNull().default('{}'),

  billingUsageNotificationsEnabled: boolean('billing_usage_notifications_enabled')
    .notNull()
    .default(true),

  superUserModeEnabled: boolean('super_user_mode_enabled').notNull().default(true),
  mothershipEnvironment: text('mothership_environment').notNull().default('default'),

  errorNotificationsEnabled: boolean('error_notifications_enabled').notNull().default(true),

  /** 0 = off, 10-50 = grid size */
  snapToGridSize: integer('snap_to_grid_size').notNull().default(0),
  showActionBar: boolean('show_action_bar').notNull().default(true),
  autoFocusOnClick: boolean('auto_focus_on_click').notNull().default(true),

  timezone: text('timezone'),

  /**
   * Copilot auto-allowed integration tools - array of tool IDs that can run without confirmation
   */
  copilotAutoAllowedTools: jsonb('copilot_auto_allowed_tools').notNull().default('[]'),

  lastActiveWorkspaceId: text('last_active_workspace_id'),

  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

export const workflowSchedule = pgTable(
  'workflow_schedule',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'cascade' }),
    deploymentVersionId: text('deployment_version_id').references(
      () => workflowDeploymentVersion.id,
      { onDelete: 'cascade' }
    ),
    deploymentOperationId: text('deployment_operation_id').references(
      (): AnyPgColumn => workflowDeploymentOperation.id,
      { onDelete: 'set null' }
    ),
    blockId: text('block_id'),
    cronExpression: text('cron_expression'),
    nextRunAt: timestamp('next_run_at'),
    lastRanAt: timestamp('last_ran_at'),
    lastQueuedAt: timestamp('last_queued_at'),
    /** "manual", "webhook", "schedule" */
    triggerType: text('trigger_type').notNull(),
    timezone: text('timezone').notNull().default('UTC'),
    failedCount: integer('failed_count').notNull().default(0),
    infraRetryCount: integer('infra_retry_count').notNull().default(0),
    /** 'active', 'disabled', or 'completed' */
    status: text('status').notNull().default('active'),
    /**
     * Why Sim turned the schedule off (a `ScheduleDisableReason`). Null when a
     * person disabled it; read it through `readScheduleDisableReason`, which
     * ignores it unless `status` is 'disabled'.
     */
    disabledReason: text('disabled_reason'),
    lastFailedAt: timestamp('last_failed_at'),
    /** 'workflow' or 'job' */
    sourceType: text('source_type').notNull().default('workflow'),
    jobTitle: text('job_title'),
    prompt: text('prompt'),
    /** 'persistent' or 'until_complete' */
    lifecycle: text('lifecycle').notNull().default('persistent'),
    successCondition: text('success_condition'),
    maxRuns: integer('max_runs'),
    runCount: integer('run_count').notNull().default(0),
    sourceChatId: text('source_chat_id'),
    sourceTaskName: text('source_task_name'),
    sourceUserId: text('source_user_id').references(() => user.id, { onDelete: 'cascade' }),
    sourceWorkspaceId: text('source_workspace_id').references(() => workspace.id, {
      onDelete: 'cascade',
    }),
    secretScope: text('secret_scope').notNull().default('all'),
    mountedSecrets: jsonb('mounted_secrets').$type<string[]>().notNull().default([]),
    jobHistory: jsonb('job_history').$type<Array<{ timestamp: string; summary: string }>>(),
    /** `@`-mentioned resources / `/`-invoked skills captured with the prompt, resolved into the agent run at fire time. */
    contexts: jsonb('contexts').$type<Array<Record<string, unknown>>>(),
    /** ISO timestamps of recurring occurrences the user deleted individually (EXDATE); the executor skips them. */
    excludedDates: jsonb('excluded_dates').$type<string[]>(),
    /** Recurrence end boundary: the schedule completes once its next run would fall after this instant. */
    endsAt: timestamp('ends_at'),
    /**
     * A job's spend cap per run in USD; the run pauses once its settled cost reaches it. Null
     * takes the default cap. Unused by workflow schedules.
     */
    runBudgetUsd: decimal('run_budget_usd', { precision: 12, scale: 4 }),
    archivedAt: timestamp('archived_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => {
    return {
      workflowBlockUnique: uniqueIndex('workflow_schedule_workflow_block_deployment_unique')
        .on(table.workflowId, table.blockId, table.deploymentVersionId)
        .where(sql`${table.archivedAt} IS NULL`),
      deploymentVersionIdx: index('workflow_schedule_deployment_version_idx').on(
        table.deploymentVersionId
      ),
      deploymentOperationIdx: index('workflow_schedule_deployment_operation_idx').on(
        table.deploymentOperationId
      ),
      workflowDeploymentIdx: index('workflow_schedule_workflow_deployment_idx').on(
        table.workflowId,
        table.deploymentVersionId
      ),
      archivedAtPartialIdx: index('workflow_schedule_archived_at_partial_idx')
        .on(table.archivedAt)
        .where(sql`${table.archivedAt} IS NOT NULL`),
      sourceWorkspaceSourceTypeIdx: index(
        'idx_workflow_schedule_on_source_workspace_id_source_t_c07f3bba6'
      ).on(table.sourceWorkspaceId, table.sourceType, table.archivedAt, table.status),
      dueWorkflowIdx: index('workflow_schedule_due_workflow_idx')
        .on(table.nextRunAt, table.lastQueuedAt, table.deploymentVersionId, table.workflowId)
        .where(
          sql`${table.archivedAt} IS NULL AND ${table.status} NOT IN ('disabled', 'completed') AND (${table.sourceType} = 'workflow' OR ${table.sourceType} IS NULL)`
        ),
      dueJobIdx: index('workflow_schedule_due_job_idx')
        .on(table.nextRunAt, table.lastQueuedAt)
        .where(
          sql`${table.archivedAt} IS NULL AND ${table.status} NOT IN ('disabled', 'completed') AND ${table.sourceType} = 'job'`
        ),
    }
  }
)

export const jobExecutionLogs = pgTable(
  'job_execution_logs',
  {
    id: text('id').primaryKey(),
    scheduleId: text('schedule_id').references(() => workflowSchedule.id, { onDelete: 'set null' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    executionId: text('execution_id').notNull(),
    level: text('level').notNull(),
    status: text('status').notNull().default('running'),
    trigger: text('trigger').notNull(),
    startedAt: timestamp('started_at').notNull(),
    endedAt: timestamp('ended_at'),
    totalDurationMs: integer('total_duration_ms'),
    executionData: jsonb('execution_data').notNull().default('{}'),
    cost: jsonb('cost'),
    /**
     * The schedule occurrence this run is for. With the schedule it names the run once:
     * `execution_id` is derived from both and is the job turn's run id. Null on legacy rows.
     */
    occurrenceAt: timestamp('occurrence_at'),
    /** 'met' | 'not_met' | 'blocked' | 'failed' | 'skipped_busy' | 'skipped_budget' | 'interrupted' */
    outcome: text('outcome'),
    summary: text('summary'),
    /** The billing request the run's charges settle under, recorded when its first leg is admitted. */
    billingRequestId: text('billing_request_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    scheduleOccurrenceUnique: uniqueIndex('job_execution_logs_schedule_occurrence_unique').on(
      table.scheduleId,
      table.occurrenceAt
    ),
    billingRequestUnique: uniqueIndex('job_execution_logs_billing_request_unique')
      .on(table.billingRequestId)
      .where(sql`${table.billingRequestId} IS NOT NULL`),
    openRunsIdx: index('job_execution_logs_open_idx')
      .on(table.startedAt)
      .where(sql`${table.status} IN ('queued', 'running')`),
    workspaceStartedAtIdx: index('job_execution_logs_workspace_started_at_idx').on(
      table.workspaceId,
      table.startedAt
    ),
    workspaceEndedAtIdIdx: index('job_execution_logs_workspace_ended_at_id_idx').on(
      table.workspaceId,
      sql`date_trunc('milliseconds', ${table.endedAt})`,
      table.id
    ),
    executionIdUnique: uniqueIndex('job_execution_logs_execution_id_unique').on(table.executionId),
    triggerIdx: index('job_execution_logs_trigger_idx').on(table.trigger),
  })
)

export const webhook = pgTable(
  'webhook',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    deploymentVersionId: text('deployment_version_id').references(
      () => workflowDeploymentVersion.id,
      { onDelete: 'cascade' }
    ),
    registrationStatus: text('registration_status'),
    registrationGeneration: integer('registration_generation'),
    configFingerprint: text('config_fingerprint'),
    preparedAt: timestamp('prepared_at'),
    blockId: text('block_id'),
    /**
     * URL-addressable webhook path. NULL for shared-app providers (e.g. the
     * native Slack and TikTok triggers) whose events arrive on a single shared
     * endpoint and route by `routingKey` instead of a per-workflow path.
     */
    path: text('path'),
    /**
     * Tenant routing key for shared-app providers, such as Slack `team_id` or
     * TikTok `open_id`, derived server-side from the connected credential at
     * deploy time — never user input. Inbound events match on this after HMAC
     * verification.
     */
    routingKey: text('routing_key'),
    /** e.g., "whatsapp", "github", etc. */
    provider: text('provider'),
    /** Secret leaves may be sealed at rest; reads open them (`sealedJson`). */
    providerConfig: sealedJson('provider_config', { dataType: 'json', shape: 'webhookConfig' }),
    isActive: boolean('is_active').notNull().default(true),
    /** Track consecutive failures */
    failedCount: integer('failed_count').default(0),
    lastFailedAt: timestamp('last_failed_at'),
    archivedAt: timestamp('archived_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => {
    return {
      pathIdx: uniqueIndex('path_deployment_unique')
        .on(table.path, table.deploymentVersionId)
        .where(sql`${table.archivedAt} IS NULL`),
      deploymentVersionIdx: index('webhook_deployment_version_idx').on(table.deploymentVersionId),
      workflowDeploymentIdx: index('webhook_workflow_deployment_idx').on(
        table.workflowId,
        table.deploymentVersionId
      ),
      // Shared-app inbound routing (Slack native OAuth trigger). routingKey leads.
      routingKeyActiveIdx: index('webhook_routing_key_active_idx')
        .on(table.routingKey, table.provider)
        .where(sql`${table.archivedAt} IS NULL AND ${table.routingKey} IS NOT NULL`),
      archivedAtPartialIdx: index('webhook_archived_at_partial_idx')
        .on(table.archivedAt)
        .where(sql`${table.archivedAt} IS NOT NULL`),
      providerActiveWorkflowDeploymentIdx: index(
        'idx_webhook_on_provider_is_active_workflow_id_deploym_bdeed5468'
      ).on(table.provider, table.isActive, table.workflowId, table.deploymentVersionId),
      workflowBlockUpdatedDescIdx: index('idx_webhook_on_workflow_id_block_id_updated_at_desc').on(
        table.workflowId,
        table.blockId,
        table.updatedAt.desc()
      ),
      activeRegistrationUnique: uniqueIndex('webhook_active_registration_unique')
        .on(table.workflowId, table.blockId)
        .where(
          sql`${table.registrationStatus} = 'active' AND ${table.blockId} IS NOT NULL AND ${table.archivedAt} IS NULL`
        ),
      candidateRegistrationUnique: uniqueIndex('webhook_candidate_registration_unique')
        .on(table.workflowId, table.blockId)
        .where(sql`${table.registrationStatus} = 'candidate' AND ${table.blockId} IS NOT NULL`),
      registrationGenerationIdx: index('webhook_registration_status_generation_idx').on(
        table.workflowId,
        table.registrationStatus,
        table.registrationGeneration
      ),
      registrationStatusCheck: check(
        'webhook_registration_status_check',
        sql`${table.registrationStatus} IS NULL OR ${table.registrationStatus} IN ('active', 'candidate', 'retired', 'orphaned')`
      ),
      registrationGenerationCheck: check(
        'webhook_registration_generation_check',
        sql`${table.registrationGeneration} IS NULL OR ${table.registrationGeneration} >= 0`
      ),
    }
  }
)

/**
 * Owns a normalized path independently from registration generations.
 */
export const webhookPathClaim = pgTable(
  'webhook_path_claim',
  {
    path: text('path').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workflowIdx: index('webhook_path_claim_workflow_idx').on(table.workflowId),
    generationCheck: check('webhook_path_claim_generation_check', sql`${table.generation} >= 0`),
  })
)

/**
 * Cooldown state for Sim workspace-event trigger subscriptions.
 *
 * Keyed by (workflowId, blockId, scopeKey) rather than the webhook row because
 * webhook rows are recreated per deployment version — state stored there would
 * reset on every redeploy. `scopeKey` is '' for subscription-level cooldowns
 * and the source workflow ID for per-source-workflow rules (no_activity).
 */
export const simTriggerState = pgTable(
  'sim_trigger_state',
  {
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    blockId: text('block_id').notNull(),
    scopeKey: text('scope_key').notNull().default(''),
    lastFiredAt: timestamp('last_fired_at'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.workflowId, table.blockId, table.scopeKey] }),
  })
)

/** What an API key may do: `read` keys are refused every operation that changes state. */
export const apiKeyAccessEnum = pgEnum('api_key_access', ['read', 'write'])

export const apiKey = pgTable(
  'api_key',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** Only set for workspace keys */
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    key: text('key').notNull().unique(),
    keyHash: text('key_hash'),
    type: text('type').notNull().default('personal'),
    access: apiKeyAccessEnum('access').notNull().default('write'),
    /**
     * What a personal key may do. Null is a key from before scopes existed, or a workspace key; a
     * list grants only the scopes it names, so an empty or unknown one grants nothing. `access` is
     * still written beside it: `write` only with `api:write`.
     */
    scopes: text('scopes').array(),
    lastUsed: timestamp('last_used'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    expiresAt: timestamp('expires_at'),
  },
  (table) => ({
    workspaceTypeCheck: check(
      'workspace_type_check',
      sql`(type = 'workspace' AND workspace_id IS NOT NULL) OR (type = 'personal' AND workspace_id IS NULL)`
    ),
    workspaceTypeIdx: index('api_key_workspace_type_idx').on(table.workspaceId, table.type),
    userTypeIdx: index('api_key_user_type_idx').on(table.userId, table.type),
    keyHashIdx: uniqueIndex('api_key_key_hash_idx').on(table.keyHash),
  })
)

/**
 * An API key the organization owns, for its own automation.
 *
 * Kept apart from `api_key` on purpose: every `api_key` row belongs to a person
 * and is deleted with them, and every surface that reads `api_key` treats a row
 * as a personal or workspace key. An organization key has no person behind it
 * and reaches only the v2 operations that admit it, so no reader of `api_key`
 * can mistake it for either. Only the hash is stored, so the secret is shown
 * once at creation.
 */
export const organizationApiKey = pgTable(
  'organization_api_key',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    keyHash: text('key_hash').notNull(),
    /** The key's prefix and last four characters, for telling keys apart in the settings list. */
    displayKey: text('display_key').notNull(),
    scopes: jsonb('scopes').$type<OrganizationApiKeyScope[]>().notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    lastUsed: timestamp('last_used'),
    expiresAt: timestamp('expires_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    keyHashUnique: uniqueIndex('organization_api_key_key_hash_unique').on(table.keyHash),
    organizationNameUnique: uniqueIndex('organization_api_key_organization_name_unique').on(
      table.organizationId,
      table.name
    ),
  })
)

/**
 * An HTTPS endpoint an organization registered to receive signed events. The signing secret is
 * stored encrypted and shown only when created or rotated; a rotated-out secret keeps signing
 * alongside the new one until `previous_secret_expires_at`.
 *
 * Events are written by the SQL function `enqueue_organization_webhook_event`, which the
 * `permissions` statement triggers and the application both call. Migration
 * `0510_organization_webhooks.sql` installs the function and triggers, and
 * `scripts/apply-organization-webhook-triggers.ts` installs them on push-managed databases;
 * Drizzle models neither.
 */
export const organizationWebhookEndpoint = pgTable(
  'organization_webhook_endpoint',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    url: text('url').notNull(),
    description: text('description'),
    eventTypes: text('event_types').array().notNull(),
    encryptedSecret: text('encrypted_secret').notNull(),
    previousEncryptedSecret: text('previous_encrypted_secret'),
    previousSecretExpiresAt: timestamp('previous_secret_expires_at'),
    secretRotatedAt: timestamp('secret_rotated_at'),
    status: text('status', { enum: ['active', 'disabled'] })
      .notNull()
      .default('active'),
    disabledReason: text('disabled_reason', { enum: ['manual', 'failing'] }),
    disabledAt: timestamp('disabled_at'),
    /**
     * The first failed attempt of the current failure streak. A success clears it, and a failure
     * long enough after the previous one (`last_failure_at`) starts a new streak.
     */
    failingSince: timestamp('failing_since'),
    /** The latest failed attempt; cleared with `failing_since`. */
    lastFailureAt: timestamp('last_failure_at'),
    /** Until when one drain owns the endpoint's queue; it lapses on its own if that drain dies. */
    drainLockedUntil: timestamp('drain_locked_until'),
    lastSuccessAt: timestamp('last_success_at'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    organizationCreatedIdx: index('organization_webhook_endpoint_org_created_idx').on(
      table.organizationId,
      table.createdAt,
      table.id
    ),
    /** Serves the subscription check `enqueue_organization_webhook_event` runs on every change. */
    activeOrganizationIdx: index('organization_webhook_endpoint_active_org_idx')
      .on(table.organizationId)
      .where(sql`${table.status} = 'active'`),
    statusCheck: check(
      'organization_webhook_endpoint_status_check',
      sql`${table.status} in ('active', 'disabled')`
    ),
    disabledStateCheck: check(
      'organization_webhook_endpoint_disabled_state_check',
      sql`(${table.status} = 'active' and ${table.disabledReason} is null and ${table.disabledAt} is null) or (${table.status} = 'disabled' and ${table.disabledReason} is not null and ${table.disabledReason} in ('manual', 'failing') and ${table.disabledAt} is not null)`
    ),
  })
)

/**
 * One organization event, stored as the exact envelope every endpoint receives (`payload`), so
 * its id stays the same across retries and redeliveries. Pruned after 30 days, which is also what
 * removes a deleted organization's events: `organization_id` has no foreign key, so recording an
 * event from a membership change never locks the organization row.
 */
export const organizationWebhookEvent = pgTable(
  'organization_webhook_event',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    organizationCreatedIdx: index('organization_webhook_event_org_created_idx').on(
      table.organizationId,
      table.createdAt,
      table.id
    ),
    createdIdx: index('organization_webhook_event_created_idx').on(table.createdAt),
  })
)

/**
 * What became of each item a departed member's retired workspace held: moved to another workspace,
 * or deleted with the workspace. One row per item and retirement (`retired_at` is the workspace's),
 * so the first outcome stands, and a member who returns and leaves again starts a new record.
 *
 * The row is a snapshot of all the report shows, and the workspace and item ids carry no foreign
 * key, because it outlives both. `details` holds the kind's own fields and never a credential,
 * token, webhook path or configuration.
 *
 * Rows last until the organization is deleted, so item names here outlive its data retention
 * windows. A workspace deleted before this table was written to has none.
 */
export const retiredWorkspaceItemOutcome = pgTable(
  'retired_workspace_item_outcome',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    sourceWorkspaceId: text('source_workspace_id').notNull(),
    retiredAt: timestamp('retired_at').notNull(),
    itemKind: text('item_kind')
      .$type<'workflow' | 'schedule' | 'deployment' | 'knowledge_base' | 'table' | 'file'>()
      .notNull(),
    itemId: text('item_id').notNull(),
    /** The workflow a schedule or deployment belongs to. */
    parentItemId: text('parent_item_id'),
    itemName: text('item_name').notNull(),
    itemCreatedAt: timestamp('item_created_at').notNull(),
    itemLastUsedAt: timestamp('item_last_used_at'),
    itemUsage: text('item_usage').$type<'used' | 'never_used' | 'not_tracked'>().notNull(),
    details: jsonb('details').$type<Record<string, unknown>>().notNull(),
    outcome: text('outcome').$type<'moved' | 'deleted'>().notNull(),
    targetWorkspaceId: text('target_workspace_id').references(() => workspace.id, {
      onDelete: 'set null',
    }),
    actorKind: text('actor_kind').$type<'user' | 'organization_api_key' | 'system'>().notNull(),
    actorId: text('actor_id'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    /** Also finds a retirement's rows of one kind, which the report then orders by name. */
    itemUnique: uniqueIndex('retired_workspace_item_outcome_item_unique').on(
      table.sourceWorkspaceId,
      table.retiredAt,
      table.itemKind,
      table.itemId
    ),
    organizationIdx: index('retired_workspace_item_outcome_organization_idx').on(
      table.organizationId
    ),
    targetWorkspaceIdx: index('retired_workspace_item_outcome_target_idx')
      .on(table.targetWorkspaceId)
      .where(sql`${table.targetWorkspaceId} IS NOT NULL`),
    itemKindCheck: check(
      'retired_workspace_item_outcome_item_kind_check',
      sql`${table.itemKind} in ('workflow', 'schedule', 'deployment', 'knowledge_base', 'table', 'file')`
    ),
    outcomeCheck: check(
      'retired_workspace_item_outcome_outcome_check',
      sql`${table.outcome} in ('moved', 'deleted')`
    ),
    actorCheck: check(
      'retired_workspace_item_outcome_actor_check',
      sql`(${table.actorKind} = 'system' and ${table.actorId} is null) or (${table.actorKind} in ('user', 'organization_api_key') and ${table.actorId} is not null)`
    ),
  })
)

/**
 * One event's delivery to one endpoint. Fan-out creates the first; a manual redelivery adds
 * another for the same pair (`redelivery_of_id`), and at most one per pair is pending at a time.
 * Response bodies are never stored.
 */
export const organizationWebhookDelivery = pgTable(
  'organization_webhook_delivery',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => organizationWebhookEvent.id, { onDelete: 'cascade' }),
    endpointId: text('endpoint_id')
      .notNull()
      .references(() => organizationWebhookEndpoint.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').notNull(),
    /** The event's `created_at`, copied so the endpoint's queue is read in event order by index. */
    eventCreatedAt: timestamp('event_created_at').notNull(),
    status: text('status', { enum: ['pending', 'succeeded', 'failed', 'cancelled'] })
      .notNull()
      .default('pending'),
    attempts: integer('attempts').notNull().default(0),
    nextAttemptAt: timestamp('next_attempt_at'),
    /** Retries stop here, 24 hours after the delivery was created. */
    expiresAt: timestamp('expires_at').notNull(),
    lastAttemptAt: timestamp('last_attempt_at'),
    lastResponseStatus: integer('last_response_status'),
    lastError: text('last_error'),
    completedAt: timestamp('completed_at'),
    redeliveryOfId: text('redelivery_of_id').references(
      (): AnyPgColumn => organizationWebhookDelivery.id,
      { onDelete: 'set null' }
    ),
    requestedBy: text('requested_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    /** Makes a replayed fan-out insert nothing. */
    fanOutUnique: uniqueIndex('organization_webhook_delivery_fan_out_unique')
      .on(table.eventId, table.endpointId)
      .where(sql`${table.redeliveryOfId} is null`),
    pendingUnique: uniqueIndex('organization_webhook_delivery_pending_unique')
      .on(table.eventId, table.endpointId)
      .where(sql`${table.status} = 'pending'`),
    /** Backs the event delete cascade, which the partial indexes cannot serve. */
    eventIdx: index('organization_webhook_delivery_event_idx').on(table.eventId),
    /** The endpoint's queue, in the order its drain sends it. */
    pendingQueueIdx: index('organization_webhook_delivery_pending_queue_idx')
      .on(table.endpointId, table.eventCreatedAt, table.eventId, table.createdAt, table.id)
      .where(sql`${table.status} = 'pending'`),
    endpointCreatedIdx: index('organization_webhook_delivery_endpoint_created_idx').on(
      table.endpointId,
      table.createdAt.desc(),
      table.id
    ),
    statusCheck: check(
      'organization_webhook_delivery_status_check',
      sql`${table.status} in ('pending', 'succeeded', 'failed', 'cancelled')`
    ),
  })
)

export const billingBlockedReasonEnum = pgEnum('billing_blocked_reason', [
  'payment_failed',
  'dispute',
])

export const billingEntityTypeEnum = pgEnum('billing_entity_type', ['user', 'organization'])

export const userStats = pgTable('user_stats', {
  id: text('id').primaryKey(),
  userId: text('user_id')
    .notNull()
    .references(() => user.id, { onDelete: 'cascade' })
    .unique(),
  /** Default $5 (1,000 credits) for free plan, null for team/enterprise */
  currentUsageLimit: decimal('current_usage_limit').default(DEFAULT_FREE_CREDITS.toString()),
  usageLimitUpdatedAt: timestamp('usage_limit_updated_at').defaultNow(),
  /** Previous-period usage; written by the cycle-close sweep from ledger sums. */
  lastPeriodCost: decimal('last_period_cost').default('0'),
  /**
   * Threshold/final billing tracker.
   *
   * Incremented when threshold billing collects overage mid-period; reset to
   * zero by the cycle-close sweep at period rollover. It is not incremented
   * by the ordinary per-usage ledger write path.
   */
  /** Amount of overage already billed via threshold billing */
  billedOverageThisPeriod: decimal('billed_overage_this_period').notNull().default('0'),
  /**
   * Credit balance tracker.
   *
   * Still debited/credited by billing lifecycle paths and threshold/final
   * overage collection. It is not a per-usage aggregate counter.
   */
  creditBalance: decimal('credit_balance').notNull().default('0'),
  /** Previous-period Copilot cost; written by the cycle-close sweep from copilot-source ledger sums. */
  lastPeriodCopilotCost: decimal('last_period_copilot_cost').default('0'),
  /**
   * Storage upload/delete hot-path tracker for personal plans.
   *
   * This remains a direct aggregate write for personal file storage changes;
   * org-scoped storage writes update `organization.storageUsedBytes`.
   */
  storageUsedBytes: bigint('storage_used_bytes', { mode: 'number' }).notNull().default(0),
  /**
   * Whether the personal free-tier allowance counts toward this user's limit.
   * False when the account reuses an identity from a recently deleted account
   * (see `deletedAccountIdentity`): the free allowance is granted once per
   * person, not once per account row. Prepaid credit and paid plans are unaffected.
   */
  freeTierEligible: boolean('free_tier_eligible').notNull().default(true),
  billingBlocked: boolean('billing_blocked').notNull().default(false),
  billingBlockedReason: billingBlockedReasonEnum('billing_blocked_reason'),
  /**
   * Highest usage-limit threshold already emailed per category (e.g.
   * `{ storage: 80, tables: 100 }`). Prevents re-spamming the same warning;
   * re-arms when usage drops back below the re-arm band. Keyed by limit
   * category ('storage' | 'tables'); seats live on `organization`. `credits`
   * instead holds the threshold emailed for the billing period and limit in
   * `creditsPeriod` (start, epoch seconds) and `creditsLimit` (cents), so a new
   * period or a changed limit re-arms it without a reset (see
   * `claimCreditsThreshold`).
   *
   * Dedup granularity is per billing account per category — intentionally NOT
   * per table, so a user hitting the row limit on several tables gets one
   * 'tables' warning, not one per table (the email still names the table that
   * triggered it).
   */
  limitNotifications: jsonb('limit_notifications')
    .$type<Record<string, number>>()
    .notNull()
    .default({}),
})

/**
 * Keyed one-way digests of the sign-in identities (canonical email, OAuth
 * provider subject) of accounts deleted at their holder's request, kept for a
 * bounded window so a new account on the same identity does not receive a
 * second free-tier allowance. Holds no user id, address, or other profile
 * data. The digests are pseudonymous: the server key (derived from
 * `BETTER_AUTH_SECRET`) can test a candidate identity against them, and
 * rotating that secret orphans them. Rows are purged once `expiresAt` passes.
 */
export const deletedAccountIdentity = pgTable(
  'deleted_account_identity',
  {
    /** HMAC-SHA256 (hex) of `<kind>:<canonical identity>`. */
    identityHash: text('identity_hash').primaryKey(),
    deletedAt: timestamp('deleted_at').notNull().defaultNow(),
    expiresAt: timestamp('expires_at').notNull(),
  },
  (table) => ({
    expiresAtIdx: index('deleted_account_identity_expires_at_idx').on(table.expiresAt),
  })
)

export const customTools = pgTable(
  'custom_tools',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    title: text('title').notNull(),
    schema: json('schema').notNull(),
    code: text('code').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceTitleUnique: uniqueIndex('custom_tools_workspace_title_unique').on(
      table.workspaceId,
      table.title
    ),
  })
)

export const skill = pgTable(
  'skill',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    description: text('description').notNull(),
    content: text('content').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceNameUnique: uniqueIndex('skill_workspace_name_unique').on(
      table.workspaceId,
      table.name
    ),
  })
)

/**
 * Editor grants for a skill. A row makes the user an editor (edit, delete,
 * share); workspace admins are derived editors and need no rows. Everyone with
 * workspace access can see and use every skill regardless of rows.
 */
export const skillMember = pgTable(
  'skill_member',
  {
    id: text('id').primaryKey(),
    skillId: text('skill_id')
      .notNull()
      .references(() => skill.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    invitedBy: text('invited_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: index('skill_member_user_id_idx').on(table.userId),
    uniqueMembership: uniqueIndex('skill_member_unique').on(table.skillId, table.userId),
  })
)

export const subscription = pgTable(
  'subscription',
  {
    id: text('id').primaryKey(),
    plan: text('plan').notNull(),
    referenceId: text('reference_id').notNull(),
    stripeCustomerId: text('stripe_customer_id'),
    stripeSubscriptionId: text('stripe_subscription_id'),
    status: text('status'),
    periodStart: timestamp('period_start'),
    periodEnd: timestamp('period_end'),
    cancelAtPeriodEnd: boolean('cancel_at_period_end'),
    cancelAt: timestamp('cancel_at'),
    canceledAt: timestamp('canceled_at'),
    endedAt: timestamp('ended_at'),
    seats: integer('seats'),
    trialStart: timestamp('trial_start'),
    trialEnd: timestamp('trial_end'),
    billingInterval: text('billing_interval'),
    stripeScheduleId: text('stripe_schedule_id'),
    metadata: json('metadata'),
    /**
     * Durable cycle-close marker: the `periodStart` of the most recent period
     * whose close (final overage collection, `billedOverageThisPeriod` reset,
     * last-period bookkeeping) has been committed. The daily cycle-close sweep
     * closes the previous period whenever this lags the row's `periodStart`,
     * then advances it. Null = never initialized; the first sweep initializes
     * it to the current `periodStart` without billing so historical periods
     * are never retroactively closed. A deleted subscription's terminal
     * settlement advances it to `periodEnd`: every period ending at or before
     * the marker is settled, and a later charge into one is refused.
     */
    lastClosedPeriodStart: timestamp('last_closed_period_start'),
    /**
     * Seat-months of usage an annual Team plan's current period includes. A seat added partway
     * through the year includes only the months left, matching Stripe's prorated charge, so a late
     * seat cannot buy a full year of credits. Valid only while `allowancePeriodStart` equals
     * `periodStart`; otherwise the period includes `seats × 12`. The hourly billing reconcile keeps
     * it in step with `seats` (`allowanceSeats` is the count it last accounted for).
     */
    allowancePeriodStart: timestamp('allowance_period_start'),
    allowanceSeats: integer('allowance_seats'),
    allowanceSeatMonths: decimal('allowance_seat_months'),
  },
  (table) => ({
    referenceStatusIdx: index('subscription_reference_status_idx').on(
      table.referenceId,
      table.status
    ),
    /**
     * Partial index for the cycle-close sweep's keyset iteration: exactly the
     * settled subscriptions whose close marker lags the current period. The
     * predicate must mirror the sweep query in `lib/billing/cycle-close.ts`
     * (status list = SETTLED_SUBSCRIPTION_STATUSES, hardcoded here because
     * packages cannot import from apps); a drifted predicate degrades to a
     * seq scan, never a wrong result. The index stays tiny — closes remove
     * rows from it — so the candidate scan is O(lagging), not O(fleet).
     */
    cycleCloseLaggingIdx: index('subscription_cycle_close_lagging_idx')
      .on(table.id)
      .where(
        sql`${table.status} in ('active', 'past_due') and ${table.periodStart} is not null and (${table.lastClosedPeriodStart} is null or ${table.lastClosedPeriodStart} < ${table.periodStart})`
      ),
    enterpriseMetadataCheck: check(
      'check_enterprise_metadata',
      sql`plan != 'enterprise' OR metadata IS NOT NULL`
    ),
  })
)

/**
 * A sponsorship of one subscription: an admin-issued, fully discounted Team or Enterprise plan that
 * ends on a set date. The row is the source of truth for the sponsorship's lifecycle; the Stripe
 * subscription carries the same terms (`sponsored`, `sponsorshipEndsAt` metadata, the 100% coupon
 * and `cancel_at`) because the lifecycle sync writes them there. It is created in the transaction
 * that writes the sponsored subscription row and outlives the sponsorship: once the paid phase
 * starts, `continuedAt` is set and the subscription bills as an ordinary paid plan.
 */
export const subscriptionSponsorship = pgTable(
  'subscription_sponsorship',
  {
    subscriptionId: text('subscription_id')
      .primaryKey()
      .references(() => subscription.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** `team` (Pro or Max for Teams) or `enterprise` (an Enterprise pilot). */
    kind: text('kind').$type<'team' | 'enterprise'>().notNull(),
    /**
     * The seats the sponsorship covers: its fixed seat cap and, for a Team, its allowance. Set at
     * issue and when an admin changes a pilot's seats; the subscription row's seats follow it.
     */
    seats: integer('seats').notNull(),
    /** When the sponsored phase ends: Stripe's `cancel_at`, or the paid phase's start. */
    endsAt: timestamp('ends_at').notNull(),
    /** The end date it was issued with, so a moved date shows as extended. */
    originalEndsAt: timestamp('original_ends_at').notNull(),
    /** Bumped by every lifecycle change that the sponsorship sync must carry to Stripe. */
    revision: integer('revision').notNull().default(0),
    /**
     * The last revision the sync saw Stripe hold. Diagnostic: nothing reads it to decide what to
     * write; a change still above it once the sponsorship ended is reported as never reaching
     * Stripe (the sync's too-late error).
     */
    appliedRevision: integer('applied_revision').notNull().default(0),
    /**
     * How the sponsorship continues on paid at `endsAt`, or null when it simply ends:
     * `{source, requestedAt, requestedByUserId, card?, contract?}`. A Team continues on the card
     * its owner saved, an Enterprise pilot on the contract an admin converted it to.
     */
    continuation: jsonb('continuation').$type<SponsorshipContinuationRecord>(),
    /** Set when an admin ended the sponsorship now; nothing is synced to Stripe after it. */
    endRequestedAt: timestamp('end_requested_at'),
    /** Set when the paid phase started; the subscription is an ordinary paid plan from then on. */
    continuedAt: timestamp('continued_at'),
    /**
     * A sponsored Team's rollover settlement: how much of its elapsed, still unclosed period's
     * overage has been dealt with, whether taken from prepaid credit or absorbed, and the
     * `periodStart` that period ended at. Set when the period rolls over so the new period's limit
     * never counts credit the elapsed period used; cycle close then takes only what was recorded
     * since. Counts only while `rolloverSettledPeriodStart` equals the period being closed, so a
     * settlement left from an earlier period is never mistaken for this one.
     */
    rolloverSettledPeriodStart: timestamp('rollover_settled_period_start'),
    rolloverSettledAmount: decimal('rollover_settled_amount'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    /** Live-sponsorship lookups by organization, and `ON DELETE CASCADE` from it. */
    organizationIdx: index('subscription_sponsorship_organization_idx').on(table.organizationId),
    kindValid: check(
      'subscription_sponsorship_kind_check',
      sql`${table.kind} IS NOT NULL AND ${table.kind} IN ('team', 'enterprise')`
    ),
    seatsValid: check(
      'subscription_sponsorship_seats_check',
      sql`${table.seats} IS NOT NULL AND ${table.seats} >= 1`
    ),
    /** Stripe dates are whole seconds, so the end date is stored on one. */
    endsAtWholeSecond: check(
      'subscription_sponsorship_ends_at_check',
      sql`date_trunc('second', ${table.endsAt}) = ${table.endsAt}`
    ),
    revisionValid: check(
      'subscription_sponsorship_revision_check',
      sql`${table.revision} IS NOT NULL AND ${table.revision} >= 0 AND ${table.appliedRevision} IS NOT NULL AND ${table.appliedRevision} >= 0 AND ${table.appliedRevision} <= ${table.revision}`
    ),
    /**
     * A Team continues on the owner's card, an Enterprise pilot on its converted contract. A
     * missing key reads as NULL, which COALESCE fails rather than lets through.
     */
    continuationValid: check(
      'subscription_sponsorship_continuation_check',
      sql`${table.continuation} IS NULL OR COALESCE(jsonb_typeof(${table.continuation}) = 'object'
        AND ${table.continuation} ->> 'source' IN ('owner', 'admin')
        AND jsonb_typeof(${table.continuation} -> CASE WHEN ${table.kind} = 'team' THEN 'card' ELSE 'contract' END) = 'object', false)`
    ),
    continuedNeedsContinuation: check(
      'subscription_sponsorship_continued_at_check',
      sql`${table.continuedAt} IS NULL OR ${table.continuation} IS NOT NULL`
    ),
    /** Only a sponsored Team spends prepaid credit, so only it settles a rollover. */
    rolloverSettlement: check(
      'subscription_sponsorship_rollover_check',
      sql`(${table.rolloverSettledPeriodStart} IS NULL AND ${table.rolloverSettledAmount} IS NULL)
        OR (${table.rolloverSettledPeriodStart} IS NOT NULL AND ${table.rolloverSettledAmount} IS NOT NULL AND ${table.rolloverSettledAmount} >= 0 AND ${table.kind} = 'team')`
    ),
  })
)

/** A sponsorship's continuation as `subscription_sponsorship.continuation` stores it. */
export interface SponsorshipContinuationRecord {
  /** An owner's own choice, which the owner may withdraw, or an admin conversion, which they may not. */
  source: 'owner' | 'admin'
  requestedAt: string
  requestedByUserId: string | null
  /** The card the owner saved for a Team continuation. */
  card?: { paymentMethodId: string; setupSessionId: string; label: string }
  /** The contract an admin converted an Enterprise sponsorship to. */
  contract?: { priceId: string; invoiceAmountCents: number; billingInterval: 'month' | 'year' }
}

/**
 * One seat true-up window of a self-serve Enterprise contract: a quarter of an annual term, or a
 * monthly term. The seat sweep raises `peakExtraSeats` to the most members past the contract it
 * sees while the window is open, priced at the rate in force when the window opened, then bills
 * them once the window closes and stamps `billedAt`, so each window is invoiced at most once.
 */
export const enterpriseSeatTrueUp = pgTable(
  'enterprise_seat_true_up',
  {
    id: text('id').primaryKey(),
    subscriptionId: text('subscription_id')
      .notNull()
      .references(() => subscription.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    windowStart: timestamp('window_start').notNull(),
    windowEnd: timestamp('window_end').notNull(),
    peakExtraSeats: integer('peak_extra_seats').notNull(),
    /** The contract's rate per seat per month when the window opened. */
    seatPriceCents: integer('seat_price_cents').notNull(),
    /** What the closed window was invoiced; null while it is open. */
    amountCents: integer('amount_cents'),
    billedAt: timestamp('billed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    subscriptionWindowUnique: uniqueIndex('enterprise_seat_true_up_subscription_window_unique').on(
      table.subscriptionId,
      table.windowStart
    ),
    organizationIdx: index('enterprise_seat_true_up_organization_id_idx').on(table.organizationId),
    unbilledIdx: index('enterprise_seat_true_up_unbilled_idx')
      .on(table.windowEnd)
      .where(sql`billed_at IS NULL`),
  })
)

/**
 * Cards that have started a Pro free trial, keyed by Stripe's card fingerprint, so a card gets one
 * trial across every account. A row outlives its account (`user_id` is nulled), so deleting the
 * account and signing up again cannot reuse the card.
 */
export const trialCard = pgTable(
  'trial_card',
  {
    fingerprint: text('fingerprint').primaryKey(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    stripeSubscriptionId: text('stripe_subscription_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: index('trial_card_user_id_idx').on(table.userId),
  })
)

export const chat = pgTable(
  'chat',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    identifier: text('identifier').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    isActive: boolean('is_active').notNull().default(true),
    customizations: json('customizations').default('{}'),

    /** 'public', 'password', 'email', 'sso' */
    authType: text('auth_type').notNull().default('public'),
    /** AES-256-GCM encrypted (`encryptSecret`), populated when authType is 'password'. */
    password: text('password'),
    /** Array of allowed emails or domains when authType is 'email' or 'sso' */
    allowedEmails: json('allowed_emails').default('[]'),

    /** Array of {blockId, path} objects */
    outputConfigs: json('output_configs').default('[]'),

    /**
     * When true, public chat SSE exposes provider thinking events. Independent
     * of the `X-Sim-Stream-Protocol` header, which governs answer-text cadence
     * rather than frame exposure. Default off — never derived from auth type or
     * isSecureMode.
     */
    includeThinking: boolean('include_thinking').notNull().default(false),
    /**
     * When true, public chat SSE exposes tool lifecycle events. Independent of
     * includeThinking and of the protocol header.
     */
    includeToolCalls: boolean('include_tool_calls').notNull().default(false),

    archivedAt: timestamp('archived_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => {
    return {
      identifierIdx: uniqueIndex('identifier_idx')
        .on(table.identifier)
        .where(sql`${table.archivedAt} IS NULL`),
      archivedAtPartialIdx: index('chat_archived_at_partial_idx')
        .on(table.archivedAt)
        .where(sql`${table.archivedAt} IS NOT NULL`),
      workflowArchivedAtIdx: index('idx_chat_on_workflow_id_archived_at').on(
        table.workflowId,
        table.archivedAt
      ),
      userIdIdx: index('chat_user_id_idx').on(table.userId).concurrently(),
    }
  }
)

/** A user-supplied custom regex pattern; matches are replaced verbatim with `replacement`. */
export interface CustomPiiPattern {
  name: string
  regex: string
  replacement: string
}

/** Per-stage PII redaction policy stored on a {@link PiiRedactionRule}. */
export interface PiiStagePolicy {
  enabled: boolean
  /** Presidio entity types to mask. Empty (or disabled) = redact nothing. */
  entityTypes: string[]
  /** Language whose Presidio recognizers apply (e.g. 'en', 'es'); defaults to English. */
  language?: string
  /** User-supplied custom regex patterns applied alongside `entityTypes`. */
  customPatterns?: CustomPiiPattern[]
}

/**
 * A single PII redaction rule. Lives in the org-level
 * {@link DataRetentionSettings.piiRedaction} rules list. Each rule targets one
 * scope — all workspaces (`workspaceId: null`) or a single workspace — and
 * `workspaceId` is unique across rules. Resolution is most-specific-wins: a
 * workspace's own rule overrides the all-workspaces rule (never unioned).
 *
 * New rules carry per-stage {@link stages} (input / blockOutputs / logs); legacy
 * rows carry only the flat `entityTypes`/`language`, resolved as a logs-only
 * rule. At least one of the two is present.
 */
export interface PiiRedactionRule {
  id: string
  name?: string
  /** `null` = all workspaces; otherwise the single targeted workspace. */
  workspaceId: string | null
  /** Per-stage policy (input redaction, block-output redaction, log redaction). */
  stages?: {
    input: PiiStagePolicy
    blockOutputs: PiiStagePolicy
    logs: PiiStagePolicy
  }
  /** Legacy flat policy (pre-stages). Presidio entity types masked at log persist. */
  entityTypes?: string[]
  /** Legacy flat language (pre-stages). */
  language?: string
}

/**
 * A per-workspace override of the org-level retention hours. Each field is
 * tri-state: absent = inherit the org value; a number = that workspace's
 * retention in hours; `null` = forever (never delete). `workspaceId` is unique
 * across overrides.
 */
export interface RetentionOverride {
  workspaceId: string
  logRetentionHours?: number | null
  softDeleteRetentionHours?: number | null
  taskCleanupHours?: number | null
  fileVersionRetentionHours?: number | null
  /** `null` turns the unused document review off for this workspace, not "forever". */
  unusedDocumentReviewHours?: number | null
  /** `null` keeps this workspace's disconnected documents as standalone entries, not "forever". */
  detachedConnectorDocumentRetentionHours?: number | null
}

/**
 * Org-level data retention + governance settings. Retention-hours fall back to
 * plan defaults when unset. `piiRedaction.rules` are org-scoped; each rule
 * selects which workspaces it applies to. `retentionOverrides` lets individual
 * workspaces override the org retention hours (enterprise only).
 */
export interface DataRetentionSettings {
  logRetentionHours?: number | null
  softDeleteRetentionHours?: number | null
  taskCleanupHours?: number | null
  /** How long a superseded workspace file version is kept, measured from when it was superseded. */
  fileVersionRetentionHours?: number | null
  /** How long a meeting's transcript is kept, measured from when the meeting started. */
  meetingTranscriptRetentionHours?: number | null
  /** How long a deleted meeting can be restored; null is forever, absent the default. */
  deletedMeetingRetentionHours?: number | null
  /**
   * How long an uploaded knowledge base document goes unused before its uploader is asked to keep
   * or remove it. Absent or null turns the review off.
   */
  unusedDocumentReviewHours?: number | null
  /**
   * How long a disconnected connector's kept documents stay hidden and restorable before they are
   * deleted. Absent or null keeps today's behavior: the documents become standalone entries.
   */
  detachedConnectorDocumentRetentionHours?: number | null
  /** Enterprise PII redaction rules applied to workflow logs on persist. */
  piiRedaction?: {
    rules?: PiiRedactionRule[]
  } | null
  /** Per-workspace overrides of the retention hours above (enterprise only). */
  retentionOverrides?: RetentionOverride[] | null
}

/** Where a recorder posted its notice: the call's chat in this app. */
export type MeetingCallSurface = (typeof MEETING_CALL_SURFACES)[number]

/** Organization policy for meeting notes. An absent key takes its default. */
export interface MeetingSettings {
  /** Defaults to `true`. */
  transcriptSharing?: boolean
  /** Absent where it was never saved: `consentReminder` then says, `false` as `off`, else `remind`. */
  callNotice?: (typeof MEETING_CALL_NOTICES)[number]
  /**
   * contract-pending(after the release that adds `callNotice` is fully deployed): stop writing it,
   * and drop it from the stored settings — the server before that release reads only this key.
   * @deprecated Read `callNotice`; still written beside it, as `callNotice !== 'off'`.
   */
  consentReminder?: boolean
  /** Defaults to `true`. */
  transcriptRefinement?: boolean
}

/**
 * Org-level session policy (enterprise). Absent or empty = Better Auth
 * defaults (30-day sliding sessions). `maxSessionHours` caps absolute session
 * lifetime from creation; `idleTimeoutHours` caps time between refreshes.
 * Enforced by clamping `session.expiresAt` in the Better Auth session
 * create/update database hooks.
 */
export interface SessionPolicySettings {
  /** Absolute session lifetime cap in hours from session creation. */
  maxSessionHours?: number | null
  /** Idle timeout in hours — session expires this long after its last refresh. */
  idleTimeoutHours?: number | null
}

export const organization = pgTable('organization', {
  id: text('id').primaryKey(),
  name: text('name').notNull(),
  slug: text('slug').notNull(),
  logo: text('logo'),
  metadata: json('metadata'),
  sessionPolicySettings: json('session_policy_settings').$type<SessionPolicySettings>(),
  /**
   * Formerly invalidated cached session cookies. No longer read or written,
   * since every session read checks the session row; kept until a contract
   * migration drops it.
   */
  securityPolicyVersion: integer('security_policy_version').notNull().default(1),
  /**
   * Whether members must sign in through this organization's identity provider.
   * Checked only when a session is created, so turning it on ends no session that
   * already exists; signing everyone out stays the separate revoke action. Owners
   * keep password sign-in as a break-glass path for a broken identity provider.
   */
  requireSso: boolean('require_sso').notNull().default(false),
  /**
   * Whether members must use two-factor authentication. A member without it is sent to enroll
   * after their first factor and gets no session until they do; turning it on signs out every
   * member who has not enrolled. Unlike `requireSso` there is no owner exemption: enrolling is
   * always possible, so nobody can be locked out by it.
   */
  requireTwoFactor: boolean('require_two_factor').notNull().default(false),
  /**
   * Whether every member gets a member workspace: an organization workspace of their own,
   * created when they join and by a backfill when this is turned on. Turning it off creates no
   * more and leaves existing member workspaces in place.
   */
  memberWorkspacesEnabled: boolean('member_workspaces_enabled').notNull().default(false),
  /**
   * Whether owners and admins get a monthly email listing the workspaces nobody has visited or
   * run anything in for 90 days. Nothing is changed automatically.
   */
  inactiveWorkspaceReportEnabled: boolean('inactive_workspace_report_enabled')
    .notNull()
    .default(false),
  /** When the monthly report was last claimed for sending, so each month sends it once. */
  inactiveWorkspaceReportSentAt: timestamp('inactive_workspace_report_sent_at'),
  dataRetentionSettings: json('data_retention_settings').$type<DataRetentionSettings>(),
  meetingSettings: jsonb('meeting_settings').$type<MeetingSettings>(),
  orgUsageLimit: decimal('org_usage_limit'),
  /**
   * The usage limit an owner or admin chose on a self-serve Enterprise contract, in dollars. Kept
   * apart from `orgUsageLimit`, which the contract webhook rederives on every reconcile, so the
   * customer's choice survives allowance changes; null when the contract is not self-serve.
   */
  selfServeUsageLimit: decimal('self_serve_usage_limit'),
  /**
   * Credit cap, in dollars per billing period, for every person without their own
   * `organization_member_usage_limit` row, except the owner. Null sets no default cap.
   * Hosted-only, like the per-member caps it backs.
   */
  defaultMemberUsageLimit: decimal('default_member_usage_limit'),
  /**
   * Storage upload/delete hot-path tracker for org-scoped plans.
   *
   * This remains a direct aggregate write for organization file storage
   * changes; personal storage writes update `user_stats.storageUsedBytes`.
   */
  storageUsedBytes: bigint('storage_used_bytes', { mode: 'number' }).notNull().default(0),
  /**
   * Highest usage-limit threshold already emailed per category for this org
   * (e.g. `{ seats: 80, storage: 100 }`). Mirrors `user_stats.limitNotifications`
   * for org-scoped (pooled) limits. Re-arms when usage drops below the re-arm band;
   * `credits` instead re-arms with a new billing period or a changed limit (see
   * `claimCreditsThreshold`).
   */
  limitNotifications: jsonb('limit_notifications')
    .$type<Record<string, number>>()
    .notNull()
    .default({}),
  /**
   * Organization credit balance tracker.
   *
   * Still debited/credited by billing lifecycle paths and threshold/final
   * overage collection. It is not a per-usage aggregate counter.
   */
  creditBalance: decimal('credit_balance').notNull().default('0'),
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
})

export const awsMarketplaceLicenseStatusEnum = pgEnum('aws_marketplace_license_status', [
  'pending',
  'active',
  'inactive',
])

/**
 * A usage report's progress: `pending` until AWS answers, `reported` once AWS accepted it (a
 * duplicate counts, since AWS keeps the first record for the hour), `rejected` when AWS refused it
 * or it aged out of the 24 hours AWS accepts.
 */
export const awsMarketplaceUsageReportStatusEnum = pgEnum('aws_marketplace_usage_report_status', [
  'pending',
  'reported',
  'rejected',
])

/**
 * An AWS Marketplace SaaS contract license, one row per license ARN: AWS grants a new license with
 * every agreement, so one account can hold several, and the account ID names the buyer but not the
 * license. `status` is the newest Entitlement Service read, never a contract amount; `pending`
 * means AWS has returned no entitlement yet, which `inactive` (lapsed or deprovisioned) is not.
 * While a buyer's setup is open, their browser holds a one-time claim whose hash and expiry live
 * here; a verification recording `inactive` clears it.
 */
export const awsMarketplaceLicense = pgTable(
  'aws_marketplace_license',
  {
    id: text('id').primaryKey(),
    licenseArn: text('license_arn').notNull(),
    productCode: text('product_code').notNull(),
    customerAwsAccountId: text('customer_aws_account_id').notNull(),
    agreementId: text('agreement_id'),
    /** When the source of `agreement_id` was true, so a redelivered old event cannot roll it back. */
    agreementSeenAt: timestamp('agreement_seen_at'),
    /** The agreement that replaced this license's, from a Purchase Agreement Created event. */
    renewedAgreementId: text('renewed_agreement_id'),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    status: awsMarketplaceLicenseStatusEnum('status').notNull().default('pending'),
    dimension: text('dimension'),
    quantity: integer('quantity'),
    expiresAt: timestamp('expires_at'),
    lastVerifiedAt: timestamp('last_verified_at').notNull(),
    /** Every verification attempt, failed ones too, so a failing license cannot starve the rest. */
    lastVerificationAttemptAt: timestamp('last_verification_attempt_at').notNull(),
    /** AWS says not to activate a subscription until this event has arrived, so staff can see it. */
    licenseEventReceivedAt: timestamp('license_event_received_at'),
    claimTokenHash: text('claim_token_hash'),
    claimExpiresAt: timestamp('claim_expires_at'),
    linkedByUserId: text('linked_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    /** When `organization_id` last changed to its current value; usage counts from here. */
    organizationLinkedAt: timestamp('organization_linked_at'),
    /** When a read first found the license no longer granting access; cleared if it returns. */
    endedAt: timestamp('ended_at'),
    /** Whom to contact about provisioning, as the buyer entered it during setup. */
    contactEmail: text('contact_email'),
    companyName: text('company_name'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('aws_marketplace_license_arn_unique').on(table.licenseArn),
    uniqueIndex('aws_marketplace_license_claim_token_hash_unique').on(table.claimTokenHash),
    index('aws_marketplace_license_agreement_id_idx').on(table.agreementId),
    index('aws_marketplace_license_renewed_agreement_id_idx').on(table.renewedAgreementId),
    index('aws_marketplace_license_account_product_idx').on(
      table.customerAwsAccountId,
      table.productCode
    ),
    index('aws_marketplace_license_last_attempt_idx').on(table.lastVerificationAttemptAt),
    index('aws_marketplace_license_organization_id_idx').on(table.organizationId),
    index('aws_marketplace_license_linked_by_user_id_idx').on(table.linkedByUserId),
  ]
)

/**
 * How much of an organization's billed usage AWS Marketplace has been charged for, per dimension
 * and billing period. Each meter run re-sums the period's usage and charges only the whole units
 * above `units`, so a cost raised in place after it was first counted is still charged, and a
 * fraction of a unit waits in `cost_usd` until it adds up. `counted_from` fixes where the period's
 * sum starts, the moment the organization's billing through AWS began.
 */
export const awsMarketplaceUsageTally = pgTable(
  'aws_marketplace_usage_tally',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    dimension: text('dimension').notNull(),
    periodStart: timestamp('period_start').notNull(),
    countedFrom: timestamp('counted_from').notNull(),
    costUsd: decimal('cost_usd').notNull(),
    units: integer('units').notNull(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.dimension, table.periodStart] })]
)

/**
 * The units owed to AWS Marketplace for usage counted during one hour, on one license and
 * dimension: the key AWS deduplicates records on. A row gathers units while its hour is open and
 * is sent once it closes, or at once for a license that has ended.
 */
export const awsMarketplaceUsageReport = pgTable(
  'aws_marketplace_usage_report',
  {
    id: text('id').primaryKey(),
    /** Kept null when the organization is deleted, so usage already charged is still sent. */
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    licenseId: text('license_id')
      .notNull()
      .references(() => awsMarketplaceLicense.id, { onDelete: 'cascade' }),
    dimension: text('dimension').notNull(),
    hourStart: timestamp('hour_start').notNull(),
    quantity: integer('quantity').notNull(),
    status: awsMarketplaceUsageReportStatusEnum('status').notNull().default('pending'),
    /**
     * When the record first went to AWS. AWS keeps the first record it accepts for a license,
     * dimension and hour, so the quantity is fixed from then on.
     */
    sentAt: timestamp('sent_at'),
    meteringRecordId: text('metering_record_id'),
    /** Why AWS refused the record, or why it can no longer be sent. */
    error: text('error'),
    reportedAt: timestamp('reported_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('aws_marketplace_usage_report_license_dimension_hour_unique').on(
      table.licenseId,
      table.dimension,
      table.hourStart
    ),
    index('aws_marketplace_usage_report_status_hour_idx').on(table.status, table.hourStart),
    index('aws_marketplace_usage_report_organization_id_idx').on(table.organizationId),
  ]
)

/** Private navigation snapshots, scoped to the person and organization that recorded them. */
export const organizationSearchHistory = pgTable(
  'organization_search_history',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    sources: jsonb('sources')
      .$type<
        Array<{
          url: string
          title?: string
          siteName?: string
          connectorType?: string
          viewedAt: string
        }>
      >()
      .notNull()
      .default([]),
    queries: jsonb('queries')
      .$type<Array<{ query: string; searchedAt: string }>>()
      .notNull()
      .default([]),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.userId] }),
    index('organization_search_history_user_idx').on(table.userId),
  ]
)

/**
 * What a membership includes. A `platform` member uses a seat; a `search` member has Sim Search
 * only, uses no seat, and reaches no workspace of the organization. Owners and admins are always
 * `platform`: the application refuses a promotion rather than a constraint failing it.
 */
export type MemberSeatClass = 'platform' | 'search'

export const member = pgTable(
  'member',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** 'admin' or 'member' - team-level permissions only */
    role: text('role').notNull(),
    seatClass: text('seat_class').$type<MemberSeatClass>().notNull().default('platform'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    userIdUnique: uniqueIndex('member_user_id_unique').on(table.userId), // Users can only belong to one org
    organizationIdIdx: index('member_organization_id_idx').on(table.organizationId),
    seatClassCheck: check(
      'member_seat_class_check',
      sql`${table.seatClass} IN ('platform', 'search')`
    ),
  })
)

/**
 * A member's place in their organization, from an admin's people-data import or edit: the facts
 * behind the People page, profiles and reporting lines. At most one row per member, deleted with
 * the membership; `manager_member_id` is cleared when the manager's membership ends. Both members
 * belong to the same organization, which every writer checks.
 */
export const memberProfile = pgTable(
  'member_profile',
  {
    memberId: text('member_id')
      .primaryKey()
      .references(() => member.id, { onDelete: 'cascade' }),
    title: text('title'),
    department: text('department'),
    location: text('location'),
    startDate: date('start_date'),
    managerMemberId: text('manager_member_id').references((): AnyPgColumn => member.id, {
      onDelete: 'set null',
    }),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    index('member_profile_manager_member_id_idx').on(table.managerMemberId),
    index('member_profile_updated_by_idx').on(table.updatedBy),
    check('member_profile_not_own_manager', sql`${table.managerMemberId} <> ${table.memberId}`),
  ]
)

/** The single authoritative People source and its fenced synchronization lease for one organization. */
export const peopleDirectorySync = pgTable(
  'people_directory_sync',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    source: text('source').$type<'okta' | 'entra' | 'scim'>().notNull(),
    sourceTarget: text('source_target').notNull(),
    clientId: text('client_id'),
    encryptedCredential: text('encrypted_credential'),
    configuredBy: text('configured_by').references(() => user.id, { onDelete: 'set null' }),
    leaseToken: text('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    runId: text('run_id'),
    runStartedAt: timestamp('run_started_at'),
    phase: text('phase').$type<'users' | 'relationships' | 'publish'>(),
    cursor: text('cursor'),
    usersRead: integer('users_read').notNull().default(0),
    /** Distinct manager references the last publish matched to nobody, such as departed managers. */
    unmatchedManagers: integer('unmatched_managers').notNull().default(0),
    retryCount: integer('retry_count').notNull().default(0),
    nextSyncAt: timestamp('next_sync_at').notNull().defaultNow(),
    lastAttemptAt: timestamp('last_attempt_at'),
    lastSuccessAt: timestamp('last_success_at'),
    lastFailedAt: timestamp('last_failed_at'),
    lastError: text('last_error'),
  },
  (table) => [index('people_directory_sync_due_idx').on(table.nextSyncAt)]
)

/** Coalesces provisioning changes independently of the worker's long-held publication lock. */
export const peopleDirectoryScimChange = pgTable(
  'people_directory_scim_change',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    changedAt: timestamp('changed_at').notNull().defaultNow(),
  },
  (table) => [
    index('people_directory_scim_change_due_idx').on(table.changedAt, table.organizationId),
  ]
)

/** Source identities live independently of accounts, memberships, seats, and access grants. */
export const peopleDirectoryEntry = pgTable(
  'people_directory_entry',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => peopleDirectorySync.organizationId, { onDelete: 'cascade' }),
    source: text('source').$type<'okta' | 'entra' | 'scim'>().notNull(),
    externalId: text('external_id').notNull(),
    email: text('email').notNull(),
    name: text('name').notNull(),
    title: text('title'),
    department: text('department'),
    location: text('location'),
    /** The source's hire or start date, when it records one. */
    startDate: date('start_date'),
    /** IANA time zone the source records for the person. */
    timezone: text('timezone'),
    costCenter: text('cost_center'),
    division: text('division'),
    /** The worker type the source records, such as Employee or Contractor. */
    employeeType: text('employee_type'),
    managerExternalId: text('manager_external_id'),
    /**
     * The ID the source keeps for the person across its own records, when that is not
     * `external_id`: a SCIM provider's `externalId`, which outlives the provider deleting and
     * recreating the person. Change history knows a person by it, else by `external_id`.
     */
    sourceKey: text('source_key'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('people_directory_entry_source_id_idx').on(table.organizationId, table.externalId),
    index('people_directory_entry_email_idx').on(table.organizationId, table.email),
    index('people_directory_entry_manager_idx').on(table.organizationId, table.managerExternalId),
  ]
)

/**
 * A private working generation. Only a complete generation may replace the public People entries.
 * An account the source returned unusable keeps a row with its `issue`, so publication can skip it
 * or keep its last published version instead of failing the whole run.
 */
export const peopleDirectoryStage = pgTable(
  'people_directory_stage',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => peopleDirectorySync.organizationId, { onDelete: 'cascade' }),
    runId: text('run_id').notNull(),
    externalId: text('external_id').notNull(),
    proposedId: text('proposed_id').notNull(),
    /** Normalized; null only when the source gave no usable address (`issue` is then set). */
    email: text('email'),
    /** The source's sign-in name, which decides which account keeps an email two accounts share. */
    login: text('login'),
    /** The source's employee or worker ID, which a manager reference may name instead of an account ID. */
    employeeNumber: text('employee_number'),
    /**
     * `invalid_email` cannot be published as read; `field_cleared` is published without the
     * fields in `issueFields`; publication marks accounts that share an email `duplicate_email`.
     */
    issue: text('issue').$type<'invalid_email' | 'field_cleared' | 'duplicate_email'>(),
    /** The fields a `field_cleared` row lost. */
    issueFields: text('issue_fields')
      .array()
      .$type<Array<'title' | 'department' | 'location' | 'manager'>>(),
    name: text('name').notNull(),
    title: text('title'),
    department: text('department'),
    location: text('location'),
    startDate: date('start_date'),
    timezone: text('timezone'),
    costCenter: text('cost_center'),
    division: text('division'),
    employeeType: text('employee_type'),
    managerExternalId: text('manager_external_id'),
    sourceKey: text('source_key'),
    reportsCursor: text('reports_cursor'),
    reportsComplete: boolean('reports_complete').notNull().default(false),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.runId, table.externalId] }),
    index('people_directory_stage_run_email_idx').on(
      table.organizationId,
      table.runId,
      table.email
    ),
    index('people_directory_stage_pending_idx')
      .on(table.organizationId, table.runId, table.externalId)
      .where(sql`NOT ${table.reportsComplete}`),
    check(
      'people_directory_stage_email_check',
      sql`${table.email} IS NOT NULL OR ${table.issue} IS NOT NULL`
    ),
  ]
)

/**
 * Accounts the last published directory generation could not take as the source gave them, and
 * what publication did instead. Each publish replaces the organization's rows; `since` is the
 * first publish that saw the account with this kind of issue and carries forward while it stays.
 */
export const peopleDirectoryIssue = pgTable(
  'people_directory_issue',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => peopleDirectorySync.organizationId, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    kind: text('kind')
      .$type<
        | 'duplicate_email'
        | 'invalid_email'
        | 'field_cleared'
        | 'manager_cleared'
        | 'manager_ambiguous'
      >()
      .notNull(),
    /** The address as the source gave it, which for `invalid_email` may be missing or malformed. */
    email: text('email'),
    login: text('login'),
    name: text('name').notNull(),
    title: text('title'),
    /** The fields a `field_cleared` account lost. */
    fields: text('fields').array().$type<Array<'title' | 'department' | 'location' | 'manager'>>(),
    /** How a shared email was settled; null for every other kind. */
    resolution: text('resolution').$type<'auto' | 'needs_review'>(),
    /** The manager reference several accounts match, for `manager_ambiguous`; null for every other kind. */
    reference: text('reference'),
    /** The chart still shows this account's last published details. */
    keptPrevious: boolean('kept_previous').notNull().default(false),
    since: timestamp('since').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.externalId, table.kind] })]
)

/**
 * What each directory publish changed: who joined, who left, and the published details before and
 * after for everyone else whose details changed, kept 90 days. A row names its person by
 * `person_key`, the entry's `source_key` or else its `external_id`, never by entry ID, which someone
 * who returns gets anew. For a departure, a join or a manager change, `managers` holds the keys of
 * everyone the person reported to at any level before or after it, which scopes an org's changes
 * and decides who may see a departure; other changes are scoped by the chart as it is now. A join
 * of someone the directory listed before holds their departure too, so it reads as a return for as
 * long as it is kept, whatever happens to the departure's own row.
 */
export const peopleDirectoryChange = pgTable(
  'people_directory_change',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => peopleDirectorySync.organizationId, { onDelete: 'cascade' }),
    personKey: text('person_key').notNull(),
    kind: text('kind').$type<'joined' | 'left' | 'changed'>().notNull(),
    /** The person's published details before the change; for `joined`, when they last left, if they did. */
    before: jsonb('before').$type<Record<string, string | null>>(),
    /** The person's published details after the change; null for `left`. */
    after: jsonb('after').$type<Record<string, string | null>>(),
    managers: text('managers').array().notNull(),
    /** For a return, the departure's `managers`, who alone may see it as one; null for anything else. */
    departedManagers: text('departed_managers').array(),
    publishedAt: timestamp('published_at').notNull().defaultNow(),
  },
  (table) => [
    index('people_directory_change_published_idx').on(table.organizationId, table.publishedAt),
    index('people_directory_change_expiry_idx').on(table.publishedAt),
  ]
)

/**
 * Each person's Slack account in each of the organization's Slack Search workspaces, by folded
 * email, read from Slack's member list with that workspace's bot. A refresh brings an
 * organization's rows to the current lists, so a member who left Slack disappears with them.
 */
export const peopleSlackIdentity = pgTable(
  'people_slack_identity',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** The Slack workspace, one per Slack Search bot; a person may be in several. */
    slackTeamId: text('slack_team_id').notNull(),
    email: text('email').notNull(),
    slackUserId: text('slack_user_id').notNull(),
    /** The IANA time zone the person set in Slack. */
    timezone: text('timezone'),
  },
  (table) => [
    primaryKey({ columns: [table.organizationId, table.slackTeamId, table.email] }),
    index('people_slack_identity_email_idx').on(table.organizationId, table.email),
  ]
)

/** When an organization's Slack identities were last refreshed, and why the last attempt failed. */
export const peopleSlackSync = pgTable(
  'people_slack_sync',
  {
    organizationId: text('organization_id')
      .primaryKey()
      .references(() => organization.id, { onDelete: 'cascade' }),
    nextRefreshAt: timestamp('next_refresh_at').notNull().defaultNow(),
    /** The sweep holding this organization; only its holder may write the result. */
    leaseToken: text('lease_token'),
    refreshedAt: timestamp('refreshed_at'),
    lastError: text('last_error'),
  },
  (table) => [index('people_slack_sync_due_idx').on(table.nextRefreshAt)]
)

/** Stores hashes of processed user-list and direct-report cursors to detect replays. */
export const peopleDirectoryPage = pgTable(
  'people_directory_page',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => peopleDirectorySync.organizationId, { onDelete: 'cascade' }),
    runId: text('run_id').notNull(),
    pageHash: text('page_hash').notNull(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.runId, table.pageHash] })]
)

/**
 * Per-member usage limit (in dollars) scoped to a single organization.
 *
 * Keyed by `(organizationId, userId)` so it covers both organization members
 * (rows in `member`) and external members (users with workspace permissions in
 * org-owned workspaces but no `member` row). Independent of
 * `user_stats.current_usage_limit`, which is the user's personal subscription
 * cap and is nulled for org-scoped members. An absent row means the person
 * follows `organization.default_member_usage_limit`; a row whose `usage_limit`
 * is null is an explicit "no cap" override that ignores that default. Either way
 * the pooled org limit still applies. Enforced for usage in org-owned
 * workspaces; hosted-only.
 */
export const organizationMemberUsageLimit = pgTable(
  'organization_member_usage_limit',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /**
     * Dollars per billing period; null is the explicit "no cap" override, which every reader
     * must treat as no cap, never as $0 or as a missing row.
     */
    usageLimit: decimal('usage_limit'),
    /** Admin who set the cap (audit only). Soft FK: nulled if that user is
     *  deleted so the member's limit row survives — never cascade-deleted. */
    setBy: text('set_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    orgUserUnique: uniqueIndex('org_member_usage_limit_org_user_unique').on(
      table.organizationId,
      table.userId
    ),
    organizationIdIdx: index('org_member_usage_limit_organization_id_idx').on(table.organizationId),
  })
)

/**
 * Monthly credit budget (in dollars) for one organization-owned workspace. While a workspace has
 * a budget, usage in it counts against the budget instead of each person's member cap; the pooled
 * organization limit still applies. One row per workspace, removed when the workspace leaves the
 * organization. Hosted-only.
 */
export const workspaceUsageBudget = pgTable(
  'workspace_usage_budget',
  {
    workspaceId: text('workspace_id')
      .primaryKey()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    usageLimit: decimal('usage_limit').notNull(),
    period: text('period').notNull().default('month'),
    /** Admin who set the budget (audit only); nulled if that user is deleted. */
    setBy: text('set_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    organizationIdIdx: index('workspace_usage_budget_organization_id_idx').on(table.organizationId),
    periodCheck: check('workspace_usage_budget_period_check', sql`${table.period} = 'month'`),
  })
)

/** Organization opt-out; an absent row keeps access requests enabled. */
export const organizationAccessRequestSettings = pgTable('organization_access_request_settings', {
  organizationId: text('organization_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  allowRequests: boolean('allow_requests').default(true).notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
  updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
})

/** Durable review history, scoped to the organization that owned the request at creation. */
export const permissionAccessRequest = pgTable(
  'permission_access_request',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    requesterId: text('requester_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id'),
    /**
     * Who the access is for: the requester where they asked, the requester in every workspace, or
     * the workspace they asked from. People asking for a workspace each keep their own row, and
     * their rows for one item are decided together.
     */
    requestedFor: text('requested_for', {
      enum: ['requester', 'requester_everywhere', 'workspace'],
    })
      .default('requester')
      .notNull(),
    scopeKey: text('scope_key').notNull(),
    targetKey: text('target_key').notNull(),
    target: jsonb('target').notNull(),
    targetLabel: text('target_label').notNull(),
    membershipId: text('membership_id').notNull(),
    groupId: text('group_id'),
    groupName: text('group_name'),
    reason: text('reason').default('').notNull(),
    status: text('status', { enum: ['pending', 'fulfilled', 'declined', 'cancelled', 'closed'] })
      .default('pending')
      .notNull(),
    decisionReason: text('decision_reason'),
    decidedBy: text('decided_by').references(() => user.id, { onDelete: 'set null' }),
    /**
     * Who decided the request: an organization owner or admin (`decided_by`), the requester or
     * their filer cancelling it, or an organization API key. All null when it ended on its own,
     * such as by expiry or a removal, and on requests decided before these columns existed.
     * `decided_by_name` is snapshotted at the decision, like `filed_by_name`.
     */
    decidedByKind: text('decided_by_kind', { enum: ['user', 'organization_api_key'] }),
    decidedByApiKeyId: text('decided_by_api_key_id').references(() => organizationApiKey.id, {
      onDelete: 'set null',
    }),
    decidedByName: text('decided_by_name'),
    decision: jsonb('decision'),
    /**
     * Who filed the request for the requester: an organization owner or admin, or an organization
     * API key. All null when the requester filed it. `filed_by_name` is snapshotted at filing, so
     * the request still names its filer once the user or key is deleted.
     */
    filedByKind: text('filed_by_kind', { enum: ['user', 'organization_api_key'] }),
    filedByUserId: text('filed_by_user_id').references(() => user.id, { onDelete: 'set null' }),
    filedByApiKeyId: text('filed_by_api_key_id').references(() => organizationApiKey.id, {
      onDelete: 'set null',
    }),
    filedByName: text('filed_by_name'),
    /** The filer's own record of the request (external reference, approver, evidence), as given. */
    requestContext: jsonb('request_context'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
    decidedAt: timestamp('decided_at'),
    /** When a pending request lapses unresolved; null for kinds that never expire. */
    expiresAt: timestamp('expires_at'),
  },
  (table) => ({
    pendingUnique: uniqueIndex('permission_access_request_pending_unique')
      .on(table.organizationId, table.requesterId, table.scopeKey, table.targetKey)
      .where(sql`${table.status} = 'pending'`),
    organizationQueue: index('permission_access_request_org_queue_idx').on(
      table.organizationId,
      table.status,
      table.createdAt,
      table.id
    ),
    requesterHistory: index('permission_access_request_requester_idx').on(
      table.organizationId,
      table.requesterId,
      table.scopeKey,
      table.createdAt,
      table.id
    ),
    /** Everyone asking for one workspace and item, together until one decision ends them all. */
    workspaceEntry: index('permission_access_request_entry_idx')
      .on(
        table.organizationId,
        table.scopeKey,
        table.targetKey,
        table.status,
        table.decidedAt,
        table.createdAt,
        table.id
      )
      .where(sql`${table.requestedFor} = 'workspace'`),
    /** Whose approved requests a grant came from. */
    decidedGrant: index('permission_access_request_grant_idx')
      .on(table.organizationId, sql`(${table.decision} #>> '{grant,id}')`)
      .where(sql`${table.status} = 'fulfilled'`),
    pendingExpiry: index('permission_access_request_pending_expiry_idx')
      .on(table.expiresAt)
      .where(sql`${table.status} = 'pending' AND ${table.expiresAt} IS NOT NULL`),
    statusCheck: check(
      'permission_access_request_status_check',
      sql`${table.status} in ('pending', 'fulfilled', 'declined', 'cancelled', 'closed')`
    ),
    requestedForCheck: check(
      'permission_access_request_requested_for_check',
      sql`${table.requestedFor} IN ('requester', 'requester_everywhere', 'workspace')`
    ),
    filedByKindCheck: check(
      'permission_access_request_filed_by_kind_check',
      sql`${table.filedByKind} IS NULL OR ${table.filedByKind} IN ('user', 'organization_api_key')`
    ),
    decidedByKindCheck: check(
      'permission_access_request_decided_by_kind_check',
      sql`${table.decidedByKind} IS NULL OR ${table.decidedByKind} IN ('user', 'organization_api_key')`
    ),
  })
)

export const invitationKindEnum = pgEnum('invitation_kind', ['organization', 'workspace'])

export type InvitationKind = (typeof invitationKindEnum.enumValues)[number]

export const invitationMembershipIntentEnum = pgEnum('invitation_membership_intent', [
  'internal',
  'external',
])

export type InvitationMembershipIntent = (typeof invitationMembershipIntentEnum.enumValues)[number]

export const invitationStatusEnum = pgEnum('invitation_status', [
  'pending',
  'accepted',
  'rejected',
  'cancelled',
  'expired',
])

export type InvitationStatus = (typeof invitationStatusEnum.enumValues)[number]

export const invitation = pgTable(
  'invitation',
  {
    id: text('id').primaryKey(),
    kind: invitationKindEnum('kind').notNull().default('organization'),
    email: text('email').notNull(),
    inviterId: text('inviter_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    membershipIntent: invitationMembershipIntentEnum('membership_intent')
      .notNull()
      .default('internal'),
    role: text('role').notNull(),
    /** The class the invitee joins with. A `search` invitation carries no workspace grants. */
    seatClass: text('seat_class').$type<MemberSeatClass>().notNull().default('platform'),
    status: invitationStatusEnum('status').notNull().default('pending'),
    token: text('token').notNull().unique(),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
    updatedAt: timestamp('updated_at').defaultNow().notNull(),
  },
  (table) => ({
    emailIdx: index('invitation_email_idx').on(table.email),
    organizationIdIdx: index('invitation_organization_id_idx').on(table.organizationId),
    statusIdx: index('invitation_status_idx').on(table.status),
    pendingPerOrgEmailUnique: uniqueIndex('invitation_pending_email_org_unique')
      .on(table.email, table.organizationId)
      .where(sql`${table.status} = 'pending' AND ${table.organizationId} IS NOT NULL`),
    seatClassCheck: check(
      'invitation_seat_class_check',
      sql`${table.seatClass} IN ('platform', 'search')`
    ),
  })
)

export const workspaceModeEnum = pgEnum('workspace_mode', [
  'personal',
  'organization',
  'grandfathered_shared',
])

export type WorkspaceMode = (typeof workspaceModeEnum.enumValues)[number]

/**
 * A development push that bootstraps Projects first pushes this column nullable, so the columns
 * `0032_project_membership` reads exist before it fills the column and enforces NOT NULL; the
 * push that follows uses the required column. Every other push and generation reads it required,
 * including one that inherits a stray bootstrap flag outside a development push.
 */
function workspaceProjectIdColumn() {
  const column = text('project_id').references((): AnyPgColumn => project.id, {
    onDelete: 'restrict',
  })
  return process.env.SIM_DEV_DB_PUSH === '1' && process.env.SIM_DB_PUSH_PROJECT_BOOTSTRAP === '1'
    ? (column as ReturnType<typeof column.notNull>)
    : column.notNull()
}

export const workspace = pgTable(
  'workspace',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    color: text('color').notNull().default('#33C482'),
    logoUrl: text('logo_url'),
    /**
     * @deprecated Not a permission or identity concept — do not use for admin/access
     * checks. The owner→admin derivation is redundant: every workspace owner already
     * has an explicit `admin` row in `permissions` (verified across all production
     * workspaces) and all creation paths add one. Retained only as the lifecycle
     * anchor — `onDelete: 'cascade'` cleans up a user's workspaces on account
     * deletion — and the ownership-transfer target when an owner is removed. For
     * admin checks use explicit `permissions` rows; for the workspace's principal
     * billing identity use `billedAccountUserId`. DO NOT DELETE.
     */
    ownerId: text('owner_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    /** Encodes nullable organization identity for the composite membership foreign key. */
    organizationScopeKey: text('organization_scope_key').generatedAlwaysAs(
      sql`CASE WHEN organization_id IS NULL THEN 'personal' ELSE 'organization:' || organization_id END`
    ),
    projectId: workspaceProjectIdColumn(),
    workspaceMode: workspaceModeEnum('workspace_mode').notNull().default('grandfathered_shared'),
    billedAccountUserId: text('billed_account_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'no action' }),
    /**
     * Durable workspace-first storage ledger.
     *
     * Invariant: this non-negative total and the currently routed payer aggregate
     * change atomically while the workspace row is locked. A payer identity change
     * moves this entire total old payer -> new payer in the same transaction.
     */
    storageUsedBytes: bigint('storage_used_bytes', { mode: 'number' }).notNull().default(0),
    /**
     * When a run in this workspace last settled, to within an hour: stamped at most once an hour,
     * so it costs a run nothing most of the time. Unlike `workflow.last_run_at` and the activity
     * rollup it survives deleted workflows and log retention. Null until a run after it was added;
     * the inactive workspace report reads it alongside those older signals, so no backfill.
     */
    lastRunAt: timestamp('last_run_at'),
    allowPersonalApiKeys: boolean('allow_personal_api_keys').notNull().default(true),
    inboxEnabled: boolean('inbox_enabled').notNull().default(false),
    inboxAddress: text('inbox_address'),
    inboxProviderId: text('inbox_provider_id'),
    inboxSecretScope: text('inbox_secret_scope').notNull().default('all'),
    inboxMountedSecrets: jsonb('inbox_mounted_secrets').$type<string[]>().notNull().default([]),
    archivedAt: timestamp('archived_at'),
    organizationAssignedAt: timestamp('organization_assigned_at'),
    forkedFromWorkspaceId: text('forked_from_workspace_id').references(
      (): AnyPgColumn => workspace.id,
      { onDelete: 'set null' }
    ),
    /**
     * Whether a newly created workflow in this workspace starts outside fork sync.
     * `false` (default): new workflows join sync once deployed. `true`: they land with
     * `workflow.forkSyncExcluded` set and are opted in on the Forks page.
     *
     * Uniform across a fork lineage (written to every member, inherited by new forks) and
     * forward-only: flipping it never rewrites an existing workflow's `forkSyncExcluded`.
     */
    forkSyncNewWorkflowsExcluded: boolean('fork_sync_new_workflows_excluded')
      .notNull()
      .default(false),
    /**
     * The member this organization workspace belongs to, when it is their member workspace (see
     * `organization.memberWorkspacesEnabled`). Kept while the workspace is retired so a rejoin
     * restores it; cleared when an admin transfers it or it changes organization. Null for every
     * other workspace.
     */
    memberUserId: text('member_user_id').references(() => user.id, { onDelete: 'set null' }),
    /**
     * When the member this workspace belongs to left the organization. A retired workspace runs
     * nothing and is read-only; it is restored if they rejoin, and archived once it has been
     * retired for the retention window. Every trigger checks this rather than being switched
     * off, so restoring changes nothing else.
     */
    retiredAt: timestamp('retired_at'),
    /**
     * Created by the organization through `POST /api/v2/organizations/{id}/workspaces`: only the
     * organization's owners and admins can delete it, not its owner. Cleared when the workspace
     * changes organization.
     */
    managedByOrganization: boolean('managed_by_organization').notNull().default(false),
    /**
     * The caller's own reference for the request that created this workspace (an approval or
     * ticket id), unique within the organization so a repeated request returns this workspace.
     * Kept after the workspace is deleted, so the organization never reuses a reference; cleared
     * when the workspace leaves the organization.
     */
    externalRef: text('external_ref'),
    /** Hash of the creating request, telling a repeat of it from a different request reusing `externalRef`. */
    externalRequestFingerprint: text('external_request_fingerprint'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    idProjectUnique: unique('workspace_id_project_unique').on(table.id, table.projectId),
    /** Maintenance installs these two composite checks as DEFERRABLE INITIALLY DEFERRED. */
    projectOrganizationFk: foreignKey({
      name: 'workspace_project_organization_fk',
      columns: [table.projectId, table.organizationScopeKey],
      foreignColumns: [project.id, project.organizationScopeKey],
    }),
    /** The existing parent FK clears only the parent pointer on deletion. */
    forkProjectFk: foreignKey({
      name: 'workspace_fork_project_fk',
      columns: [table.forkedFromWorkspaceId, table.projectId],
      foreignColumns: [table.id, table.projectId],
    }),
    ownerIdIdx: index('workspace_owner_id_idx').on(table.ownerId),
    organizationIdIdx: index('workspace_organization_id_idx').on(table.organizationId),
    /** Workspaces a user pays for (upgrade target, account deletion) and the user FK's delete check. */
    billedAccountUserIdIdx: index('workspace_billed_account_user_id_idx')
      .on(table.billedAccountUserId)
      .concurrently(),
    projectIdIdx: index('workspace_project_id_id_idx').on(table.projectId, table.id).concurrently(),
    nonNegativeStorage: check(
      'workspace_storage_used_bytes_non_negative',
      sql`${table.storageUsedBytes} >= 0`
    ),
    workspaceModeIdx: index('workspace_mode_idx').on(table.workspaceMode),
    /** One live member workspace per member of an organization. */
    memberWorkspaceUnique: uniqueIndex('workspace_member_user_unique')
      .on(table.organizationId, table.memberUserId)
      .where(sql`${table.memberUserId} IS NOT NULL AND ${table.archivedAt} IS NULL`)
      .concurrently(),
    /** A member's workspaces across organizations: departure, and the user foreign key's delete. */
    memberUserIdIdx: index('workspace_member_user_id_idx')
      .on(table.memberUserId)
      .where(sql`${table.memberUserId} IS NOT NULL`)
      .concurrently(),
    /** One workspace per request reference in an organization, deleted ones included. */
    externalRefUnique: uniqueIndex('workspace_organization_external_ref_unique')
      .on(table.organizationId, table.externalRef)
      .where(sql`${table.externalRef} IS NOT NULL`)
      .concurrently(),
    /** The daily sweep that archives workspaces retired past the retention window. */
    retiredAtIdx: index('workspace_retired_at_idx')
      .on(table.retiredAt)
      .where(sql`${table.retiredAt} IS NOT NULL AND ${table.archivedAt} IS NULL`)
      .concurrently(),
    forkedFromWorkspaceIdx: index('workspace_forked_from_workspace_id_idx').on(
      table.forkedFromWorkspaceId
    ),
    /**
     * Routes an unauthenticated AgentMail delivery to exactly one tenant's
     * webhook secret. Unique so "one signature check per request" is a storage
     * invariant rather than something the receiver has to defend against, and
     * partial because only a small fraction of workspaces enable an inbox.
     */
    inboxProviderIdIdx: uniqueIndex('workspace_inbox_provider_id_idx')
      .on(table.inboxProviderId)
      .where(sql`${table.inboxProviderId} IS NOT NULL`),
  })
)

/** Stable owner of environments and project-wide resources, independent of fork lineage. */
export const project = pgTable(
  'project',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'restrict',
    }),
    /** Encodes nullable organization identity for the composite membership foreign key. */
    organizationScopeKey: text('organization_scope_key').generatedAlwaysAs(
      sql`CASE WHEN organization_id IS NULL THEN 'personal' ELSE 'organization:' || organization_id END`
    ),
    /** Lifecycle owner for personal and organization Projects; never an implicit access grant. */
    ownerId: text('owner_id')
      .notNull()
      .references(() => user.id, { onDelete: 'restrict' }),
    archivedAt: timestamp('archived_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    organizationScopeUnique: unique('project_id_organization_scope_unique').on(
      table.id,
      table.organizationScopeKey
    ),
    nameLength: check(
      'project_name_length',
      sql`char_length(btrim(${table.name})) BETWEEN 1 AND 100`
    ),
    organizationIdx: index('project_organization_archive_id_idx').on(
      table.organizationId,
      table.archivedAt,
      table.id
    ),
    ownerIdx: index('project_owner_archive_id_idx').on(table.ownerId, table.archivedAt, table.id),
  })
)

export const workspaceForkResourceTypeEnum = pgEnum('workspace_fork_resource_type', [
  'workflow',
  'oauth_credential',
  'service_account_credential',
  'env_var',
  'table',
  'knowledge_base',
  'knowledge_document',
  'file',
  /** Canonical path identity for a workspace file-folder referenced by a workflow. */
  'file_folder',
  'mcp_server',
  /** Workflow-publishing MCP server identity (fork shell copy), for attachment sync. */
  'workflow_mcp_server',
  /**
   * Published custom block (deploy-as-block). Mapped, never copied: a custom block is
   * org-scoped and binds a workflow in the PUBLISHER's workspace, so an environment fork
   * repoints its placed blocks at the environment's own block rather than duplicating one.
   */
  'custom_block',
  'custom_tool',
  'skill',
  'sandbox',
])

export const workspaceForkResourceMap = pgTable(
  'workspace_fork_resource_map',
  {
    id: text('id').primaryKey(),
    childWorkspaceId: text('child_workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    resourceType: workspaceForkResourceTypeEnum('resource_type').notNull(),
    parentResourceId: text('parent_resource_id').notNull(),
    childResourceId: text('child_resource_id'),
    /**
     * SET NULL (not CASCADE): deleting the creating user must not delete the fork's identity
     * mappings, which the edge depends on for every future promote.
     */
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    childTypeParentUnique: uniqueIndex('workspace_fork_resource_map_child_type_parent_unique').on(
      table.childWorkspaceId,
      table.resourceType,
      table.parentResourceId
    ),
  })
)

/**
 * Stable 1:1 block-identity map between a fork (child) and its parent, per edge. Seeded at
 * fork creation (parent block -> derived child block) and reconciled on every promote.
 * Promote looks a source block up here to reuse its counterpart's EXISTING id instead of
 * re-deriving: without it, pushing a fork's workflow over the parent would re-key the
 * parent's blocks and change their webhook URLs (the path falls back to the block id).
 *
 * Each pair records BOTH workflow ids so a lookup can be scoped to the workflow it belongs
 * to: a target workflow that was archived and re-created gets a fresh id (the pair no longer
 * matches), which avoids reusing an archived workflow's block id and colliding on the global
 * `workflow_blocks` primary key. Block ids are plain text (no FK to `workflow_blocks`, which
 * is rewritten on every deploy); only the edge (`child_workspace_id`) cascades. A parent
 * block can map to different children across sibling forks, so uniqueness is per (edge,
 * parent) and per (edge, child).
 */
export const workspaceForkBlockMap = pgTable(
  'workspace_fork_block_map',
  {
    id: text('id').primaryKey(),
    childWorkspaceId: text('child_workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    parentWorkflowId: text('parent_workflow_id').notNull(),
    parentBlockId: text('parent_block_id').notNull(),
    childWorkflowId: text('child_workflow_id').notNull(),
    childBlockId: text('child_block_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    // Pull resolves parent source block -> child target; one child per parent block per edge.
    childWsParentBlockUnique: uniqueIndex('workspace_fork_block_map_child_ws_parent_unique').on(
      table.childWorkspaceId,
      table.parentBlockId
    ),
    // Push resolves child source block -> parent target; one parent per child block per edge.
    childWsChildBlockUnique: uniqueIndex('workspace_fork_block_map_child_ws_child_unique').on(
      table.childWorkspaceId,
      table.childBlockId
    ),
    // Reconcile deletes a source workflow's pairs by its (stable) workflow id before
    // re-inserting the live ones, so index both workflow sides for that sweep.
    childWsParentWorkflowIdx: index('workspace_fork_block_map_child_ws_parent_wf_idx').on(
      table.childWorkspaceId,
      table.parentWorkflowId
    ),
    childWsChildWorkflowIdx: index('workspace_fork_block_map_child_ws_child_wf_idx').on(
      table.childWorkspaceId,
      table.childWorkflowId
    ),
  })
)

/**
 * Resource kinds a workflow-source key can name: `ResourceKind` from `@sim/workflow-code`, which is
 * `PortableResourceKind` from `@sim/workflow-types/resources` minus `env-var` (env names are their
 * own keys). Kept as a literal list so `@sim/db` takes no dependency on the workflow packages; the
 * binding service writes this column from a `ResourceKind`, so a kind missing here is a type error.
 */
export const workspaceResourceKindEnum = pgEnum('workspace_resource_kind', [
  'credential',
  'knowledge-base',
  'knowledge-document',
  'table',
  'file',
  'file-folder',
  'mcp-server',
  'custom-tool',
  'custom-block',
  'skill',
  'sandbox',
  'workflow',
])

/**
 * Persisted resource keys for workflow source: `table('leads')` names the table bound to
 * `(workspace, 'table', 'leads')` here, never one found by slugifying names. A key is allocated
 * once, from the resource's name at that moment, and never changes: renaming the resource keeps
 * it, and deleting the resource leaves the row pointing at the dead id so a later file reports the
 * key as unresolved instead of silently binding another resource. Only the workspace cascades.
 *
 * `resource_id` is plain text with no FK: one column spans every kind's table, and the row must
 * outlive the resource it names. `origin` records how the row came to exist: `allocated` (lazily,
 * the first time source referenced the resource), `adopted` (a later sync bound an existing
 * resource to a key), or `created` (a sync created the resource for the key).
 */
export const workspaceResourceKey = pgTable(
  'workspace_resource_key',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    kind: workspaceResourceKindEnum('kind').notNull(),
    key: text('key').notNull(),
    resourceId: text('resource_id').notNull(),
    origin: text('origin', { enum: ['allocated', 'adopted', 'created'] }).notNull(),
    /** SET NULL: removing a user must not unbind the keys their source reads allocated. */
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    keyUnique: uniqueIndex('workspace_resource_key_ws_kind_key_unique').on(
      table.workspaceId,
      table.kind,
      table.key
    ),
    resourceUnique: uniqueIndex('workspace_resource_key_ws_kind_resource_unique').on(
      table.workspaceId,
      table.kind,
      table.resourceId
    ),
    keyFormat: check(
      'workspace_resource_key_key_format',
      sql`${table.key} ~ '^[a-z][a-z0-9_-]{0,63}$'`
    ),
    originCheck: check(
      'workspace_resource_key_origin_check',
      sql`${table.origin} IN ('allocated', 'adopted', 'created')`
    ),
  })
)

/**
 * Binary files staged for a workspace source apply, content-addressed by SHA-256 and scoped to the
 * workspace and the caller that staged them (`scope`: `user:<id>` or `workspace_api_key:<id>`).
 * The bytes live in object storage at `storage_key`; an apply references them by hash, and a
 * sweep deletes rows and objects past `expires_at`.
 */
export const workspaceSourceStagedBlob = pgTable(
  'workspace_source_staged_blob',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    scope: text('scope').notNull(),
    sha256: text('sha256').notNull(),
    size: integer('size').notNull(),
    storageKey: text('storage_key').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    expiresAt: timestamp('expires_at').notNull(),
    /**
     * When an apply wrote these bytes into the workspace, which then stores (and charges for) them:
     * a consumed blob no longer counts toward the payer's storage quota. Staging it again clears it.
     */
    consumedAt: timestamp('consumed_at'),
  },
  (table) => ({
    scopeHashUnique: uniqueIndex('workspace_source_staged_blob_scope_hash_unique').on(
      table.workspaceId,
      table.scope,
      table.sha256
    ),
    expiresAtIdx: index('workspace_source_staged_blob_expires_at_idx').on(table.expiresAt),
  })
)

/**
 * The workspace source apply writing a workspace now, at most one per workspace: the apply holds
 * the row (`token`) for its whole write phase and renews `expires_at` while it writes. A second
 * apply finds it held and is refused; a lease past `expires_at` (its process died) is taken over.
 */
export const workspaceSourceApplyLease = pgTable('workspace_source_apply_lease', {
  workspaceId: text('workspace_id')
    .primaryKey()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  token: text('token').notNull(),
  acquiredAt: timestamp('acquired_at').notNull().defaultNow(),
  expiresAt: timestamp('expires_at').notNull(),
})

/**
 * The user's stored dependent-field re-picks for an edge: a (target workflow, target block,
 * subblock) -> selected value mapping (a Gmail label, a KB document, a sheet tab). The sync
 * modal reads and writes this, and every promote applies it verbatim - it is the single
 * source of truth for dependent values, replacing the old implicit "preserve the target's
 * value if the credential is unchanged" path. Block ids are plain text (no FK to
 * `workflow_blocks`, which is rewritten on every deploy); only the edge (`child_workspace_id`)
 * cascades. The target workflow id encodes direction (push -> parent workflow, pull -> child
 * workflow), so no separate direction column is needed.
 */
export const workspaceForkDependentValue = pgTable(
  'workspace_fork_dependent_value',
  {
    id: text('id').primaryKey(),
    childWorkspaceId: text('child_workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    targetWorkflowId: text('target_workflow_id').notNull(),
    targetBlockId: text('target_block_id').notNull(),
    subBlockKey: text('sub_block_key').notNull(),
    value: text('value').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    // One stored value per (edge, target workflow, target block, subblock). Its leading
    // (child workspace, target workflow) columns also serve reconcile's per-workflow sweep.
    childWsFieldUnique: uniqueIndex('workspace_fork_dependent_value_field_unique').on(
      table.childWorkspaceId,
      table.targetWorkflowId,
      table.targetBlockId,
      table.subBlockKey
    ),
  })
)

export const workspaceForkPromoteDirectionEnum = pgEnum('workspace_fork_promote_direction', [
  'push',
  'pull',
])

export const workspaceForkPromoteRun = pgTable(
  'workspace_fork_promote_run',
  {
    id: text('id').primaryKey(),
    childWorkspaceId: text('child_workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    sourceWorkspaceId: text('source_workspace_id').notNull(),
    targetWorkspaceId: text('target_workspace_id').notNull(),
    direction: workspaceForkPromoteDirectionEnum('direction').notNull(),
    snapshot: jsonb('snapshot').notNull(),
    /**
     * SET NULL (not CASCADE): deleting the creating user must not delete a pending undo point for a
     * target workspace.
     */
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    // One undo point per (edge, target) so a push (target=parent) and a pull
    // (target=child) on the same edge keep independent undo points.
    childWorkspaceTargetUnique: uniqueIndex('workspace_fork_promote_run_child_ws_target_unique').on(
      table.childWorkspaceId,
      table.targetWorkspaceId
    ),
    targetWorkspaceIdx: index('workspace_fork_promote_run_target_ws_idx').on(
      table.targetWorkspaceId
    ),
  })
)

/** Source provenance survives deployment-operation retention and deleted source snapshots. */
export const workspaceForkWorkflowSync = pgTable(
  'workspace_fork_workflow_sync',
  {
    deploymentOperationId: text('deployment_operation_id').primaryKey(),
    childWorkspaceId: text('child_workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    sourceWorkflowId: text('source_workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    targetWorkflowId: text('target_workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    sourceDeploymentVersionId: text('source_deployment_version_id').notNull(),
    sequence: bigint('sequence', { mode: 'number' }).generatedAlwaysAsIdentity(),
    promoteRunId: text('promote_run_id').notNull(),
    activatedAt: timestamp('activated_at'),
    rollbackOperationId: text('rollback_operation_id'),
    rolledBackAt: timestamp('rolled_back_at'),
  },
  (table) => ({
    baselineIdx: index('workspace_fork_workflow_sync_baseline_idx')
      .on(
        table.childWorkspaceId,
        table.sourceWorkflowId,
        table.targetWorkflowId,
        table.sequence.desc()
      )
      .where(sql`${table.activatedAt} IS NOT NULL AND ${table.rolledBackAt} IS NULL`),
    runIdx: index('workspace_fork_workflow_sync_run_idx').on(
      table.promoteRunId,
      table.targetWorkflowId
    ),
    rollbackIdx: index('workspace_fork_workflow_sync_rollback_idx')
      .on(table.rollbackOperationId)
      .where(sql`${table.rollbackOperationId} IS NOT NULL`),
    sourceIdx: index('workspace_fork_workflow_sync_source_idx').on(table.sourceWorkflowId),
    targetIdx: index('workspace_fork_workflow_sync_target_idx').on(table.targetWorkflowId),
    childWorkspaceIdx: index('workspace_fork_workflow_sync_child_workspace_idx').on(
      table.childWorkspaceId
    ),
  })
)

export const backgroundWorkKindEnum = pgEnum('background_work_kind', [
  'deployment_side_effects',
  'fork_content_copy',
  'fork_sync',
  'fork_rollback',
])

export const backgroundWorkStatusValueEnum = pgEnum('background_work_status_value', [
  'pending',
  'processing',
  'completed',
  'completed_with_warnings',
  'failed',
])

/**
 * Durable status for asynchronous background work (post-sync/rollback deployment
 * side-effects and fork content copy), so the canvas can show a "work in progress"
 * banner that survives a reload. A row scoped to a single workflow sets `workflowId`;
 * workspace-spanning work (fork content copy) leaves it null.
 */
export const backgroundWorkStatus = pgTable(
  'background_work_status',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'cascade' }),
    kind: backgroundWorkKindEnum('kind').notNull(),
    status: backgroundWorkStatusValueEnum('status').notNull(),
    message: text('message'),
    error: text('error'),
    metadata: jsonb('metadata'),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceStatusIdx: index('background_work_status_workspace_status_idx').on(
      table.workspaceId,
      table.status
    ),
    workflowStatusIdx: index('background_work_status_workflow_status_idx').on(
      table.workflowId,
      table.status
    ),
    // Expression indexes for listSurfacedBackgroundWork's metadata legs: `->>` equality can't
    // use a GIN index, and one unindexable leg in its `or()` forces a full-table scan.
    metaChildWorkspaceIdx: index('background_work_status_meta_child_ws_idx').on(
      sql`(${table.metadata} ->> 'childWorkspaceId')`
    ),
    metaOtherWorkspaceIdx: index('background_work_status_meta_other_ws_idx').on(
      sql`(${table.metadata} ->> 'otherWorkspaceId')`
    ),
  })
)

/** Workspace-lifetime mutation deduplication and bounded, durable operation reports. */
export const workspaceOperationReceipt = pgTable(
  'workspace_operation_receipt',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    requestHash: text('request_hash').notNull(),
    kind: text('kind').notNull(),
    report: jsonb('report').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    requestUnique: uniqueIndex('workspace_operation_receipt_request_unique').on(
      table.workspaceId,
      table.requestId
    ),
    workspaceCreatedIdx: index('workspace_operation_receipt_workspace_created_idx').on(
      table.workspaceId,
      table.createdAt,
      table.id
    ),
  })
)

export const workspaceFile = pgTable(
  'workspace_file',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    key: text('key').notNull().unique(),
    size: integer('size').notNull(),
    type: text('type').notNull(),
    uploadedBy: text('uploaded_by')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    deletedAt: timestamp('deleted_at'),
    uploadedAt: timestamp('uploaded_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceIdIdx: index('workspace_file_workspace_id_idx').on(table.workspaceId),
    deletedAtIdx: index('workspace_file_deleted_at_idx').on(table.deletedAt),
    workspaceDeletedAtPartialIdx: index('workspace_file_workspace_deleted_partial_idx')
      .on(table.workspaceId, table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    uploadedByIdx: index('workspace_file_uploaded_by_idx').on(table.uploadedBy).concurrently(),
  })
)

/**
 * A dashboard: YAML over live tables, built by Sim. `revision` guards against lost updates.
 * The unique workspace index keeps one dashboard per workspace; dropping it allows several.
 */
export const dashboard = pgTable(
  'dashboard',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    revision: integer('revision').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceUnique: uniqueIndex('dashboard_workspace_id_unique').on(table.workspaceId),
  })
)

/**
 * A workflow test file: one concern, read as `tests/<name>.test.js`. `tests create` sets the
 * name, title, and description; the source is a workspace file with `context = 'test'`, so it
 * keeps versions and Sim's file edits, and `cases` is what its last accepted write declared.
 */
export const workflowTest = pgTable(
  'workflow_test',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    title: text('title').notNull(),
    description: text('description'),
    bodyFileId: text('body_file_id')
      .notNull()
      .references(() => workspaceFiles.id),
    /** Every `describe > it` path in the file with its mode (`run`, `only`, `skip`). */
    cases: jsonb('cases').notNull().default('[]'),
    /** sha256 of the source `cases` was read from; a run reporting another hash is stale. */
    sourceHash: text('source_hash').notNull(),
    createdByUserId: text('created_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceNameUnique: uniqueIndex('workflow_test_workspace_name_unique')
      .on(table.workspaceId, table.name)
      .where(sql`${table.deletedAt} IS NULL`),
    bodyFileUnique: uniqueIndex('workflow_test_body_file_unique').on(table.bodyFileId),
  })
)

/** One run of a test file against the draft or deployed workflows. */
export const workflowTestRun = pgTable(
  'workflow_test_run',
  {
    id: text('id').primaryKey(),
    testId: text('test_id')
      .notNull()
      .references(() => workflowTest.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    version: text('version').notNull(),
    status: text('status').notNull().default('running'),
    passed: integer('passed').notNull().default(0),
    failed: integer('failed').notNull().default(0),
    skipped: integer('skipped').notNull().default(0),
    /** The sandbox report: every case's checks, judge reasons, logs, and executions. */
    report: jsonb('report'),
    /** Why the file produced no report: it did not load, or the run itself failed. */
    error: text('error'),
    /** sha256 of the source this run executed; null when it failed before reading the file. */
    sourceHash: text('source_hash'),
    /** `{ workflowId, deploymentVersionId }` for each workflow the run executed; null draft ids. */
    ranAgainst: jsonb('ran_against'),
    /** Each case's status (`running`, `pass`, `fail`, `skip`) by `describe > it` path, as it runs. */
    progress: jsonb('progress'),
    triggeredByActor: jsonb('triggered_by_actor').notNull(),
    triggeredByUserId: text('triggered_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
  },
  (table) => ({
    testVersionStartedIdx: index('workflow_test_run_test_version_started_idx').on(
      table.testId,
      table.version,
      table.startedAt
    ),
    versionCheck: check(
      'workflow_test_run_version_check',
      sql`${table.version} IN ('draft', 'deployed')`
    ),
    statusCheck: check(
      'workflow_test_run_status_check',
      sql`${table.status} IN ('running', 'passed', 'failed', 'error')`
    ),
    completedCheck: check(
      'workflow_test_run_completed_check',
      sql`(${table.status} = 'running') = (${table.completedAt} IS NULL)`
    ),
  })
)

/**
 * A published changelog release, read as `changelog/<id>.md`. The body is a workspace file with
 * `context = 'changelog'`, so it keeps versions and Sim's file edits. The version is a label: Sim
 * picks the bump, the server computes the number, and people may relabel it; links use the id.
 * `revision` guards the release's own fields against lost updates.
 */
export const changelogRelease = pgTable(
  'changelog_release',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    versionMajor: integer('version_major').notNull(),
    versionMinor: integer('version_minor').notNull(),
    versionPatch: integer('version_patch').notNull(),
    bumpReason: text('bump_reason').notNull(),
    bodyFileId: text('body_file_id')
      .notNull()
      .references(() => workspaceFiles.id),
    revision: integer('revision').notNull().default(1),
    publishedAt: timestamp('published_at', { precision: 3 }).notNull().defaultNow(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceVersionUnique: uniqueIndex('changelog_release_workspace_version_unique').on(
      table.workspaceId,
      table.versionMajor,
      table.versionMinor,
      table.versionPatch
    ),
    bodyFileUnique: uniqueIndex('changelog_release_body_file_unique').on(table.bodyFileId),
    workspacePublishedIdx: index('changelog_release_workspace_published_idx').on(
      table.workspaceId,
      table.publishedAt,
      table.id
    ),
    versionCheck: check(
      'changelog_release_version_check',
      sql`${table.versionMajor} >= 0 AND ${table.versionMinor} >= 0 AND ${table.versionPatch} >= 0`
    ),
  })
)

/** One line of a release: what changed, and where it came from when Sim knows. */
export const changelogChange = pgTable(
  'changelog_change',
  {
    id: text('id').primaryKey(),
    releaseId: text('release_id')
      .notNull()
      .references(() => changelogRelease.id, { onDelete: 'cascade' }),
    position: integer('position').notNull(),
    text: text('text').notNull(),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'set null' }),
    deploymentVersionId: text('deployment_version_id').references(
      () => workflowDeploymentVersion.id,
      { onDelete: 'set null' }
    ),
    chatId: uuid('chat_id').references(() => copilotChats.id, { onDelete: 'set null' }),
  },
  (table) => ({
    releasePositionUnique: uniqueIndex('changelog_change_release_position_unique').on(
      table.releaseId,
      table.position
    ),
    workflowIdx: index('changelog_change_workflow_idx').on(table.workflowId),
    deploymentVersionIdx: index('changelog_change_deployment_version_idx').on(
      table.deploymentVersionId
    ),
    chatIdx: index('changelog_change_chat_idx').on(table.chatId),
  })
)

export const workspaceFiles = pgTable(
  'workspace_files',
  {
    id: text('id').primaryKey(),
    /** Direct owner, independent of creator, caller, and billing payer. */
    projectId: text('project_id').references(() => project.id, { onDelete: 'restrict' }),
    key: text('key').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    folderId: text('folder_id').references(() => folder.id, { onDelete: 'set null' }),
    /**
     * 'workspace', 'mothership', 'copilot', 'chat', 'knowledge-base', 'profile-pictures',
     * 'general', 'execution'
     */
    context: text('context').notNull(),
    chatId: uuid('chat_id').references(() => copilotChats.id, { onDelete: 'cascade' }),
    /**
     * Logical id of the copilot message this file was born in (the user message the
     * upload was attached to). Plain text with no FK: message ids are only unique per
     * chat — the same id legitimately exists in the source chat and every fork of it,
     * which is what lets a fork's "copy files at-or-before this message" cut match rows
     * in both. NULL means "birth unknown / not tracked": rows predating this column and
     * contexts that don't stamp it. Nulled together with chatId when a file is
     * materialized to the workspace.
     */
    messageId: text('message_id'),
    originalName: text('original_name').notNull(),
    /**
     * Collision-disambiguated name exposed to the copilot VFS as `uploads/<displayName>`.
     * For mothership chat uploads, identical originalNames within a chat get suffixed
     * `(2)`, `(3)`, ... in upload order so the VFS path is unique per chat.
     * NULL on legacy rows that predate this column — readers must coalesce to originalName.
     * Stable for the row's lifetime; the partial unique index below enforces uniqueness
     * for new (non-NULL) rows. NULLs are treated as distinct in PG unique indexes, so
     * legacy collisions remain (acceptable: those uploads have already happened).
     */
    displayName: text('display_name'),
    contentType: text('content_type').notNull(),
    /** Exact byte size. */
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    /**
     * Intrinsic pixel dimensions of an image file, captured lazily on first view (and stored so later
     * views reserve layout space before the image loads, via aspect-ratio). NULL for non-images and for
     * rows not yet backfilled. Purely a rendering hint — never affects stored file content.
     */
    width: integer('width'),
    height: integer('height'),
    deletedAt: timestamp('deleted_at'),
    uploadedAt: timestamp('uploaded_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    /**
     * Content-scoped version: advances ONLY when the file's CONTENT changes (upload / content
     * overwrite), never on metadata writes (rename, move, soft-delete, restore). It is the
     * optimistic-concurrency validator the collaborative-document persist guards on (RFC 7232 `If-Match`
     * semantics: validate the representation, not the row) — so a rename can't make a racing live-doc
     * persist see a stale token, reconcile stale durable content, and clobber in-flight edits. NOT NULL
     * with a `now()` default: Postgres applies this as a fast-default (no table rewrite), existing rows
     * get a stable timestamp that — like every metadata write — never advances it, and every insert path
     * is covered without per-call plumbing. Only a content write (upload / overwrite) advances it.
     *
     * MILLISECOND precision is an invariant, not an incidental detail. This value is a revision identity
     * that round-trips through JavaScript `Date` and JSON — search-index dispatch payloads, If-Match
     * tokens, realtime versions — all of which truncate to milliseconds, while `now()` stores
     * microseconds. A sub-millisecond value therefore stops comparing equal to its own round-trip, and
     * every SQL equality keyed on it matches zero rows: a file whose
     * `workspace_file_search_revision.source_content_updated_at` came from such a round trip can never be
     * claimed, indexed, or cleaned up. The default truncates, and the
     * `workspace_files_content_version_millisecond` trigger enforces it for the writers a default cannot
     * reach — explicit `CURRENT_TIMESTAMP` expressions, raw SQL inserts, and updates that change row
     * data. Relationship fences that only advance the row version preserve an existing revision.
     */
    contentUpdatedAt: timestamp('content_updated_at')
      .notNull()
      .default(sql`date_trunc('milliseconds', now())`),
    /**
     * Durable cutover marker for content secret provenance. NULL is reserved for legacy rows and
     * writes from app versions that predate tracking. Provenance-aware writers set version 1 in the
     * same transaction as the matching sidecar. A tracked version without a matching sidecar fails
     * closed.
     */
    secretProvenanceVersion: integer('secret_provenance_version'),
  },
  (table) => ({
    ownerCheck: check(
      'workspace_files_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.projectId}, ${table.organizationId}) <= 1`
    ),
    workspaceBindingCheck: check(
      'workspace_files_workspace_binding_check',
      sql`${table.context} NOT IN ('workspace', 'chat', 'mothership', 'execution', 'workspace-logos') OR ${table.workspaceId} IS NOT NULL`
    ),
    projectBindingCheck: check(
      'workspace_files_project_binding_check',
      sql`(${table.projectId} IS NOT NULL) = (${table.context} = 'project') AND (${table.projectId} IS NULL OR ${table.chatId} IS NULL)`
    ),
    projectIdIdx: index('workspace_files_project_id_idx')
      .on(table.projectId, table.id)
      .concurrently(),
    projectFolderOriginalNameActiveUnique: uniqueIndex(
      'workspace_files_project_folder_name_active_unique'
    )
      .on(table.projectId, sql`coalesce(${table.folderId}, '')`, table.originalName)
      .concurrently()
      .where(sql`${table.deletedAt} IS NULL AND ${table.projectId} IS NOT NULL`),
    keyActiveUniqueIdx: uniqueIndex('workspace_files_key_active_unique')
      .on(table.key)
      .where(sql`${table.deletedAt} IS NULL`),
    workspaceFolderOriginalNameActiveUnique: uniqueIndex(
      'workspace_files_workspace_folder_name_active_unique'
    )
      .on(table.workspaceId, sql`coalesce(${table.folderId}, '')`, table.originalName)
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.context} = 'workspace' AND ${table.workspaceId} IS NOT NULL`
      ),
    /**
     * Serves the search backfill's hourly keyset walk over every live workspace and project file,
     * which pages by `(owner type, owner id, id)` — the owner expressions below, where a project
     * file's owner is its project and every other file's is its workspace.
     *
     * Without this index nothing supplies that order under that filter, so each page sorts the
     * whole remaining set and the dispatcher's statement timeout aborts the transaction before any
     * page commits. The expressions and their order must match the walk's `ORDER BY`, and the
     * predicate must match its filter exactly, or the planner cannot prove the partial index
     * covers the query.
     *
     * The walk must also compare its cursor row-wise (`(type, owner, id) > (:type, :owner, :id)`)
     * to seek with this index; an `OR` of per-column comparisons is only ever a filter. See
     * `seedBackfillPage`.
     *
     * The trailing `project_id` and `workspace_id` keys never change the order, since `id` is
     * unique, but they hold every column the walk reads, so each page is an index-only scan
     * instead of a heap visit per file returned.
     */
    ownerSearchCoverIdx: index('workspace_files_search_owner_cover_idx')
      .on(
        sql`(CASE WHEN ${table.projectId} IS NOT NULL THEN 'project' ELSE 'workspace' END)`,
        sql`coalesce(${table.projectId}, ${table.workspaceId})`,
        table.id,
        table.projectId,
        table.workspaceId
      )
      .where(
        sql`${table.deletedAt} IS NULL AND ((${table.context} = 'workspace' AND ${table.workspaceId} IS NOT NULL) OR (${table.context} = 'project' AND ${table.projectId} IS NOT NULL))`
      )
      .concurrently(),
    /**
     * Served the pre-project backfill walk, which paged live workspace files by
     * `(workspace_id, id)` and compared its cursor row-wise to seek with this index.
     *
     * contract-pending(after owner-aware search dispatchers are fully deployed): retire workspace_files_workspace_active_keyset_idx — the backfill now walks `workspace_files_search_owner_cover_idx`, and `workspace_files_workspace_active_uploaded_idx` (same predicate, leading `workspace_id`) serves every workspace-scoped read this index serves while id lookups have the primary key; retire it once its idx_scan stops growing after that index deploys.
     */
    workspaceActiveKeysetIdx: index('workspace_files_workspace_active_keyset_idx')
      .on(table.workspaceId, table.id)
      .concurrently()
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.context} = 'workspace' AND ${table.workspaceId} IS NOT NULL`
      ),
    /** Serves a workspace's live file list, and its bounded SSR seed, in upload order. */
    workspaceActiveUploadedIdx: index('workspace_files_workspace_active_uploaded_idx')
      .on(table.workspaceId, table.uploadedAt, table.id)
      .concurrently()
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.context} = 'workspace' AND ${table.workspaceId} IS NOT NULL`
      ),
    /** Serves a workspace's live file list most recently modified first, the file browser's default. */
    workspaceActiveUpdatedIdx: index('workspace_files_workspace_active_updated_idx')
      .on(table.workspaceId, table.updatedAt, table.id)
      .concurrently()
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.context} = 'workspace' AND ${table.workspaceId} IS NOT NULL`
      ),
    /**
     * Serves a folder page by upload date: `(workspace_id, coalesce(folder_id, ''))` equality,
     * then the raw `(uploaded_at, id)` keyset the file sorts order on, and seeks a folder's live
     * files for its rollup, which reads `size_bytes` from the heap. The folder expression must
     * match `workspaceFileFolderKey` and the predicate the list's owner and lifecycle filter, or
     * the planner cannot use it. `size_bytes` stays out of the key to keep the index narrow.
     */
    workspaceFolderUploadedIdx: index('workspace_files_workspace_folder_uploaded_idx')
      .on(table.workspaceId, sql`coalesce(${table.folderId}, '')`, table.uploadedAt, table.id)
      .concurrently()
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.context} = 'workspace' AND ${table.workspaceId} IS NOT NULL`
      ),
    /**
     * Serves the case-insensitive substring name search (`original_name ILIKE '%term%'`).
     * `fastupdate` is off so file writes never stall on a foreground merge of every other
     * writer's pending entries.
     */
    workspaceNameTrgmIdx: index('workspace_files_workspace_name_trgm_idx')
      .using(
        'gin',
        table.workspaceId.asc().op('text_ops'),
        table.originalName.asc().op('gin_trgm_ops')
      )
      .with({ fastupdate: 'off' })
      .concurrently()
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.context} = 'workspace' AND ${table.workspaceId} IS NOT NULL`
      ),
    /** Serves name references that miss the exact-name lookup; see `displaySegmentKey`. */
    workspaceDisplayNameIdx: index('workspace_files_workspace_display_name_idx')
      .on(table.workspaceId, displaySegmentKey(table.originalName))
      .concurrently()
      .where(
        sql`${table.deletedAt} IS NULL AND ${table.context} = 'workspace' AND ${table.workspaceId} IS NOT NULL`
      ),
    /**
     * One display name per chat for mothership chat uploads, enforced across the row's
     * entire lifetime (including soft-deleted rows). VFS paths must remain stable for the
     * LLM's session — soft-deleting a sibling cannot free a name slot that the model has
     * already been told about, since that would cause `read("uploads/<name>")` to silently
     * resolve to a different file. NULLs are distinct in PG, so legacy rows (display_name
     * IS NULL) don't block index creation or new inserts.
     */
    chatDisplayNameUnique: uniqueIndex('workspace_files_chat_display_name_unique')
      .on(table.chatId, table.displayName)
      .where(sql`${table.context} = 'mothership' AND ${table.chatId} IS NOT NULL`),
    organizationBindingCheck: check(
      'workspace_files_organization_binding_check',
      sql`${table.organizationId} IS NULL OR (${table.workspaceId} IS NULL AND ${table.context} = 'knowledge-base' AND ${table.folderId} IS NULL AND ${table.chatId} IS NULL)`
    ),
    organizationIdIdx: index('workspace_files_organization_id_idx').on(table.organizationId),
    keyIdx: index('workspace_files_key_idx').on(table.key),
    userIdIdx: index('workspace_files_user_id_idx').on(table.userId),
    workspaceIdIdx: index('workspace_files_workspace_id_idx').on(table.workspaceId),
    folderIdIdx: index('workspace_files_folder_id_idx').on(table.folderId),
    contextIdx: index('workspace_files_context_idx').on(table.context),
    chatIdIdx: index('workspace_files_chat_id_idx').on(table.chatId),
    /**
     * Retention looks up each owner's expired files. Do not index `deleted_at` alone: it matches these
     * lookups too, and the planner picks it and reads every owner's deleted files. The organization
     * index repeats its lookup's `workspace_id IS NULL`, or the planner reads the workspace index's
     * null entries instead.
     */
    workspaceDeletedAtPartialIdx: index('workspace_files_workspace_deleted_partial_idx')
      .on(table.workspaceId, table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    organizationDeletedAtPartialIdx: index('workspace_files_organization_deleted_partial_idx')
      .on(table.organizationId, table.deletedAt)
      .where(
        sql`${table.organizationId} IS NOT NULL AND ${table.workspaceId} IS NULL AND ${table.deletedAt} IS NOT NULL`
      ),
    /**
     * Serves the orphan knowledge-base binding sweep, which checks every live binding in a batch of
     * workspaces against `document` each run. Without it the sweep reached those bindings through
     * the workspace and context indexes and read every other file in the workspace from the heap.
     * `key` makes the scan and the anti-join probe index-only. The predicate repeats the sweep's
     * filter, `organization_id IS NULL` included, or the planner cannot prove the index covers it.
     */
    workspaceKnowledgeBindingIdx: index('workspace_files_workspace_kb_binding_idx')
      .on(table.workspaceId, table.uploadedAt, table.key)
      .concurrently()
      .where(
        sql`${table.context} = 'knowledge-base' AND ${table.deletedAt} IS NULL AND ${table.organizationId} IS NULL`
      ),
  })
)

export type WorkspaceFileRow = typeof workspaceFiles.$inferSelect

export const workspaceFileSearchIndexStatusEnum = pgEnum('workspace_file_search_index_status', [
  'pending',
  'ready',
  'skipped',
  'failed',
])

/** Owner-neutral file search dispatch queue. */
export const fileSearchDispatchQueue = pgTable(
  'file_search_dispatch_queue',
  {
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    enqueuedAt: timestamp('enqueued_at').notNull().defaultNow(),
    lastDispatchedAt: timestamp('last_dispatched_at'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.entityType, table.entityId] }),
    ownerCheck: check(
      'file_search_dispatch_owner_check',
      sql`${table.entityType} IN ('workspace', 'project') AND length(${table.entityId}) > 0`
    ),
    scheduleIdx: index('file_search_dispatch_schedule_idx').on(
      table.lastDispatchedAt.asc().nullsFirst(),
      table.enqueuedAt,
      table.entityType,
      table.entityId
    ),
  })
)

/** Singleton keyset cursor for the resumable initial workspace-file search backfill. */
export const workspaceFileSearchBackfill = pgTable('workspace_file_search_backfill', {
  id: text('id').primaryKey(),
  afterWorkspaceId: text('after_workspace_id'),
  afterEntityType: text('after_entity_type'),
  afterEntityId: text('after_entity_id'),
  afterFileId: text('after_file_id'),
  completedAt: timestamp('completed_at'),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

/** Builds outlive file deletion so their text can be reclaimed in bounded background batches. */
export const workspaceFileSearchBuild = pgTable(
  'workspace_file_search_build',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id').notNull(),
    workspaceId: text('workspace_id'),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    artifactKey: text('artifact_key'),
    sourceContentUpdatedAt: timestamp('source_content_updated_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    /** Null only for a completely published build; abandoned workers expire automatically. */
    expiresAt: timestamp('expires_at'),
  },
  (table) => ({
    ownerCheck: check(
      'file_search_build_owner_check',
      sql`(${table.entityType} IS NULL AND ${table.entityId} IS NULL AND ${table.workspaceId} IS NOT NULL) OR (${table.entityType} = 'workspace' AND ${table.entityId} = ${table.workspaceId}) OR (${table.entityType} = 'project' AND length(${table.entityId}) > 0 AND ${table.workspaceId} IS NULL)`
    ),
    fileIdx: index('workspace_file_search_build_file_idx').on(table.fileId),
    cleanupIdx: index('workspace_file_search_build_cleanup_idx')
      .on(table.expiresAt, table.id)
      .where(sql`${table.expiresAt} IS NOT NULL`),
  })
)

/** One current revision per file. The build identity fences retries and publishes complete coverage. */
export const workspaceFileSearchRevision = pgTable(
  'workspace_file_search_revision',
  {
    fileId: text('file_id')
      .primaryKey()
      .references(() => workspaceFiles.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id'),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    sourceContentUpdatedAt: timestamp('source_content_updated_at').notNull(),
    status: workspaceFileSearchIndexStatusEnum('status').notNull().default('pending'),
    buildId: text('build_id').references(() => workspaceFileSearchBuild.id, {
      onDelete: 'set null',
    }),
    failureReason: text('failure_reason'),
    lineCount: integer('line_count').notNull().default(0),
    indexedBytes: integer('indexed_bytes').notNull().default(0),
    chunkCount: integer('chunk_count').notNull().default(0),
    dispatchedAt: timestamp('dispatched_at'),
    /**
     * Deadline for a claim's run to be handed off, in PostgreSQL time. Set with the claim and
     * cleared once a run is known to exist: Trigger.dev accepted it, in-process indexing took it, or
     * it began its build. A claim still carrying an expired deadline has no run known to exist and
     * is released, and its token fences out any run it did get. NULL otherwise, including claims
     * made before this column existed, which fall back to the stale-dispatch window.
     */
    handoffExpiresAt: timestamp('handoff_expires_at'),
    /**
     * When the run now inside a build began it; the run clears it however it leaves, unless it is
     * killed (out of memory, past its maximum duration). The next run to begin a build finds it set
     * and counts its predecessor as killed.
     */
    buildStartedAt: timestamp('build_started_at'),
    /** Runs of this revision killed inside a build; reset when its inputs change. */
    abandonedBuilds: integer('abandoned_builds').notNull().default(0),
    /**
     * The compiled artifact the latest build bound, NULL for a build of stored bytes. A revision
     * stopped by killed builds stays stopped for this artifact; a different one means its inputs
     * changed, which earns a fresh count.
     */
    lastBuildArtifactKey: text('last_build_artifact_key'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'file_search_revision_owner_check',
      sql`(${table.entityType} IS NULL AND ${table.entityId} IS NULL AND ${table.workspaceId} IS NOT NULL) OR (${table.entityType} = 'workspace' AND ${table.entityId} = ${table.workspaceId}) OR (${table.entityType} = 'project' AND length(${table.entityId}) > 0 AND ${table.workspaceId} IS NULL)`
    ),
    ownerPendingIdx: index('file_search_revision_owner_pending_idx')
      .on(
        sql`coalesce(${table.entityType}, 'workspace')`,
        sql`coalesce(${table.entityId}, ${table.workspaceId})`,
        table.updatedAt,
        table.fileId,
        table.sourceContentUpdatedAt
      )
      .where(sql`${table.status} = 'pending' AND ${table.dispatchedAt} IS NULL`)
      .concurrently(),
    ownerStatusIdx: index('file_search_revision_owner_status_idx')
      .on(
        sql`coalesce(${table.entityType}, 'workspace')`,
        sql`coalesce(${table.entityId}, ${table.workspaceId})`,
        table.status,
        table.dispatchedAt
      )
      .concurrently(),
    workspaceStatusIdx: index('workspace_file_search_revision_workspace_status_idx').on(
      table.workspaceId,
      table.status
    ),
    buildIdx: index('workspace_file_search_revision_build_idx').on(table.buildId),
    pendingIdx: index('workspace_file_search_revision_pending_idx')
      .on(table.workspaceId, table.updatedAt, table.fileId, table.sourceContentUpdatedAt)
      .where(sql`${table.status} = 'pending' AND ${table.dispatchedAt} IS NULL`),
    activeIdx: index('workspace_file_search_revision_active_idx')
      .on(table.dispatchedAt, table.workspaceId)
      .where(sql`${table.status} = 'pending' AND ${table.dispatchedAt} IS NOT NULL`),
  })
)

/** UTF-8 byte-bounded blocks; long-line fragments overlap only for conservative candidate lookup. */
export const workspaceFileSearchChunk = pgTable(
  'workspace_file_search_chunk',
  {
    buildId: text('build_id')
      .notNull()
      .references(() => workspaceFileSearchBuild.id),
    workspaceId: text('workspace_id'),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    ordinal: integer('ordinal').notNull(),
    lineStart: integer('line_start').notNull(),
    fragment: boolean('fragment').notNull(),
    overlap: integer('overlap').notNull().default(0),
    content: text('content').notNull(),
  },
  (table) => ({
    ownerCheck: check(
      'file_search_chunk_owner_check',
      sql`(${table.entityType} IS NULL AND ${table.entityId} IS NULL AND ${table.workspaceId} IS NOT NULL) OR (${table.entityType} = 'workspace' AND ${table.entityId} = ${table.workspaceId}) OR (${table.entityType} = 'project' AND length(${table.entityId}) > 0 AND ${table.workspaceId} IS NULL)`
    ),
    ownerContentIdx: index('file_search_chunk_owner_build_content_idx')
      .using(
        'gin',
        table.entityType.asc().op('text_ops'),
        table.entityId.asc().op('text_ops'),
        table.buildId.asc().op('text_ops'),
        table.fragment.asc().op('bool_ops'),
        table.content.asc().op('gin_trgm_ops')
      )
      .where(sql`${table.entityType} = 'project'`)
      .with({ fastupdate: 'off' })
      .concurrently(),
    pk: primaryKey({
      name: 'workspace_file_search_chunk_pk',
      columns: [table.buildId, table.ordinal],
    }),
    lineIdx: index('workspace_file_search_chunk_line_idx').on(
      table.buildId,
      table.lineStart,
      table.ordinal
    ),
    /**
     * Bounded chunk writes must not inherit accumulated pending-list cleanup from other files.
     * The build key lets a per-file lookup intersect that file's chunks instead of the owner's,
     * and the fragment key keeps the long-line literal lookups to fragment rows, so regular
     * chunks are found by the full pattern.
     */
    contentIdx: index('workspace_file_search_chunk_build_content_idx')
      .using(
        'gin',
        table.workspaceId.asc().op('text_ops'),
        table.buildId.asc().op('text_ops'),
        table.fragment.asc().op('bool_ops'),
        table.content.asc().op('gin_trgm_ops')
      )
      .with({ fastupdate: 'off' })
      .concurrently(),
    contentSize: check(
      'workspace_file_search_chunk_content_size',
      sql`octet_length(${table.content}) <= 8192`
    ),
    position: check(
      'workspace_file_search_chunk_position',
      sql`${table.ordinal} >= 0 AND ${table.lineStart} > 0 AND ${table.overlap} BETWEEN 0 AND 2`
    ),
  })
)

/** A bounded compiled-input manifest outlives input deletion until its build is retired. */
export const fileSearchDependency = pgTable(
  'file_search_dependency',
  {
    buildId: text('build_id')
      .notNull()
      .references(() => workspaceFileSearchBuild.id, { onDelete: 'cascade' }),
    fileId: text('file_id').notNull(),
    key: text('key').notNull(),
    sourceContentUpdatedAt: timestamp('source_content_updated_at').notNull(),
    /**
     * The build's canonical owner, always derived from the build by the
     * `file_search_dependency_owner` trigger, so the dispatcher can find an owner's stale
     * dependencies without testing every ready revision.
     */
    entityType: text('entity_type'),
    entityId: text('entity_id'),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.buildId, table.fileId] }),
    fileIdx: index('file_search_dependency_file_idx').on(table.fileId, table.buildId),
    ownerIdx: index('file_search_dependency_owner_idx')
      .on(table.entityType, table.entityId, table.buildId)
      .concurrently(),
  })
)

export const uploadSessionStatusEnum = pgEnum('upload_session_status', [
  'uploading',
  'completing',
  'finalizing',
  'completed',
  'aborting',
  'aborted',
  'failed',
  'expired',
])

export const uploadSessionMethodEnum = pgEnum('upload_session_method', ['put', 'multipart'])

export const uploadSessionProviderEnum = pgEnum('upload_session_provider', [
  'local',
  's3',
  'blob',
  'gcs',
])

export const uploadSessionPurposeEnum = pgEnum('upload_session_purpose', [
  'workspace_file',
  'project_file',
  'table_import',
  'knowledge_import',
  'knowledge_document',
  'profile_picture',
  'workspace_logo',
  'organization_logo',
  'mothership_attachment',
  'execution_attachment',
])

/** Durable control-plane state for direct-to-provider PUT and multipart uploads. */
export const uploadSession = pgTable(
  'upload_session',
  {
    id: text('id').primaryKey(),
    tokenHash: text('token_hash').notNull(),
    userId: text('user_id').notNull(),
    workspaceId: text('workspace_id'),
    knowledgeBaseId: text('knowledge_base_id'),
    workflowId: text('workflow_id'),
    executionId: text('execution_id'),
    purpose: uploadSessionPurposeEnum('purpose').notNull(),
    method: uploadSessionMethodEnum('method').notNull(),
    storageContext: text('storage_context').notNull(),
    finalKey: text('final_key').notNull(),
    storageProvider: uploadSessionProviderEnum('storage_provider').notNull(),
    providerUploadId: text('provider_upload_id'),
    providerObjectVersion: text('provider_object_version'),
    fileName: text('file_name').notNull(),
    contentType: text('content_type').notNull(),
    fileSize: bigint('file_size', { mode: 'number' }).notNull(),
    partSize: integer('part_size'),
    partCount: integer('part_count'),
    status: uploadSessionStatusEnum('status').notNull().default('uploading'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    processingLeaseId: text('processing_lease_id'),
    processingLeaseExpiresAt: timestamp('processing_lease_expires_at'),
    completedFileId: text('completed_file_id'),
    error: text('error'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    expiresAt: timestamp('expires_at').notNull(),
    completedAt: timestamp('completed_at'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    tokenHashUnique: uniqueIndex('upload_session_token_hash_unique').on(table.tokenHash),
    finalKeyUnique: uniqueIndex('upload_session_final_key_unique').on(table.finalKey),
    statusExpiresAtIdx: index('upload_session_status_expires_at_idx').on(
      table.status,
      table.expiresAt
    ),
  })
)

export interface WorkspaceFileSecretProvenanceEntry extends DurableSecretProvenanceEntry {
  sourceUserId: string
}

export interface StoredWorkspaceFileSecretProvenanceEntry extends WorkspaceFileSecretProvenanceEntry {
  name: string
  anonymous?: true
}

/**
 * Private, durable provenance for bytes stored in `workspace_files`.
 *
 * Absence is reserved for legacy files that predate provenance tracking. `exact` records carry the
 * encrypted values found in one content version (including an empty set); `unknown` records fail
 * closed at model attachment boundaries. Keeping this one-to-one state outside `workspace_files`
 * prevents private metadata from leaking through broad workspace-file record projections.
 */
export const workspaceFileSecretProvenance = pgTable(
  'workspace_file_secret_provenance',
  {
    fileId: text('file_id')
      .primaryKey()
      .references(() => workspaceFiles.id, { onDelete: 'cascade' }),
    contentUpdatedAt: timestamp('content_updated_at').notNull(),
    status: text('status').notNull(),
    entries: jsonb('entries')
      .$type<StoredWorkspaceFileSecretProvenanceEntry[]>()
      .notNull()
      .default([]),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    statusCheck: check(
      'workspace_file_secret_provenance_status_check',
      sql`${table.status} IN ('exact', 'unknown', 'unrecorded')`
    ),
  })
)

export interface DurableSecretProvenanceEntry {
  encryptedValue: string
  name?: string
  sourceUserId?: string
  sourceWorkspaceId?: string
  /** Optional canonical hash of the exact persisted sub-value that contributed this entry. */
  sourceValueHash?: string
}

export interface TableRowSecretProvenanceEntry extends DurableSecretProvenanceEntry {
  columnId: string
}

/**
 * Cached collaborative-document state for a workspace markdown file: the last-persisted Yjs binary and
 * a hash of the markdown it was derived from. On a cold room open the seed loads this binary directly
 * (the Hocuspocus load-document pattern) rather than re-converting markdown → Yjs — which avoids the
 * "recreate the CRDT from a non-binary format" anti-pattern (fresh client ids / content duplication on
 * reconnect) and the server-side headless-editor conversion. The row is STALE, and the seed re-converts
 * from markdown, when `sourceHash` no longer matches the file's current markdown (edited externally by a
 * copilot write or a direct save). One row per file; dropped by FK cascade when the file is deleted.
 */
export const workspaceFileCollabState = pgTable('workspace_file_collab_state', {
  fileId: text('file_id')
    .primaryKey()
    .references(() => workspaceFiles.id, { onDelete: 'cascade' }),
  /** `Y.encodeStateAsUpdate` of the collaborative doc at last persist — apply with `Y.applyUpdate`. */
  docState: bytea('doc_state').notNull(),
  /** sha256 (hex) of the markdown `docState` was derived from — the freshness tag for cold-start. */
  sourceHash: text('source_hash').notNull(),
  updatedAt: timestamp('updated_at').notNull().defaultNow(),
})

/** Where a workspace file version's bytes came from. */
export const workspaceFileVersionSourceEnum = pgEnum('workspace_file_version_source', [
  'upload',
  'user',
  'api',
  'copilot',
  'workflow',
  'collab',
  'revert',
  'unknown',
])

export type WorkspaceFileVersionSource = (typeof workspaceFileVersionSourceEnum.enumValues)[number]

/**
 * One content state of a workspace file. Rows cover every state since versioning began, including
 * the current one (the row whose `key` equals `workspace_files.key`); a file with no rows has an
 * implicit version 1 that the first content write materializes. Each row owns an immutable storage
 * object, so a key referenced here must never be deleted while the row exists.
 *
 * `supersededAt` is NULL only for the current version and is the age retention measures from.
 * `secretProvenanceStatus` NULL means the bytes predate provenance tracking (reads as exact-empty,
 * like `workspace_files.secret_provenance_version` NULL); otherwise the status and entries are a
 * snapshot of the sidecar for exactly these bytes, which a revert must reinstate.
 */
export const workspaceFileVersion = pgTable(
  'workspace_file_version',
  {
    id: text('id').primaryKey(),
    fileId: text('file_id')
      .notNull()
      .references(() => workspaceFiles.id, { onDelete: 'cascade' }),
    /** Compatibility scope, checked against fileId; Project versions derive their owner from the file. */
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    key: text('key').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }).notNull(),
    contentType: text('content_type').notNull(),
    /** sha256 (hex) of the bytes; NULL for an implicit version materialized without reading them. */
    contentHash: text('content_hash'),
    supersededAt: timestamp('superseded_at'),
    source: workspaceFileVersionSourceEnum('source').notNull(),
    /** Users who wrote these bytes, in first-contribution order; empty when unattributable. */
    authorUserIds: text('author_user_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    restoredFromVersion: integer('restored_from_version'),
    secretProvenanceStatus: text('secret_provenance_status'),
    secretProvenanceEntries: jsonb('secret_provenance_entries')
      .$type<StoredWorkspaceFileSecretProvenanceEntry[]>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    fileVersionUnique: uniqueIndex('workspace_file_version_file_version_unique').on(
      table.fileId,
      table.version
    ),
    keyUnique: uniqueIndex('workspace_file_version_key_unique').on(table.key),
    /** Serves account deletion's keyset walk over every version in a set of workspaces. */
    workspaceIdIdx: index('workspace_file_version_workspace_id_idx').on(
      table.workspaceId,
      table.id
    ),
    supersededIdx: index('workspace_file_version_workspace_superseded_idx')
      .on(table.workspaceId, table.supersededAt)
      .where(sql`${table.supersededAt} IS NOT NULL`),
    provenanceStatusCheck: check(
      'workspace_file_version_provenance_status_check',
      sql`${table.secretProvenanceStatus} IS NULL OR ${table.secretProvenanceStatus} IN ('exact', 'unknown', 'unrecorded')`
    ),
  })
)

export type WorkspaceFileVersionRow = typeof workspaceFileVersion.$inferSelect

/**
 * Public share links for workspace resources. Polymorphic on `resourceType` so a
 * single mechanism serves files now and folders later. One row per resource
 * (disable/re-enable flips `isActive` and keeps the same token).
 */
export const publicShare = pgTable(
  'public_share',
  {
    id: text('id').primaryKey(),
    /** 'file' | 'folder' (folder reserved for future) */
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    entityType: text('entity_type'),
    entityId: text('entity_id'),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    /**
     * SET NULL (not CASCADE) so a share — and its public link — outlives the user who created it;
     * the shared file keeps its durable owner.
     */
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    token: text('token').notNull(),
    isActive: boolean('is_active').notNull().default(true),
    /** 'public' (anyone with the link) | 'password' | 'email' (OTP) | 'sso'. */
    authType: text('auth_type').notNull().default('public'),
    /** AES-256-GCM encrypted share password; null unless authType is 'password'. */
    password: text('password'),
    /** Allowed emails/domains (e.g. '@acme.com') when authType is 'email' or 'sso'. */
    allowedEmails: json('allowed_emails').default('[]'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    entityBinding: check(
      'public_share_entity_binding_check',
      sql`
      (${table.entityType} IS NULL AND ${table.entityId} IS NULL AND ${table.workspaceId} IS NOT NULL)
      OR (${table.entityType} IS NOT NULL AND ${table.entityId} IS NOT NULL AND char_length(${table.entityId}) > 0
        AND ((${table.entityType} = 'workspace' AND ${table.workspaceId} IS NOT NULL AND ${table.entityId} = ${table.workspaceId})
          OR (${table.entityType} = 'project' AND ${table.workspaceId} IS NULL AND ${table.resourceType} = 'file')))
    `
    ),
    entityIdIdx: index('public_share_entity_id_idx').on(
      table.entityType,
      table.entityId,
      table.resourceType
    ),
    tokenIdx: uniqueIndex('public_share_token_unique').on(table.token),
    resourceUniqueIdx: uniqueIndex('public_share_resource_unique').on(
      table.resourceType,
      table.resourceId
    ),
    resourceIdIdx: index('public_share_resource_id_idx').on(table.resourceId),
    workspaceIdIdx: index('public_share_workspace_id_idx').on(table.workspaceId),
  })
)

export const permissionTypeEnum = pgEnum('permission_type', ['admin', 'write', 'read'])

export const invitationWorkspaceGrant = pgTable(
  'invitation_workspace_grant',
  {
    id: text('id').primaryKey(),
    invitationId: text('invitation_id')
      .notNull()
      .references(() => invitation.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    permission: permissionTypeEnum('permission').notNull(),
    /**
     * Whoever added this grant acted as themselves (`principalHoldsGrants`). False for one a Chat
     * turn standing in for them added, so later approval checks give it no organization admin's
     * exemption.
     */
    senderHoldsGrants: boolean('sender_holds_grants').notNull().default(true),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    invitationWorkspaceUnique: uniqueIndex('invitation_workspace_grant_unique').on(
      table.invitationId,
      table.workspaceId
    ),
    workspaceIdIdx: index('invitation_workspace_grant_workspace_id_idx').on(table.workspaceId),
  })
)

/**
 * Polymorphic access grants: `entityType` + `entityId` reference a workspace,
 * workflow, organization, etc. by id, but `entityId` is **not a foreign key** —
 * so deleting the referenced entity does NOT cascade-delete these rows. Soft
 * deletes (e.g. workspace archive) intentionally keep them: the entity is blocked
 * everywhere by its `archivedAt`, so the rows are harmless, and a future restore
 * would need them. Only a **hard** delete/purge of an entity must remove its
 * grants explicitly — e.g.
 * `DELETE FROM permissions WHERE entity_type = 'workspace' AND entity_id = $id` —
 * or they orphan.
 */
export const permissions = pgTable(
  'permissions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** 'workspace', 'workflow', 'organization', etc. */
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    permissionType: permissionTypeEnum('permission_type').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    entityIdx: index('permissions_entity_idx').on(table.entityType, table.entityId),

    userEntityPermissionIdx: index('permissions_user_entity_permission_idx').on(
      table.userId,
      table.entityType,
      table.permissionType
    ),

    uniquePermissionConstraint: uniqueIndex('permissions_unique_constraint').on(
      table.userId,
      table.entityType,
      table.entityId
    ),
  })
)

export const memory = pgTable(
  'memory',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    key: text('key').notNull(),
    data: jsonb('data').notNull(),
    /** Version 2 keeps data as an immutable prefix and appends ordered memory items. */
    storageVersion: integer('storage_version').notNull().default(1),
    /** One replaceable derived context summary; never part of the public message projection. */
    encryptedContextSummary: text('encrypted_context_summary'),
    /** NULL is a legacy/untracked record; version 1 requires a fresh private sidecar. */
    secretProvenanceVersion: integer('secret_provenance_version'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    deletedAt: timestamp('deleted_at'),
  },
  (table) => {
    return {
      keyIdx: index('memory_key_idx').on(table.key),
      uniqueKeyPerWorkspaceIdx: uniqueIndex('memory_workspace_key_idx').on(
        table.workspaceId,
        table.key
      ),
      workspaceDeletedAtPartialIdx: index('memory_workspace_deleted_partial_idx')
        .on(table.workspaceId, table.deletedAt)
        .where(sql`${table.deletedAt} IS NOT NULL`),
    }
  }
)

/** Private provenance bound to one exact canonical hash of the persisted memory data. */
export const memorySecretProvenance = pgTable(
  'memory_secret_provenance',
  {
    memoryId: text('memory_id')
      .primaryKey()
      .references(() => memory.id, { onDelete: 'cascade' }),
    contentHash: text('content_hash').notNull(),
    status: text('status').notNull(),
    entries: jsonb('entries').$type<DurableSecretProvenanceEntry[]>().notNull().default([]),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    statusCheck: check(
      'memory_secret_provenance_status_check',
      sql`${table.status} IN ('exact', 'unknown')`
    ),
  })
)

/** Ordered additions to a conversation; exchange payloads remain private to Agent history. */
export const memoryItem = pgTable(
  'memory_item',
  {
    id: text('id').primaryKey(),
    memoryId: text('memory_id')
      .notNull()
      .references(() => memory.id, { onDelete: 'cascade' }),
    sequence: bigint('sequence', { mode: 'number' }).generatedAlwaysAsIdentity(),
    appendKey: text('append_key').notNull(),
    turnId: text('turn_id'),
    kind: text('kind').$type<'message' | 'exchange'>().notNull(),
    data: jsonb('data').notNull(),
    contentHash: text('content_hash').notNull(),
    provenanceStatus: text('provenance_status').$type<'exact' | 'unknown'>().notNull(),
    provenanceEntries: jsonb('provenance_entries')
      .$type<DurableSecretProvenanceEntry[]>()
      .notNull()
      .default([]),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    appendUnique: uniqueIndex('memory_item_append_unique').on(table.memoryId, table.appendKey),
    sequenceIdx: index('memory_item_sequence_idx').on(table.memoryId, table.sequence),
    kindCheck: check('memory_item_kind_check', sql`${table.kind} IN ('message', 'exchange')`),
    provenanceCheck: check(
      'memory_item_provenance_status_check',
      sql`${table.provenanceStatus} IN ('exact', 'unknown')`
    ),
  })
)

/** Recovery journal for one logical Agent invocation; provider state is encrypted by its owner. */
export const agentMemoryTurn = pgTable(
  'agent_memory_turn',
  {
    id: text('id').primaryKey(),
    memoryId: text('memory_id')
      .notNull()
      .references(() => memory.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    executionId: text('execution_id').notNull(),
    blockId: text('block_id').notNull(),
    nodeId: text('node_id').notNull(),
    executionOrder: integer('execution_order').notNull(),
    encryptedState: text('encrypted_state'),
    revision: integer('revision').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    invocationUnique: uniqueIndex('agent_memory_turn_invocation_unique').on(
      table.memoryId,
      table.workflowId,
      table.executionId,
      table.blockId,
      table.nodeId,
      table.executionOrder
    ),
    workflowIdx: index('agent_memory_turn_workflow_idx').on(table.workflowId),
  })
)

/** Retains large tool results for the lifetime of their conversation rather than their run log. */
export const memoryArtifact = pgTable(
  'memory_artifact',
  {
    memoryId: text('memory_id')
      .notNull()
      .references(() => memory.id, { onDelete: 'cascade' }),
    key: text('key')
      .notNull()
      .references(() => executionLargeValues.key, { onDelete: 'cascade' }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.memoryId, table.key] }),
    keyIdx: index('memory_artifact_key_idx').on(table.key),
  })
)

/** Organization Search approval is independent of credentials, sources, and sync status. */
export const organizationSearchIntegration = pgTable(
  'organization_search_integration',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    connectorType: text('connector_type').notNull(),
    approved: boolean('approved').notNull(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.organizationId, table.connectorType] })]
)

export const knowledgeBase = pgTable(
  'knowledge_base',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    folderId: text('folder_id').references(() => folder.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    description: text('description'),
    /** Search indexes retain their identity independently of their display name. */
    isSearchIndex: boolean('is_search_index').notNull().default(false),

    tokenCount: integer('token_count').notNull().default(0),

    embeddingModel: text('embedding_model').notNull().default('text-embedding-3-small'),
    embeddingDimension: integer('embedding_dimension').notNull().default(1536),

    chunkingConfig: json('chunking_config')
      .notNull()
      .default('{"maxSize": 1024, "minSize": 1, "overlap": 200}'),

    deletedAt: timestamp('deleted_at'),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'kb_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    organizationSearchIndexCheck: check(
      'kb_organization_search_index_check',
      sql`${table.organizationId} IS NULL OR ${table.isSearchIndex}`
    ),
    organizationIdIdx: index('kb_organization_id_idx').on(table.organizationId),
    organizationFolderCheck: check(
      'kb_organization_folder_check',
      sql`${table.organizationId} IS NULL OR ${table.folderId} IS NULL`
    ),
    organizationSearchIndexUnique: uniqueIndex('kb_organization_search_index_unique')
      .on(table.organizationId)
      .where(sql`${table.isSearchIndex} = true AND ${table.deletedAt} IS NULL`),
    organizationNameActiveUnique: uniqueIndex('kb_organization_name_active_unique')
      .on(table.organizationId, table.name)
      .where(sql`${table.deletedAt} IS NULL`),
    workspaceIdIdx: index('kb_workspace_id_idx').on(table.workspaceId),
    userWorkspaceIdx: index('kb_user_workspace_idx').on(table.userId, table.workspaceId),
    folderIdIdx: index('kb_folder_id_idx').on(table.folderId),
    deletedAtIdx: index('kb_deleted_at_idx').on(table.deletedAt),
    workspaceDeletedAtPartialIdx: index('kb_workspace_deleted_partial_idx')
      .on(table.workspaceId, table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    /** One active (non-deleted) name per workspace; matches user_table_definitions pattern */
    workspaceNameActiveUnique: uniqueIndex('kb_workspace_name_active_unique')
      .on(table.workspaceId, table.name)
      .where(sql`${table.deletedAt} IS NULL`),
    workspaceSearchIndexUnique: uniqueIndex('kb_workspace_search_index_unique')
      .on(table.workspaceId)
      .where(sql`${table.isSearchIndex} = true AND ${table.deletedAt} IS NULL`),
  })
)

/**
 * One knowledge-base bundle import, from the moment its uploaded archive is
 * complete. The id is the upload session's id, so the resource keeps one id
 * across both halves of its life; the base it creates is linked once it exists.
 */
export const knowledgeBaseImport = pgTable(
  'knowledge_base_import',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    /**
     * Attribution only, with no foreign key: the row is the janitor's handle on
     * the bundle and the base, so it must outlive its importer's account.
     */
    userId: text('user_id').notNull(),
    /** The uploaded archive, deleted once the import settles. */
    sourceKey: text('source_key').notNull(),
    knowledgeBaseId: text('knowledge_base_id').references(() => knowledgeBase.id, {
      onDelete: 'set null',
    }),
    status: text('status')
      .$type<'running' | 'completed' | 'failed' | 'canceled'>()
      .notNull()
      .default('running'),
    documentsTotal: integer('documents_total').notNull().default(0),
    documentsImported: integer('documents_imported').notNull().default(0),
    documentsFailed: integer('documents_failed').notNull().default(0),
    /** Whether the bundle's vectors matched this deployment's embedding model and were kept. */
    vectorsReused: boolean('vectors_reused').notNull().default(false),
    /** The first few documents that could not be imported, as `{ filename, message }`. */
    failures: jsonb('failures')
      .$type<{ filename: string; message: string }[]>()
      .notNull()
      .default([]),
    error: text('error'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    /** When a worker claimed the import; unset, a retried completion dispatches it again. */
    startedAt: timestamp('started_at'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
  },
  (table) => ({
    watchdogIdx: index('knowledge_base_import_watchdog_idx').on(table.status, table.updatedAt),
    knowledgeBaseIdIdx: index('knowledge_base_import_knowledge_base_id_idx').on(
      table.knowledgeBaseId
    ),
  })
)

export const document = pgTable(
  'document',
  {
    id: text('id').primaryKey(),
    knowledgeBaseId: text('knowledge_base_id')
      .notNull()
      .references(() => knowledgeBase.id, { onDelete: 'cascade' }),

    filename: text('filename').notNull(),
    fileUrl: text('file_url').notNull(),
    /**
     * Canonical storage key derived from fileUrl at write time (e.g. 'kb/<...>'), or null for
     * external/data: ingestion URLs. KB file authorization matches on this exact key rather than
     * re-parsing the URL at read time.
     */
    storageKey: text('storage_key'),
    /** Size in bytes */
    fileSize: integer('file_size').notNull(),
    /**
     * SHA-256 (hex) of the original file's bytes, recorded when the server holds them: on upload,
     * or on the first read of an older document's original. An original never changes in place,
     * so it stays valid. NULL until then.
     */
    fileSha256: text('file_sha256'),
    /** e.g., 'application/pdf', 'text/plain' */
    mimeType: text('mime_type').notNull(),

    chunkCount: integer('chunk_count').notNull().default(0),
    tokenCount: integer('token_count').notNull().default(0),
    characterCount: integer('character_count').notNull().default(0),

    /** 'pending', 'processing', 'completed', 'failed' */
    processingStatus: text('processing_status').notNull().default('pending'),
    /**
     * Dispatches spent on this document since its last successful pass.
     *
     * A bounded retry budget, not a dispatch generation. The stuck-document
     * sweep re-dispatches a failing document every sync for the whole retry
     * window, and each dispatch re-parses and re-embeds it — so a document that
     * fails deterministically was billed once per sync indefinitely. Past the
     * budget it becomes a dead letter: still visible and still user-retryable,
     * but no longer swept. Reset to 0 whenever a pass completes.
     */
    processingAttempts: integer('processing_attempts').notNull().default(0),
    /**
     * When indexing was last dispatched to a worker, which is not when a worker
     * picked it up — a document sits at `pending` in between. Recovery sweeps
     * measure queue wait from here; `processingStartedAt` is written only once a
     * worker actually starts. NULL means never dispatched, or dispatched before
     * this column existed.
     */
    processingQueuedAt: timestamp('processing_queued_at'),
    /** Opaque dispatch generation; NULL identifies payloads created before token rollout. */
    processingQueueToken: text('processing_queue_token'),
    processingStartedAt: timestamp('processing_started_at'),
    /** Scheduled execution time of an accepted durable quota continuation. */
    processingDeferredUntil: timestamp('processing_deferred_until'),
    processingCompletedAt: timestamp('processing_completed_at'),
    processingError: text('processing_error'),
    /** Retry admission backoff, separate from an accepted worker continuation. */
    processingRecoveryAfter: timestamp('processing_recovery_after'),

    enabled: boolean('enabled').notNull().default(true),
    /** Parent KB/workspace archive marker */
    archivedAt: timestamp('archived_at'),
    deletedAt: timestamp('deleted_at'),
    /** User explicitly excluded — skip on sync */
    userExcluded: boolean('user_excluded').notNull().default(false),

    // Document tags for filtering (inherited by all chunks)
    // Text tags (7 slots)
    tag1: text('tag1'),
    tag2: text('tag2'),
    tag3: text('tag3'),
    tag4: text('tag4'),
    tag5: text('tag5'),
    tag6: text('tag6'),
    tag7: text('tag7'),
    // Number tags (5 slots)
    number1: doublePrecision('number1'),
    number2: doublePrecision('number2'),
    number3: doublePrecision('number3'),
    number4: doublePrecision('number4'),
    number5: doublePrecision('number5'),
    // Date tags (2 slots)
    date1: timestamp('date1'),
    date2: timestamp('date2'),
    // Boolean tags (3 slots)
    boolean1: boolean('boolean1'),
    boolean2: boolean('boolean2'),
    boolean3: boolean('boolean3'),

    connectorId: text('connector_id').references(() => knowledgeConnector.id, {
      onDelete: 'set null',
    }),
    externalId: text('external_id'),
    contentHash: text('content_hash'),
    sourceUrl: text('source_url'),
    /** NULL is a legacy/untracked source; version 1 requires a matching source sidecar. */
    secretProvenanceVersion: integer('secret_provenance_version'),

    /** User who uploaded the document, for usage attribution. Null for
     *  connector/cron-synced docs (and pre-migration rows) → indexing billing
     *  falls back to the workspace billed account. */
    uploadedBy: text('uploaded_by').references(() => user.id, { onDelete: 'set null' }),

    /**
     * Sorted access-token list applied by every document read; the vocabulary
     * is owned by `apps/sim/lib/knowledge/access/tokens.ts`. `{ws}` (the
     * default) is any workspace member and `{}` is nobody. Uploads, API-created
     * documents, and workspace-mode connectors keep the default; a members-mode
     * connector materialises it from `knowledge_document_observation`.
     */
    acl: text('acl')
      .array()
      .notNull()
      .default(sql`'{ws}'::text[]`),
    /** Additional OR clauses, all of which must match; preserves source permission intersections. */
    aclRequirements: jsonb('acl_requirements').$type<string[][]>().notNull().default([]),
    /** Last authoritative source ACL evidence; NULL fails closed for mirrored permissions. */
    aclVerifiedAt: timestamp('acl_verified_at'),
    /** Source last-modified time when the connector reports one; NULL for uploads. */
    sourceModifiedAt: timestamp('source_modified_at'),
    /** Start of the durable source-listing cycle that last observed this document. */
    sourceSeenAt: timestamp('source_seen_at'),

    uploadedAt: timestamp('uploaded_at').notNull().defaultNow(),
  },
  (table) => ({
    /** Backs the `ON DELETE SET NULL` referential trigger on user deletion. */
    uploadedByIdx: index('doc_uploaded_by_idx')
      .on(table.uploadedBy)
      .where(sql`${table.uploadedBy} IS NOT NULL`)
      .concurrently(),
    /** Search's updated-after filter: the documents of a base changed since a time, without a base scan. */
    sourceModifiedLookupIdx: index('doc_kb_source_modified_idx')
      .on(table.knowledgeBaseId, table.sourceModifiedAt)
      .where(sql`${table.deletedAt} IS NULL`)
      .concurrently(),
    /**
     * Serves the access predicate (`acl && tokens`) when a token set is
     * selective — one member's subject over a large base — and the
     * rematerialisation by token (`acl && ARRAY[token]`) a member change
     * triggers. Partial on live rows: every reader already carries
     * `deleted_at IS NULL`.
     */
    aclGinIdx: index('doc_acl_gin_idx')
      .using('gin', table.acl.op('array_ops'))
      .where(sql`${table.deletedAt} IS NULL`),
    /**
     * Every element is a well-formed token. A malformed token never matches a
     * principal, so a write that slipped past the token builder would deny
     * access silently instead of failing loudly here.
     */
    aclTokenShapeCheck: check(
      'doc_acl_token_shape_check',
      sql`array_position(${table.acl}, NULL) IS NULL AND (cardinality(${table.acl}) = 0 OR (cardinality(${table.acl}) = array_length(string_to_array(array_to_string(${table.acl}, E'\\n'), E'\\n'), 1) AND array_to_string(${table.acl}, E'\\n') ~ '^((ws|pub|link|u:[^\\nA-Z]+@[^\\nA-Z]+|[gs]:[^\\n:]+:[^\\n:]+:[^\\n]+)(\\n(ws|pub|link|u:[^\\nA-Z]+@[^\\nA-Z]+|[gs]:[^\\n:]+:[^\\n:]+:[^\\n]+))*)$'))`
    ),
    filenameIdx: index('doc_filename_idx').on(table.filename),
    processingStatusIdx: index('doc_processing_status_idx').on(
      table.knowledgeBaseId,
      table.processingStatus
    ),
    /**
     * Oldest-first recovery pages per eligible source. Recovery walks only the sources it may
     * admit, so retained inputs of paused or federated sources are never read.
     */
    connectorProcessingRecoveryIdx: index('doc_connector_processing_recovery_idx')
      .on(table.connectorId, table.uploadedAt, table.id)
      .where(
        sql`${table.processingStatus} IN ('pending', 'processing', 'failed') AND ${table.connectorId} IS NOT NULL AND ${table.contentHash} IS NOT NULL AND ${table.storageKey} IS NOT NULL AND ${table.userExcluded} = false AND ${table.archivedAt} IS NULL AND ${table.deletedAt} IS NULL`
      )
      .concurrently(),
    /**
     * Per-source processing probes (any failed, pending or processing document) behind the
     * source status, progress and overview reads. Partial on the rare non-terminal states so a
     * healthy source proves absence without walking every completed document.
     */
    connectorProcessingStatusIdx: index('doc_connector_processing_status_idx')
      .on(table.connectorId, table.processingStatus)
      .where(
        sql`${table.processingStatus} IN ('pending', 'processing', 'failed') AND ${table.connectorId} IS NOT NULL AND ${table.userExcluded} = false AND ${table.archivedAt} IS NULL AND ${table.deletedAt} IS NULL`
      ),
    // Connector document uniqueness (partial — only non-deleted rows)
    connectorExternalIdIdx: uniqueIndex('doc_connector_external_id_idx')
      .on(table.connectorId, table.externalId)
      .where(sql`${table.deletedAt} IS NULL`),
    /** Source lookups include historical documents that may reappear. */
    connectorSourceLookupIdx: index('doc_connector_source_lookup_idx').on(
      table.connectorId,
      table.externalId
    ),
    /**
     * Id-keyset absence reconciliation and resurrection walks, including tombstones and skipping
     * excluded or archived rows. `source_seen_at` stays out of the key so the per-listing seen
     * stamp can be a HOT update.
     */
    connectorReconciliationV2Idx: index('doc_connector_reconciliation_v2_idx')
      .on(table.connectorId, table.id)
      .concurrently()
      .where(sql`${table.userExcluded} = false AND ${table.archivedAt} IS NULL`),
    activeKnowledgeBaseTokenCountIdx: index('doc_active_kb_token_count_idx')
      .on(table.knowledgeBaseId, table.tokenCount)
      .where(
        sql`${table.userExcluded} = false AND ${table.archivedAt} IS NULL AND ${table.deletedAt} IS NULL`
      ),
    /**
     * Readable-document counts, read without the table and grouped by connector. The predicate
     * mirrors `documentAccessFollowsConnector` in `lib/knowledge/access/predicate.ts`; keep the
     * two in step.
     */
    connectorScopedAccessCountIdx: index('doc_kb_connector_scoped_access_count_idx')
      .on(table.knowledgeBaseId, table.connectorId, table.tokenCount, table.id)
      .concurrently()
      .where(
        sql`${table.userExcluded} = false AND ${table.archivedAt} IS NULL AND ${table.deletedAt} IS NULL AND ${table.acl} = ARRAY['ws']::text[] AND ${table.aclRequirements} = '[]'::jsonb`
      ),
    /** Every other live document, which readable-document counts check one at a time. */
    documentScopedAccessCountIdx: index('doc_kb_document_scoped_access_count_idx')
      .on(table.knowledgeBaseId)
      .concurrently()
      .where(
        sql`${table.userExcluded} = false AND ${table.archivedAt} IS NULL AND ${table.deletedAt} IS NULL AND NOT (${table.acl} = ARRAY['ws']::text[] AND ${table.aclRequirements} = '[]'::jsonb)`
      ),
    // KB file-access liveness: exact lookup by canonical storage key
    storageKeyIdx: index('doc_storage_key_idx')
      .on(table.storageKey)
      .where(sql`${table.storageKey} IS NOT NULL`),
    archivedAtPartialIdx: index('doc_archived_at_partial_idx')
      .on(table.archivedAt)
      .where(sql`${table.archivedAt} IS NOT NULL`),
    /**
     * The live uploaded documents of a base, oldest first, for the unused document review. Keeps
     * the weekly candidate scan off a base's connector documents, which can number millions.
     */
    uploadReviewIdx: index('doc_upload_review_idx')
      .on(table.knowledgeBaseId, table.uploadedAt)
      .where(
        sql`${table.connectorId} IS NULL AND ${table.archivedAt} IS NULL AND ${table.deletedAt} IS NULL`
      )
      .concurrently(),
    deletedAtPartialIdx: index('doc_deleted_at_partial_idx')
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    /**
     * The connector sync's tombstone check asks whether a connector still has a recently deleted
     * or never-hydrated document. Without this index the planner scans the whole table for the
     * first match, and a connector with none reads every row.
     */
    connectorTombstoneIdx: index('doc_connector_tombstone_idx')
      .on(table.connectorId)
      .where(
        sql`${table.archivedAt} IS NULL AND (${table.deletedAt} IS NOT NULL OR ${table.contentHash} IS NULL)`
      ),
    /**
     * The live documents a connector owns, counted at every sync completion for the connector's
     * document count. The reconciliation index deliberately keeps tombstones, so this one exists
     * to make that count an index-only scan.
     */
    connectorLiveIdx: index('doc_connector_live_idx')
      .on(table.connectorId)
      .where(
        sql`${table.userExcluded} = false AND ${table.archivedAt} IS NULL AND ${table.deletedAt} IS NULL`
      ),
    tag1Idx: index('doc_kb_tag1_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag1})`),
    tag2Idx: index('doc_kb_tag2_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag2})`),
    tag3Idx: index('doc_kb_tag3_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag3})`),
    tag4Idx: index('doc_kb_tag4_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag4})`),
    tag5Idx: index('doc_kb_tag5_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag5})`),
    tag6Idx: index('doc_kb_tag6_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag6})`),
    tag7Idx: index('doc_kb_tag7_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag7})`),
    number1Idx: index('doc_number1_idx').on(table.number1),
    number2Idx: index('doc_number2_idx').on(table.number2),
    number3Idx: index('doc_number3_idx').on(table.number3),
    number4Idx: index('doc_number4_idx').on(table.number4),
    number5Idx: index('doc_number5_idx').on(table.number5),
    /** Date tag filters compile to half-open ranges on the raw column, which these serve. */
    date1Idx: index('doc_date1_idx').on(table.date1).concurrently(),
    date2Idx: index('doc_date2_idx').on(table.date2).concurrently(),
    boolean1Idx: index('doc_boolean1_idx').on(table.boolean1),
    boolean2Idx: index('doc_boolean2_idx').on(table.boolean2),
    boolean3Idx: index('doc_boolean3_idx').on(table.boolean3),
  })
)

/** Private provenance for a document ingestion source, bound by a deterministic source hash. */
export const documentSecretProvenance = pgTable(
  'document_secret_provenance',
  {
    documentId: text('document_id')
      .primaryKey()
      .references(() => document.id, { onDelete: 'cascade' }),
    sourceHash: text('source_hash').notNull(),
    status: text('status').notNull(),
    entries: jsonb('entries').$type<DurableSecretProvenanceEntry[]>().notNull().default([]),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    statusCheck: check(
      'document_secret_provenance_status_check',
      sql`${table.status} IN ('exact', 'unknown')`
    ),
  })
)

export const knowledgeBaseTagDefinitions = pgTable(
  'knowledge_base_tag_definitions',
  {
    id: text('id').primaryKey(),
    knowledgeBaseId: text('knowledge_base_id')
      .notNull()
      .references(() => knowledgeBase.id, { onDelete: 'cascade' }),
    tagSlot: text('tag_slot', {
      enum: TAG_SLOTS,
    }).notNull(),
    displayName: text('display_name').notNull(),
    /** 'text', future: 'date', 'number', 'range' */
    fieldType: text('field_type').notNull().default('text'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    kbTagSlotIdx: uniqueIndex('kb_tag_definitions_kb_slot_idx').on(
      table.knowledgeBaseId,
      table.tagSlot
    ),
    kbDisplayNameIdx: uniqueIndex('kb_tag_definitions_kb_display_name_idx').on(
      table.knowledgeBaseId,
      table.displayName
    ),
  })
)

export const embedding = pgTable(
  'embedding',
  {
    id: text('id').primaryKey(),
    knowledgeBaseId: text('knowledge_base_id')
      .notNull()
      .references(() => knowledgeBase.id, { onDelete: 'cascade' }),
    documentId: text('document_id')
      .notNull()
      .references(() => document.id, { onDelete: 'cascade' }),

    chunkIndex: integer('chunk_index').notNull(),
    chunkHash: text('chunk_hash').notNull(),
    content: text('content').notNull(),
    /** NULL is a legacy/untracked chunk; version 1 requires a fresh private sidecar. */
    secretProvenanceVersion: integer('secret_provenance_version'),
    contentLength: integer('content_length').notNull(),
    tokenCount: integer('token_count').notNull(),

    /**
     * Vector embeddings. A chunk populates exactly the one column matching its
     * knowledge base's `embedding_dimension`, and the others stay NULL: pgvector
     * fixes a column's width, so one width per column is the only way to store
     * models that emit different sizes in the same table. The widths cover what
     * the popular embedding models emit — 384 (all-minilm), 768 (nomic-embed-text,
     * embeddinggemma), 1024 (mxbai-embed-large, bge-m3, Voyage), 1536 (OpenAI's
     * small model), 3072 (OpenAI's large model, gemini-embedding-001).
     *
     * `embedding` is the original 1536 column, kept under its bare name so every
     * row written before the other widths existed stays exactly where it is.
     */
    embedding: vector('embedding', { dimensions: 1536 }),
    embedding384: vector('embedding_384', { dimensions: 384 }),
    embedding768: vector('embedding_768', { dimensions: 768 }),
    embedding1024: vector('embedding_1024', { dimensions: 1024 }),
    embedding3072: vector('embedding_3072', { dimensions: 3072 }),
    embeddingModel: text('embedding_model').notNull().default('text-embedding-3-small'),

    startOffset: integer('start_offset').notNull(),
    endOffset: integer('end_offset').notNull(),

    // Tag columns inherited from document for efficient filtering
    // Text tags (7 slots)
    tag1: text('tag1'),
    tag2: text('tag2'),
    tag3: text('tag3'),
    tag4: text('tag4'),
    tag5: text('tag5'),
    tag6: text('tag6'),
    tag7: text('tag7'),
    // Number tags (5 slots)
    number1: doublePrecision('number1'),
    number2: doublePrecision('number2'),
    number3: doublePrecision('number3'),
    number4: doublePrecision('number4'),
    number5: doublePrecision('number5'),
    // Date tags (2 slots)
    date1: timestamp('date1'),
    date2: timestamp('date2'),
    // Boolean tags (3 slots)
    boolean1: boolean('boolean1'),
    boolean2: boolean('boolean2'),
    boolean3: boolean('boolean3'),

    enabled: boolean('enabled').notNull().default(true),

    contentTsv: tsvector('content_tsv').generatedAlwaysAs(
      (): SQL => sql`to_tsvector('english', ${embedding.content})`
    ),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    docChunkIdx: uniqueIndex('emb_doc_chunk_idx').on(table.documentId, table.chunkIndex),

    // Model-specific queries for A/B testing or migrations
    kbModelIdx: index('emb_kb_model_idx').on(table.knowledgeBaseId, table.embeddingModel),

    kbEnabledIdx: index('emb_kb_enabled_idx').on(table.knowledgeBaseId, table.enabled),
    docEnabledIdx: index('emb_doc_enabled_idx').on(table.documentId, table.enabled),

    /**
     * `embedding` deliberately carries no ANN index.
     *
     * Approximate retrieval is served by the compact `embedding_search`
     * projection and its own HNSW indexes. The only vector ordering this table
     * still takes is the search layer's exact rerank, which wraps its distance
     * (`(distance) + 0`) precisely so the planner cannot match an index
     * expression and must rank the bounded candidate set exhaustively.
     *
     * An HNSW index here would therefore never be scanned while still being
     * maintained on every chunk write, so the per-width vector and
     * `binary_quantize` expression indexes were dropped once the last app
     * version that ordered by a bare distance had drained.
     */

    tag1Idx: index('emb_kb_tag1_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag1})`),
    tag2Idx: index('emb_kb_tag2_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag2})`),
    tag3Idx: index('emb_kb_tag3_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag3})`),
    tag4Idx: index('emb_kb_tag4_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag4})`),
    tag5Idx: index('emb_kb_tag5_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag5})`),
    tag6Idx: index('emb_kb_tag6_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag6})`),
    tag7Idx: index('emb_kb_tag7_lower_idx').on(table.knowledgeBaseId, sql`lower(${table.tag7})`),
    number1Idx: index('emb_number1_idx').on(table.number1),
    number2Idx: index('emb_number2_idx').on(table.number2),
    number3Idx: index('emb_number3_idx').on(table.number3),
    number4Idx: index('emb_number4_idx').on(table.number4),
    number5Idx: index('emb_number5_idx').on(table.number5),
    /** Date tag filters compile to half-open ranges on the raw column, which these serve. */
    date1Idx: index('emb_date1_idx').on(table.date1).concurrently(),
    date2Idx: index('emb_date2_idx').on(table.date2).concurrently(),
    boolean1Idx: index('emb_boolean1_idx').on(table.boolean1),
    boolean2Idx: index('emb_boolean2_idx').on(table.boolean2),
    boolean3Idx: index('emb_boolean3_idx').on(table.boolean3),

    /** Chunk writes must not inherit a foreground merge of every other writer's pending entries. */
    contentFtsIdx: index('emb_content_fts_idx')
      .using('gin', table.contentTsv)
      .with({ fastupdate: 'off' }),

    /**
     * Exactly one width is populated per chunk. A row with none is an
     * unsearchable chunk that still counts toward the base; a row with two is a
     * width the search layer cannot pick between.
     */
    embeddingWidthCheck: check(
      'embedding_width_check',
      sql`num_nonnulls("embedding", "embedding_384", "embedding_768", "embedding_1024", "embedding_3072") = 1`
    ),
  })
)

/**
 * Candidate projection. Keeping identities and half-precision vectors apart from content prevents
 * candidate scans from fetching full-precision TOAST values. Application writers only change
 * `embedding`: its trigger writes this projection in the writer's transaction, and deletes the row
 * instead for a chunk of a retired Search knowledge base (`isSearchIndex`). A chunk write that
 * skipped the trigger, as releases that deferred projection did, is written by the knowledge
 * projector after the commit (see {@link knowledgeProjectionDirty}).
 */
export const embeddingSearch = pgTable(
  'embedding_search',
  {
    id: text('id')
      .primaryKey()
      .references(() => embedding.id, { onDelete: 'cascade' }),
    knowledgeBaseId: text('knowledge_base_id').notNull(),
    documentId: text('document_id').notNull(),
    enabled: boolean('enabled').notNull(),
    /** contract-pending(after #8528 is fully deployed and source/ACL projection writers have drained): drop connector_id — regular KB retrieval checks the parent document. */
    connectorId: text('connector_id'),
    /** contract-pending(after #8528 is fully deployed and source/ACL projection writers have drained): drop acl — regular KB retrieval retains document-level access checks. */
    acl: text('acl').array(),
    /** contract-pending(after vector writers stop computing binary projections and embedding_search_width_check is replaced): drop binary and all binary_* columns — their ANN indexes were dropped in 0372 and no reader uses them. */
    binary: bit('binary', { dimensions: 1536 }),
    /** @deprecated Remove with the binary projection contract above. */
    binary384: bit('binary_384', { dimensions: 384 }),
    /** @deprecated Remove with the binary projection contract above. */
    binary768: bit('binary_768', { dimensions: 768 }),
    /** @deprecated Remove with the binary projection contract above. */
    binary1024: bit('binary_1024', { dimensions: 1024 }),
    /** @deprecated Remove with the binary projection contract above. */
    binary3072: bit('binary_3072', { dimensions: 3072 }),
    vector: halfvec('vector', { dimensions: 1536 }),
    vector384: halfvec('vector_384', { dimensions: 384 }),
    vector512: halfvec('vector_512', { dimensions: 512 }),
    vector768: halfvec('vector_768', { dimensions: 768 }),
    vector1024: halfvec('vector_1024', { dimensions: 1024 }),
    vector3072: halfvec('vector_3072', { dimensions: 3072 }),
  },
  (table) => ({
    knowledgeBaseIdx: index('embedding_search_kb_idx').on(table.knowledgeBaseId),
    documentLookupIdx: index('embedding_search_document_lookup_idx')
      .on(table.documentId, table.knowledgeBaseId, table.id)
      .concurrently()
      .where(sql`${table.enabled}`),
    vectorIdx: index('embedding_search_cosine_hnsw_idx')
      .using('hnsw', table.vector.op('halfvec_cosine_ops'))
      .with(hnswIndexOptions()),
    vector512Idx: index('embedding_search_512_cosine_hnsw_idx')
      .using('hnsw', table.vector512.op('halfvec_cosine_ops'))
      .with(hnswIndexOptions()),
    vector384Idx: index('embedding_search_384_cosine_hnsw_idx')
      .using('hnsw', table.vector384.op('halfvec_cosine_ops'))
      .with(hnswIndexOptions()),
    vector768Idx: index('embedding_search_768_cosine_hnsw_idx')
      .using('hnsw', table.vector768.op('halfvec_cosine_ops'))
      .with(hnswIndexOptions()),
    vector1024Idx: index('embedding_search_1024_cosine_hnsw_idx')
      .using('hnsw', table.vector1024.op('halfvec_cosine_ops'))
      .with(hnswIndexOptions()),
    vector3072Idx: index('embedding_search_3072_cosine_hnsw_idx')
      .using('hnsw', table.vector3072.op('halfvec_cosine_ops'))
      .with(hnswIndexOptions()),
    widthCheck: check(
      'embedding_search_width_check',
      sql`num_nonnulls("binary", "binary_384", "binary_768", "binary_1024", "binary_3072") = 1`
    ),
  })
)

/**
 * Documents whose search projection rows may lag their source rows. The `document` and `embedding`
 * triggers mark a document here whenever they change what its projection rows carry, in the
 * writer's transaction; the projector rewrites the rows and then removes the mark, but only on the
 * generation it read, so a change made while it ran leaves the mark in place. A workspace
 * document's mark with no content to project is removed without a pass: its writer already wrote
 * the rows its searches read. Search-index search decides a marked document's rows on the
 * document itself, so a mark never widens what a reader sees.
 *
 * A side table rather than a column on `document`: a mark is written by the writer that already
 * holds the document row, but clearing it would otherwise take that row again, and readers probe
 * this small table instead of joining `document` per ranked row.
 */
// contract-pending(after deferred vector content is repaired and projection mark writers/workers are retired): drop knowledge_projection_dirty — legacy ACL copies need no repair, but unfinished vector repairs must survive retirement.
export const knowledgeProjectionDirty = pgTable(
  'knowledge_projection_dirty',
  {
    documentId: text('document_id')
      .primaryKey()
      .references(() => document.id, { onDelete: 'cascade' }),
    /** Bumped by every mark; the projector removes the row only on the generation it read. */
    generation: bigint('generation', { mode: 'number' }).notNull().default(1),
    /** Whether chunk content changed, not only the document's source or ACL. */
    content: boolean('content').notNull().default(false),
    markedAt: timestamp('marked_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    /** The projector claims the oldest marks first. */
    markedAtIdx: index('knowledge_projection_dirty_marked_at_idx').on(table.markedAt),
  })
)

/** Private provenance bound to one exact SHA-256 hash of the persisted chunk content. */
export const embeddingSecretProvenance = pgTable(
  'embedding_secret_provenance',
  {
    embeddingId: text('embedding_id')
      .primaryKey()
      .references(() => embedding.id, { onDelete: 'cascade' }),
    contentHash: text('content_hash').notNull(),
    status: text('status').notNull(),
    entries: jsonb('entries').$type<DurableSecretProvenanceEntry[]>().notNull().default([]),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    statusCheck: check(
      'embedding_secret_provenance_status_check',
      sql`${table.status} IN ('exact', 'unknown')`
    ),
  })
)

export const docsEmbeddings = pgTable(
  'docs_embeddings',
  {
    chunkId: uuid('chunk_id').primaryKey().defaultRandom(),
    chunkText: text('chunk_text').notNull(),
    sourceDocument: text('source_document').notNull(),
    sourceLink: text('source_link').notNull(),
    headerText: text('header_text').notNull(),
    headerLevel: integer('header_level').notNull(),
    tokenCount: integer('token_count').notNull(),

    /** Vector embedding - optimized for text-embedding-3-small with HNSW support */
    embedding: vector('embedding', { dimensions: 1536 }).notNull(),
    embeddingModel: text('embedding_model').notNull().default('text-embedding-3-small'),

    metadata: jsonb('metadata').notNull().default('{}'),

    chunkTextTsv: tsvector('chunk_text_tsv').generatedAlwaysAs(
      (): SQL => sql`to_tsvector('english', ${docsEmbeddings.chunkText})`
    ),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    sourceDocumentIdx: index('docs_emb_source_document_idx').on(table.sourceDocument),

    headerLevelIdx: index('docs_emb_header_level_idx').on(table.headerLevel),

    sourceHeaderIdx: index('docs_emb_source_header_idx').on(
      table.sourceDocument,
      table.headerLevel
    ),

    modelIdx: index('docs_emb_model_idx').on(table.embeddingModel),

    createdAtIdx: index('docs_emb_created_at_idx').on(table.createdAt),

    embeddingVectorHnswIdx: index('docs_embedding_vector_hnsw_idx')
      .using('hnsw', table.embedding.op('vector_cosine_ops'))
      .with(hnswIndexOptions()),

    metadataGinIdx: index('docs_emb_metadata_gin_idx').using('gin', table.metadata),

    chunkTextFtsIdx: index('docs_emb_chunk_text_fts_idx').using('gin', table.chunkTextTsv),

    embeddingNotNullCheck: check('docs_embedding_not_null_check', sql`"embedding" IS NOT NULL`),
    headerLevelCheck: check(
      'docs_header_level_check',
      sql`"header_level" >= 1 AND "header_level" <= 6`
    ),
  })
)

/** `meeting` is a chat about one meeting, held to search and read tools. */
export const chatTypeEnum = pgEnum('chat_type', ['mothership', 'copilot', 'meeting'])

/** Private graph names; memory content stays in the memory service. */
export const mothershipMemorySpaces = pgTable(
  'mothership_memory_spaces',
  {
    id: uuid('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerIdx: index('mothership_memory_spaces_owner_idx').on(table.userId, table.organizationId),
  })
)

/** Null selects the implicit Default, whose original namespace never changes. */
export const mothershipMemorySelections = pgTable(
  'mothership_memory_selections',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    spaceId: uuid('space_id').references(() => mothershipMemorySpaces.id, {
      onDelete: 'no action',
    }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.userId, table.organizationId] }),
  })
)

export const copilotChats = pgTable(
  'copilot_chats',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    /** Bound once, without an FK: workspace chats can outlive their organization; missing graph ownership fails closed. */
    memorySpaceId: uuid('memory_space_id'),
    type: chatTypeEnum('type').notNull().default('copilot'),
    title: text('title'),
    model: text('model').notNull().default('claude-3-7-sonnet-latest'),
    conversationId: text('conversation_id'),
    /** Stable provider conversation identity; only trusted ingress can bind it to this private chat. */
    externalConversationKey: text('external_conversation_key'),
    externalConversationMetadata: jsonb('external_conversation_metadata'),
    previewYaml: text('preview_yaml'),
    config: jsonb('config'),
    resources: jsonb('resources').notNull().default('[]'),
    /**
     * Copilot tool ids the user allowed for the rest of this chat only, as opposed to the
     * account-wide list on `settings.copilotAutoAllowedTools`.
     */
    autoAllowedTools: jsonb('auto_allowed_tools').notNull().default('[]'),
    lastSeenAt: timestamp('last_seen_at'),
    pinned: boolean('pinned').notNull().default(false),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'copilot_chats_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) <= 1`
    ),
    organizationIdIdx: index('copilot_chats_organization_id_idx').on(table.organizationId),
    externalConversationUnique: uniqueIndex('copilot_chats_external_conversation_unique')
      .on(table.externalConversationKey)
      .where(sql`${table.externalConversationKey} IS NOT NULL`),
    organizationWorkflowCheck: check(
      'copilot_chats_organization_workflow_check',
      sql`${table.organizationId} IS NULL OR ${table.workflowId} IS NULL`
    ),
    userOrganizationCreatedIdx: index('copilot_chats_user_org_created_idx').on(
      table.userId,
      table.organizationId,
      table.createdAt,
      table.id
    ),
    workflowIdIdx: index('copilot_chats_workflow_id_idx').on(table.workflowId),
    userWorkflowIdx: index('copilot_chats_user_workflow_idx').on(table.userId, table.workflowId),

    userWorkspaceIdx2: index('copilot_chats_user_workspace_idx').on(
      table.userId,
      table.workspaceId
    ),

    createdAtIdx: index('copilot_chats_created_at_idx').on(table.createdAt),
    updatedAtIdx: index('copilot_chats_updated_at_idx').on(table.updatedAt),
    workspaceCreatedAtIdIdx: index('copilot_chats_workspace_created_at_id_idx').on(
      table.workspaceId,
      sql`date_trunc('milliseconds', ${table.createdAt})`,
      table.id
    ),

    // Soft-deleted chats surfaced in Recently Deleted (listed per user + workspace)
    userWorkspaceDeletedPartialIdx: index('copilot_chats_user_workspace_deleted_partial_idx')
      .on(table.userId, table.workspaceId)
      .where(sql`${table.deletedAt} IS NOT NULL`),
  })
)

/** Resource effects and panel state commit together; replay cannot undo a later user edit. */
export const mothershipResourceEffects = pgTable(
  'mothership_resource_effects',
  {
    chatId: uuid('chat_id')
      .notNull()
      .references(() => copilotChats.id, { onDelete: 'cascade' }),
    effectId: text('effect_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({ pk: primaryKey({ columns: [table.chatId, table.effectId] }) })
)

export const copilotMessages = pgTable(
  'copilot_messages',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => copilotChats.id, { onDelete: 'cascade' }),
    messageId: text('message_id').notNull(),
    role: text('role').notNull(),
    content: jsonb('content').notNull(),
    /**
     * The chat UI's projection of `content` (tool-call params truncated), or null when it equals
     * `content` or has not been backfilled. Transcript reads for the UI select
     * `coalesce(display_content, content)` so they never detoast the full params.
     */
    displayContent: jsonb('display_content'),
    streamId: text('stream_id'),
    model: text('model'),
    seq: integer('seq'),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    chatMessageUnique: uniqueIndex('copilot_messages_chat_message_unique').on(
      table.chatId,
      table.messageId
    ),
    chatCreatedAtIdx: index('copilot_messages_chat_created_at_idx')
      .on(table.chatId, table.createdAt, table.id)
      .where(sql`${table.deletedAt} IS NULL`),
    chatSeqIdx: index('copilot_messages_chat_seq_idx')
      .on(table.chatId, table.seq)
      .where(sql`${table.deletedAt} IS NULL`),
    chatStreamIdx: index('copilot_messages_chat_stream_idx')
      .on(table.chatId, table.streamId)
      .where(sql`${table.streamId} IS NOT NULL`),
    /**
     * A chat's questions in transcript order, deleted ones included: where the next question
     * starts, which bounds an answer to the one before it.
     */
    chatUserSeqIdx: index('copilot_messages_chat_user_seq_idx')
      .on(table.chatId, table.seq)
      .where(sql`${table.role} = 'user'`),
    /** A chat's questions over a time range, as a person's own chat history reads them. */
    chatUserCreatedAtIdx: index('copilot_messages_chat_user_created_at_idx')
      .on(table.chatId, table.createdAt, table.id)
      .where(sql`${table.role} = 'user' AND ${table.deletedAt} IS NULL`),
    userCreatedAtIdx: index('copilot_messages_user_created_at_idx')
      .on(table.createdAt, table.chatId, table.messageId)
      .where(sql`${table.role} = 'user' AND ${table.deletedAt} IS NULL`),
  })
)

export const workflowCheckpoints = pgTable(
  'workflow_checkpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => copilotChats.id, { onDelete: 'cascade' }),
    /** ID of the user message that triggered this checkpoint */
    messageId: text('message_id'),
    /** Typed secrets sealed at rest (`sealedJson`); reads open them. */
    workflowState: sealedJson('workflow_state', {
      dataType: 'json',
      shape: 'workflowState',
    }).notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    chatIdIdx: index('workflow_checkpoints_chat_id_idx').on(table.chatId),
    messageIdIdx: index('workflow_checkpoints_message_id_idx').on(table.messageId),

    userWorkflowIdx: index('workflow_checkpoints_user_workflow_idx').on(
      table.userId,
      table.workflowId
    ),
    workflowChatIdx: index('workflow_checkpoints_workflow_chat_idx').on(
      table.workflowId,
      table.chatId
    ),

    createdAtIdx: index('workflow_checkpoints_created_at_idx').on(table.createdAt),
    chatCreatedAtIdx: index('workflow_checkpoints_chat_created_at_idx').on(
      table.chatId,
      table.createdAt
    ),
  })
)

export const copilotRunStatusEnum = pgEnum('copilot_run_status', [
  'active',
  'paused_waiting_for_tool',
  'resuming',
  'complete',
  'error',
  'cancelled',
])

export const copilotAsyncToolStatusEnum = pgEnum('copilot_async_tool_status', [
  'pending',
  'running',
  'completed',
  'failed',
  'cancelled',
  'delivered',
])

export const copilotToolPermissionDecisionEnum = pgEnum('copilot_tool_permission_decision', [
  'allow',
  'allow_chat',
  'always_allow',
  'skip',
])

export type CopilotRunStatus = (typeof copilotRunStatusEnum.enumValues)[number]
export type CopilotAsyncToolStatus = (typeof copilotAsyncToolStatusEnum.enumValues)[number]
export type CopilotToolPermissionDecision =
  (typeof copilotToolPermissionDecisionEnum.enumValues)[number]

export interface AssistantActionBinding {
  operationVersion: number
  effect: 'read' | 'write'
  credentialId: string
}

/** Stop may arrive before chat creation. Its actor/workspace scope cannot cancel another request. */
export const copilotRequestStops = pgTable(
  'copilot_request_stops',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    streamId: text('stream_id').notNull(),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.workspaceId, table.streamId] })]
)

/** Organization Stop intents preserve the workspace table's deployed key and write contract. */
export const copilotOrganizationRequestStops = pgTable(
  'copilot_organization_request_stops',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    streamId: text('stream_id').notNull(),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.userId, table.organizationId, table.streamId] })]
)

/**
 * A Sim desktop install that can run a user's desktop tools while no chat view is open. The id is
 * the install's own identifier; the row binds it to one user and to the Better Auth session that
 * registered it, so signing out (which deletes that session) disconnects the device.
 */
export const desktopDevices = pgTable(
  'desktop_devices',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    appVersion: text('app_version').notNull(),
    platform: text('platform').notNull(),
    capabilities: jsonb('capabilities').notNull(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: index('desktop_devices_user_id_idx').on(table.userId),
    sessionIdIdx: index('desktop_devices_session_id_idx').on(table.sessionId),
  })
)

export const copilotRuns = pgTable(
  'copilot_runs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    executionId: text('execution_id').notNull(),
    /** Rows predating the active ownership protocol cannot certify tool settlement. */
    toolExecutionVersion: integer('tool_execution_version').notNull().default(0),
    toolAdmissionClosedAt: timestamp('tool_admission_closed_at'),
    parentRunId: uuid('parent_run_id'),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => copilotChats.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    streamId: text('stream_id').notNull(),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    agent: text('agent'),
    model: text('model'),
    provider: text('provider'),
    status: copilotRunStatusEnum('status').notNull().default('active'),
    requestContext: jsonb('request_context').notNull().default('{}'),
    /** Set at admission when the turn's desktop runs its tools in the background executor. */
    desktopDeviceId: text('desktop_device_id').references(() => desktopDevices.id, {
      onDelete: 'set null',
    }),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    error: text('error'),
  },
  (table) => ({
    parentRunIdIdx: index('copilot_runs_parent_run_id_idx').on(table.parentRunId),
    chatStartedAtIdx: index('copilot_runs_chat_started_at_idx').on(table.chatId, table.startedAt),
    userIdIdx: index('copilot_runs_user_id_idx').on(table.userId),
    workflowIdIdx: index('copilot_runs_workflow_id_idx').on(table.workflowId),
    statusIdx: index('copilot_runs_status_idx').on(table.status),
    chatExecutionIdx: index('copilot_runs_chat_execution_idx').on(table.chatId, table.executionId),
    executionStartedAtIdx: index('copilot_runs_execution_started_at_idx').on(
      table.executionId,
      table.startedAt
    ),
    workspaceCompletedAtIdIdx: index('copilot_runs_workspace_completed_at_id_idx').on(
      table.workspaceId,
      sql`date_trunc('milliseconds', ${table.completedAt})`,
      table.id
    ),
    streamIdUnique: uniqueIndex('copilot_runs_stream_id_unique').on(table.streamId),
    desktopDeviceStartedAtIdx: index('copilot_runs_desktop_device_started_at_idx')
      .on(table.desktopDeviceId, table.startedAt)
      .where(sql`${table.desktopDeviceId} IS NOT NULL`)
      .concurrently(),
  })
)

export const copilotRunCheckpoints = pgTable(
  'copilot_run_checkpoints',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => copilotRuns.id, { onDelete: 'cascade' }),
    pendingToolCallId: text('pending_tool_call_id').notNull(),
    conversationSnapshot: jsonb('conversation_snapshot').notNull().default('{}'),
    agentState: jsonb('agent_state').notNull().default('{}'),
    providerRequest: jsonb('provider_request').notNull().default('{}'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    pendingToolCallIdIdx: index('copilot_run_checkpoints_pending_tool_call_id_idx').on(
      table.pendingToolCallId
    ),
    runPendingUnique: uniqueIndex('copilot_run_checkpoints_run_pending_tool_unique').on(
      table.runId,
      table.pendingToolCallId
    ),
  })
)

/** Orders tool calls by persistence, which follows the order the model emitted them in. */
export const copilotAsyncToolCallsPersistSeq = pgSequence('copilot_async_tool_calls_persist_seq')

export const copilotAsyncToolCalls = pgTable(
  'copilot_async_tool_calls',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    runId: uuid('run_id')
      .notNull()
      .references(() => copilotRuns.id, { onDelete: 'cascade' }),
    checkpointId: uuid('checkpoint_id').references(() => copilotRunCheckpoints.id, {
      onDelete: 'cascade',
    }),
    toolCallId: text('tool_call_id').notNull(),
    toolName: text('tool_name').notNull(),
    args: jsonb('args').notNull().default('{}'),
    /** Canonical dispatch identity; null only on calls recorded before invocation binding. */
    executableName: text('executable_name'),
    targetWorkspaceId: text('target_workspace_id'),
    /** Validated user edits, committed once with the decision; original args stay immutable. */
    approvedArgs: jsonb('approved_args'),
    /** Server-resolved authority sealed with the original proposal, never supplied by the worker. */
    assistantAction: jsonb('assistant_action').$type<AssistantActionBinding>(),
    /** External writes without a provider idempotency key must never be replayed after a crash. */
    executionRetryable: boolean('execution_retryable').notNull().default(true),
    status: copilotAsyncToolStatusEnum('status').notNull().default('pending'),
    result: jsonb('result'),
    error: text('error'),
    /**
     * A null decision on a gated call means its prompt is still outstanding after a reload.
     */
    permissionDecision: copilotToolPermissionDecisionEnum('permission_decision'),
    permissionDecidedAt: timestamp('permission_decided_at'),
    /**
     * Set when this call was held for the user's decision. Whether a call is gated depends on the
     * turn (the feature flag, the tool's arguments, the user's allow lists), so the row records it:
     * every execution claim refuses a gated call until `permissionDecision` allows it.
     */
    permissionRequestedAt: timestamp('permission_requested_at'),
    /**
     * When a desktop call on a device-bound run must be claimed by: set once the call may run and
     * is offered to its device. A call still unclaimed after it fails as never started.
     */
    pickupDeadlineAt: timestamp('pickup_deadline_at', { withTimezone: true }),
    /**
     * When this call was persisted, as a strictly increasing number: calls from one turn can share
     * a millisecond, and a device must run them in the order the model emitted them. Null on rows
     * persisted before the column existed.
     */
    persistSeq: bigint('persist_seq', { mode: 'number' }).default(
      sql`nextval('copilot_async_tool_calls_persist_seq')`
    ),
    claimedAt: timestamp('claimed_at'),
    claimedBy: text('claimed_by'),
    /** One-use download-save admission; never released after an uncertain storage outcome. */
    browserDownloadStartedAt: timestamp('browser_download_started_at'),
    /** Separate from the model-facing terminal result, which can precede cleanup. */
    executionStartedAt: timestamp('execution_started_at'),
    executionSettledAt: timestamp('execution_settled_at'),
    /** Independent of stream ownership and terminal result delivery. */
    executionOwnerToken: text('execution_owner_token'),
    executionLeaseExpiresAt: timestamp('execution_lease_expires_at', { withTimezone: true }),
    executionRevokedAt: timestamp('execution_revoked_at', { withTimezone: true }),
    /** Sim executions started for this call, counting each re-run after its owner died. */
    executionAttempts: integer('execution_attempts').notNull().default(0),
    /**
     * When Sim must have settled this call: the worker's wait from the frame, less the settle
     * margin, fixed at first receipt. Every wait, execution and re-run of the call ends by it.
     * Null when the frame named no deadline.
     */
    executionDeadlineAt: timestamp('execution_deadline_at', { withTimezone: true }),
    /** Assigned only after the workflow HTTP executor has reserved this execution identity. */
    clientWorkflowExecutionId: text('client_workflow_execution_id'),
    sandboxProcesses: jsonb('sandbox_processes')
      /** `ownerToken` names the execution attempt that started the command. */
      .$type<
        Record<
          string,
          {
            sandboxId: string
            sessionKey: string
            settled: boolean
            ownerToken?: string
            /** The sandbox provider that launched it; absent on legacy (E2B) receipts. */
            providerId?: string
          }
        >
      >()
      .notNull()
      .default({}),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    checkpointIdIdx: index('copilot_async_tool_calls_checkpoint_id_idx').on(table.checkpointId),
    statusIdx: index('copilot_async_tool_calls_status_idx').on(table.status),
    runStatusIdx: index('copilot_async_tool_calls_run_status_idx').on(table.runId, table.status),
    toolCallUnique: uniqueIndex('copilot_async_tool_calls_tool_call_id_unique').on(
      table.toolCallId
    ),
  })
)

export const copilotFeedback = pgTable(
  'copilot_feedback',
  {
    feedbackId: uuid('feedback_id').primaryKey().defaultRandom(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => copilotChats.id, { onDelete: 'cascade' }),
    userQuery: text('user_query').notNull(),
    agentResponse: text('agent_response').notNull(),
    isPositive: boolean('is_positive').notNull(),
    feedback: text('feedback'),
    /** Optional workflow YAML if edit/build workflow was triggered */
    workflowYaml: text('workflow_yaml'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: index('copilot_feedback_user_id_idx').on(table.userId),
    chatIdIdx: index('copilot_feedback_chat_id_idx').on(table.chatId),
    userChatIdx: index('copilot_feedback_user_chat_idx').on(table.userId, table.chatId),

    isPositiveIdx: index('copilot_feedback_is_positive_idx').on(table.isPositive),

    createdAtIdx: index('copilot_feedback_created_at_idx').on(table.createdAt),
  })
)

/** Tracks immutable deployment versions for each workflow */
export const workflowDeploymentVersion = pgTable(
  'workflow_deployment_version',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    name: text('name'),
    description: text('description'),
    /** Typed secrets sealed at rest (`sealedJson`); reads open them. */
    state: sealedJson('state', { dataType: 'json', shape: 'workflowState' }).notNull(),
    isActive: boolean('is_active').notNull().default(false),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    createdBy: text('created_by'),
  },
  (table) => ({
    workflowVersionUnique: uniqueIndex('workflow_deployment_version_workflow_version_unique').on(
      table.workflowId,
      table.version
    ),
    workflowActiveIdx: index('workflow_deployment_version_workflow_active_idx').on(
      table.workflowId,
      table.isActive
    ),
    createdAtIdx: index('workflow_deployment_version_created_at_idx').on(table.createdAt),
  })
)

/**
 * Tracks mutable deployment attempts separately from immutable version snapshots.
 */
export const workflowDeploymentOperation = pgTable(
  'workflow_deployment_operation',
  {
    id: text('id').primaryKey(),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    deploymentVersionId: text('deployment_version_id')
      .notNull()
      .references(() => workflowDeploymentVersion.id, { onDelete: 'cascade' }),
    version: integer('version').notNull(),
    previousActiveVersionId: text('previous_active_version_id').references(
      () => workflowDeploymentVersion.id,
      { onDelete: 'set null' }
    ),
    action: text('action').notNull(),
    protocolVersion: integer('protocol_version').notNull(),
    generation: integer('generation').notNull(),
    status: text('status').notNull().default('preparing'),
    componentReadiness: jsonb('component_readiness')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(sql`'{}'::jsonb`),
    errorCode: text('error_code'),
    errorMessage: text('error_message'),
    idempotencyKey: text('idempotency_key'),
    requestHash: text('request_hash').notNull(),
    actorId: text('actor_id').notNull(),
    completedAt: timestamp('completed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workflowGenerationUnique: uniqueIndex(
      'workflow_deployment_operation_workflow_generation_unique'
    ).on(table.workflowId, table.generation),
    workflowIdempotencyUnique: uniqueIndex(
      'workflow_deployment_operation_workflow_idempotency_unique'
    )
      .on(table.workflowId, table.idempotencyKey)
      .where(sql`${table.idempotencyKey} IS NOT NULL`),
    workflowInFlightUnique: uniqueIndex('workflow_deployment_operation_workflow_in_flight_unique')
      .on(table.workflowId)
      .where(sql`${table.status} IN ('preparing', 'activating')`),
    workflowStatusIdx: index('workflow_deployment_operation_workflow_status_idx').on(
      table.workflowId,
      table.status
    ),
    previousActiveVersionIdx: index('workflow_deployment_operation_prev_active_version_idx').on(
      table.previousActiveVersionId
    ),
    deploymentVersionIdx: index('workflow_deployment_operation_deployment_version_idx').on(
      table.deploymentVersionId
    ),
    workflowVersionGenerationIdx: index(
      'workflow_deployment_operation_workflow_version_generation_idx'
    ).on(table.workflowId, table.deploymentVersionId, table.generation.desc()),
    actionCheck: check(
      'workflow_deployment_operation_action_check',
      sql`${table.action} IN ('deploy', 'activate')`
    ),
    statusCheck: check(
      'workflow_deployment_operation_status_check',
      sql`${table.status} IN ('preparing', 'activating', 'active', 'failed', 'superseded')`
    ),
    generationCheck: check(
      'workflow_deployment_operation_generation_check',
      sql`${table.generation} > 0`
    ),
    protocolVersionCheck: check(
      'workflow_deployment_operation_protocol_version_check',
      sql`${table.protocolVersion} > 0`
    ),
  })
)

/** Idempotency keys for preventing duplicate processing across all webhooks and triggers */
export const idempotencyKey = pgTable(
  'idempotency_key',
  {
    key: text('key').primaryKey(),
    result: json('result').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    createdAtIdx: index('idempotency_key_created_at_idx').on(table.createdAt),
  })
)

/**
 * One row per Stripe credit-purchase invoice whose credit has been added. It commits in the same
 * transaction as the balance change, so a redelivered or retried `invoice.payment_succeeded` adds
 * nothing once the first one has.
 */
export const creditPurchaseGrant = pgTable('credit_purchase_grant', {
  stripeInvoiceId: text('stripe_invoice_id').primaryKey(),
  entityType: text('entity_type').notNull(),
  entityId: text('entity_id').notNull(),
  amount: decimal('amount').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

export const outboxEvent = pgTable(
  'outbox_event',
  {
    id: text('id').primaryKey(),
    eventType: text('event_type').notNull(),
    payload: json('payload').notNull(),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(10),
    availableAt: timestamp('available_at').notNull().defaultNow(),
    lockedAt: timestamp('locked_at'),
    lastError: text('last_error'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    processedAt: timestamp('processed_at'),
  },
  (table) => ({
    statusAvailableIdx: index('outbox_event_status_available_idx').on(
      table.status,
      table.availableAt
    ),
    pendingTypeAvailableIdx: index('outbox_event_pending_type_available_idx')
      .on(table.eventType, table.availableAt, table.createdAt, table.id)
      .where(sql`${table.status} = 'pending'`),
    lockedAtIdx: index('outbox_event_locked_at_idx').on(table.lockedAt),
    eventTypeCreatedIdx: index('outbox_event_type_created_idx').on(
      table.eventType,
      table.createdAt
    ),
  })
)

/**
 * A plan an admin offered to an email address: sponsored Pro for Teams, Max for Teams or Enterprise,
 * or a paid Enterprise contract. The recipient claims it through an emailed link; claiming creates
 * their organization and starts the issue operation for the offer's kind. Until the claim this row
 * is the source of truth for the terms; after it, the subscription and Stripe are, and the terms
 * here are frozen history. Enterprise owner claims created before offers existed were copied in
 * with their claim id as the offer id.
 */
export const issuedSubscriptionOffer = pgTable(
  'issued_subscription_offer',
  {
    id: text('id').primaryKey(),
    /** Folded like `foldedEmail(user.email)`, the identity the signed-in claimant must match. */
    recipientEmail: text('recipient_email').notNull(),
    kind: text('kind').$type<'sponsored' | 'paid'>().notNull(),
    plan: text('plan').$type<'pro_for_teams' | 'max_for_teams' | 'enterprise'>().notNull(),
    seats: integer('seats').notNull(),
    /** Null takes the claimant's name at claim time. */
    organizationName: text('organization_name'),
    /** Sponsorship end; set exactly when `kind = 'sponsored'`. */
    endsAt: timestamp('ends_at'),
    /** Enterprise terms; null takes today's defaults. */
    usageLimitCredits: bigint('usage_limit_credits', { mode: 'number' }),
    concurrencyLimit: integer('concurrency_limit'),
    workflowExecutionTimeoutSeconds: integer('workflow_execution_timeout_seconds'),
    /** Contract terms; set exactly when `kind = 'paid'`. */
    invoiceAmountCents: bigint('invoice_amount_cents', { mode: 'number' }),
    billingInterval: text('billing_interval').$type<'month' | 'year'>(),
    pausePaymentCollection: boolean('pause_payment_collection'),
    /** People invited to the claimant's workspaces once the plan is active: `{email, role, permission}`. */
    invitations: jsonb('invitations')
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** SHA-256 of the claim link's token; replaced when the offer is resent. */
    tokenHash: text('token_hash').notNull(),
    claimExpiresAt: timestamp('claim_expires_at').notNull(),
    status: text('status')
      .$type<'open' | 'claimed' | 'revoked' | 'expired'>()
      .notNull()
      .default('open'),
    /** Caller-chosen key that makes a retried issue return the existing offer. */
    issuanceKey: text('issuance_key'),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'set null',
    }),
    claimantUserId: text('claimant_user_id').references(() => user.id, { onDelete: 'set null' }),
    /** Outbox id of the issue operation started at claim. No FK: outbox rows are pruned. */
    issueOperationId: text('issue_operation_id'),
    claimedAt: timestamp('claimed_at'),
    /** The admin actor that issued the offer: `{id, name, email}`. */
    createdByActor: jsonb('created_by_actor').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    revokedAt: timestamp('revoked_at'),
  },
  (table) => ({
    /** The sign-in banner looks up open offers by email. */
    recipientStatusIdx: index('issued_subscription_offer_recipient_status_idx').on(
      table.recipientEmail,
      table.status
    ),
    /** The admin list pages by status and creation. */
    statusCreatedIdx: index('issued_subscription_offer_status_created_idx').on(
      table.status,
      table.createdAt,
      table.id
    ),
    issuanceKeyUnique: uniqueIndex('issued_subscription_offer_issuance_key_unique')
      .on(table.issuanceKey)
      .where(sql`${table.issuanceKey} IS NOT NULL`),
    /** Keeps `ON DELETE SET NULL` from scanning the table when an organization or user goes. */
    organizationIdx: index('issued_subscription_offer_organization_idx')
      .on(table.organizationId)
      .where(sql`${table.organizationId} IS NOT NULL`),
    claimantIdx: index('issued_subscription_offer_claimant_idx')
      .on(table.claimantUserId)
      .where(sql`${table.claimantUserId} IS NOT NULL`),
    recipientEmailFolded: check(
      'issued_subscription_offer_recipient_email_check',
      sql`${table.recipientEmail} = lower(btrim(${table.recipientEmail})) AND length(${table.recipientEmail}) BETWEEN 3 AND 320`
    ),
    kindValid: check(
      'issued_subscription_offer_kind_check',
      sql`${table.kind} IN ('sponsored', 'paid')`
    ),
    planValid: check(
      'issued_subscription_offer_plan_check',
      sql`${table.plan} IN ('pro_for_teams', 'max_for_teams', 'enterprise') AND (${table.kind} = 'sponsored' OR ${table.plan} = 'enterprise')`
    ),
    /** A Team sponsorship holds at most 500 seats; Enterprise contracts keep their own ceiling. */
    seatsValid: check(
      'issued_subscription_offer_seats_check',
      sql`${table.seats} >= 1 AND ${table.seats} <= CASE WHEN ${table.plan} = 'enterprise' THEN 100000 ELSE 500 END`
    ),
    endsAtByKind: check(
      'issued_subscription_offer_ends_at_check',
      sql`(${table.kind} = 'sponsored') = (${table.endsAt} IS NOT NULL)`
    ),
    enterpriseTerms: check(
      'issued_subscription_offer_enterprise_terms_check',
      sql`(${table.plan} = 'enterprise' OR (${table.usageLimitCredits} IS NULL AND ${table.concurrencyLimit} IS NULL AND ${table.workflowExecutionTimeoutSeconds} IS NULL))
        AND (${table.usageLimitCredits} IS NULL OR ${table.usageLimitCredits} >= 0)
        AND (${table.concurrencyLimit} IS NULL OR ${table.concurrencyLimit} > 0)
        AND (${table.workflowExecutionTimeoutSeconds} IS NULL OR ${table.workflowExecutionTimeoutSeconds} > 0)`
    ),
    /** A sponsored pilot has no contract price, so its allowance is the usage limit it names. */
    sponsoredEnterpriseAllowance: check(
      'issued_subscription_offer_sponsored_enterprise_allowance_check',
      sql`NOT (${table.kind} = 'sponsored' AND ${table.plan} = 'enterprise') OR (${table.usageLimitCredits} IS NOT NULL AND ${table.usageLimitCredits} > 0)`
    ),
    contractTerms: check(
      'issued_subscription_offer_contract_terms_check',
      sql`CASE WHEN ${table.kind} = 'paid'
        THEN ${table.invoiceAmountCents} IS NOT NULL AND ${table.invoiceAmountCents} > 0 AND ${table.billingInterval} IS NOT NULL AND ${table.billingInterval} IN ('month', 'year') AND ${table.pausePaymentCollection} IS NOT NULL
        ELSE ${table.invoiceAmountCents} IS NULL AND ${table.billingInterval} IS NULL AND ${table.pausePaymentCollection} IS NULL END`
    ),
    invitationsArray: check(
      'issued_subscription_offer_invitations_check',
      sql`jsonb_typeof(${table.invitations}) = 'array'`
    ),
    tokenHashLength: check(
      'issued_subscription_offer_token_hash_check',
      sql`length(${table.tokenHash}) = 64`
    ),
    /** A late claim must still leave at least a day of sponsorship. */
    claimWindow: check(
      'issued_subscription_offer_claim_window_check',
      sql`${table.endsAt} IS NULL OR ${table.claimExpiresAt} <= ${table.endsAt} - interval '1 day'`
    ),
    statusValid: check(
      'issued_subscription_offer_status_check',
      sql`${table.status} IN ('open', 'claimed', 'revoked', 'expired')`
    ),
    /**
     * Claim columns are written together at claim. The organization and claimant may later be
     * nulled by their own deletion, so only the operation and time are required of a claimed row.
     */
    claimColumns: check(
      'issued_subscription_offer_claim_check',
      sql`CASE WHEN ${table.status} = 'claimed'
        THEN ${table.claimedAt} IS NOT NULL AND ${table.issueOperationId} IS NOT NULL
        ELSE ${table.claimedAt} IS NULL AND ${table.issueOperationId} IS NULL AND ${table.organizationId} IS NULL AND ${table.claimantUserId} IS NULL END`
    ),
    revokedAtByStatus: check(
      'issued_subscription_offer_revoked_at_check',
      sql`(${table.status} = 'revoked') = (${table.revokedAt} IS NOT NULL)`
    ),
  })
)

export const mcpServers = pgTable(
  'mcp_servers',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    credentialGroupId: text('credential_group_id').references(
      (): AnyPgColumn => credentialGroup.id,
      { onDelete: 'set null' }
    ),
    managedConnectorId: text('managed_connector_id'),
    oauthConfigVersion: integer('oauth_config_version').notNull().default(1),

    /** Track who created the server, but workspace owns it */
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    /**
     * The person who last changed `url` or a header; null when a workspace API key did. A `{{VAR}}`
     * there resolves only to a secret this person may use, because they chose where it is sent.
     *
     * Deliberately not a foreign key, and never handed to a successor when they leave: a cleared
     * or reassigned author would vouch for secrets the real one could not use.
     */
    configuredBy: text('configured_by'),

    name: text('name').notNull(),
    description: text('description'),

    transport: text('transport').notNull(),
    url: text('url'),

    authType: text('auth_type').notNull().default('headers'),
    /**
     * Optional pre-registered OAuth credentials for servers that don't
     * support Dynamic Client Registration (RFC 7591). When set, these
     * shortcut the SDK's DCR step. `oauthClientSecret` is encrypted.
     */
    oauthClientId: text('oauth_client_id'),
    oauthClientSecret: text('oauth_client_secret'),
    /** Header values are sealed at rest; `{{ENV}}`-only values stay as written. */
    headers: sealedJson('headers', { dataType: 'json', shape: 'mcpHeaders' }).default('{}'),
    timeout: integer('timeout').default(30000),
    retries: integer('retries').default(3),

    enabled: boolean('enabled').notNull().default(true),
    lastConnected: timestamp('last_connected'),
    connectionStatus: text('connection_status').default('disconnected'),
    lastError: text('last_error'),

    statusConfig: jsonb('status_config').default('{}'),

    toolCount: integer('tool_count').default(0),
    lastToolsRefresh: timestamp('last_tools_refresh'),
    totalRequests: integer('total_requests').default(0),
    lastUsed: timestamp('last_used'),

    deletedAt: timestamp('deleted_at'),

    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'mcp_servers_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    organizationManagedCheck: check(
      'mcp_servers_organization_managed_check',
      sql`${table.organizationId} IS NULL OR ${table.credentialGroupId} IS NOT NULL`
    ),
    organizationIdx: index('mcp_servers_organization_id_idx').on(table.organizationId),
    workspaceEnabledIdx: index('mcp_servers_workspace_enabled_idx').on(
      table.workspaceId,
      table.enabled
    ),
    credentialGroupIdx: index('mcp_servers_credential_group_idx').on(table.credentialGroupId),
    credentialGroupManagedConnectorUnique: uniqueIndex(
      'mcp_servers_credential_group_managed_connector_unique'
    )
      .on(table.credentialGroupId, table.managedConnectorId)
      .where(
        sql`${table.credentialGroupId} IS NOT NULL AND ${table.managedConnectorId} IS NOT NULL AND ${table.deletedAt} IS NULL`
      ),
    credentialGroupManagedConnectorCheck: check(
      'mcp_servers_credential_group_managed_connector_check',
      sql`${table.credentialGroupId} IS NULL OR ${table.managedConnectorId} IS NOT NULL`
    ),
    managedConnectorOauthCheck: check(
      'mcp_servers_managed_connector_oauth_check',
      sql`${table.managedConnectorId} IS NULL OR ${table.authType} = 'oauth'`
    ),

    // Soft delete pattern - workspace + not deleted (partial: only deleted rows)
    workspaceDeletedIdx: index('mcp_servers_workspace_deleted_partial_idx')
      .on(table.workspaceId, table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
  })
)

/**
 * Workspace-scoped OAuth state for an outbound MCP server.
 *
 * Holds the SDK-managed OAuth artifacts needed to drive the standard MCP
 * OAuth 2.1 + PKCE + dynamic-client-registration flow against a remote MCP
 * server. One row per MCP server; workspace members share the authorized
 * connection just like they share the MCP server definition.
 */
export const mcpServerOauth = pgTable(
  'mcp_server_oauth',
  {
    id: text('id').primaryKey(),
    mcpServerId: text('mcp_server_id')
      .notNull()
      .references(() => mcpServers.id, { onDelete: 'cascade' }),
    /** Last workspace user who initiated/completed authorization. */
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),

    /**
     * Encrypted JSON of the RFC 7591 dynamic client registration result.
     * Encrypted because some authorization servers may issue a client_secret
     * even for clients advertising `token_endpoint_auth_method: 'none'`.
     */
    clientInformation: text('client_information'),

    /** Encrypted JSON of the OAuth tokens (access + refresh). */
    tokens: text('tokens'),

    /** PKCE verifier held only between /authorize and /callback. */
    codeVerifier: text('code_verifier'),

    /** Opaque state mint to correlate the callback. */
    state: text('state'),

    /**
     * When `state` was minted. Used to expire the active-flow window and the
     * state replay window independently of `updatedAt`, which is touched by
     * token refreshes and other writes.
     */
    stateCreatedAt: timestamp('state_created_at'),

    lastRefreshedAt: timestamp('last_refreshed_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'mcp_server_oauth_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    serverUnique: uniqueIndex('mcp_server_oauth_server_unique').on(table.mcpServerId),
    stateIdx: index('mcp_server_oauth_state_idx').on(table.state),
  })
)

export const ssoProvider = pgTable(
  'sso_provider',
  {
    id: text('id').primaryKey(),
    issuer: text('issuer').notNull(),
    domain: text('domain').notNull(),
    /**
     * Better Auth's OIDC settings as JSON text, sealed at rest since it holds the client secret.
     */
    oidcConfig: sealedText('sso_provider', 'oidc_config'),
    samlConfig: text('saml_config'),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    providerId: text('provider_id').notNull(),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    /**
     * Better Auth's SSO `domainVerification` flag. Sim proves ownership itself
     * via {@link ssoDomain} before registration, so this mirrors that decision
     * rather than driving a second flow. It makes Better Auth treat the provider
     * as authoritative for its domain and auto-link same-email accounts; without
     * it, IdPs omitting `email_verified` (notably Entra) strand those users.
     * Defaults to true so pre-existing providers keep signing in across deploy.
     */
    domainVerified: boolean('domain_verified').notNull().default(true),
    /**
     * Whether a successful SSO sign-in may provision a new organization
     * membership. Sim owns this admission path so seat checks, billing effects,
     * session policy, and audit all use the same transaction as every other join.
     * Defaults to true to preserve existing providers during a rolling deploy.
     */
    jitProvisioningEnabled: boolean('jit_provisioning_enabled').notNull().default(true),
    /** The class a member provisioned by a first sign-in through this provider joins with. */
    jitSeatClass: text('jit_seat_class').$type<MemberSeatClass>().notNull().default('platform'),
    /**
     * When an owner approved the identity provider this row trusts, or null while none
     * has. Admins manage providers, and one they control could assert the owner's
     * address, so the owner signs in only through a callback this approval covers from
     * start to finish. Every save decides it, and a change of trust never keeps it. Defaults
     * to now so providers from before the rule, and operator-registered ones, keep signing
     * owners in.
     */
    ownerApprovedAt: timestamp('owner_approved_at').defaultNow(),
  },
  (table) => ({
    jitSeatClassCheck: check(
      'sso_provider_jit_seat_class_check',
      sql`${table.jitSeatClass} IN ('platform', 'search')`
    ),
    // Better Auth resolves providers by `providerId` alone (no org scoping), so
    // a duplicate makes registration and updates ambiguous across tenants.
    providerIdUnique: uniqueIndex('sso_provider_provider_id_unique').on(table.providerId),
    domainIdx: index('sso_provider_domain_idx').on(table.domain),
    userIdIdx: index('sso_provider_user_id_idx').on(table.userId),
    organizationIdIdx: index('sso_provider_organization_id_idx').on(table.organizationId),
  })
)

/**
 * An email domain an organization has claimed, and its verification state.
 *
 * A domain must be **verified** (via a DNS TXT challenge — the org places
 * `verificationToken` in a `_sim-challenge.<domain>` record) before it can be
 * configured for single sign-on: verifying proves the org controls the domain,
 * which is the security precondition for wiring it to an identity provider.
 * Existing `sso_provider` domains are grandfathered as `verified` by the
 * backfill in migration 0266.
 */
export const ssoDomain = pgTable(
  'sso_domain',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** Normalized (lowercase, registrable) domain — see `normalizeSSODomain`. */
    domain: text('domain').notNull(),
    /** `'pending'` until the DNS TXT record is observed, then `'verified'`. */
    status: text('status').notNull().default('pending'),
    /** High-entropy token placed in the domain's `_sim-challenge` TXT record. */
    verificationToken: text('verification_token').notNull(),
    verifiedAt: timestamp('verified_at'),
    /**
     * The provider sign-in uses for this domain when the organization has more
     * than one on it, such as while moving from one identity provider to
     * another. Holds the provider id, not a foreign key: it is honored only
     * while that provider still belongs to this organization and serves this
     * domain, and deleting the provider clears it. Null means the domain's
     * first verified provider by id, which is also the only one when there is
     * just one. See `sso-primary-provider.ts`.
     */
    primaryProviderId: text('primary_provider_id'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    domainIdx: index('sso_domain_domain_idx').on(table.domain),
    /**
     * An org holds at most one row per domain. Makes claims idempotent under
     * concurrency: two admins racing to add the same domain cannot create
     * duplicate pending rows — the second insert hits this constraint.
     */
    orgDomainUnique: uniqueIndex('sso_domain_org_domain_unique').on(
      table.organizationId,
      table.domain
    ),
    /**
     * A verified domain is globally unique — exactly one org owns it. Pending
     * rows may coexist (multiple orgs can race to prove ownership), so the
     * constraint is a partial unique index scoped to verified rows.
     */
    verifiedDomainUnique: uniqueIndex('sso_domain_verified_unique')
      .on(table.domain)
      .where(sql`status = 'verified'`),
  })
)

/**
 * OAuth 2.0 provider tables (Better Auth `@better-auth/oauth-provider`).
 *
 * Sim is the authorization server: a registered client (the Sim CLI, or an
 * admin-created third-party app) sends a user through `/api/auth/oauth2/authorize`,
 * the user consents, and the client redeems a code for an opaque access token and
 * a rotating refresh token. Tokens are stored hashed; the plaintext exists only in
 * the client. Column keys follow the plugin's model fields so the Better Auth
 * drizzle adapter maps them without a per-field `fieldName` override.
 */
export const oauthClient = pgTable(
  'oauth_client',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id').notNull().unique(),
    clientSecret: text('client_secret'),
    disabled: boolean('disabled').notNull().default(false),
    skipConsent: boolean('skip_consent'),
    enableEndSession: boolean('enable_end_session'),
    subjectType: text('subject_type'),
    scopes: text('scopes').array(),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at'),
    updatedAt: timestamp('updated_at'),
    name: text('name'),
    uri: text('uri'),
    icon: text('icon'),
    contacts: text('contacts').array(),
    tos: text('tos'),
    policy: text('policy'),
    softwareId: text('software_id'),
    softwareVersion: text('software_version'),
    softwareStatement: text('software_statement'),
    redirectUris: text('redirect_uris').array().notNull(),
    postLogoutRedirectUris: text('post_logout_redirect_uris').array(),
    tokenEndpointAuthMethod: text('token_endpoint_auth_method'),
    grantTypes: text('grant_types').array(),
    responseTypes: text('response_types').array(),
    public: boolean('public'),
    type: text('type'),
    requirePKCE: boolean('require_pkce'),
    referenceId: text('reference_id'),
    metadata: jsonb('metadata'),
  },
  (table) => ({
    userIdIdx: index('oauth_client_user_id_idx').on(table.userId),
  })
)

/** The scopes a user has granted a client; deleted when the user revokes the app. */
export const oauthConsent = pgTable(
  'oauth_consent',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    scopes: text('scopes').array().notNull(),
    createdAt: timestamp('created_at').notNull(),
    updatedAt: timestamp('updated_at').notNull(),
  },
  (table) => ({
    clientIdIdx: index('oauth_consent_client_id_idx').on(table.clientId),
    /** One grant per user, client, and reference, including nullable dimensions. */
    userClientUnique: unique('oauth_consent_user_client_reference_unique')
      .on(table.userId, table.clientId, table.referenceId)
      .nullsNotDistinct(),
  })
)

/**
 * One independently revocable login. Every rotating refresh token belongs to
 * a stable family so replay and logout can atomically remove all descendants.
 */
export const oauthTokenFamily = pgTable(
  'oauth_token_family',
  {
    id: text('id').primaryKey(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    consentId: text('consent_id').references(() => oauthConsent.id, { onDelete: 'cascade' }),
    currentGeneration: integer('current_generation').notNull().default(0),
    createdAt: timestamp('created_at').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
  },
  (table) => ({
    clientIdIdx: index('oauth_token_family_client_id_idx').on(table.clientId),
    sessionIdIdx: index('oauth_token_family_session_id_idx').on(table.sessionId),
    userClientIdx: index('oauth_token_family_user_client_idx').on(table.userId, table.clientId),
    consentIdIdx: index('oauth_token_family_consent_id_idx').on(table.consentId),
    expiresAtIdx: index('oauth_token_family_expires_at_idx').on(table.expiresAt),
    generationCheck: check(
      'oauth_token_family_generation_max_check',
      sql`${table.currentGeneration} BETWEEN 0 AND 10000`
    ),
  })
)

/** A member of a rotating refresh-token family. */
export const oauthRefreshToken = pgTable(
  'oauth_refresh_token',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull(),
    revoked: timestamp('revoked'),
    authTime: timestamp('auth_time'),
    scopes: text('scopes').array().notNull(),
    resource: text('resource'),
    familyId: text('family_id')
      .notNull()
      .references(() => oauthTokenFamily.id, { onDelete: 'cascade' }),
    generation: integer('generation').notNull(),
  },
  (table) => ({
    clientIdIdx: index('oauth_refresh_token_client_id_idx').on(table.clientId),
    sessionIdIdx: index('oauth_refresh_token_session_id_idx').on(table.sessionId),
    userClientIdx: index('oauth_refresh_token_user_client_idx').on(table.userId, table.clientId),
    /** Drives the cleanup pass; nothing else reads tokens by expiry. */
    expiresAtIdx: index('oauth_refresh_token_expires_at_idx').on(table.expiresAt),
    familyGenerationUnique: unique('oauth_refresh_token_family_generation_unique').on(
      table.familyId,
      table.generation
    ),
    generationCheck: check(
      'oauth_refresh_token_generation_max_check',
      sql`${table.generation} BETWEEN 0 AND 10000`
    ),
    searchResourceCheck: check(
      'oauth_refresh_token_search_resource_check',
      sql`NOT ('search:read' = ANY(${table.scopes})) OR ${table.resource} IS NOT NULL`
    ),
  })
)

/** An opaque access token, looked up by hash on every bearer-authenticated request. */
export const oauthAccessToken = pgTable(
  'oauth_access_token',
  {
    id: text('id').primaryKey(),
    token: text('token').notNull().unique(),
    clientId: text('client_id')
      .notNull()
      .references(() => oauthClient.clientId, { onDelete: 'cascade' }),
    sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    referenceId: text('reference_id'),
    refreshId: text('refresh_id').references(() => oauthRefreshToken.id, {
      onDelete: 'cascade',
    }),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull(),
    scopes: text('scopes').array().notNull(),
    resource: text('resource'),
  },
  (table) => ({
    clientIdIdx: index('oauth_access_token_client_id_idx').on(table.clientId),
    sessionIdIdx: index('oauth_access_token_session_id_idx').on(table.sessionId),
    refreshIdIdx: index('oauth_access_token_refresh_id_idx').on(table.refreshId),
    userClientIdx: index('oauth_access_token_user_client_idx').on(table.userId, table.clientId),
    /** Drives the cleanup pass; nothing else reads tokens by expiry. */
    expiresAtIdx: index('oauth_access_token_expires_at_idx').on(table.expiresAt),
    searchResourceCheck: check(
      'oauth_access_token_search_resource_check',
      sql`NOT ('search:read' = ANY(${table.scopes})) OR ${table.resource} IS NOT NULL`
    ),
  })
)

/**
 * Workflow MCP Servers - User-created MCP servers that expose workflows as tools.
 * These servers are accessible by external MCP clients via API key authentication,
 * or publicly if isPublic is set to true.
 */
export const workflowMcpServer = pgTable(
  'workflow_mcp_server',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    isPublic: boolean('is_public').notNull().default(false),
    deletedAt: timestamp('deleted_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceIdIdx: index('workflow_mcp_server_workspace_id_idx').on(table.workspaceId),
    createdByIdx: index('workflow_mcp_server_created_by_idx').on(table.createdBy),
    deletedAtIdx: index('workflow_mcp_server_deleted_at_idx').on(table.deletedAt),
    workspaceDeletedAtPartialIdx: index('workflow_mcp_server_workspace_deleted_partial_idx')
      .on(table.workspaceId, table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
  })
)

/**
 * Workflow MCP Tools - Workflows registered as tools within a Workflow MCP Server.
 * Each tool maps to a deployed workflow's execute endpoint.
 */
export const workflowMcpTool = pgTable(
  'workflow_mcp_tool',
  {
    id: text('id').primaryKey(),
    serverId: text('server_id')
      .notNull()
      .references(() => workflowMcpServer.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    toolName: text('tool_name').notNull(),
    toolDescription: text('tool_description'),
    parameterSchema: json('parameter_schema').notNull().default('{}'),
    parameterDescriptionOverrides: json('parameter_description_overrides')
      .$type<Record<string, string>>()
      .notNull()
      .default(sql`'{}'::json`),
    archivedAt: timestamp('archived_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    serverIdIdx: index('workflow_mcp_tool_server_id_idx').on(table.serverId),
    workflowIdIdx: index('workflow_mcp_tool_workflow_id_idx').on(table.workflowId),
    serverWorkflowUnique: uniqueIndex('workflow_mcp_tool_server_workflow_unique')
      .on(table.serverId, table.workflowId)
      .where(sql`${table.archivedAt} IS NULL`),
    archivedAtPartialIdx: index('workflow_mcp_tool_archived_at_partial_idx')
      .on(table.archivedAt)
      .where(sql`${table.archivedAt} IS NOT NULL`),
  })
)

/**
 * Custom Blocks - a deployed workflow published as a reusable, org-wide block.
 * Scoped to an organization: available across every workspace in the org. Bound to
 * a source `workflowId` and always executes that workflow's latest deployment. Start
 * input fields are derived live (not snapshotted). `type` is the stable lowercase
 * block-type slug (`custom_block_<shortId>`) that flows into the block registry
 * overlay, the palette, and permission-group `allowedIntegrations` access control.
 */
export const customBlock = pgTable(
  'custom_block',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    workflowId: text('workflow_id')
      .notNull()
      .references(() => workflow.id, { onDelete: 'cascade' }),
    type: text('type').notNull(),
    name: text('name').notNull(),
    description: text('description').notNull().default(''),
    /** Uploaded icon image URL (workspace storage), or null for the default icon. */
    iconUrl: text('icon_url'),
    /**
     * Per-input authored overrides keyed by the source Start field's stable `id`:
     * `Array<{ id, placeholder?, required? }>`. Only the placeholder and required
     * flag are authored — the input field set and its name/type/description are
     * always derived live from the deployed Start (so they can never go stale); an
     * override whose field was removed is ignored. Absent/empty → no overrides;
     * every deployed Start input is still exposed.
     */
    inputs: json('inputs').$type<Array<{ id: string; placeholder?: string; required?: boolean }>>(),
    /**
     * Curated outputs exposed to consumers: `Array<{ blockId, path, name }>`. Each
     * maps a child-workflow block output (blockId + dot-path) to a friendly output
     * name on the block. Empty/absent → expose the child's whole `result`. Internal
     * plumbing (child workflow id, trace spans) is never exposed.
     */
    outputs: json('outputs').$type<Array<{ blockId: string; path: string; name: string }>>(),
    enabled: boolean('enabled').notNull().default(true),
    /**
     * The publisher's org-wide decision on whether this block's runs are joined into
     * a consumer's trace. It is the ONLY policy — no viewer check runs downstream —
     * so turning it on publishes the source workflow's block names, inputs, outputs,
     * and prompts to anyone who can read a consuming workflow's logs, including
     * consumers with no access to the source workspace.
     *
     * Defaults false because of that: this is the same boundary curated outputs and
     * redacted errors exist to hold, and it may only open by an affirmative act of
     * the publisher, never by a column default applied to rows nobody revisited.
     */
    traceChildRuns: boolean('trace_child_runs').notNull().default(false),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workflowIdIdx: index('custom_block_workflow_id_idx').on(table.workflowId),
    orgTypeUnique: uniqueIndex('custom_block_organization_type_unique').on(
      table.organizationId,
      table.type
    ),
  })
)

export const auditLog = pgTable(
  'audit_log',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'set null' }),
    /**
     * The organization the entry belonged to when it was written. Stays put when its workspace moves
     * to another organization, and holds no reference so it outlives the organization too. Null for
     * an entry in no organization. Script migration 0043 fills entries older than the column.
     */
    organizationId: text('organization_id'),
    actorId: text('actor_id').references(() => user.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id'),
    actorName: text('actor_name'),
    actorEmail: text('actor_email'),
    resourceName: text('resource_name'),
    description: text('description'),
    metadata: jsonb('metadata').default('{}'),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    /**
     * The official client the request came from (`web`, `desktop`, `cli`,
     * `sdk-js`, `sdk-python`), as resolved from `X-Sim-Client-Info`. Null for
     * background work and callers that do not identify themselves.
     */
    surface: text('surface'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceCreatedIdx: index('audit_log_workspace_created_idx').on(
      table.workspaceId,
      table.createdAt
    ),
    workspaceCreatedIdIdx: index('audit_log_workspace_created_at_id_idx').on(
      table.workspaceId,
      sql`date_trunc('milliseconds', ${table.createdAt})`,
      table.id
    ),
    /** An organization's log in the order its listing (backward) and its data drains (forward) read. */
    organizationCreatedAtIdIdx: index('audit_log_organization_created_at_id_idx')
      .on(table.organizationId, sql`date_trunc('milliseconds', ${table.createdAt})`, table.id)
      .concurrently(),
    /** The same order within one action, so a listing of a rare action stops after a page too. */
    organizationActionCreatedAtIdIdx: index('audit_log_organization_action_created_at_id_idx')
      .on(
        table.organizationId,
        table.action,
        sql`date_trunc('milliseconds', ${table.createdAt})`,
        table.id
      )
      .concurrently(),
    /**
     * One person's entries and one resource's, newest first. Without them a listing narrowed to
     * either walks the organization's whole log to reach old matches, because the planner expects
     * matches to be spread evenly over it. They leave the organization to a filter: nearly all
     * entries of a person or resource are in one.
     */
    actorCreatedAtIdIdx: index('audit_log_actor_created_at_id_idx')
      .on(table.actorId, sql`date_trunc('milliseconds', ${table.createdAt})`, table.id)
      .concurrently(),
    resourceCreatedAtIdIdx: index('audit_log_resource_created_at_id_idx')
      .on(table.resourceId, sql`date_trunc('milliseconds', ${table.createdAt})`, table.id)
      .concurrently(),
    /**
     * contract-pending(after the release that adds audit_log_actor_created_at_id_idx is fully
     * deployed): retire audit_log_actor_created_idx — that index serves every read by actor and the
     * reference to user.
     */
    actorCreatedIdx: index('audit_log_actor_created_idx').on(table.actorId, table.createdAt),
    /**
     * contract-pending(after the release that reads audit_log.organization_id is fully deployed):
     * retire audit_log_org_level_created_at_id_idx — only the organization listing of earlier releases
     * reads it, for workspace-less rows attributed through `metadata.organizationId`.
     */
    orgLevelCreatedAtIdIdx: index('audit_log_org_level_created_at_id_idx')
      .on(
        sql`(${table.metadata}->>'organizationId')`,
        sql`date_trunc('milliseconds', ${table.createdAt})`,
        table.id
      )
      .concurrently()
      .where(
        sql`${table.workspaceId} IS NULL AND (${table.metadata}->>'organizationId') IS NOT NULL`
      ),
    /**
     * contract-pending(after the release that adds audit_log_resource_created_at_id_idx is fully
     * deployed): retire audit_log_resource_idx — that index serves every read of a resource. Only
     * reads by type alone would lose an index, and a type matches too many entries for one to help.
     */
    resourceIdx: index('audit_log_resource_idx').on(table.resourceType, table.resourceId),
    /**
     * Serves the Admin API's reads by action. Its workspace column serves only the organization
     * listing of releases before `organization_id` was read.
     */
    actionWorkspaceIdx: index('audit_log_action_workspace_idx')
      .on(table.action, table.workspaceId)
      .concurrently(),
  })
)

/**
 * `model_unbilled` records model usage Sim does not charge for — a call funded by
 * the customer's own provider key (BYOK). Its `cost` is always `0` and its value is
 * the token counts in `metadata`, so the org usage panel can report volume the
 * billing ledger has no reason to know about.
 *
 * It is deliberately a distinct category rather than a `category = 'model'` row with
 * `cost = 0`: every existing and future `where category = 'model'` billing query
 * stays blind to these rows unless it opts in. The one `model` row at `cost = 0` is
 * usage the payer's plan includes, on Sim's own key; a query of what Sim charged for
 * also asks for `cost > 0`.
 */
export const usageLogCategoryEnum = pgEnum('usage_log_category', [
  'model',
  'fixed',
  'tool',
  'model_unbilled',
])
export const usageLogSourceEnum = pgEnum('usage_log_source', [
  'workflow',
  'wand',
  'copilot',
  'workspace-chat',
  'mcp_copilot',
  'mothership_block',
  'knowledge-base',
  'voice-input',
  'enrichment',
  'voice-output',
  'api-tool',
  'workflow-test',
  'meeting',
])

/**
 * One row for each Sim Search request a person or workflow made, on any surface. Searches the
 * Assistant runs to write an answer belong to that answer and have no row. Holds no question,
 * result or answer.
 */
export const organizationSearchRequest = pgTable(
  'organization_search_request',
  {
    /** The answer's message ID, or a generated ID; writing one request twice keeps one row. */
    id: text('id').primaryKey(),
    /** No foreign key, like `usage_log`: a billing record outlives its organization. */
    organizationId: text('organization_id').notNull(),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    requestType: text('request_type').notNull(),
    surface: text('surface').notNull(),
    authKind: text('auth_kind'),
    /** Declared by the client, so it describes a request but never authorizes one. */
    clientName: text('client_name'),
    /** `pending` until an answer ends. */
    outcome: text('outcome')
      .$type<'pending' | 'success' | 'error' | 'cancelled' | 'rate_limited' | 'refused'>()
      .notNull(),
    durationMs: integer('duration_ms'),
    chatId: text('chat_id'),
    executionId: text('execution_id'),
    /** Ties an answer to the cost callbacks of its model run. */
    billingRequestId: text('billing_request_id'),
    /** Dollars an answer's model run cost, as `usage_log` charged it; null when none was reported. */
    cost: decimal('cost'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    completedAt: timestamp('completed_at', { withTimezone: true }),
  },
  (table) => ({
    organizationCreatedAtIdx: index('organization_search_request_org_created_idx').on(
      table.organizationId,
      table.createdAt,
      table.id
    ),
    userIdx: index('organization_search_request_user_idx').on(table.userId),
    billingRequestUnique: uniqueIndex('organization_search_request_billing_request_unique')
      .on(table.billingRequestId)
      .where(sql`${table.billingRequestId} IS NOT NULL`),
    /** Serves the sweep that ends answers left open. */
    pendingIdx: index('organization_search_request_pending_idx')
      .on(table.createdAt)
      .where(sql`${table.outcome} = 'pending'`),
    outcomeCheck: check(
      'organization_search_request_outcome_check',
      sql`${table.outcome} IN ('pending', 'success', 'error', 'cancelled', 'rate_limited', 'refused')`
    ),
  })
)

/** MCP tool attempts, separate from successful Search invocations and billable usage. */
export const organizationSearchMcpInvocation = pgTable(
  'organization_search_mcp_invocation',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').notNull(),
    userId: text('user_id'),
    authKind: text('auth_kind')
      .$type<'oauth_access_token' | 'personal_api_key' | 'workspace_api_key'>()
      .notNull(),
    /** Snapshots survive OAuth client deletion; names are client-declared, not verified branding. */
    oauthClientId: text('oauth_client_id'),
    clientName: text('client_name'),
    toolName: text('tool_name')
      .$type<
        | 'search'
        | 'read_document'
        | 'chat'
        | 'search_people'
        | 'search_experts'
        | 'list_my_activity'
        | 'list_my_chat_history'
      >()
      .notNull(),
    outcome: text('outcome').$type<'success' | 'error' | 'cancelled' | 'rate_limited'>().notNull(),
    durationMs: integer('duration_ms').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    organizationFk: foreignKey({
      name: 'org_search_mcp_invocation_org_fk',
      columns: [table.organizationId],
      foreignColumns: [organization.id],
    }).onDelete('cascade'),
    userFk: foreignKey({
      name: 'org_search_mcp_invocation_user_fk',
      columns: [table.userId],
      foreignColumns: [user.id],
    }).onDelete('set null'),
    organizationCreatedAtIdx: index('organization_search_mcp_invocation_org_created_idx').on(
      table.organizationId,
      table.createdAt
    ),
    userIdIdx: index('organization_search_mcp_invocation_user_idx').on(table.userId),
    /** Serves the retention sweep, which deletes across organizations by age. */
    createdAtIdx: index('organization_search_mcp_invocation_created_idx').on(table.createdAt),
    toolNameCheck: check(
      'organization_search_mcp_invocation_tool_check',
      sql`${table.toolName} IN ('search', 'read_document', 'chat', 'search_people', 'search_experts', 'list_my_activity', 'list_my_chat_history')`
    ),
    outcomeCheck: check(
      'organization_search_mcp_invocation_outcome_check',
      sql`${table.outcome} IN ('success', 'error', 'cancelled', 'rate_limited')`
    ),
    durationBounds: check(
      'organization_search_mcp_invocation_duration_check',
      sql`${table.durationMs} >= 0`
    ),
    clientNameBounds: check(
      'organization_search_mcp_invocation_client_name_check',
      sql`length(${table.clientName}) <= 256`
    ),
    authCheck: check(
      'organization_search_mcp_invocation_auth_check',
      sql`(${table.authKind} = 'oauth_access_token' AND ${table.oauthClientId} IS NOT NULL)
        OR (${table.authKind} IN ('personal_api_key', 'workspace_api_key') AND ${table.oauthClientId} IS NULL AND ${table.clientName} IS NULL)`
    ),
  })
)

/**
 * How many times a member used each Sim surface on one UTC day, counted as the action happens.
 * Content-free: adoption reads who was active where, never what they asked. Only a member of the
 * organization at the time is counted; their rows stay after they leave, as history, and go with
 * the user or the organization.
 */
export const organizationMemberActivityDaily = pgTable(
  'organization_member_activity_daily',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    surface: text('surface')
      .$type<'assistant' | 'agent' | 'search' | 'search_mcp' | 'slack' | 'workflows' | 'api'>()
      .notNull(),
    eventCount: integer('event_count').notNull(),
    firstAt: timestamp('first_at', { withTimezone: true }).notNull(),
    lastAt: timestamp('last_at', { withTimezone: true }).notNull(),
  },
  (table) => [
    primaryKey({
      name: 'organization_member_activity_daily_pk',
      columns: [table.organizationId, table.day, table.surface, table.userId],
    }),
    index('organization_member_activity_daily_day_idx').on(table.day),
    index('organization_member_activity_daily_user_idx').on(table.userId),
    check(
      'organization_member_activity_daily_surface_check',
      sql`${table.surface} IN ('assistant', 'agent', 'search', 'search_mcp', 'slack', 'workflows', 'api')`
    ),
    check('organization_member_activity_daily_count_check', sql`${table.eventCount} > 0`),
  ]
)

/**
 * How a member's Search use reached each integration on one UTC day: the searches that queried
 * it, by that integration's outcome, and the results they opened from it. Counted as the action
 * happens, and only for a surface that `organization_member_activity_daily` also counts.
 * Content-free: no query, link, title or document. `connector_type` is the live Search
 * provider ID, the same ID `organization_search_integration.connector_type` and Search's service
 * sources in `knowledge_connector.connector_type` hold. Rows go with the user or the organization
 * and are swept with the rest of adoption history.
 */
export const organizationSearchIntegrationDaily = pgTable(
  'organization_search_integration_daily',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    surface: text('surface')
      .$type<'assistant' | 'agent' | 'search' | 'search_mcp' | 'slack' | 'workflows' | 'api'>()
      .notNull(),
    connectorType: text('connector_type').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** Searches this integration served completely. */
    searchesOk: integer('searches_ok').notNull().default(0),
    /** Searches it served in part: some of its accounts or queries, or incomplete coverage. */
    searchesPartial: integer('searches_partial').notNull().default(0),
    /** Searches it could not serve until the member reconnects or the source is reconfigured. */
    searchesReconnect: integer('searches_reconnect').notNull().default(0),
    searchesRateLimited: integer('searches_rate_limited').notNull().default(0),
    searchesUnavailable: integer('searches_unavailable').notNull().default(0),
    searchesTimeout: integer('searches_timeout').notNull().default(0),
    /** Results from this integration the member opened from a Search result or a chat citation. */
    opens: integer('opens').notNull().default(0),
  },
  (table) => [
    primaryKey({
      name: 'organization_search_integration_daily_pk',
      columns: [table.organizationId, table.day, table.surface, table.connectorType, table.userId],
    }),
    index('organization_search_integration_daily_day_idx').on(table.day),
    index('organization_search_integration_daily_user_idx').on(table.userId),
    check(
      'organization_search_integration_daily_surface_check',
      sql`${table.surface} IN ('assistant', 'agent', 'search', 'search_mcp', 'slack', 'workflows', 'api')`
    ),
    check(
      'organization_search_integration_daily_connector_type_check',
      sql`${table.connectorType} ~ '^[a-z][a-z0-9_]{0,63}$'`
    ),
    check(
      'organization_search_integration_daily_counts_check',
      sql`LEAST(${table.searchesOk}, ${table.searchesPartial}, ${table.searchesReconnect}, ${table.searchesRateLimited}, ${table.searchesUnavailable}, ${table.searchesTimeout}, ${table.opens}) >= 0`
    ),
    check(
      'organization_search_integration_daily_total_check',
      sql`${table.searchesOk} + ${table.searchesPartial} + ${table.searchesReconnect} + ${table.searchesRateLimited} + ${table.searchesUnavailable} + ${table.searchesTimeout} + ${table.opens} > 0`
    ),
  ]
)

export const usageLog = pgTable(
  'usage_log',
  {
    id: text('id').primaryKey(),
    /**
     * The acting user. Null once that user is deleted: the row is billed usage the payer still
     * owes and the history behind issued invoices, so it outlives its actor (SIM-2238).
     */
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),

    category: usageLogCategoryEnum('category').notNull(),

    source: usageLogSourceEnum('source').notNull(),

    description: text('description').notNull(),

    metadata: jsonb('metadata'),

    cost: decimal('cost').notNull(),
    eventKey: text('event_key'),
    billingEntityType: billingEntityTypeEnum('billing_entity_type'),
    billingEntityId: text('billing_entity_id'),
    billingPeriodStart: timestamp('billing_period_start'),
    billingPeriodEnd: timestamp('billing_period_end'),

    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'set null' }),
    workflowId: text('workflow_id').references(() => workflow.id, { onDelete: 'set null' }),
    executionId: text('execution_id'),
    /**
     * Workspace whose credit budget this usage counted against, stamped once at insert. Null
     * means the usage counts against the actor's member cap. Deliberately no foreign key: the
     * stamp is history and survives budget changes and workspace deletion.
     */
    budgetWorkspaceId: text('budget_workspace_id'),

    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    userCreatedAtIdx: index('usage_log_user_created_at_idx').on(table.userId, table.createdAt),
    /**
     * A member's rows that predate billing attribution, for an organization member's Stripe-period
     * sum. Nothing writes such rows any more, so the index never grows.
     */
    legacyUserCreatedAtIdx: index('usage_log_legacy_user_created_at_idx')
      .on(table.userId, table.createdAt)
      .where(sql`${table.billingEntityType} IS NULL`),
    sourceIdx: index('usage_log_source_idx').on(table.source),
    workflowIdIdx: index('usage_log_workflow_id_idx').on(table.workflowId),
    eventKeyUnique: uniqueIndex('usage_log_event_key_unique')
      .on(table.eventKey)
      .where(sql`${table.eventKey} IS NOT NULL`),
    /**
     * Serves every stamped-period aggregate index-only: the period sums
     * (entity + both period stamps, optionally `user_id`), the weekly-refresh
     * buckets (entity + `billing_period_start`, reading `created_at` and
     * `billing_period_end` as payload), and the cycle-close range over the
     * period stamps.
     *
     * Both period stamps lead, ahead of every payload column, so the hottest
     * read (all four leading columns equal) ends its scan at the period's last
     * entry. The planner underestimates that match badly, because the period
     * stamps are functionally dependent on the entity and their selectivities
     * multiply; with the stamps split by other columns it preferred a slimmer
     * index without `cost` and fetched every matched row from the heap.
     * `user_id` comes next for the per-user sums that filter on it; the rest is
     * payload.
     */
    billingPeriodCostIdx: index('usage_log_billing_entity_period_cost_idx')
      .on(
        table.billingEntityType,
        table.billingEntityId,
        table.billingPeriodStart,
        table.billingPeriodEnd,
        table.userId,
        table.createdAt,
        table.source,
        table.cost
      )
      .where(sql`${table.billingEntityType} IS NOT NULL`),
    billingEntityCreatedAtCostIdx: index('usage_log_billing_entity_created_at_cost_idx')
      .on(
        table.billingEntityType,
        table.billingEntityId,
        table.createdAt,
        table.userId,
        table.source,
        table.cost
      )
      .where(sql`${table.billingEntityType} IS NOT NULL`),
    /**
     * Serves the organization usage breakdown by workflow over a `created_at` window
     * index-only. The index above lacks `workflow_id`, so on a large organization that
     * read fetched every row in the window from the heap and ran long enough for the read
     * replica to cancel it.
     *
     * Only rows with a workflow are kept, as that breakdown reads no others. `workflow_id`
     * and `cost` are payload, as keys because the ORM cannot declare `INCLUDE` columns.
     */
    billingEntityWorkflowCreatedAtIdx: index('usage_log_billing_entity_workflow_created_at_idx')
      .on(
        table.billingEntityType,
        table.billingEntityId,
        table.createdAt,
        table.workflowId,
        table.cost
      )
      .where(sql`${table.billingEntityType} IS NOT NULL AND ${table.workflowId} IS NOT NULL`),
    billingScopeAllOrNone: check(
      'usage_log_billing_scope_all_or_none',
      sql`(
        (${table.billingEntityType} IS NULL AND ${table.billingEntityId} IS NULL AND ${table.billingPeriodStart} IS NULL AND ${table.billingPeriodEnd} IS NULL)
        OR
        (${table.billingEntityType} IS NOT NULL AND ${table.billingEntityId} IS NOT NULL AND ${table.billingPeriodStart} IS NOT NULL AND ${table.billingPeriodEnd} IS NOT NULL AND ${table.billingPeriodStart} < ${table.billingPeriodEnd})
      )`
    ),
    /**
     * Serves the Workspaces drill-down index-only: an analytics read narrowed to one
     * workspace over a `created_at` window (entity + `workspace_id` + the window)
     * reads its totals, series, and member, source and workflow rankings from here,
     * and skips the workspace's rows billed to another entity without a heap fetch.
     * A Stripe-period drill-down matches the period stamps, which are not here.
     *
     * `workspace_id` and `created_at` lead so the scan is bounded by the
     * workspace's rows in the window rather than its organization's, and so the
     * reads that name only the workspace keep their order: the `workspace_id`
     * foreign key's `ON DELETE SET NULL`, and the ledger list filtered to a
     * workspace. The entity and everything after it are payload.
     */
    workspaceCreatedAtCostIdx: index('usage_log_workspace_created_at_cost_idx').on(
      table.workspaceId,
      table.createdAt,
      table.billingEntityType,
      table.billingEntityId,
      table.userId,
      table.source,
      table.cost,
      table.workflowId
    ),
    executionIdIdx: index('usage_log_execution_id_idx').on(table.executionId),
    /** A workspace budget's usage in its window, index-only. */
    budgetWorkspaceCreatedAtIdx: index('usage_log_budget_workspace_created_at_idx')
      .on(table.budgetWorkspaceId, table.billingEntityId, table.createdAt, table.cost)
      .where(sql`${table.budgetWorkspaceId} IS NOT NULL`),
    /** The budgeted share of a member's period usage, subtracted from their member-cap sum. */
    budgetMemberPeriodIdx: index('usage_log_budget_member_period_idx')
      .on(
        table.billingEntityId,
        table.userId,
        table.billingPeriodStart,
        table.billingPeriodEnd,
        table.createdAt,
        table.cost
      )
      .where(sql`${table.budgetWorkspaceId} IS NOT NULL`),
    /**
     * The budgeted share of a member's usage over a reporting window, which matches rows by
     * `created_at` rather than by period stamps.
     */
    budgetMemberCreatedAtIdx: index('usage_log_budget_member_created_at_idx')
      .on(table.billingEntityId, table.userId, table.createdAt, table.cost)
      .where(sql`${table.budgetWorkspaceId} IS NOT NULL`),
  })
)

/**
 * Append-only log of changes to attributed `usage_log` cost, not yet folded into
 * {@link usageLogDailyCost}. Statement triggers on `usage_log` (migrations 0530 and 0538) write one row
 * per bucket a statement changes: `+cost` for an insert, `-cost` for a delete, and the difference
 * for an update, so cascades, top-ups and restamps are logged in the writer's own transaction.
 * Writers only insert here, so no ledger write waits on a shared row. A bucket's cost is its folded
 * {@link usageLogDailyCost} row plus its rows here, read in one statement (see
 * `lib/billing/usage-rollup`).
 *
 * This table is on the billing write path: every ledger write inserts here in its own
 * transaction. Treat it like `usage_log` itself: no DDL that blocks writes (a plain index build,
 * a column rewrite), and nothing that skips the triggers (`DISABLE TRIGGER`,
 * `session_replication_role = replica`) without a re-reconcile afterwards (see
 * {@link usageLogCostRollupState}).
 */
export const usageLogCostChanges = pgTable(
  'usage_log_cost_changes',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    billingEntityType: billingEntityTypeEnum('billing_entity_type').notNull(),
    billingEntityId: text('billing_entity_id').notNull(),
    billingPeriodStart: timestamp('billing_period_start').notNull(),
    billingPeriodEnd: timestamp('billing_period_end').notNull(),
    /**
     * Where the rows' bucket starts, in the `timestamp` domain of `created_at`: their UTC midnight,
     * or the later 7-day boundary counted from the period start (`usage_log_cost_bucket`). A bucket
     * lies in one day and one week, so a day holds two of them when a week starts inside it.
     */
    day: timestamp('day').notNull(),
    cost: decimal('cost').notNull(),
  },
  (table) => ({
    entityDayIdx: index('usage_log_cost_changes_entity_day_idx').on(
      table.billingEntityType,
      table.billingEntityId,
      table.day
    ),
  })
)

/**
 * Attributed `usage_log` cost per payer, period stamp and bucket (a UTC day, split where a week of
 * the period starts inside it), as folded from {@link usageLogCostChanges}. Only the fold writes
 * here.
 */
export const usageLogDailyCost = pgTable(
  'usage_log_daily_cost',
  {
    billingEntityType: billingEntityTypeEnum('billing_entity_type').notNull(),
    billingEntityId: text('billing_entity_id').notNull(),
    billingPeriodStart: timestamp('billing_period_start').notNull(),
    billingPeriodEnd: timestamp('billing_period_end').notNull(),
    day: timestamp('day').notNull(),
    cost: decimal('cost').notNull(),
  },
  (table) => ({
    pk: primaryKey({
      name: 'usage_log_daily_cost_pk',
      columns: [
        table.billingEntityType,
        table.billingEntityId,
        table.billingPeriodStart,
        table.billingPeriodEnd,
        table.day,
      ],
    }),
    entityDayIdx: index('usage_log_daily_cost_entity_day_idx').on(
      table.billingEntityType,
      table.billingEntityId,
      table.day,
      table.cost
    ),
    /** The payers active on a day, for the drift check and the pre-enable verifier. */
    dayIdx: index('usage_log_daily_cost_day_idx').on(table.day),
  })
)

/**
 * The usage cost rollup's state: `'usage_log'` for sums by period or day, and `'usage_log_weeks'`
 * for sums by week, whose backfill moves cost rolled up before buckets were split at week starts.
 * Each row has its own backfill and its own switch. The triggers log every change made after they
 * were installed; the backfill adds, per payer and period stamp, what the rows already there held,
 * walking the keys in order from `cursor_*`, and sets `backfill_completed_at` once it has passed
 * every key. Reads use the rollup only while the backfill is complete AND `reads_enabled` is set.
 * Only an operator sets `reads_enabled`, after `scripts/verify-usage-rollup.ts` reports no
 * mismatch; clearing it on `'usage_log'` sends every read back to the ledger at once, sums by week
 * included, and nothing sets it again.
 *
 * To re-reconcile (after the triggers were skipped, or drift was reported): clear
 * `backfill_completed_at` AND every `cursor_*` column on BOTH rows. The next passes walk every key
 * again and add only the difference between the ledger and the rollup, so rows already counted are
 * not added twice.
 */
export const usageLogCostRollupState = pgTable('usage_log_cost_rollup_state', {
  id: text('id').primaryKey(),
  cursorEntityType: billingEntityTypeEnum('cursor_entity_type'),
  cursorEntityId: text('cursor_entity_id'),
  cursorPeriodStart: timestamp('cursor_period_start'),
  cursorPeriodEnd: timestamp('cursor_period_end'),
  backfillCompletedAt: timestamp('backfill_completed_at', { withTimezone: true }),
  /** Set only by an operator; the backfill never writes it. */
  readsEnabled: boolean('reads_enabled').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

export const credentialTypeEnum = pgEnum('credential_type', [
  'oauth',
  'managed_oauth',
  'managed_mcp',
  'env_workspace',
  'env_personal',
  'service_account',
  'personal_token',
])

export const managedOauthCredentialStatusEnum = pgEnum('managed_oauth_credential_status', [
  'active',
  'needs_reauth',
  'revoked',
])

/** A site one grant reaches, recorded for display only; access is always rechecked live. */
export interface ManagedOAuthSite {
  name: string
  url: string
}

export interface ManagedOAuthProviderMetadata {
  email: string
  displayName?: string
  avatarUrl?: string
  username?: string
  tenantDisplayName?: string
  sites?: ManagedOAuthSite[]
}

export interface ManagedMcpToolSnapshot {
  name: string
  description?: string
  inputSchema: Record<string, unknown>
  /** Absent when the tool declares no output schema, and on snapshots taken before it was kept. */
  outputSchema?: Record<string, unknown>
}

export const credential = pgTable(
  'credential',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    slackAppId: text('slack_app_id').references((): AnyPgColumn => slackApp.id),
    type: credentialTypeEnum('type').notNull(),
    displayName: text('display_name').notNull(),
    description: text('description'),
    /**
     * Opts an env_workspace secret out of resolved-secret redaction: its value renders in
     * plaintext across surfaces (logs, model-visible content, sandbox file exports) instead
     * of `{{NAME}}`, and is not recorded into durable provenance. Meaningful only for
     * type = 'env_workspace'; writes for other types are rejected in the orchestration layer.
     */
    unredacted: boolean('unredacted').notNull().default(false),
    providerId: text('provider_id'),
    accountId: text('account_id').references(() => account.id, { onDelete: 'cascade' }),
    envKey: text('env_key'),
    envOwnerUserId: text('env_owner_user_id').references(() => user.id, { onDelete: 'cascade' }),
    encryptedServiceAccountKey: text('encrypted_service_account_key'),
    /** Encrypted provider token bound immutably to createdBy, providerSubjectId, and providerTenantId. */
    encryptedPersonalToken: text('encrypted_personal_token'),
    authorizationAppId: text('authorization_app_id'),
    credentialGroupEnrollmentId: text('credential_group_enrollment_id').references(
      (): AnyPgColumn => credentialGroupEnrollment.id,
      { onDelete: 'cascade' }
    ),
    credentialGroupOptionId: text('credential_group_option_id'),
    mcpServerId: text('mcp_server_id').references(() => mcpServers.id, {
      onDelete: 'cascade',
    }),
    mcpOauthConfigVersion: integer('mcp_oauth_config_version'),
    managedOauthScopeVersion: integer('managed_oauth_scope_version'),
    providerSubjectId: text('provider_subject_id'),
    providerTenantId: text('provider_tenant_id'),
    managedOauthStatus: managedOauthCredentialStatusEnum('managed_oauth_status'),
    /** When the owner was emailed that this grant needs a reconnect; a later `granted_at` owes another. */
    reauthNotifiedAt: timestamp('reauth_notified_at'),
    grantedScopes: text('granted_scopes').array(),
    providerMetadata: jsonb('provider_metadata').$type<ManagedOAuthProviderMetadata>(),
    encryptedOauthTokenSet: text('encrypted_oauth_token_set'),
    mcpTools: jsonb('mcp_tools').$type<ManagedMcpToolSnapshot[]>(),
    mcpToolsRefreshedAt: timestamp('mcp_tools_refreshed_at'),
    grantedAt: timestamp('granted_at'),
    revokedAt: timestamp('revoked_at'),
    accessTokenExpiresAt: timestamp('access_token_expires_at'),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    lastRefreshedAt: timestamp('last_refreshed_at'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'credential_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    organizationIdIdx: index('credential_organization_id_idx').on(table.organizationId),
    organizationTypeCheck: check(
      'credential_organization_type_check',
      sql`${table.organizationId} IS NULL OR ${table.type} IN ('oauth', 'managed_oauth', 'managed_mcp', 'service_account', 'personal_token')`
    ),
    organizationAccountUnique: uniqueIndex('credential_organization_account_unique')
      .on(table.organizationId, table.accountId)
      .where(sql`${table.accountId} IS NOT NULL`),
    organizationPersonalTokenUnique: uniqueIndex('credential_org_personal_token_unique')
      .on(
        table.organizationId,
        table.createdBy,
        table.providerId,
        table.providerTenantId,
        table.providerSubjectId
      )
      .where(sql`${table.type} = 'personal_token'`),
    workspaceIdIdx: index('credential_workspace_id_idx').on(table.workspaceId),
    /** A departing or deleted user's credentials, for the workspace handoff and the user cascade. */
    createdByIdx: index('credential_created_by_idx').on(table.createdBy),
    typeIdx: index('credential_type_idx').on(table.type),
    providerIdIdx: index('credential_provider_id_idx').on(table.providerId),
    accountIdIdx: index('credential_account_id_idx').on(table.accountId),
    envOwnerUserIdIdx: index('credential_env_owner_user_id_idx').on(table.envOwnerUserId),
    credentialGroupEnrollmentIdx: index('credential_group_enrollment_idx').on(
      table.credentialGroupEnrollmentId
    ),
    mcpServerIdx: index('credential_mcp_server_idx').on(table.mcpServerId),
    credentialGroupOptionIdentityUnique: uniqueIndex('credential_group_option_identity_unique')
      .on(
        table.credentialGroupEnrollmentId,
        table.credentialGroupOptionId,
        table.providerSubjectId,
        sql`coalesce(${table.providerTenantId}, '')`
      )
      .where(sql`${table.type} = 'managed_oauth'`),
    managedMcpEnrollmentServerIdentityUnique: uniqueIndex(
      'credential_managed_mcp_enrollment_server_identity_unique'
    )
      .on(
        table.credentialGroupEnrollmentId,
        table.mcpServerId,
        sql`coalesce(${table.providerSubjectId}, '')`,
        sql`coalesce(${table.providerTenantId}, '')`
      )
      .where(sql`${table.type} = 'managed_mcp'`),
    workspaceAccountUnique: uniqueIndex('credential_workspace_account_unique')
      .on(table.workspaceId, table.accountId)
      .where(sql`account_id IS NOT NULL`),
    workspaceEnvUnique: uniqueIndex('credential_workspace_env_unique')
      .on(table.workspaceId, table.type, table.envKey)
      .where(sql`type = 'env_workspace'`),
    workspacePersonalEnvUnique: uniqueIndex('credential_workspace_personal_env_unique')
      .on(table.workspaceId, table.type, table.envKey, table.envOwnerUserId)
      .where(sql`type = 'env_personal'`),
    personalTokenSourceConstraint: check(
      'credential_personal_token_source_check',
      sql`(type::text <> 'personal_token') OR (
        created_by IS NOT NULL
        AND provider_id IS NOT NULL
        AND provider_id = 'gitlab'
        AND provider_subject_id IS NOT NULL
        AND provider_tenant_id IS NOT NULL
        AND encrypted_personal_token IS NOT NULL
        AND granted_scopes IS NOT NULL
        AND cardinality(granted_scopes) > 0
        AND account_id IS NULL
        AND env_key IS NULL
        AND env_owner_user_id IS NULL
        AND authorization_app_id IS NULL
        AND encrypted_oauth_token_set IS NULL
        AND encrypted_service_account_key IS NULL
        AND unredacted = false
      )`
    ),
    oauthSourceConstraint: check(
      'credential_oauth_source_check',
      sql`(type <> 'oauth') OR (account_id IS NOT NULL AND provider_id IS NOT NULL)`
    ),
    managedOauthSourceConstraint: check(
      'credential_managed_oauth_source_check',
      sql`(type::text <> 'managed_oauth') OR (
        account_id IS NULL
        AND provider_id IS NOT NULL
        AND authorization_app_id IS NOT NULL
        AND provider_subject_id IS NOT NULL
        AND managed_oauth_status IS NOT NULL
        AND granted_scopes IS NOT NULL
        AND encrypted_oauth_token_set IS NOT NULL
        AND granted_at IS NOT NULL
      )`
    ),
    managedOauthGroupBindingConstraint: check(
      'credential_managed_oauth_group_binding_check',
      sql`(type::text <> 'managed_oauth') OR (
        credential_group_enrollment_id IS NOT NULL
        AND credential_group_option_id IS NOT NULL
        AND managed_oauth_scope_version IS NOT NULL
        AND managed_oauth_scope_version > 0
      )`
    ),
    managedMcpSourceConstraint: check(
      'credential_managed_mcp_source_check',
      sql`(type::text <> 'managed_mcp') OR (
        id LIKE 'mcp-cg-%'
        AND account_id IS NULL
        AND provider_id IS NULL
        AND authorization_app_id IS NULL
        AND credential_group_enrollment_id IS NOT NULL
        AND credential_group_option_id IS NULL
        AND mcp_server_id IS NOT NULL
        AND managed_oauth_status IS NOT NULL
        AND (managed_oauth_status <> 'active' OR (
          encrypted_oauth_token_set IS NOT NULL
          AND mcp_tools IS NOT NULL
        ))
        AND granted_at IS NOT NULL
        AND managed_oauth_scope_version IS NULL
        AND granted_scopes IS NULL
        AND provider_metadata IS NULL
        AND created_by IS NULL
        AND env_key IS NULL
        AND env_owner_user_id IS NULL
        AND encrypted_service_account_key IS NULL
        AND unredacted = false
      )`
    ),
    creatorSourceConstraint: check(
      'credential_creator_source_check',
      sql`(type::text = 'managed_mcp') OR created_by IS NOT NULL`
    ),
    workspaceEnvSourceConstraint: check(
      'credential_workspace_env_source_check',
      sql`(type <> 'env_workspace') OR (env_key IS NOT NULL AND env_owner_user_id IS NULL)`
    ),
    personalEnvSourceConstraint: check(
      'credential_personal_env_source_check',
      sql`(type <> 'env_personal') OR (env_key IS NOT NULL AND env_owner_user_id IS NOT NULL)`
    ),
  })
)

/**
 * Keyless trust subjects Sim issued that no credential holds yet. A customer pins the
 * subject in a trust policy that can take days to apply, so the subject outlives the
 * connect dialog: reopening it shows the same subject, and its issuer can renew the
 * proof that attaches it to a new credential. The row is deleted once a credential
 * saves the subject, so a subject is never offered again after it has been used.
 */
export const workloadIdentityPendingSubject = pgTable(
  'workload_identity_pending_subject',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    /** Who the subject was issued to; only they can attach it to a credential. */
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** The keyless provider family (`aws`, `databricks`, …) the subject was issued for. */
    provider: text('provider').notNull(),
    subject: text('subject').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    /** Renewed whenever the subject is shown again; once it passes, the subject is no longer offered. */
    expiresAt: timestamp('expires_at').notNull(),
  },
  (table) => ({
    subjectUnique: uniqueIndex('workload_identity_pending_subject_subject_unique').on(
      table.subject
    ),
    issuerIdx: index('workload_identity_pending_subject_issuer_idx').on(
      table.workspaceId,
      table.userId,
      table.provider,
      table.createdAt
    ),
    userIdIdx: index('workload_identity_pending_subject_user_id_idx').on(table.userId),
  })
)

export const credentialGroupStatusEnum = pgEnum('credential_group_status', ['active', 'disabled'])

export interface CredentialGroupOptionConfig {
  id: string
  provider: string
  label: string
  slackBotCredentialId?: string
  authorizationAppId: string
  requiredScopes: string[]
  scopeVersion: number
  required: boolean
  status: 'active' | 'disabled'
}

/** Singleton configuration for collecting an organization's connected accounts. */
export const credentialGroup = pgTable(
  'credential_group',
  {
    id: text('id').primaryKey(),
    /** contract-pending(org connected accounts fully deployed and legacy Search migrated): remove workspace ownership. */
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    publicId: text('public_id').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    options: jsonb('options').$type<CredentialGroupOptionConfig[]>().notNull(),
    encryptedProviderConfiguration: text('encrypted_provider_configuration'),
    status: credentialGroupStatusEnum('status').notNull().default('active'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'credential_group_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    organizationUnique: uniqueIndex('credential_group_organization_unique').on(
      table.organizationId
    ),
    publicIdUnique: uniqueIndex('credential_group_public_id_unique').on(table.publicId),
    workspaceUnique: uniqueIndex('credential_group_workspace_unique').on(table.workspaceId),
  })
)

/** App-wide configuration, shared by every installation of the same Slack app. */
export const slackApp = pgTable(
  'slack_app',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    kind: text('kind').$type<'custom' | 'shared'>().notNull(),
    /** Custom app credentials; company app credentials come from the deployment environment. */
    clientId: text('client_id'),
    encryptedClientSecret: text('encrypted_client_secret'),
    encryptedSigningSecret: text('encrypted_signing_secret'),
    revision: text('revision').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'slack_app_owner_check',
      sql`(${table.kind} = 'custom' AND ${table.organizationId} IS NOT NULL) OR (${table.kind} = 'shared' AND ${table.organizationId} IS NULL)`
    ),
    customCredentialsCheck: check(
      'slack_app_custom_credentials_check',
      sql`${table.kind} = 'shared' OR (${table.clientId} IS NOT NULL AND ${table.encryptedClientSecret} IS NOT NULL AND ${table.encryptedSigningSecret} IS NOT NULL)`
    ),
  })
)

/** An opt-in organization Search binding with an installation-specific bot credential. */
export const slackSearchInstallation = pgTable(
  'slack_search_installation',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id')
      .notNull()
      .references(() => credential.id, { onDelete: 'cascade' }),
    appId: text('app_id').notNull(),
    slackAppId: text('slack_app_id').references(() => slackApp.id),
    teamId: text('team_id').notNull(),
    teamName: text('team_name').notNull(),
    botUserId: text('bot_user_id').notNull(),
    enterpriseId: text('enterprise_id'),
    enabled: boolean('enabled').notNull().default(false),
    credentialVersion: text('credential_version').notNull(),
    revision: text('revision').notNull(),
    lastOutcome: text('last_outcome'),
    lastEventAt: timestamp('last_event_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    organizationIdx: index('slack_search_installation_organization_idx').on(table.organizationId),
    credentialUnique: uniqueIndex('slack_search_installation_credential_unique').on(
      table.credentialId
    ),
    appTeamUnique: uniqueIndex('slack_search_installation_app_team_unique').on(
      table.appId,
      table.teamId
    ),
    activeTeamUnique: uniqueIndex('slack_search_installation_active_team_unique')
      .on(table.teamId)
      .where(sql`${table.enabled} = true`),
  })
)

/** Durable, deduplicated turns; a running turn is never replayed after its lease expires. */
export const slackSearchTurn = pgTable(
  'slack_search_turn',
  {
    id: text('id').primaryKey(),
    ordinal: integer('ordinal').generatedAlwaysAsIdentity(),
    installationId: text('installation_id')
      .notNull()
      .references(() => slackSearchInstallation.id, { onDelete: 'cascade' }),
    conversationKey: text('conversation_key').notNull(),
    eventId: text('event_id').notNull(),
    payload: jsonb('payload').$type<unknown>().notNull(),
    status: text('status')
      .$type<'pending' | 'running' | 'completed' | 'failed' | 'cancelled'>()
      .notNull()
      .default('pending'),
    leaseId: text('lease_id'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    outcome: text('outcome'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    eventUnique: uniqueIndex('slack_search_turn_event_unique').on(
      table.installationId,
      table.eventId
    ),
    pendingIdx: index('slack_search_turn_pending_idx').on(
      table.installationId,
      table.status,
      table.createdAt
    ),
    threadIdx: index('slack_search_turn_thread_idx').on(table.conversationKey, table.status),
    activeThreadUnique: uniqueIndex('slack_search_turn_active_thread_unique')
      .on(table.conversationKey)
      .where(sql`${table.status} = 'running'`),
  })
)

export const credentialGroupEnrollmentStatusEnum = pgEnum('credential_group_enrollment_status', [
  'invited',
  'delivery_failed',
  'in_progress',
  'completed',
  'revoked',
])

/** Email-bound invitation and resumable progress for one credential-group recipient. */
export const credentialGroupEnrollment = pgTable(
  'credential_group_enrollment',
  {
    id: text('id').primaryKey(),
    credentialGroupId: text('credential_group_id')
      .notNull()
      .references(() => credentialGroup.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    /** Bound once after the invitee signs in with the verified invitation email. */
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    status: credentialGroupEnrollmentStatusEnum('status').notNull().default('invited'),
    /**
     * @deprecated Unused: invitation tokens live in `credential_group_enrollment_link`, and the app
     * neither reads nor writes this column. Scheduled for removal, with its unique index and
     * length check, in its own contract migration.
     */
    invitationTokenHash: text('invitation_token_hash'),
    /**
     * When an unbound enrollment stops waiting for its person. An admin's invitation or reminder,
     * or a workflow's request or reminder, renews it; a bound enrollment never expires.
     */
    invitationExpiresAt: timestamp('invitation_expires_at').notNull(),
    invitedAt: timestamp('invited_at').notNull(),
    sentAt: timestamp('sent_at'),
    completedAt: timestamp('completed_at'),
    revokedAt: timestamp('revoked_at'),
    lastDeliveryError: text('last_delivery_error'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    /**
     * Set when a workflow's connection request created the row, then moved to the workflow that
     * asked most recently; an admin invitation clears it.
     */
    requestedByWorkflowId: text('requested_by_workflow_id'),
    /** The credential provider that workflow asked for, so a reminder asks for it again. */
    requestedProviderId: text('requested_provider_id'),
    /** Reminder emails sent for a workflow-requested enrollment after its first invitation. */
    connectionRequestReminders: integer('connection_request_reminders').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    groupUserUnique: uniqueIndex('credential_group_enrollment_group_user_unique')
      .on(table.credentialGroupId, table.userId)
      .where(sql`${table.userId} IS NOT NULL`),
    userIdx: index('credential_group_enrollment_user_id_idx').on(table.userId),
    groupEmailUnique: uniqueIndex('credential_group_enrollment_group_email_unique').on(
      table.credentialGroupId,
      table.email
    ),
    invitationTokenHashUnique: uniqueIndex(
      'credential_group_enrollment_invitation_token_hash_unique'
    ).on(table.invitationTokenHash),
    groupStatusIdx: index('credential_group_enrollment_group_status_idx').on(
      table.credentialGroupId,
      table.status
    ),
    groupInvitedAtIdIdx: index('credential_group_enrollment_group_invited_at_id_idx').on(
      table.credentialGroupId,
      table.invitedAt,
      table.id
    ),
    normalizedEmail: check(
      'credential_group_enrollment_normalized_email_check',
      sql`${table.email} = lower(btrim(${table.email})) AND length(${table.email}) BETWEEN 3 AND 320`
    ),
    invitationTokenHashLength: check(
      'credential_group_enrollment_invitation_token_hash_length_check',
      sql`length(${table.invitationTokenHash}) = 64`
    ),
  })
)

export const credentialGroupEnrollmentLinkPurposeEnum = pgEnum(
  'credential_group_enrollment_link_purpose',
  ['email', 'self', 'connect']
)

/**
 * One bearer link into an enrollment. Issuing a link never invalidates another; expiry binds
 * only while the enrollment has no user, and disconnect or revocation revokes every link.
 */
export const credentialGroupEnrollmentLink = pgTable(
  'credential_group_enrollment_link',
  {
    id: text('id').primaryKey(),
    enrollmentId: text('enrollment_id')
      .notNull()
      .references(() => credentialGroupEnrollment.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    purpose: credentialGroupEnrollmentLinkPurposeEnum('purpose').notNull(),
    /** Set when the link focuses a single account option. */
    optionId: text('option_id'),
    expiresAt: timestamp('expires_at').notNull(),
    revokedAt: timestamp('revoked_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    tokenHashUnique: uniqueIndex('credential_group_enrollment_link_token_hash_unique').on(
      table.tokenHash
    ),
    enrollmentIdx: index('credential_group_enrollment_link_enrollment_id_idx').on(
      table.enrollmentId
    ),
    /** Retention deletes expired session links oldest first. */
    sessionExpiresAtIdx: index('credential_group_enrollment_link_session_expires_at_idx')
      .on(table.expiresAt)
      .where(sql`${table.purpose} in ('self', 'connect')`),
    tokenHashLength: check(
      'credential_group_enrollment_link_token_hash_length_check',
      sql`length(${table.tokenHash}) = 64`
    ),
  })
)

/**
 * The organization admin's policy for workflow connection requests, one row per Credential Group.
 * Kept apart from the group's Access resource policy so neither document format depends on the
 * other. No row means requests are off; `revision` guards concurrent admin edits.
 */
export const credentialGroupConnectionRequestPolicy = pgTable(
  'credential_group_connection_request_policy',
  {
    credentialGroupId: text('credential_group_id')
      .primaryKey()
      .references(() => credentialGroup.id, { onDelete: 'cascade' }),
    policy: jsonb('policy').$type<unknown>().notNull(),
    revision: integer('revision').notNull().default(1),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    revisionPositive: check(
      'credential_group_connection_request_policy_revision_check',
      sql`${table.revision} >= 1`
    ),
  })
)

/**
 * One row per person a workflow asked about each day, whatever the person's state: a repeat
 * request for an address already logged in the last 24 hours writes nothing. The daily cap counts
 * these rows, so it counts distinct people per day. Rows are never read after that 24-hour window
 * and are pruned two days after they were written.
 */
export const credentialGroupConnectionRequest = pgTable(
  'credential_group_connection_request',
  {
    id: text('id').primaryKey(),
    credentialGroupId: text('credential_group_id')
      .notNull()
      .references(() => credentialGroup.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    workspaceId: text('workspace_id').notNull(),
    workflowId: text('workflow_id').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    groupCreatedAtIdx: index('credential_group_connection_request_group_created_at_idx').on(
      table.credentialGroupId,
      table.createdAt
    ),
    groupEmailCreatedAtIdx: index(
      'credential_group_connection_request_group_email_created_at_idx'
    ).on(table.credentialGroupId, table.email, table.createdAt),
    /** Retention deletes rows past the cap's window oldest first, across every group. */
    createdAtIdx: index('credential_group_connection_request_created_at_idx').on(table.createdAt),
    normalizedEmail: check(
      'credential_group_connection_request_normalized_email_check',
      sql`${table.email} = lower(btrim(${table.email})) AND length(${table.email}) BETWEEN 3 AND 320`
    ),
  })
)

/** Personal Assistant preferences never confer access to another account or override organization policy. */
export const assistantToolPermission = pgTable(
  'assistant_tool_permission',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id')
      .notNull()
      .references(() => credential.id, { onDelete: 'cascade' }),
    revision: integer('revision').notNull().default(1),
    readPolicy: text('read_policy').$type<'allow' | 'ask' | 'block'>().notNull().default('allow'),
    writePolicy: text('write_policy').$type<'allow' | 'ask' | 'block'>().notNull().default('ask'),
    overrides: jsonb('overrides')
      .$type<Record<string, { version: number; policy: 'allow' | 'ask' | 'block' }>>()
      .notNull()
      .default({}),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.organizationId, table.userId, table.credentialId] }),
    credentialIdx: index('assistant_tool_permission_credential_idx').on(table.credentialId),
    userIdx: index('assistant_tool_permission_user_idx').on(table.userId),
    policyCheck: check(
      'assistant_tool_permission_policy_check',
      sql`${table.readPolicy} IN ('allow', 'ask', 'block') AND ${table.writePolicy} IN ('allow', 'ask', 'block')`
    ),
    revisionCheck: check('assistant_tool_permission_revision_check', sql`${table.revision} > 0`),
  })
)

export const credentialMemberRoleEnum = pgEnum('credential_member_role', ['admin', 'member'])
export const credentialMemberStatusEnum = pgEnum('credential_member_status', [
  'active',
  'pending',
  'revoked',
])

export const credentialMember = pgTable(
  'credential_member',
  {
    id: text('id').primaryKey(),
    credentialId: text('credential_id')
      .notNull()
      .references(() => credential.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: credentialMemberRoleEnum('role').notNull().default('member'),
    status: credentialMemberStatusEnum('status').notNull().default('active'),
    joinedAt: timestamp('joined_at'),
    invitedBy: text('invited_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    userIdIdx: index('credential_member_user_id_idx').on(table.userId),
    roleIdx: index('credential_member_role_idx').on(table.role),
    statusIdx: index('credential_member_status_idx').on(table.status),
    uniqueMembership: uniqueIndex('credential_member_unique').on(table.credentialId, table.userId),
  })
)

export const pendingCredentialDraft = pgTable(
  'pending_credential_draft',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    providerId: text('provider_id').notNull(),
    displayName: text('display_name').notNull(),
    description: text('description'),
    credentialId: text('credential_id').references(() => credential.id, { onDelete: 'cascade' }),
    oauthConfig: text('oauth_config'),
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'pending_draft_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    organizationIdIdx: index('pending_draft_organization_id_idx').on(table.organizationId),
    credentialIdIdx: index('pending_draft_credential_id_idx').on(table.credentialId),
    uniqueOrganizationDraft: uniqueIndex('pending_draft_user_provider_org').on(
      table.userId,
      table.providerId,
      table.organizationId
    ),
    uniqueDraft: uniqueIndex('pending_draft_user_provider_ws').on(
      table.userId,
      table.providerId,
      table.workspaceId
    ),
  })
)

/**
 * A named set of access-control restrictions (`config`) governing users within
 * an organization.
 *
 * Scope invariant: the organization's single default group (`isDefault`) is
 * org-wide and governs everyone not covered by another group. Every non-default
 * group targets specific workspaces (rows in `permission_group_workspace`), and a
 * non-default group with no rows governs nothing. Being org-wide is definitionally
 * `isDefault` — there is no separate flag. Enforced by the API contracts/routes.
 *
 * A group governs everyone in its workspaces alike, external members included, except the
 * organization's owners and admins acting for themselves; at most one non-default group lists a workspace. Named people get more through
 * `access_grant`, never through a group.
 */
export const permissionGroup = pgTable(
  'permission_group',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    config: jsonb('config').notNull().default('{}'),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    isDefault: boolean('is_default').notNull().default(false),
  },
  (table) => ({
    createdByIdx: index('permission_group_created_by_idx').on(table.createdBy),
    organizationNameUnique: uniqueIndex('permission_group_organization_name_unique').on(
      table.organizationId,
      table.name
    ),
    defaultGroupUnique: uniqueIndex('permission_group_organization_default_unique')
      .on(table.organizationId)
      .where(sql`is_default = true`),
  })
)

/**
 * Workspaces a non-default `permission_group` targets. Rows are absent for the
 * organization-wide default group; a non-default group with zero rows governs no
 * workspace.
 */
export const permissionGroupWorkspace = pgTable(
  'permission_group_workspace',
  {
    id: text('id').primaryKey(),
    permissionGroupId: text('permission_group_id')
      .notNull()
      .references(() => permissionGroup.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    /** At most one group lists a workspace, so two groups can never disagree about it. */
    workspaceUnique: uniqueIndex('permission_group_workspace_workspace_unique').on(
      table.workspaceId
    ),
    groupWorkspaceUnique: uniqueIndex('permission_group_workspace_group_workspace_unique').on(
      table.permissionGroupId,
      table.workspaceId
    ),
  })
)

/** Whom an access grant gives its items to; see `access_grant`. */
export type AccessGrantAudience = 'people' | 'workspaces'

/**
 * Named access given to people, or to workspaces, on top of the permission group that governs
 * them (SIM-1719).
 *
 * A grant only adds: each of its items lifts a setting the governing group marks as requestable,
 * never one the group withholds from requests, and only until `ends_at`. Named `access_grant` so
 * it never reads as SCIM's projection grants.
 */
export const accessGrant = pgTable(
  'access_grant',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    reason: text('reason').notNull(),
    /**
     * `people`: the grant's hand-added people and the members of its directory group have it, only
     * while they belong to the organization. `workspaces`: everyone working in its
     * `access_grant_scope` workspaces has it there, and so does every run there, automated ones
     * included; it names no people and applies nowhere else. Fixed when the grant is created.
     */
    audience: text('audience').$type<AccessGrantAudience>().notNull().default('people'),
    /**
     * Whether the grant applies everywhere in the organization: every workspace, and outside any
     * workspace. Otherwise it applies only in its `access_grant_scope` workspaces, and in none once
     * they are gone, so losing its last workspace never widens it.
     */
    appliesEverywhere: boolean('applies_everywhere').notNull(),
    /**
     * Set on a personal grant, which access-request approval creates for one requester at one
     * place and reuses for their later approvals there. It names only that person, and does not
     * count toward the organization's grant cap.
     */
    personalUserId: text('personal_user_id').references(() => user.id, { onDelete: 'cascade' }),
    /**
     * Set on a workspace grant that access-request approval created, which it reuses for later
     * approvals in that workspace with the same end date. A grant an administrator made never
     * gains items from an approval.
     */
    fromRequests: boolean('from_requests').default(false).notNull(),
    /** When the whole grant stops applying; each person may also end earlier. Null never ends. */
    endsAt: timestamp('ends_at'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    organizationNameUnique: uniqueIndex('access_grant_organization_name_unique').on(
      table.organizationId,
      table.name
    ),
    personalUserIdx: index('access_grant_personal_user_idx')
      .on(table.organizationId, table.personalUserId)
      .where(sql`personal_user_id is not null`),
    audienceCheck: check(
      'access_grant_audience_check',
      sql`${table.audience} IN ('people', 'workspaces')`
    ),
    workspacesAudienceCheck: check(
      'access_grant_workspaces_audience_check',
      sql`${table.audience} <> 'workspaces' OR (NOT ${table.appliesEverywhere} AND ${table.personalUserId} IS NULL)`
    ),
  })
)

/**
 * One item an `access_grant` gives, by its access-request catalog key (`feature:hideApiKeysTab`,
 * `model:gpt-5`, `api:search`, `oauth_app:claude`).
 *
 * Resolution applies exactly the stored items. An item's prerequisites are stored as items of
 * their own when the grant is written, with `included_for_key` naming the item that needed them,
 * and `parent_keys` lists every prerequisite of this item so resolution can refuse to lift it
 * under a prerequisite the group withholds from requests.
 */
export const accessGrantItem = pgTable(
  'access_grant_item',
  {
    id: text('id').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => accessGrant.id, { onDelete: 'cascade' }),
    targetKey: text('target_key').notNull(),
    includedForKey: text('included_for_key'),
    parentKeys: text('parent_keys')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    grantTargetUnique: uniqueIndex('access_grant_item_grant_target_unique').on(
      table.grantId,
      table.targetKey
    ),
  })
)

/** The workspaces an `access_grant` that does not apply everywhere applies in. */
export const accessGrantScope = pgTable(
  'access_grant_scope',
  {
    id: text('id').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => accessGrant.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    grantWorkspaceUnique: uniqueIndex('access_grant_scope_grant_workspace_unique').on(
      table.grantId,
      table.workspaceId
    ),
    workspaceIdx: index('access_grant_scope_workspace_idx').on(table.workspaceId),
  })
)

/** A person an `access_grant` names by hand, until `ends_at` when set. */
export const accessGrantMember = pgTable(
  'access_grant_member',
  {
    id: text('id').primaryKey(),
    grantId: text('grant_id')
      .notNull()
      .references(() => accessGrant.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    endsAt: timestamp('ends_at'),
    addedBy: text('added_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    grantUserUnique: uniqueIndex('access_grant_member_grant_user_unique').on(
      table.grantId,
      table.userId
    ),
    userIdx: index('access_grant_member_user_idx').on(table.userId),
  })
)

/**
 * The directory group whose members an `access_grant` also applies to, at most one per grant.
 * Membership is read live from `scim_group_member`, so nobody edits it by hand.
 */
export const accessGrantDirectoryGroup = pgTable(
  'access_grant_directory_group',
  {
    grantId: text('grant_id')
      .primaryKey()
      .references(() => accessGrant.id, { onDelete: 'cascade' }),
    scimGroupId: text('scim_group_id')
      .notNull()
      .references(() => scimGroup.id, { onDelete: 'cascade' }),
    addedBy: text('added_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    scimGroupIdx: index('access_grant_directory_group_scim_group_idx').on(table.scimGroupId),
  })
)

/** Versioned statement policy attached to one canonical workspace or organization resource. */
export const resourcePolicy = pgTable(
  'resource_policy',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    resourceType: text('resource_type').notNull(),
    resourceId: text('resource_id').notNull(),
    revision: integer('revision').notNull().default(1),
    document: jsonb('document').$type<unknown>().notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'resource_policy_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    organizationIdx: index('resource_policy_organization_id_idx').on(table.organizationId),
    resourceUnique: uniqueIndex('resource_policy_resource_unique').on(
      table.resourceType,
      table.resourceId
    ),
    workspaceIdx: index('resource_policy_workspace_id_idx').on(table.workspaceId),
  })
)

/**
 * Async Jobs - Queue for background job processing (Redis/DB backends)
 * Used when trigger.dev is not available for async workflow executions
 */
export const asyncJobs = pgTable(
  'async_jobs',
  {
    id: text('id').primaryKey(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    status: text('status').notNull().default('pending'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
    runAt: timestamp('run_at'),
    attempts: integer('attempts').notNull().default(0),
    maxAttempts: integer('max_attempts').notNull().default(3),
    error: text('error'),
    output: jsonb('output'),
    metadata: jsonb('metadata').notNull().default('{}'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    statusStartedAtIdx: index('async_jobs_status_started_at_idx').on(table.status, table.startedAt),
    statusCompletedAtIdx: index('async_jobs_status_completed_at_idx').on(
      table.status,
      table.completedAt
    ),
    schedulePendingRunAtIdx: index('async_jobs_schedule_pending_run_at_idx')
      .on(table.runAt, table.createdAt, table.id)
      .where(sql`${table.type} = 'schedule-execution' AND ${table.status} = 'pending'`),
    scheduleProcessingStartedAtIdx: index('async_jobs_schedule_processing_started_at_idx')
      .on(table.startedAt, table.id)
      .where(sql`${table.type} = 'schedule-execution' AND ${table.status} = 'processing'`),
    scheduleUnreconciledTerminalIdx: index('async_jobs_schedule_unreconciled_terminal_idx')
      .on(table.updatedAt, table.id)
      .where(
        sql`${table.type} = 'schedule-execution' AND ${table.status} IN ('completed', 'failed', 'cancelled') AND COALESCE(${table.metadata} ->> 'scheduleReconciled', 'false') <> 'true'`
      ),
  })
)

/**
 * Knowledge Connector - persistent link to an external source (Confluence, Google Drive, etc.)
 * that syncs documents into a knowledge base.
 */
export const knowledgeConnector = pgTable(
  'knowledge_connector',
  {
    id: text('id').primaryKey(),
    knowledgeBaseId: text('knowledge_base_id')
      .notNull()
      .references(() => knowledgeBase.id, { onDelete: 'cascade' }),
    connectorType: text('connector_type').notNull(),
    /**
     * The credential used to index content. In members mode it is optional:
     * NULL indexes the union of members' listings; a dedicated credential
     * indexes content while members only establish document visibility. Not yet a
     * foreign key: rows written before the `credential` table existed may
     * still hold a raw `account.id`, which script migration 0011 remaps.
     * contract-pending(after 0011 has run in production): add the reference to
     * `credential.id` with ON DELETE SET NULL and remove the raw account-id
     * fallback in lib/oauth/credential-service.ts.
     */
    credentialId: text('credential_id'),
    encryptedApiKey: text('encrypted_api_key'),
    sourceConfig: json('source_config').notNull(),
    syncMode: text('sync_mode').notNull().default('full'),
    syncIntervalMinutes: integer('sync_interval_minutes').notNull().default(1440),
    /**
     * How document access is derived. `workspace`: every synced document is
     * `{ws}`. `members`: a document's ACL is the members whose own listing
     * returned it, optionally with a dedicated credential for content.
     * `admin`: source permissions and identity groups are mirrored independently
     * of content changes.
     */
    accessMode: text('access_mode').notNull().default('workspace'),
    /** Members mode: the credential group whose option supplies the member credentials. */
    credentialGroupId: text('credential_group_id').references(() => credentialGroup.id, {
      onDelete: 'set null',
    }),
    /** Members mode: the option within the group; must map to this connector's provider. */
    credentialGroupOptionId: text('credential_group_option_id'),
    /**
     * Members-mode run state. Mirrors `status` for the content engine but is
     * independent of it: the two engines never run for the same connector
     * (`kc_sync_lock_exclusive_check`), yet share no columns so neither can
     * misread the other's lease.
     */
    memberSyncStatus: text('member_sync_status').notNull().default('idle'),
    memberSyncLockToken: text('member_sync_lock_token'),
    memberSyncLockLeaseAt: timestamp('member_sync_lock_lease_at'),
    /**
     * Millisecond precision: the scheduler round-trips this through a JavaScript `Date` and claims
     * the run by equality, so stored microseconds from a SQL writer could never be matched back.
     * Any column compared that way has to stay within what a `Date` can carry.
     */
    nextMemberSyncAt: timestamp('next_member_sync_at', { precision: 3 }),
    lastMemberSyncAt: timestamp('last_member_sync_at'),
    lastMemberSyncError: text('last_member_sync_error'),
    memberSyncConsecutiveFailures: integer('member_sync_consecutive_failures').notNull().default(0),
    /**
     * Set by a mode switch whose ACL rewrite exceeded the request budget; the
     * member-sync job finishes the rewrite before the mode takes effect.
     */
    accessRewritePending: boolean('access_rewrite_pending').notNull().default(false),
    /**
     * Set when a settings change stops indexing images the connector already
     * indexed; the next sync removes them and clears it.
     */
    imageRemovalPending: boolean('image_removal_pending').notNull().default(false),
    /**
     * Where the members-mode absence reconcile resumes: the external id of the
     * last live document it checked, in `doc_connector_external_id_idx` order.
     * NULL starts a new pass from the beginning.
     */
    memberTombstoneCursor: jsonb('member_tombstone_cursor').$type<{ externalId: string }>(),
    /**
     * Where the members-mode resurrection walk resumes: the last document id
     * it covered. NULL starts a new walk from the connector's first document.
     */
    memberResurrectionCursor: text('member_resurrection_cursor'),
    /**
     * One of `active`, `pending`, `syncing`, `error`, `paused`, `disabled`.
     *
     * `pending` and `syncing` are the two halves of a sync in flight: `pending`
     * is written as the sync is handed to the queue, `syncing` when a worker
     * takes the lock. The split exists because the queue depth between them is
     * unbounded — without `pending` the row is indistinguishable from idle for
     * as long as the hand-off takes, which is what forced readers to guess from
     * `created_at`. A row left `pending` past the lock TTL is reclaimed by the
     * scheduler, which is the only thing that ever observes a lost hand-off.
     */
    status: text('status').notNull().default('active'),
    lastSyncAt: timestamp('last_sync_at'),
    lastSyncError: text('last_sync_error'),
    lastSyncDocCount: integer('last_sync_doc_count'),
    /** Durable content-listing progress; contains cursors and counters, never credentials. */
    listingCheckpoint: jsonb('listing_checkpoint').$type<Record<string, unknown>>(),
    /** Member account enumeration resumes independently of the content listing. */
    directoryCheckpoint: jsonb('directory_checkpoint').$type<Record<string, unknown>>(),
    /** Millisecond precision for the same round-trip reason as `next_member_sync_at`. */
    nextSyncAt: timestamp('next_sync_at', { precision: 3 }),
    nextDirectorySyncAt: timestamp('next_directory_sync_at').notNull().defaultNow(),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    /**
     * Identifies the sync run that currently holds this connector's lock.
     *
     * `status = 'syncing'` only says *a* run holds it. After the scheduler
     * reclaims a stale lock and dispatches a replacement, the original run would
     * still see `syncing` and overwrite the replacement's state. Terminal writes
     * match this token so a run can prove the lock is still *its own*.
     */
    syncLockToken: text('sync_lock_token'),
    /**
     * When the run holding this connector's lock last proved it was alive.
     *
     * Split off `updated_at`, which the stale-lock reaper used to read as a
     * lease. `updated_at` is the row's modification time, so every unrelated
     * write — a config edit, a status change — renewed the lease of a wedged
     * run and pushed its recovery out by another full TTL. Only lock
     * acquisition and the heartbeat write this column; both terminal helpers
     * clear it alongside `sync_lock_token`.
     *
     * NULL on a row locked before this column existed, and on any future writer
     * that forgets it, so every reader compares `COALESCE(lease, updated_at)`
     * rather than the lease alone — a `lease <= cutoff` test is NULL-false and
     * would make such a row permanently unreclaimable.
     */
    syncLockLeaseAt: timestamp('sync_lock_lease_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    archivedAt: timestamp('archived_at'),
    deletedAt: timestamp('deleted_at'),
    /**
     * Set when the connector is removed but its documents are kept. The connector stops syncing
     * and leaves every management surface at once, while its documents stay readable; a
     * background job releases them as standalone entries in bounded pages and then deletes the
     * row. Releasing a document rewrites every search projection row of it, so the release
     * cannot run inside the removal request.
     */
    detachedAt: timestamp('detached_at'),
    /**
     * Storage admitted and charged when the connector was detached but not yet matched by a released
     * document. Each released page consumes its bytes; whatever remains when the row is deleted, such
     * as a document deleted before its release, is settled then. Billing recomputations count it
     * alongside standalone documents, since the workspace ledger already includes it.
     */
    detachReservedBytes: bigint('detach_reserved_bytes', { mode: 'number' }).notNull().default(0),
    /**
     * Set with `detached_at` when the organization's retention policy keeps a disconnected
     * connector restorable. Until then its documents stay attached but hidden from every read;
     * a restore clears both, and once it passes the documents are deleted with the connector.
     */
    restorableUntil: timestamp('restorable_until', { precision: 3 }),
  },
  (table) => ({
    knowledgeBaseIdIdx: index('kc_knowledge_base_id_idx').on(table.knowledgeBaseId),
    /** The expiry sweep's due scan; partial so connectors that are not restorable cost nothing. */
    restorableUntilPartialIdx: index('kc_restorable_until_partial_idx')
      .on(table.restorableUntil)
      .where(sql`${table.restorableUntil} IS NOT NULL`)
      .concurrently(),
    statusNextSyncIdx: index('kc_status_next_sync_idx').on(table.status, table.nextSyncAt),
    archivedAtPartialIdx: index('kc_archived_at_partial_idx')
      .on(table.archivedAt)
      .where(sql`${table.archivedAt} IS NOT NULL`),
    deletedAtPartialIdx: index('kc_deleted_at_partial_idx')
      .on(table.deletedAt)
      .where(sql`${table.deletedAt} IS NOT NULL`),
    /** Member-sync scheduler due sweep; partial so workspace-mode rows cost nothing. */
    memberSyncDueIdx: index('kc_member_sync_due_idx')
      .on(table.memberSyncStatus, table.nextMemberSyncAt)
      .where(sql`${table.accessMode} = 'members' AND ${table.deletedAt} IS NULL`),
    directorySyncDueIdx: index('kc_directory_sync_due_idx')
      .on(table.nextDirectorySyncAt, table.id)
      .where(sql`${table.accessMode} = 'admin' AND ${table.deletedAt} IS NULL`),
    accessModeCheck: check(
      'kc_access_mode_check',
      sql`${table.accessMode} IN ('workspace', 'members', 'admin')`
    ),
    memberSyncStatusCheck: check(
      'kc_member_sync_status_check',
      sql`${table.memberSyncStatus} IN ('idle', 'pending', 'running', 'error', 'disabled')`
    ),
    /** The content engine and the member engine are mutually exclusive on a connector. */
    syncLockExclusiveCheck: check(
      'kc_sync_lock_exclusive_check',
      sql`NOT (${table.syncLockToken} IS NOT NULL AND ${table.memberSyncLockToken} IS NOT NULL)`
    ),
  })
)

/** Bounded provider partitions, committed atomically with their owning connector listing checkpoint. */
export const knowledgeConnectorPartition = pgTable(
  'knowledge_connector_partition',
  {
    connectorId: text('connector_id')
      .notNull()
      .references(() => knowledgeConnector.id, { onDelete: 'cascade' }),
    partitionKey: text('partition_key').notNull(),
    generationId: text('generation_id').notNull(),
    context: jsonb('context').$type<Record<string, unknown>>().notNull(),
    cursor: text('cursor'),
    status: text('status').notNull().default('pending'),
    attempts: integer('attempts').notNull().default(0),
    retryAt: timestamp('retry_at').notNull().defaultNow(),
    lastServedAt: timestamp('last_served_at'),
    failure: jsonb('failure').$type<Record<string, unknown>>(),
    permissionCursor: text('permission_cursor'),
    permissionAttempts: integer('permission_attempts').notNull().default(0),
    permissionRetryAt: timestamp('permission_retry_at').notNull(),
    permissionLastServedAt: timestamp('permission_last_served_at'),
    permissionStartedAt: timestamp('permission_started_at'),
    permissionFailure: jsonb('permission_failure').$type<Record<string, unknown>>(),
  },
  (table) => ({
    pk: primaryKey({ name: 'kcp_pk', columns: [table.connectorId, table.partitionKey] }),
    contentDueIdx: index('kcp_content_due_idx').on(
      table.connectorId,
      table.generationId,
      table.status,
      table.retryAt,
      table.lastServedAt
    ),
    permissionDueIdx: index('kcp_permission_due_idx').on(
      table.connectorId,
      table.generationId,
      table.permissionRetryAt,
      table.permissionLastServedAt
    ),
    partitionKeyCheck: check(
      'kcp_partition_key_check',
      sql`octet_length(${table.partitionKey}) BETWEEN 1 AND 1024`
    ),
    contextCheck: check(
      'kcp_context_check',
      sql`jsonb_typeof(${table.context}) = 'object' AND octet_length(${table.context}::text) <= 16384`
    ),
    statusCheck: check(
      'kcp_status_check',
      sql`${table.status} IN ('pending', 'complete', 'blocked')`
    ),
    cursorCheck: check(
      'kcp_cursor_check',
      sql`(${table.cursor} IS NULL OR octet_length(${table.cursor}) <= 393216) AND (${table.permissionCursor} IS NULL OR octet_length(${table.permissionCursor}) <= 393216)`
    ),
    attemptsCheck: check(
      'kcp_attempts_check',
      sql`${table.attempts} >= 0 AND ${table.permissionAttempts} >= 0`
    ),
  })
)

/** Private provider configuration; metadata reads never materialize the larger normalized payload. */
export const knowledgeConnectorPermissionSnapshot = pgTable(
  'knowledge_connector_permission_snapshot',
  {
    connectorId: text('connector_id').primaryKey(),
    revision: integer('revision').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
  },
  (table) => ({
    revisionCheck: check('kcps_revision_check', sql`${table.revision} > 0`),
    connectorFk: foreignKey({
      name: 'kcps_connector_fk',
      columns: [table.connectorId],
      foreignColumns: [knowledgeConnector.id],
    }).onDelete('cascade'),
  })
)

/** Administrator-managed connector groups; provider directory crawls never write these grants. */
export const knowledgeConnectorPermissionGrant = pgTable(
  'knowledge_connector_permission_grant',
  {
    connectorId: text('connector_id').notNull(),
    groupKey: text('group_key').notNull(),
    subjectToken: text('subject_token').notNull(),
  },
  (table) => ({
    pk: primaryKey({
      name: 'kcpg_pk',
      columns: [table.connectorId, table.groupKey, table.subjectToken],
    }),
    subjectIdx: index('kcpg_subject_idx').on(table.subjectToken, table.connectorId, table.groupKey),
    snapshotFk: foreignKey({
      name: 'kcpg_snapshot_fk',
      columns: [table.connectorId],
      foreignColumns: [knowledgeConnectorPermissionSnapshot.connectorId],
    }).onDelete('cascade'),
    groupCheck: check('kcpg_group_check', sql`length(${table.groupKey}) BETWEEN 1 AND 255`),
    subjectCheck: check(
      'kcpg_subject_check',
      sql`${table.subjectToken} ~ '^u:[^[:space:]A-Z]+@[^[:space:]A-Z]+$'`
    ),
  })
)

/** Bounded permission uploads remain private until a snapshot activates their immutable generation. */
export const knowledgeConnectorPermissionImport = pgTable(
  'knowledge_connector_permission_import',
  {
    id: text('id').primaryKey(),
    connectorId: text('connector_id')
      .notNull()
      .references(() => knowledgeConnector.id, { onDelete: 'cascade' }),
    credentialBinding: text('credential_binding').notNull(),
    expectedRevision: integer('expected_revision').notNull(),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull(),
    manifest: jsonb('manifest').$type<Record<string, unknown>>().notNull(),
    partDigests: jsonb('part_digests').$type<string[]>().notNull().default([]),
    userRows: integer('user_rows').notNull().default(0),
    projectRows: integer('project_rows').notNull().default(0),
    readerCount: integer('reader_count').notNull().default(0),
    bytes: integer('bytes').notNull().default(0),
    completedRevision: integer('completed_revision'),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (table) => ({
    connectorIdx: index('kcpi_connector_idx').on(table.connectorId),
    expiresIdx: index('kcpi_expires_idx').on(table.expiresAt, table.id),
    revisionCheck: check('kcpi_revision_check', sql`${table.expectedRevision} > 0`),
  })
)

/** One canonical identity per provider user and subject within an uploaded generation. */
export const knowledgeConnectorPermissionImportIdentity = pgTable(
  'knowledge_connector_permission_import_identity',
  {
    importId: text('import_id')
      .notNull()
      .references(() => knowledgeConnectorPermissionImport.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    subjectToken: text('subject_token').notNull(),
  },
  (table) => ({
    pk: primaryKey({ name: 'kcpii_pk', columns: [table.importId, table.userId] }),
    subjectIdx: uniqueIndex('kcpii_subject_import_idx').on(table.subjectToken, table.importId),
  })
)

/** A compact group import stores one exact set of reader IDs per canonical project. */
export const knowledgeConnectorPermissionImportReaders = pgTable(
  'knowledge_connector_permission_import_readers',
  {
    importId: text('import_id')
      .notNull()
      .references(() => knowledgeConnectorPermissionImport.id, { onDelete: 'cascade' }),
    projectPath: text('project_path').notNull(),
    groupKey: text('group_key').notNull(),
    userIds: text('user_ids').array().notNull(),
  },
  (table) => ({
    pk: primaryKey({ name: 'kcpir_pk', columns: [table.importId, table.projectPath] }),
    groupIdx: uniqueIndex('kcpir_group_idx').on(table.importId, table.groupKey),
    readerIdx: index('kcpir_reader_idx').using('gin', table.userIds),
  })
)

/** Unmapped provider users stay in the snapshot but gain no access through the identity join. */
export const knowledgeConnectorPermissionImportGrant = pgTable(
  'knowledge_connector_permission_import_grant',
  {
    importId: text('import_id')
      .notNull()
      .references(() => knowledgeConnectorPermissionImport.id, { onDelete: 'cascade' }),
    projectPath: text('project_path').notNull(),
    userId: text('user_id').notNull(),
    groupKey: text('group_key'),
  },
  (table) => ({
    pk: primaryKey({
      name: 'kcpig_pk',
      columns: [table.importId, table.projectPath, table.userId],
    }),
    subjectIdx: index('kcpig_subject_idx').on(table.importId, table.userId, table.groupKey),
  })
)

/**
 * One row per (members-mode connector, member credential). Membership is
 * derived from the credential-group option on every run: `active` while the
 * managed credential is usable and the enrollment live, `suspended` otherwise
 * (needs re-auth, enrollment revoked, option disabled). Suspension drops the
 * member's token from every ACL immediately but keeps their observations, so a
 * routine scope-version bump never wipes the observation graph. A row is
 * deleted only when the credential row is gone (cascade), the option no longer
 * references it, or it has stayed suspended past the purge window.
 */
export const knowledgeConnectorMember = pgTable(
  'knowledge_connector_member',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    connectorId: text('connector_id')
      .notNull()
      .references(() => knowledgeConnector.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id')
      .notNull()
      .references(() => credential.id, { onDelete: 'cascade' }),
    /**
     * Snapshot of the member's identity token, derived from the credential
     * row by `lib/knowledge/access/tokens.ts`. Reconciliation rewrites it and
     * rematerialises the member's documents if the credential's subject
     * changes.
     */
    subjectToken: text('subject_token').notNull(),
    /** `active`, `suspended`, or `disabled`. */
    status: text('status').notNull().default('active'),
    consecutiveFailures: integer('consecutive_failures').notNull().default(0),
    /**
     * When the member is next due. NULL means "with the connector's next run":
     * a member that completed on a manual-only connector. A new member is due
     * now. An explicit time that has passed is what keeps a connector
     * re-dispatching itself.
     */
    nextAttemptAt: timestamp('next_attempt_at'),
    lastStartedAt: timestamp('last_started_at'),
    /** Last listing that was full, complete, and not suspect — the only kind that may remove observations. */
    lastCompleteListingAt: timestamp('last_complete_listing_at'),
    lastListedCount: integer('last_listed_count'),
    lastError: text('last_error'),
    /** Authorization watermark: complete nonsuspect full listing or completely drained change feed. */
    memberSyncedThrough: timestamp('member_synced_through'),
    /**
     * When every observation under the containers the source still grants this member
     * was last renewed, for connectors that grant access per container; NULL until the
     * first renewal completes.
     */
    scopeRenewedAt: timestamp('scope_renewed_at'),
    /**
     * Where an unfinished scope renewal resumes in the source's container listing,
     * and when that renewal pass began; both NULL when no pass is in progress.
     */
    scopeRenewalCursor: text('scope_renewal_cursor'),
    scopeRenewalStartedAt: timestamp('scope_renewal_started_at'),
    /**
     * Where the member's change feed resumes. Opened just before a full listing
     * and stored once that listing lands, so every later run reads the feed
     * instead of relisting; NULL when the connector has no feed or the feed
     * has to be reopened.
     */
    changeCursor: text('change_cursor'),
    /** Durable full-listing progress, separate from the provider's incremental change token. */
    listingCheckpoint: jsonb('listing_checkpoint').$type<Record<string, unknown>>(),
    suspendedAt: timestamp('suspended_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'kcm_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    organizationIdIdx: index('kcm_organization_id_idx').on(table.organizationId),
    connectorCredentialUnique: uniqueIndex('kcm_connector_credential_unique').on(
      table.connectorId,
      table.credentialId
    ),
    /** Drain-loop claim order: due first (NULL = never gated), then least recently started. */
    connectorQueueIdx: index('kcm_connector_queue_idx').on(
      table.connectorId,
      table.nextAttemptAt.asc().nullsFirst(),
      table.lastStartedAt.asc().nullsFirst()
    ),
    credentialIdx: index('kcm_credential_idx').on(table.credentialId),
    statusCheck: check(
      'kcm_status_check',
      sql`${table.status} IN ('active', 'suspended', 'disabled')`
    ),
    subjectTokenShapeCheck: check(
      'kcm_subject_token_shape_check',
      sql`${table.subjectToken} ~ '^s:[^:]+:[^:]+:.+$'`
    ),
  })
)

/**
 * "Member M's crawl returned document D." A members-mode document's ACL is
 * exactly the subject tokens of its active observers; a document with no
 * observation of any status is tombstoned and, after the purge window, hard
 * deleted.
 */
export const knowledgeDocumentObservation = pgTable(
  'knowledge_document_observation',
  {
    documentId: text('document_id')
      .notNull()
      .references(() => document.id, { onDelete: 'cascade' }),
    memberId: text('member_id')
      .notNull()
      .references(() => knowledgeConnectorMember.id, { onDelete: 'cascade' }),
    lastSeenAt: timestamp('last_seen_at').notNull().defaultNow(),
    /** Member-sync run (`knowledge_connector_member_sync_log.id`) that last asserted this observation. */
    runId: text('run_id').notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.documentId, table.memberId] }),
    /** Per-member removal after a complete listing, and the staleness sweep. */
    memberIdx: index('kdo_member_idx').on(table.memberId),
  })
)

/** Shared refresh ownership and complete-pass evidence for a workspace/provider/tenant directory. */
export const knowledgeExternalDirectory = pgTable(
  'knowledge_external_directory',
  {
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    providerId: text('provider_id').notNull(),
    tenantId: text('tenant_id').notNull(),
    syncLockToken: text('sync_lock_token'),
    syncLockLeaseAt: timestamp('sync_lock_lease_at'),
    /** A newer attempt invalidates cached completion until that whole pass succeeds. */
    lastStartedAt: timestamp('last_started_at'),
    /** Complete directory enumeration, including empty directories; independent of individual group freshness. */
    lastCompleteSyncAt: timestamp('last_complete_sync_at'),
  },
  (table) => ({
    ownerCheck: check(
      'ked_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    workspaceIdentity: uniqueIndex('ked_workspace_identity_unique').on(
      table.workspaceId,
      table.providerId,
      table.tenantId
    ),
    organizationIdentity: uniqueIndex('ked_organization_identity_unique').on(
      table.organizationId,
      table.providerId,
      table.tenantId
    ),
  })
)

/**
 * A group in an external directory, as an admin-mode crawl names it.
 *
 * Scoped by workspace, provider and tenant rather than by connector: two Drive
 * connectors over the same Google Workspace domain grant the same groups, and
 * resolving that domain's directory once per connector would multiply the
 * Admin SDK traffic by the number of knowledge bases.
 *
 * `externalGroupId` is whatever the source's permissions API names a group by —
 * a group email in Drive, a group id in Confluence — canonicalised by
 * `canonicalGroupId`, exactly as `groupToken` spells it. Keying the directory
 * by the same identifier the grant carries is what lets a token resolve to
 * membership with no lookup in between.
 */
export const knowledgeExternalGroup = pgTable(
  'knowledge_external_group',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id'),
    organizationId: text('organization_id').references(() => organization.id, {
      onDelete: 'cascade',
    }),
    /** Matches the provider segment of the `g:` token, e.g. `google-drive`. */
    providerId: text('provider_id').notNull(),
    /** The directory this group belongs to: a Workspace domain for Google, a site's cloud id for Confluence. */
    tenantId: text('tenant_id').notNull(),
    externalGroupId: text('external_group_id').notNull(),
    /**
     * When this group's membership was last enumerated in full, and the only
     * thing that decides whether it still grants access.
     *
     * A failed or partial enumeration writes nothing at all — not the
     * membership, not this column — which is what makes a transient directory
     * outage harmless. It is also why the column has to exist: without an age
     * bound, a group whose sync stopped running would keep granting forever
     * from membership nobody has checked since. A group unconfirmed for longer
     * than `EXTERNAL_GROUP_STALE_AFTER_MS` grants nothing.
     */
    lastSyncedAt: timestamp('last_synced_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    ownerCheck: check(
      'keg_owner_check',
      sql`num_nonnulls(${table.workspaceId}, ${table.organizationId}) = 1`
    ),
    organizationIdentityUnique: uniqueIndex('keg_organization_identity_unique').on(
      table.organizationId,
      table.providerId,
      table.tenantId,
      table.externalGroupId
    ),
    organizationSyncedIdx: index('keg_organization_synced_idx').on(
      table.organizationId,
      table.lastSyncedAt.asc().nullsFirst()
    ),
    /** Named explicitly: drizzle's derived name exceeds Postgres's 63-character limit and would be silently truncated. */
    workspaceFk: foreignKey({
      name: 'keg_workspace_fk',
      columns: [table.workspaceId],
      foreignColumns: [workspace.id],
    }).onDelete('cascade'),
    identityUnique: uniqueIndex('keg_identity_unique').on(
      table.workspaceId,
      table.providerId,
      table.tenantId,
      table.externalGroupId
    ),
    /** The read path's freshness filter: a workspace's groups confirmed within the staleness window. */
    workspaceSyncedIdx: index('keg_workspace_synced_idx').on(
      table.workspaceId,
      table.lastSyncedAt.asc().nullsFirst()
    ),
  })
)

/**
 * External group membership keyed by canonical identity tokens: verified
 * addresses (`u:`) or provider account identities (`s:`). Provider identities
 * preserve permissions when a directory hides email addresses. Confluence space
 * audiences may also reference native groups, whose members remain identities.
 */
export const knowledgeExternalGroupMember = pgTable(
  'knowledge_external_group_member',
  {
    groupId: text('group_id').notNull(),
    /** Includes `u:*@<domain>` for directory-wide grants; source account IDs retain their case. */
    subjectToken: text('subject_token').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.groupId, table.subjectToken] }),
    /** Named explicitly: drizzle's derived name exceeds Postgres's 63-character limit and would be silently truncated. */
    groupFk: foreignKey({
      name: 'kegm_group_fk',
      columns: [table.groupId],
      foreignColumns: [knowledgeExternalGroup.id],
    }).onDelete('cascade'),
    /** The read path: every group matching the actor's verified identities. */
    subjectTokenIdx: index('kegm_subject_token_idx').on(table.subjectToken),
  })
)

/**
 * Audit trail for members-mode runs; the content sync log is untouched. The
 * row id doubles as the run's lease token so the scheduler can tell an
 * orphaned `started` row from one a live run still holds.
 */
export const knowledgeConnectorMemberSyncLog = pgTable(
  'knowledge_connector_member_sync_log',
  {
    id: text('id').primaryKey(),
    connectorId: text('connector_id')
      .notNull()
      .references(() => knowledgeConnector.id, { onDelete: 'cascade' }),
    /** `started`, `partial`, `completed`, or `failed`. */
    status: text('status').notNull(),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
    membersClaimed: integer('members_claimed').notNull().default(0),
    membersCompleted: integer('members_completed').notNull().default(0),
    membersIncomplete: integer('members_incomplete').notNull().default(0),
    membersFailed: integer('members_failed').notNull().default(0),
    /** Null on historical runs that did not record document failure counts. */
    docsFailed: integer('docs_failed'),
    processingDispatchFailed: integer('processing_dispatch_failed'),
    docsListed: integer('docs_listed').notNull().default(0),
    docsAdded: integer('docs_added').notNull().default(0),
    docsUpdated: integer('docs_updated').notNull().default(0),
    docsUnchanged: integer('docs_unchanged').notNull().default(0),
    docsHydratedOnce: integer('docs_hydrated_once').notNull().default(0),
    observationsAdded: integer('observations_added').notNull().default(0),
    /** Observations kept fresh by per-container renewal rather than relisting. */
    observationsRenewed: integer('observations_renewed').notNull().default(0),
    observationsRemoved: integer('observations_removed').notNull().default(0),
    docsTombstoned: integer('docs_tombstoned').notNull().default(0),
    docsResurrected: integer('docs_resurrected').notNull().default(0),
    docsPurged: integer('docs_purged').notNull().default(0),
    credentialsAudited: integer('credentials_audited').notNull().default(0),
    errorMessage: text('error_message'),
    /**
     * The transient database failure class (`capacity`, `conflict`, or `connection`) that failed
     * the run; null on every other outcome and on runs logged before it was recorded. Only these
     * runs count toward the database retry streak.
     */
    databaseFailureClass: text('database_failure_class'),
  },
  (table) => ({
    connectorStartedAtIdx: index('kcmsl_connector_started_at_idx').on(
      table.connectorId,
      sql`${table.startedAt} DESC`
    ),
    /** Scheduler sweep for orphaned `started` rows; see `kcsl_started_at_partial_idx`. */
    startedPartialIdx: index('kcmsl_started_at_partial_idx')
      .on(table.startedAt)
      .where(sql`${table.status} = 'started'`),
    statusCheck: check(
      'kcmsl_status_check',
      sql`${table.status} IN ('started', 'partial', 'completed', 'failed')`
    ),
    databaseFailureClassCheck: check(
      'kcmsl_database_failure_class_check',
      sql`${table.databaseFailureClass} IN ('capacity', 'conflict', 'connection')`
    ),
  })
)

/**
 * Knowledge Connector Sync Log - audit trail for connector sync operations.
 */
export const knowledgeConnectorSyncLog = pgTable(
  'knowledge_connector_sync_log',
  {
    id: text('id').primaryKey(),
    connectorId: text('connector_id')
      .notNull()
      .references(() => knowledgeConnector.id, { onDelete: 'cascade' }),
    status: text('status').notNull(),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
    docsAdded: integer('docs_added').notNull().default(0),
    docsUpdated: integer('docs_updated').notNull().default(0),
    docsDeleted: integer('docs_deleted').notNull().default(0),
    docsUnchanged: integer('docs_unchanged').notNull().default(0),
    docsSkipped: integer('docs_skipped').notNull().default(0),
    docsFailed: integer('docs_failed').notNull().default(0),
    /** Complete listing-cycle size; per-worker counters may cover only its last page batch. */
    listedCount: integer('listed_count'),
    errorMessage: text('error_message'),
    /**
     * The transient database failure class (`capacity`, `conflict`, or `connection`) that failed
     * the run; null on every other outcome and on runs logged before it was recorded. Only these
     * runs count toward the database retry streak.
     */
    databaseFailureClass: text('database_failure_class'),
  },
  (table) => ({
    connectorStartedAtIdx: index('kcsl_connector_started_at_idx').on(
      table.connectorId,
      sql`${table.startedAt} DESC`
    ),
    /**
     * Serves the scheduler's five-minute sweep for orphaned `started` rows.
     *
     * This table is append-only and never pruned, and `connector_id` does not
     * help a scan that filters on status and age, so the sweep was a sequential
     * scan of all sync history on every tick. The predicate is partial rather
     * than a composite `(status, started_at)`: `started` rows are a vanishing
     * fraction of the table and the only ones the sweep ever reads, so indexing
     * closed history buys nothing and costs write amplification on every
     * completion.
     */
    startedPartialIdx: index('kcsl_started_at_partial_idx')
      .on(table.startedAt)
      .where(sql`${table.status} = 'started'`),
    /**
     * Serves the retention prune of closed sync history, which claims `completed` and `failed`
     * rows older than the cutoff. `started_at` is not a leading key of
     * `kcsl_connector_started_at_idx`, so that sweep read the whole index on every run. The
     * predicate matches the prune's status list exactly so the planner can prove it.
     */
    terminalStartedAtIdx: index('kcsl_terminal_started_at_idx')
      .on(table.startedAt)
      .concurrently()
      .where(sql`${table.status} IN ('completed', 'failed')`),
    databaseFailureClassCheck: check(
      'kcsl_database_failure_class_check',
      sql`${table.databaseFailureClass} IN ('capacity', 'conflict', 'connection')`
    ),
  })
)

/**
 * User-defined table definitions
 * Stores schema and metadata for custom tables created by users
 */
export const userTableDefinitions = pgTable(
  'user_table_definitions',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    folderId: text('folder_id').references(() => folder.id, { onDelete: 'set null' }),
    name: text('name').notNull(),
    description: text('description'),
    /**
     * @remarks
     * Stores the table schema definition. Example: { columns: [{ name: string, type: string, required: boolean }] }
     */
    schema: jsonb('schema').notNull(),
    /**
     * @remarks
     * Stores UI-specific metadata separate from the data schema.
     * Example: { columnWidths: { name: 200, age: 100 } }
     */
    metadata: jsonb('metadata'),
    maxRows: integer('max_rows').notNull().default(10000),
    rowCount: integer('row_count').notNull().default(0),
    /**
     * @remarks
     * Folded part of a monotonic counter: the triggers on `user_table_rows` log one
     * `user_table_row_changes` row per INSERT/DELETE statement, and one per
     * transaction when an UPDATE changes `data` or `order_key`; the fold adds their
     * count here. Keys the versioned table-snapshot cache so a stored CSV under
     * `v{rows_version}` is reused until the table mutates. Never written from
     * application code — the fold is the only writer. Read the live value through
     * `lib/table/row-changes.ts`, never this column alone.
     */
    rowsVersion: bigint('rows_version', { mode: 'number' }).notNull().default(0),
    /**
     * @remarks
     * Per-table mutation locks. Each guards one mutation verb; an admin toggles
     * them independently. Enforced at the `lib/table` service layer (see
     * `lib/table/mutation-locks.ts`), which covers every entry point — routes,
     * workflow blocks, and Mothership — since all funnel through those helpers.
     * A locked verb rejects with 423; toggling a lock requires workspace admin.
     * Append-only = update + delete locked; read-only = all four locked. These
     * are integrity controls (against accidental/agentic mutation), not
     * confidentiality controls — reads and exports are never blocked.
     */
    schemaLocked: boolean('schema_locked').notNull().default(false),
    insertLocked: boolean('insert_locked').notNull().default(false),
    updateLocked: boolean('update_locked').notNull().default(false),
    deleteLocked: boolean('delete_locked').notNull().default(false),
    archivedAt: timestamp('archived_at'),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceIdIdx: index('user_table_def_workspace_id_idx').on(table.workspaceId),
    folderIdIdx: index('user_table_def_folder_id_idx').on(table.folderId),
    /** Backs the `ON DELETE CASCADE` referential trigger on user deletion. */
    createdByIdx: index('user_table_def_created_by_idx').on(table.createdBy).concurrently(),
    workspaceNameUnique: uniqueIndex('user_table_def_workspace_name_unique')
      .on(table.workspaceId, table.name)
      .where(sql`${table.archivedAt} IS NULL`),
    archivedAtIdx: index('user_table_def_archived_at_idx').on(table.archivedAt),
    workspaceArchivedAtPartialIdx: index('user_table_def_workspace_archived_partial_idx')
      .on(table.workspaceId, table.archivedAt)
      .where(sql`${table.archivedAt} IS NOT NULL`),
  })
)

/**
 * User-defined table rows
 * Stores actual row data as JSONB for flexible schema
 */
export const userTableRows = pgTable(
  'user_table_rows',
  {
    id: text('id').primaryKey(),
    /**
     * The foreign key is `DEFERRABLE INITIALLY DEFERRED` (the `table_rows_version_at_commit`
     * migration), so a row updated twice in one transaction does not key-share the definition row
     * mid-transaction. drizzle can't express deferrability, so it lives only in the migration.
     */
    tableId: text('table_id')
      .notNull()
      .references(() => userTableDefinitions.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    data: jsonb('data').notNull(),
    position: integer('position').notNull().default(0),
    /**
     * Fractional order key (base-62 string) — the authoritative row order.
     * Nullable during the backfill window. Ordered with `id` as a deterministic
     * tiebreaker.
     *
     * Stored with `COLLATE "C"` (migration 0228) so Postgres compares it bytewise,
     * matching the fractional-indexing library's ASCII ordering. drizzle can't
     * express column collation, so push-managed databases get it from
     * `scripts/apply-dev-table-triggers.ts`.
     */
    orderKey: text('order_key'),
    secretProvenanceVersion: integer('secret_provenance_version'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  },
  (table) => ({
    /** Backs the `ON DELETE SET NULL` referential trigger on user deletion. */
    createdByIdx: index('user_table_rows_created_by_idx')
      .on(table.createdBy)
      .where(sql`${table.createdBy} IS NOT NULL`)
      .concurrently(),
    /**
     * Tenant-scoped containment index (requires the `btree_gin` extension,
     * created in migration 0232). A plain GIN on `data` matches `@>` candidates
     * across every tenant sharing this relation — a hot value in someone else's
     * table inflates everyone's scans (measured 1.07M candidates fetched for a
     * 33k-row match). Leading with `table_id` intersects inside the index, and
     * `jsonb_path_ops` indexes only containment paths: rare-equality probe
     * 326ms → 17ms, and the index is smaller than the one it replaces.
     * `fastupdate` is off so row writes never stall on a foreground merge of
     * every other writer's pending entries.
     */
    dataGinIdx: index('user_table_rows_tenant_data_gin_idx')
      .using('gin', table.tableId, sql`${table.data} jsonb_path_ops`)
      .with({ fastupdate: 'off' }),
    workspaceTableIdx: index('user_table_rows_workspace_table_idx').on(
      table.workspaceId,
      table.tableId
    ),
    tablePositionIdx: index('user_table_rows_table_position_idx').on(table.tableId, table.position),
    tableOrderKeyIdx: index('user_table_rows_table_order_key_idx').on(
      table.tableId,
      table.orderKey,
      table.id
    ),
    tableCreatedIdIdx: index('user_table_rows_table_created_id_idx').on(
      table.tableId,
      table.createdAt,
      table.id
    ),
    /**
     * Keyset pagination by id within one table (the delete-job worker's page walk). Without it
     * the planner scans the global pkey in id order, filtering out every other table's rows —
     * O(all rows) per page.
     */
    tableIdIdIdx: index('user_table_rows_table_id_id_idx').on(table.tableId, table.id),
  })
)

/**
 * Append-only log of row mutations not yet folded into `user_table_definitions`. A table's current
 * `row_count` is the stored count plus the sum of its `row_delta`s, and its current `rows_version` is
 * the stored version plus its number of log rows, read in one statement (see
 * `lib/table/row-changes.ts`). Writers only insert here, so no row write waits on the shared
 * definition row; a background fold moves each table's rows into the definition row and deletes
 * them in one transaction.
 */
export const userTableRowChanges = pgTable(
  'user_table_row_changes',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    tableId: text('table_id')
      .notNull()
      .references(() => userTableDefinitions.id, { onDelete: 'cascade' }),
    /** `+n` for an insert, `-n` for a delete, `0` for an update of row content or order. */
    rowDelta: integer('row_delta').notNull(),
  },
  (table) => ({
    tableIdIdx: index('user_table_row_changes_table_id_idx').on(table.tableId),
  })
)

/**
 * Encrypted secret provenance for a table row's current JSONB payload.
 * The sidecar is bound to `user_table_rows.updated_at`; a missing or stale
 * sidecar on a tracked row is treated as unknown at model re-entry.
 */
export const userTableRowSecretProvenance = pgTable(
  'user_table_row_secret_provenance',
  {
    rowId: text('row_id')
      .primaryKey()
      .references(() => userTableRows.id, { onDelete: 'cascade' }),
    contentUpdatedAt: timestamp('content_updated_at').notNull(),
    status: text('status').notNull(),
    entries: jsonb('entries').$type<TableRowSecretProvenanceEntry[]>().notNull().default([]),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    statusCheck: check(
      'user_table_row_secret_provenance_status_check',
      sql`${table.status} IN ('exact', 'unknown')`
    ),
  })
)

/**
 * Saved views for a user-defined table — a named filter + sort + column layout.
 * Workspace-shared: anyone who can read the table sees every view, and `write` is
 * required to create, update, or delete one. New tables are seeded with one default
 * view; legacy tables without one temporarily retain the built-in "All" fallback.
 *
 * A dedicated table rather than a key on `user_table_definitions.metadata`: that
 * column is written read-modify-write with a shallow merge, so a stale snapshot
 * from any concurrent column resize would silently drop a view saved in between.
 * Per-view rows make each save an independent insert.
 */
export const tableViews = pgTable(
  'table_views',
  {
    id: text('id').primaryKey(),
    tableId: text('table_id')
      .notNull()
      .references(() => userTableDefinitions.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /**
     * @remarks
     * `TableViewConfig` — `{ filter, sort, hiddenColumns, columnOrder, columnWidths,
     * pinnedColumns }`. Every column reference is keyed by stable column id, so a
     * rename never touches a saved view; ids of deleted columns are pruned on read.
     */
    config: jsonb('config').notNull().default('{}'),
    isDefault: boolean('is_default').notNull().default(false),
    /**
     * Nullable with `set null` rather than the `cascade` used for table ownership:
     * a view is workspace-shared, so it must outlive the member who created it.
     */
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    tableCreatedIdx: index('table_views_table_created_idx').on(table.tableId, table.createdAt),
    /** Covers workspace-scoped hydration without scanning every saved view. */
    workspaceCreatedIdx: index('table_views_workspace_created_idx').on(
      table.workspaceId,
      table.createdAt,
      table.id
    ),
    /** At most one default view per table, enforced in the DB. */
    defaultViewUnique: uniqueIndex('table_views_table_default_unique')
      .on(table.tableId)
      .where(sql`is_default = true`),
  })
)

/**
 * Background data-mutation jobs on a user table (CSV import, bulk filtered delete). One row per
 * job. A detached worker streams progress into `rows_processed` and flips `status` to a terminal
 * state; cancel flips `status` to `'canceled'` and the worker bails at its next ownership check.
 *
 * The partial-unique index on `table_id WHERE status = 'running'` is the concurrency gate: at most
 * one running job per table, so a second import, or an import + delete, can't write into the same
 * table at once. Distinct from `table_run_dispatches` — that fans workflow runs across rows via
 * trigger.dev; this mutates row data directly.
 */
export const tableJobs = pgTable(
  'table_jobs',
  {
    id: text('id').primaryKey(),
    tableId: text('table_id')
      .notNull()
      .references(() => userTableDefinitions.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    /** `'import'` | `'delete'`. */
    type: text('type').notNull(),
    /** `'running'` → `'ready'` | `'failed'` | `'canceled'`. */
    status: text('status').notNull().default('running'),
    /** Type-specific descriptor (e.g. delete filter/exclusions). Nullable; reserved for future
     *  resumability — today's workers carry their payload in-process via `runDetached`. */
    payload: jsonb('payload'),
    rowsProcessed: integer('rows_processed').notNull().default(0),
    error: text('error'),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    completedAt: timestamp('completed_at'),
  },
  (table) => ({
    /** One running write-job (import/delete/backfill) per table. Exports are read-only and
     *  excluded, so they can run alongside any other job. */
    oneActivePerTable: uniqueIndex('table_jobs_one_active_per_table')
      .on(table.tableId)
      .where(sql`${table.status} = 'running' AND ${table.type} <> 'export'`),
    watchdogIdx: index('table_jobs_watchdog_idx').on(table.status, table.updatedAt),
    tableStartedIdx: index('table_jobs_table_started_idx').on(table.tableId, table.startedAt),
  })
)

/**
 * Per-row workflow-group execution state. One row per (rowId, groupId) — the
 * group's run metadata (status, executionId, jobId, blockErrors, etc.) for
 * one row of one user-defined table.
 *
 * Lives in a sidecar table (not a JSONB column on `user_table_rows`) so the
 * dispatcher and "X running" counter can hit `(table_id, status)` and
 * `(table_id, group_id)` indexes directly instead of walking JSONB blobs, and
 * so each cell-write rewrites only its own row instead of the whole
 * executions object on the parent row tuple.
 */
export const tableRowExecutions = pgTable(
  'table_row_executions',
  {
    tableId: text('table_id')
      .notNull()
      .references(() => userTableDefinitions.id, { onDelete: 'cascade' }),
    rowId: text('row_id')
      .notNull()
      .references(() => userTableRows.id, { onDelete: 'cascade' }),
    groupId: text('group_id').notNull(),
    status: text('status').notNull(),
    executionId: text('execution_id'),
    jobId: text('job_id'),
    workflowId: text('workflow_id').notNull(),
    error: text('error'),
    runningBlockIds: text('running_block_ids')
      .array()
      .notNull()
      .default(sql`'{}'::text[]`),
    blockErrors: jsonb('block_errors').notNull().default({}),
    cancelledAt: timestamp('cancelled_at'),
    /**
     * Person whose permission group gates this cell's tools, persisted with the
     * dispatcher's `pending` pre-stamp.
     *
     * The stamp and the worker that runs it are not the same run: a cell task
     * that finds the row's cascade lock held bails, and the lock owner drains
     * the marker itself. That owner belongs to whatever dispatch queued IT, so
     * without the subject on the marker the drained cell would run under the
     * wrong person's group — or under none, when the owner is an actorless
     * auto-fire. Read only while the marker is unclaimed (`pending` with a null
     * `execution_id`); later writes on the same cell carry no subject and null
     * it, which is why nothing reads it after pickup.
     *
     * `ON DELETE SET NULL`, matching `table_run_dispatches`: a deleted person's
     * runs are stopped by that table's cancel, not held open by this reference.
     */
    capabilityGovernedUserId: text('capability_governed_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    /** Whether that person's access grants count for the run: their own write, never a stand-in's. */
    capabilityGovernedHoldsGrants: boolean('capability_governed_holds_grants')
      .notNull()
      .default(false),
    /**
     * Enrichment cascade breakdown (provider outcomes, cost, timing) for
     * `enrichment`-type groups. Null for workflow groups and pre-feature runs.
     * Deliberately excluded from the hot grid read (`loadExecutionsByRow`) — read
     * on demand for the enrichment details panel.
     */
    enrichmentDetails: jsonb('enrichment_details'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.rowId, table.groupId] }),
    tableStatusInFlightIdx: index('table_row_executions_table_status_idx')
      .on(table.tableId, table.status)
      .where(sql`${table.status} IN ('queued', 'running', 'pending')`),
    executionIdIdx: index('table_row_executions_execution_id_idx')
      .on(table.executionId)
      .where(sql`${table.executionId} IS NOT NULL`),
    tableGroupIdx: index('table_row_executions_table_group_idx').on(table.tableId, table.groupId),
  })
)

/**
 * One row per "Run column / Run row / Run all rows" gesture on a user table.
 * The dispatcher task walks the table in row-position windows, advancing
 * `cursor` as it enqueues cells into trigger.dev. Cancel flips `status` to
 * `'cancelled'` in one write; the dispatcher bails at the next iteration and
 * a bulk-SQL cell-cancel sweep neuters anything still in trigger.dev's queue
 * (workers no-op on pickup via the cancel-sticky guard).
 */
export const tableRunDispatches = pgTable(
  'table_run_dispatches',
  {
    id: text('id').primaryKey(),
    tableId: text('table_id')
      .notNull()
      .references(() => userTableDefinitions.id, { onDelete: 'cascade' }),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    requestId: text('request_id').notNull(),
    /** `'all'` re-runs completed cells; `'incomplete'` skips them. */
    mode: text('mode').notNull(),
    /** `{ groupIds: string[], rowIds?: string[] }` — the run's scope. */
    scope: jsonb('scope').notNull(),
    /** `pending` → `dispatching` → `complete` | `cancelled`. */
    status: text('status').notNull().default('pending'),
    /** Highest `user_table_rows.position` we've already enqueued cells for. */
    cursor: integer('cursor').notNull().default(0),
    /** Optional cap on how much work the dispatch does before completing.
     *  `{ type: 'rows', max: number }` today; the discriminated shape lets
     *  future caps (cells, cost, duration) extend without a schema change.
     *  Null = unbounded (process every row in scope). */
    limit: jsonb('limit'),
    /** Units of `limit.type` already consumed (eligible rows dispatched, for
     *  `type: 'rows'`). Mutable counter the dispatcher advances per window so
     *  the budget survives across the checkpointed waits between windows. */
    processedCount: integer('processed_count').notNull().default(0),
    /** When true, eligibility bypasses `autoRun: false` skip and treats
     *  terminal states as re-runnable. Auto-fire paths (row inserts,
     *  CSV import, addWorkflowGroup) set this to false so the dispatch
     *  honors the autoRun toggle. */
    isManualRun: boolean('is_manual_run').notNull().default(true),
    /** User who triggered the run, for per-member usage attribution. Null for
     *  auto-fire (row insert/update, CSV import) with no human initiator —
     *  those fall back to the workspace billed account. */
    triggeredByUserId: text('triggered_by_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    /** The person whose permission group governs what this run's cells may do.
     *  Distinct from `triggered_by_user_id`, which is an *attribution* and
     *  substitutes the workspace billed account when the credential names no
     *  human — right for a meter, wrong for a gate, since it would run a
     *  bystander's tool denylist against an actorless request. Null when the
     *  run has no acting person (workspace API key, schedule, auto-fire), which
     *  means no per-tool gate applies. Producers set it explicitly, `null`
     *  included: it is required on every dispatch input precisely so a new one
     *  cannot inherit the attribution by omission.
     *
     *  `set null` on delete, paired with a cancel of this account's non-terminal
     *  dispatches inside `deleteUserAccount`. Nulling alone would be a silent
     *  un-gate — the worker cannot tell a subject erased by deletion from one
     *  that was never there — and `restrict` would block account deletion behind
     *  background work. Going terminal first makes the nulled row unreachable. */
    capabilityGovernedUserId: text('capability_governed_user_id').references(() => user.id, {
      onDelete: 'set null',
    }),
    /** Whether that person's access grants count for the run: their own write, never a stand-in's. */
    capabilityGovernedHoldsGrants: boolean('capability_governed_holds_grants')
      .notNull()
      .default(false),
    requestedAt: timestamp('requested_at').notNull().defaultNow(),
    /** Last time the dispatcher loop made progress on this dispatch. Stamped by
     *  the same per-window writes that advance `cursor` and `processed_count`,
     *  so it means "a holder is alive" rather than "this started a while ago" —
     *  the distinction the cleanup sweep needs, since `requested_at` never moves
     *  and a legitimately long dispatch would otherwise be reclaimed under a
     *  live holder. Null on rows written before this column existed; the sweep
     *  reads `COALESCE(heartbeat_at, requested_at)` so those stay reclaimable. */
    heartbeatAt: timestamp('heartbeat_at'),
    completedAt: timestamp('completed_at'),
    cancelledAt: timestamp('cancelled_at'),
  },
  (table) => ({
    activeIdx: index('table_run_dispatches_active_idx').on(table.tableId, table.status),
    watchdogIdx: index('table_run_dispatches_watchdog_idx').on(table.status, table.requestedAt),
    /** Account deletion cancels every still-active dispatch the departing
     *  account governs, and that is the only query keyed on the subject. The
     *  other two indexes lead with `table_id` / `status`, so without this one
     *  the deletion scans every active dispatch in the deployment while holding
     *  its transaction open. Partial on the two live statuses: a terminal row is
     *  never a cancellation target, and dispatch history is what grows. */
    governedActiveIdx: index('table_run_dispatches_governed_active_idx')
      .on(table.capabilityGovernedUserId, table.status)
      .where(sql`${table.status} IN ('pending', 'dispatching')`),
  })
)

export const mothershipInboxAllowedSender = pgTable(
  'mothership_inbox_allowed_sender',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    label: text('label'),
    addedBy: text('added_by')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    wsEmailIdx: uniqueIndex('inbox_sender_ws_email_idx').on(table.workspaceId, table.email),
  })
)

export const mothershipInboxTask = pgTable(
  'mothership_inbox_task',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    fromEmail: text('from_email').notNull(),
    /** Whether the receiving provider authenticated `fromEmail`'s domain (SPF, DKIM, or DMARC). */
    senderAuthenticated: boolean('sender_authenticated').notNull().default(false),
    fromName: text('from_name'),
    subject: text('subject').notNull(),
    bodyPreview: text('body_preview'),
    bodyText: text('body_text'),
    bodyHtml: text('body_html'),
    emailMessageId: text('email_message_id'),
    inReplyTo: text('in_reply_to'),
    responseMessageId: text('response_message_id'),
    agentmailMessageId: text('agentmail_message_id'),
    status: text('status').notNull().default('received'),
    chatId: uuid('chat_id').references(() => copilotChats.id, { onDelete: 'set null' }),
    triggerJobId: text('trigger_job_id'),
    resultSummary: text('result_summary'),
    errorMessage: text('error_message'),
    rejectionReason: text('rejection_reason'),
    hasAttachments: boolean('has_attachments').notNull().default(false),
    ccRecipients: text('cc_recipients'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    processingStartedAt: timestamp('processing_started_at'),
    completedAt: timestamp('completed_at'),
  },
  (table) => ({
    wsCreatedAtIdx: index('inbox_task_ws_created_at_idx').on(table.workspaceId, table.createdAt),
    wsStatusIdx: index('inbox_task_ws_status_idx').on(table.workspaceId, table.status),
    responseMsgIdIdx: index('inbox_task_response_msg_id_idx').on(table.responseMessageId),
    /** A redelivered email is dropped by this, not by the route's read before it inserts. */
    wsEmailMsgIdUnique: uniqueIndex('inbox_task_ws_email_msg_id_unique').on(
      table.workspaceId,
      table.emailMessageId
    ),
    chatIdIdx: index('inbox_task_chat_id_idx').on(table.chatId),
  })
)

export const mothershipInboxWebhook = pgTable('mothership_inbox_webhook', {
  id: text('id').primaryKey(),
  workspaceId: text('workspace_id')
    .notNull()
    .unique()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  webhookId: text('webhook_id').notNull(),
  /** The AgentMail signing secret, sealed at rest. */
  secret: sealedText('mothership_inbox_webhook', 'secret').notNull(),
  createdAt: timestamp('created_at').notNull().defaultNow(),
})

export const dataDrainSourceEnum = pgEnum('data_drain_source', [
  'workflow_logs',
  'job_logs',
  'audit_logs',
  'copilot_chats',
  'copilot_runs',
])

export type DataDrainSource = (typeof dataDrainSourceEnum.enumValues)[number]

export const dataDrainDestinationEnum = pgEnum('data_drain_destination', [
  's3',
  'gcs',
  'azure_blob',
  'sentinel',
  'datadog',
  'splunk',
  'bigquery',
  'snowflake',
  'webhook',
])

export type DataDrainDestination = (typeof dataDrainDestinationEnum.enumValues)[number]

export const dataDrainCadenceEnum = pgEnum('data_drain_cadence', [
  'every_15_minutes',
  'hourly',
  'daily',
])

export type DataDrainCadence = (typeof dataDrainCadenceEnum.enumValues)[number]

export const dataDrainRunStatusEnum = pgEnum('data_drain_run_status', [
  'running',
  'success',
  'failed',
])

export type DataDrainRunStatus = (typeof dataDrainRunStatusEnum.enumValues)[number]

export const dataDrainRunTriggerEnum = pgEnum('data_drain_run_trigger', ['cron', 'manual'])

export type DataDrainRunTrigger = (typeof dataDrainRunTriggerEnum.enumValues)[number]

export const dataDrains = pgTable(
  'data_drains',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    source: dataDrainSourceEnum('source').notNull(),
    destinationType: dataDrainDestinationEnum('destination_type').notNull(),
    /** Non-secret destination config (bucket, region, prefix, url, ...). Validated by destination registry. */
    destinationConfig: jsonb('destination_config').$type<Record<string, unknown>>().notNull(),
    /** Encrypted JSON blob containing destination credentials. Never returned to clients. */
    destinationCredentials: text('destination_credentials').notNull(),
    scheduleCadence: dataDrainCadenceEnum('schedule_cadence').notNull(),
    enabled: boolean('enabled').notNull().default(true),
    /** Opaque cursor — JSON-encoded, source-defined. Advances after each acknowledged delivery checkpoint. */
    cursor: text('cursor'),
    lastRunAt: timestamp('last_run_at'),
    lastSuccessAt: timestamp('last_success_at'),
    createdBy: text('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    dueIdx: index('data_drains_due_idx').on(table.enabled, table.lastRunAt),
    orgNameUnique: uniqueIndex('data_drains_org_name_unique').on(table.organizationId, table.name),
  })
)

export const dataDrainRuns = pgTable(
  'data_drain_runs',
  {
    id: text('id').primaryKey(),
    drainId: text('drain_id')
      .notNull()
      .references(() => dataDrains.id, { onDelete: 'cascade' }),
    status: dataDrainRunStatusEnum('status').notNull(),
    trigger: dataDrainRunTriggerEnum('trigger').notNull(),
    startedAt: timestamp('started_at').notNull().defaultNow(),
    finishedAt: timestamp('finished_at'),
    rowsExported: integer('rows_exported').notNull().default(0),
    bytesWritten: bigint('bytes_written', { mode: 'number' }).notNull().default(0),
    cursorBefore: text('cursor_before'),
    cursorAfter: text('cursor_after'),
    error: text('error'),
    /** Destination-specific delivery locators for this run (e.g. S3 keys, webhook response ids). */
    locators: jsonb('locators')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
  },
  (table) => ({
    drainStartedIdx: index('data_drain_runs_drain_started_idx').on(table.drainId, table.startedAt),
  })
)

export const sandboxLanguageEnum = pgEnum('sandbox_language', ['javascript', 'python'])

export type SandboxLanguageValue = (typeof sandboxLanguageEnum.enumValues)[number]

export const sandboxImageStatusEnum = pgEnum('sandbox_image_status', [
  'pending',
  'building',
  'ready',
  'failed',
])

export type SandboxImageStatusValue = (typeof sandboxImageStatusEnum.enumValues)[number]

/**
 * A workspace's named library of dependency sets. Provider-agnostic: the same
 * row drives a prebuilt E2B template and a Daytona runtime install, and only the
 * materialization step differs. `specHash` is the content address shared with
 * `sandboxImage`, so editing dependencies points the sandbox at a new build
 * while the old one stays valid for in-flight executions.
 */
export const workspaceSandbox = pgTable(
  'workspace_sandbox',
  {
    id: text('id').primaryKey(),
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    language: sandboxLanguageEnum('language').notNull(),
    dependencies: jsonb('dependencies')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    cliTools: jsonb('cli_tools')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    systemPackages: jsonb('system_packages')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    specHash: text('spec_hash').notNull(),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceNameUnique: uniqueIndex('workspace_sandbox_workspace_name_unique').on(
      table.workspaceId,
      table.name
    ),
    specHashIdx: index('workspace_sandbox_spec_hash_idx').on(table.specHash),
  })
)

/**
 * Build registry for the prebuilt strategy, keyed by content address so two
 * workspaces declaring the same dependency set share one build. Never written
 * under a runtime-strategy provider.
 */
export const sandboxImage = pgTable(
  'sandbox_image',
  {
    id: text('id').primaryKey(),
    provider: text('provider').notNull(),
    specHash: text('spec_hash').notNull(),
    spec: jsonb('spec').notNull(),
    status: sandboxImageStatusEnum('status').notNull().default('pending'),
    /** Passed to the provider at create time once `status` is `ready`. */
    imageRef: text('image_ref'),
    /** Provider-side image identifier, when it differs from `imageRef`. */
    providerImageId: text('provider_image_id'),
    buildId: text('build_id'),
    /** Monotonic target release for this provider materialization; legacy rows are generation 0. */
    materializationGeneration: bigint('materialization_generation', { mode: 'number' }),
    /** Classified taxonomy code; see lib/execution/remote-sandbox/build-errors.ts. */
    errorCode: text('error_code'),
    /** User-facing copy rendered from the code at classification time. */
    errorMessage: text('error_message'),
    /** Installer log tail, shown behind a disclosure. */
    errorDetail: text('error_detail'),
    lastUsedAt: timestamp('last_used_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    providerSpecUnique: uniqueIndex('sandbox_image_provider_spec_unique').on(
      table.provider,
      table.specHash
    ),
    statusIdx: index('sandbox_image_status_idx').on(table.status),
    lastUsedIdx: index('sandbox_image_last_used_idx').on(table.lastUsedAt),
  })
)

/** Operations a SCIM bearer credential is allowed to perform. */
export type ScimScope = 'users:read' | 'users:write' | 'groups:read' | 'groups:write'

export const SCIM_SCOPES: readonly ScimScope[] = [
  'users:read',
  'users:write',
  'groups:read',
  'groups:write',
]

/** What a directory group can map to: access to a workspace, or an organization role. */
export type ScimTargetKind = 'workspace' | 'org_role'

/** Administrator-controlled behavior of one organization's SCIM connection. */
export interface ScimConnectionSettings {
  /**
   * Refuse manual invitations, workspace grants, and role edits for users the
   * identity provider manages; removals stay possible so an administrator can
   * always act in an emergency. Out-of-band edits desync the directory, so this
   * defaults to on for a new connection and an owner may turn it off.
   */
  lockManualMembership?: boolean
  /**
   * Turn off SSO just-in-time provisioning while the connection is active, so
   * the directory is the only way into the organization.
   */
  disableJit?: boolean
  /** The class a member the directory provisions joins with; `platform` when unset. */
  defaultSeatClass?: MemberSeatClass
}

/** One email address as the identity provider supplied it. */
export interface ScimUserEmail {
  value: string
  type?: string
  primary: boolean
}

/**
 * The last User resource a connection sent, canonicalized. Stored whole so a
 * `GET` returns what the provider wrote and a `PATCH` applies to the provider's
 * own view rather than to a lossy projection of it.
 */
export interface ScimUserAttributes {
  userName: string
  externalId?: string
  active: boolean
  displayName?: string
  /** Older records synthesized displayName; unmarked records retain formatted-name account projection. */
  displayNameSource?: 'provider'
  name: {
    formatted: string
    givenName?: string
    familyName?: string
  }
  emails: ScimUserEmail[]
  enterprise?: {
    department?: string
    employeeNumber?: string
    costCenter?: string
    division?: string
    organization?: string
    manager?: { value?: string; displayName?: string }
  }
  /** Attributes Sim does not model, preserved so responses round-trip them. */
  extra?: Record<string, unknown>
}

/**
 * One directory-provisioning connection per organization.
 *
 * The bearer credential an identity provider presents resolves to this row, and
 * that row is the entire authorization scope: no SCIM request names an
 * organization, so no request can reach another tenant's users.
 */
export const scimConnection = pgTable(
  'scim_connection',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** `active` or `disabled`. Disabling refuses every credential immediately. */
    status: text('status').notNull().default('active'),
    settings: jsonb('settings').$type<ScimConnectionSettings>().notNull().default({}),
    lastRequestAt: timestamp('last_request_at'),
    /** Reconcile-job lease, in the shape the connector member sync already uses. */
    reconcileLockToken: text('reconcile_lock_token'),
    reconcileLeaseAt: timestamp('reconcile_lease_at'),
    reconciledAt: timestamp('reconciled_at'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    organizationUnique: uniqueIndex('scim_connection_organization_unique').on(table.organizationId),
    reconcileDueIdx: index('scim_connection_reconcile_due_idx').on(table.reconciledAt),
  })
)

/**
 * A bearer credential for one connection.
 *
 * Only the SHA-256 digest is stored, so a database read cannot recover a live
 * token. Two credentials may be active at once, which is what lets an
 * administrator rotate without a window where the directory cannot authenticate.
 */
export const scimCredential = pgTable(
  'scim_credential',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => scimConnection.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    /** Leading characters of the token, for identifying it in the settings list. */
    tokenPrefix: text('token_prefix').notNull(),
    scopes: jsonb('scopes').$type<ScimScope[]>().notNull(),
    expiresAt: timestamp('expires_at'),
    revokedAt: timestamp('revoked_at'),
    revokedBy: text('revoked_by').references(() => user.id, { onDelete: 'set null' }),
    lastUsedAt: timestamp('last_used_at'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    tokenHashUnique: uniqueIndex('scim_credential_token_hash_unique').on(table.tokenHash),
    connectionIdx: index('scim_credential_connection_idx').on(table.connectionId),
  })
)

/**
 * The User resource one connection provisioned, and its link to a Sim account.
 *
 * `id` is the SCIM resource id the provider stores and addresses; it is never a
 * Sim user id, so a provider cannot reach an account it did not provision by
 * guessing one.
 */
export const scimUser = pgTable(
  'scim_user',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => scimConnection.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    externalId: text('external_id'),
    /** Lower-cased `userName`; the uniqueness and lookup key within a connection. */
    userName: text('user_name').notNull(),
    active: boolean('active').notNull().default(true),
    attributes: jsonb('attributes').$type<ScimUserAttributes>().notNull(),
    /**
     * Stable ascending sort key for pagination. A provider pages with
     * `startIndex`, so the order must not shift between pages the way
     * `created_at` alone can when rows share a timestamp.
     */
    orderKey: text('order_key').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    connectionUserUnique: uniqueIndex('scim_user_connection_user_unique').on(
      table.connectionId,
      table.userId
    ),
    connectionUserNameUnique: uniqueIndex('scim_user_connection_user_name_unique').on(
      table.connectionId,
      table.userName
    ),
    connectionExternalIdUnique: uniqueIndex('scim_user_connection_external_id_unique')
      .on(table.connectionId, table.externalId)
      .where(sql`external_id is not null`),
    connectionOrderIdx: index('scim_user_connection_order_idx').on(
      table.connectionId,
      table.orderKey
    ),
    userIdx: index('scim_user_user_idx').on(table.userId),
  })
)

/**
 * Remembers which Sim account a deleted external identity belonged to.
 *
 * Directories delete and recreate a person for an ordinary rename or rehire. The
 * tombstone makes the recreated resource relink to the same account instead of
 * creating a second one, which is what would otherwise strand the original.
 */
export const scimUserTombstone = pgTable(
  'scim_user_tombstone',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => scimConnection.id, { onDelete: 'cascade' }),
    externalId: text('external_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    deletedAt: timestamp('deleted_at').notNull().defaultNow(),
  },
  (table) => ({
    connectionExternalIdUnique: uniqueIndex('scim_user_tombstone_connection_external_id_unique').on(
      table.connectionId,
      table.externalId
    ),
    userIdx: index('scim_user_tombstone_user_idx').on(table.userId),
  })
)

/** A Group resource one connection provisioned. */
export const scimGroup = pgTable(
  'scim_group',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => scimConnection.id, { onDelete: 'cascade' }),
    externalId: text('external_id'),
    displayName: text('display_name').notNull(),
    /**
     * Lower-cased `displayName`. Uniqueness is case-insensitive because
     * Microsoft Entra treats a group name as its match key and will otherwise
     * create a duplicate whose only difference is capitalization.
     */
    displayNameKey: text('display_name_key').notNull(),
    orderKey: text('order_key').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    connectionDisplayNameUnique: uniqueIndex('scim_group_connection_display_name_unique').on(
      table.connectionId,
      table.displayNameKey
    ),
    connectionExternalIdUnique: uniqueIndex('scim_group_connection_external_id_unique')
      .on(table.connectionId, table.externalId)
      .where(sql`external_id is not null`),
    connectionOrderIdx: index('scim_group_connection_order_idx').on(
      table.connectionId,
      table.orderKey
    ),
  })
)

/** Membership of a provisioned group. */
export const scimGroupMember = pgTable(
  'scim_group_member',
  {
    id: text('id').primaryKey(),
    groupId: text('group_id')
      .notNull()
      .references(() => scimGroup.id, { onDelete: 'cascade' }),
    scimUserId: text('scim_user_id')
      .notNull()
      .references(() => scimUser.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    groupUserUnique: uniqueIndex('scim_group_member_group_user_unique').on(
      table.groupId,
      table.scimUserId
    ),
    scimUserIdx: index('scim_group_member_scim_user_idx').on(table.scimUserId),
  })
)

/**
 * What a directory group means inside Sim, as an administrator configured it.
 *
 * A group may carry several mappings: one or more workspaces and the
 * organization admin role are independent targets.
 */
export const scimGroupMapping = pgTable(
  'scim_group_mapping',
  {
    id: text('id').primaryKey(),
    groupId: text('group_id')
      .notNull()
      .references(() => scimGroup.id, { onDelete: 'cascade' }),
    targetKind: text('target_kind').$type<ScimTargetKind>().notNull(),
    workspaceId: text('workspace_id').references(() => workspace.id, { onDelete: 'cascade' }),
    /** Permission granted on `workspaceId`, for workspace targets. */
    permissionType: permissionTypeEnum('permission_type'),
    /** Organization role granted, for `org_role` targets. Only `admin` is accepted. */
    role: text('role'),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    workspaceIdx: index('scim_group_mapping_workspace_idx').on(table.workspaceId),
    /**
     * One mapping per group and target. `coalesce` collapses the two mutually
     * exclusive target columns into the single value that identifies the target,
     * so a group cannot carry the same workspace twice at two permissions.
     */
    groupTargetUnique: uniqueIndex('scim_group_mapping_target_unique').on(
      table.groupId,
      table.targetKind,
      sql`coalesce(${table.workspaceId}, ${table.role})`
    ),
    /** Exactly the columns belonging to `target_kind` are populated. */
    targetShape: check(
      'scim_group_mapping_target_check',
      sql`(
        (${table.targetKind} = 'workspace' AND ${table.workspaceId} IS NOT NULL AND ${table.permissionType} IS NOT NULL AND ${table.role} IS NULL)
        OR (${table.targetKind} = 'org_role' AND ${table.role} IS NOT NULL AND ${table.workspaceId} IS NULL AND ${table.permissionType} IS NULL)
      )`
    ),
  })
)

/**
 * Provenance for every access SCIM granted.
 *
 * Without it, withdrawing a group's access could not tell an access the
 * directory granted from one a workspace administrator granted by hand, and a
 * routine group change would revoke the administrator's work.
 */
export const scimProjectionGrant = pgTable(
  'scim_projection_grant',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => scimConnection.id, { onDelete: 'cascade' }),
    scimUserId: text('scim_user_id')
      .notNull()
      .references(() => scimUser.id, { onDelete: 'cascade' }),
    targetKind: text('target_kind').$type<ScimTargetKind>().notNull(),
    /** Workspace id, or the granted organization role. */
    targetId: text('target_id').notNull(),
    /** The permission SCIM set, so a later manual upgrade stays detectable. */
    permissionType: permissionTypeEnum('permission_type'),
    /** Manual workspace access to restore when an unlocked directory withdraws its grant. */
    baselinePermission: permissionTypeEnum('baseline_permission'),
    /**
     * `directory` when the directory created the access; `adopted` when the
     * person already held it by hand and a mapping merely covers it. Adopted
     * access is left in place when the mapping goes away, unless the directory
     * is the organization's source of truth.
     */
    origin: text('origin').notNull().default('directory'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => ({
    userTargetUnique: uniqueIndex('scim_projection_grant_user_target_unique').on(
      table.scimUserId,
      table.targetKind,
      table.targetId
    ),
    connectionIdx: index('scim_projection_grant_connection_idx').on(table.connectionId),
  })
)

/**
 * Recent provisioning requests, for the settings activity view.
 *
 * Microsoft Entra reports a failed sync without saying what it sent, so an
 * administrator debugging a connection has no other way to see the request that
 * failed. Pruned by the reconcile job.
 */
export const scimRequestLog = pgTable(
  'scim_request_log',
  {
    id: text('id').primaryKey(),
    connectionId: text('connection_id')
      .notNull()
      .references(() => scimConnection.id, { onDelete: 'cascade' }),
    credentialId: text('credential_id'),
    method: text('method').notNull(),
    /** Resource path only. Query strings can carry directory attribute values. */
    path: text('path').notNull(),
    status: integer('status').notNull(),
    scimType: text('scim_type'),
    detail: text('detail'),
    userAgent: text('user_agent'),
    durationMs: integer('duration_ms').notNull(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => ({
    connectionCreatedIdx: index('scim_request_log_connection_created_idx').on(
      table.connectionId,
      table.createdAt
    ),
  })
)

/** Provider costs outlive tool results and chat deletion until the billing owner acknowledges them. */
export const copilotServiceUsage = pgTable(
  'copilot_service_usage',
  {
    id: uuid('id').primaryKey(),
    streamId: uuid('stream_id').notNull(),
    toolCallId: text('tool_call_id').notNull(),
    service: text('service').notNull(),
    costUsd: decimal('cost_usd', { precision: 12, scale: 8 }),
    workerOrigin: text('worker_origin').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }).notNull().defaultNow(),
    attempts: integer('attempts').notNull().default(0),
    deliveredAt: timestamp('delivered_at', { withTimezone: true }),
    lastError: text('last_error'),
  },
  (t) => [
    index('copilot_service_usage_pending_idx')
      .on(t.nextAttemptAt)
      .where(sql`delivered_at IS NULL`),
  ]
)

/** Platform service credentials are deployment-bound, actorless and never own customer data. */
export const adminServiceCredential = pgTable(
  'admin_service_credential',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    audience: text('audience').notNull(),
    tokenHash: text('token_hash').notNull(),
    access: text('access', { enum: ['read', 'write'] }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    tokenHashUnique: uniqueIndex('admin_service_credential_token_hash_unique').on(table.tokenHash),
    audienceIdIdx: index('admin_service_credential_audience_id_idx').on(table.audience, table.id),
    hashCheck: check(
      'admin_service_credential_hash_check',
      sql`${table.tokenHash} ~ '^[a-f0-9]{64}$'`
    ),
    nameCheck: check(
      'admin_service_credential_name_check',
      sql`length(trim(${table.name})) BETWEEN 1 AND 120`
    ),
    expiryCheck: check(
      'admin_service_credential_expiry_check',
      sql`${table.expiresAt} > ${table.createdAt}`
    ),
    accessCheck: check(
      'admin_service_credential_access_check',
      sql`${table.access} IN ('read', 'write')`
    ),
  })
)

export const meetingStatusEnum = pgEnum('meeting_status', [
  'recording',
  'paused',
  'processing',
  'ready',
  'failed',
])

/** Who closed a meeting's latest capture. */
export const meetingEndedByEnum = pgEnum('meeting_ended_by', [
  'owner',
  'watchdog',
  'takeover',
  'access_lost',
])

/** Who gave a meeting its title. `owner` also stands for an import, and is never replaced. */
export const meetingTitleSourceEnum = pgEnum('meeting_title_source', [
  'automatic',
  'summary',
  'calendar',
  'owner',
])

export const meetingSegmentKindEnum = pgEnum('meeting_segment_kind', ['speech', 'gap'])

/** The audio a transcript line came from: the recorder's microphone, or the rest of the call. */
export const meetingTrackEnum = pgEnum('meeting_track', ['me', 'others'])

/** The calendar event a meeting is linked to, as last read from the owner's calendar. */
export interface MeetingCalendarEvent {
  provider: 'google' | 'microsoft'
  calendarId: string
  eventId: string
  /** When it was linked, which also tells one linking of an event from the next. */
  linkedAt: string
  iCalUid?: string
  recurringEventId?: string
  scheduledStart: string
  scheduledEnd: string
  /** The event's own title and invite text, for the owner's eyes only. */
  title?: string
  description?: string
  /** The address the owner is invited at, as their calendar named it. */
  ownAddress?: string
  /** What the meeting was called before the event named it, if it did. */
  replacedTitle?: {
    title: string
    titleSource: (typeof meetingTitleSourceEnum.enumValues)[number]
  }
}

export type ImportSource = (typeof IMPORT_SOURCES)[number]

/**
 * A meeting: personal to its owner, inside the organization they recorded or imported it in. An
 * imported one has an `importSource`, no recorder, and is always `ready`.
 */
export const meeting = pgTable(
  'meeting',
  {
    id: text('id').primaryKey(),
    ownerUserId: text('owner_user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    /** Defaults to `owner`, so a title whose origin was not recorded is kept. */
    titleSource: meetingTitleSourceEnum('title_source').notNull().default('owner'),
    titleSearch: tsvector('title_search').generatedAlwaysAs(
      (): SQL => sql`to_tsvector('simple', ${meeting.title})`
    ),
    calendarEvent: jsonb('calendar_event').$type<MeetingCalendarEvent>(),
    /** Groups the meetings of one recurring calendar event. */
    seriesKey: text('series_key').generatedAlwaysAs(
      (): SQL =>
        sql`coalesce(${meeting.calendarEvent} ->> 'recurringEventId', ${meeting.calendarEvent} ->> 'iCalUid')`
    ),
    status: meetingStatusEnum('status').notNull(),
    statusReason: text('status_reason'),
    /** Set for a meeting brought in from another product; null for one recorded in Sim. */
    importSource: text('import_source').$type<ImportSource>(),
    /** The meeting's ID in that product, as first imported. It never changes afterwards. */
    importExternalId: text('import_external_id'),
    /** The summary last asked for, which is also its event in the outbox. */
    summaryRequestId: text('summary_request_id'),
    /** The current capture; recorder messages for an earlier one are stale. Grows on each resume. */
    capture: integer('capture').notNull().default(1),
    startedAt: timestamp('started_at').notNull(),
    /** The owner's IANA time zone when recording started. */
    timeZone: text('time_zone').notNull(),
    endedAt: timestamp('ended_at'),
    endedBy: meetingEndedByEnum('ended_by'),
    /** Null for an imported meeting, which no recorder ever kept alive. */
    lastHeartbeatAt: timestamp('last_heartbeat_at'),
    /** When the recorder posted the organization's notice in the call's chat; null when it did not. */
    callNoticePostedAt: timestamp('call_notice_posted_at'),
    /** Which app's call chat it was posted in, set with `callNoticePostedAt`. */
    callNoticePostedIn: text('call_notice_posted_in').$type<MeetingCallSurface>(),
    /** Time spent recording, all captures together, as the server counted it from heartbeats. */
    recordedMs: integer('recorded_ms').notNull().default(0),
    /** How much of `recordedMs` has been handed to billing. */
    billedMs: integer('billed_ms').notNull().default(0),
    /**
     * The desktop install that recorded the meeting, the only one that may resume it. Null for an
     * imported meeting.
     */
    recorderDeviceId: text('recorder_device_id'),
    /** Null for an imported meeting, which has no transcript. */
    sttModel: text('stt_model'),
    /** Set when transcript retention removed the lines. */
    transcriptDeletedAt: timestamp('transcript_deleted_at'),
    /** Its transcript is withdrawn, and some of the lines may still be waiting to be deleted. */
    transcriptDeleting: boolean('transcript_deleting').notNull().default(false),
    /** Where the transcript reached its size limit, from the meeting's start. No later line is kept. */
    transcriptFullAtMs: integer('transcript_full_at_ms'),
    /** Goes up each time a capture's lines are replaced by a second transcription, so readers reload. */
    transcriptRevision: integer('transcript_revision').notNull().default(0),
    deletedAt: timestamp('deleted_at'),
    /** Set when its owner left the organization. It is then deleted for good. */
    ownerLeftAt: timestamp('owner_left_at'),
    /** Set when its purge began. Nothing restores it after that. */
    purgeStartedAt: timestamp('purge_started_at'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    check(
      'meeting_ended_after_start_check',
      sql`${table.endedAt} IS NULL OR ${table.endedAt} >= ${table.startedAt}`
    ),
    check(
      'meeting_import_identity_check',
      sql`(${table.importSource} IS NULL) = (${table.importExternalId} IS NULL)`
    ),
    /**
     * A recorded meeting always has its recorder's state. An imported one has none and is finished,
     * so nothing that looks for a live recording or a summary to write can ever pick it up.
     */
    check(
      'meeting_origin_check',
      sql`(${table.importSource} IS NULL AND ${table.recorderDeviceId} IS NOT NULL AND ${table.sttModel} IS NOT NULL AND ${table.lastHeartbeatAt} IS NOT NULL) OR (${table.importSource} IS NOT NULL AND ${table.recorderDeviceId} IS NULL AND ${table.sttModel} IS NULL AND ${table.lastHeartbeatAt} IS NULL AND ${table.status} = 'ready' AND ${table.endedBy} IS NULL AND ${table.summaryRequestId} IS NULL AND ${table.recordedMs} = 0 AND ${table.billedMs} = 0)`
    ),
    /**
     * One meeting per imported item. It counts deleted meetings too, so one waiting in Recently
     * deleted is never imported a second time.
     */
    uniqueIndex('meeting_import_identity_unique')
      .on(table.organizationId, table.ownerUserId, table.importSource, table.importExternalId)
      .where(sql`${table.importSource} IS NOT NULL`),
    /** Also how the watchdog finds abandoned recordings; indexing the heartbeat would cost every one. */
    uniqueIndex('meeting_one_active_recording_idx')
      .on(table.ownerUserId)
      .where(sql`${table.status} IN ('recording', 'paused') AND ${table.deletedAt} IS NULL`),
    index('meeting_owner_started_idx').on(table.ownerUserId, table.startedAt, table.id),
    index('meeting_org_started_idx').on(table.organizationId, table.startedAt),
    index('meeting_series_idx')
      .on(table.ownerUserId, table.seriesKey, table.startedAt)
      .where(sql`${table.seriesKey} IS NOT NULL AND ${table.deletedAt} IS NULL`),
    index('meeting_title_search_idx').using('gin', table.titleSearch),
    /** How the watchdog finds summaries nothing is writing; indexing the time would cost every heartbeat. */
    index('meeting_processing_idx')
      .on(table.id)
      .where(sql`${table.status} = 'processing' AND ${table.deletedAt} IS NULL`),
  ]
)

/** The people on a meeting's calendar event. They grant no access and never say who spoke. */
export const meetingAttendee = pgTable(
  'meeting_attendee',
  {
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    /** Lower case; joined to `user.email` when read. */
    email: text('email').notNull(),
    name: text('name'),
    isOrganizer: boolean('is_organizer').notNull().default(false),
  },
  (table) => [
    primaryKey({ name: 'meeting_attendee_pk', columns: [table.meetingId, table.email] }),
    index('meeting_attendee_email_idx').on(table.email),
    check('meeting_attendee_email_check', sql`${table.email} = lower(${table.email})`),
  ]
)

/**
 * What a voice on a meeting's other-people track is called, by the label the recorder gave it.
 * The owner's name for it wins over the one the meeting app showed speaking, which wins over the
 * one speech-to-text inferred from what was said.
 */
export const meetingSpeaker = pgTable(
  'meeting_speaker',
  {
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    /** `Speaker N`, as in `meeting_segment.speaker_label`. */
    label: text('label').notNull(),
    inferredName: text('inferred_name'),
    ownerName: text('owner_name'),
    /** The display name Zoom, Meet or Teams showed speaking while this voice spoke. */
    appName: text('app_name'),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'meeting_speaker_pk', columns: [table.meetingId, table.label] }),
    check(
      'meeting_speaker_any_name_check',
      sql`${table.inferredName} IS NOT NULL OR ${table.ownerName} IS NOT NULL OR ${table.appName} IS NOT NULL`
    ),
  ]
)

/**
 * Who the meeting app showed speaking, and when, in meeting time: `speaking` while the app marked
 * them as the one talking, `roster` while they were the only other person in the call. Kept only
 * until the meeting's notes are written, to name its voices again when their labels change.
 */
export const meetingSpeakerTurn = pgTable(
  'meeting_speaker_turn',
  {
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    kind: text('kind').$type<'speaking' | 'roster'>().notNull(),
    name: text('name').notNull(),
    startMs: integer('start_ms').notNull(),
    endMs: integer('end_ms').notNull(),
  },
  (table) => [
    primaryKey({
      name: 'meeting_speaker_turn_pk',
      columns: [table.meetingId, table.startMs, table.kind, table.name],
    }),
    check('meeting_speaker_turn_kind_check', sql`${table.kind} IN ('speaking', 'roster')`),
    check('meeting_speaker_turn_span_check', sql`${table.endMs} > ${table.startMs}`),
  ]
)

/** One transcript line. `(meetingId, seq)` is its permanent address. */
export const meetingSegment = pgTable(
  'meeting_segment',
  {
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    /** Numbered by the recorder, so a retried upload stores nothing twice. */
    seq: integer('seq').notNull(),
    capture: integer('capture').notNull(),
    /** A `gap` marks audio that was lost; its text is empty. */
    kind: meetingSegmentKindEnum('kind').notNull(),
    track: meetingTrackEnum('track').notNull(),
    /** The provider's guess at which voice this is. It never names a person. */
    speakerLabel: text('speaker_label'),
    /**
     * What speech-to-text heard; never rewritten. A capture transcribed again after it ended has its
     * lines replaced by new ones, under new numbers.
     */
    text: text('text').notNull(),
    /** Offsets from the meeting's start. */
    startMs: integer('start_ms').notNull(),
    endMs: integer('end_ms').notNull(),
  },
  (table) => [
    primaryKey({ name: 'meeting_segment_pk', columns: [table.meetingId, table.seq] }),
    check('meeting_segment_span_check', sql`${table.endMs} >= ${table.startMs}`),
  ]
)

/** Where the audio of one track of a capture is on its way to being transcribed again. */
export const meetingAudioStatusEnum = pgEnum('meeting_audio_status', [
  'awaiting_upload',
  'uploaded',
  'transcribed',
  'failed',
  'abandoned',
])

/**
 * The audio of one track of one capture, kept in object storage only until it is transcribed again.
 * It has no foreign key, so purging a meeting never strands an object: the audio sweep deletes the
 * object, and later the row.
 */
export const meetingAudio = pgTable(
  'meeting_audio',
  {
    meetingId: text('meeting_id').notNull(),
    capture: integer('capture').notNull(),
    track: meetingTrackEnum('track').notNull(),
    organizationId: text('organization_id').notNull(),
    storageKey: text('storage_key').notNull(),
    status: meetingAudioStatusEnum('status').notNull().default('awaiting_upload'),
    /** The summary request this capture's second transcription holds back. */
    summaryRequestId: text('summary_request_id').notNull(),
    /** Length of the audio, as its recorder measured it. */
    durationMs: integer('duration_ms'),
    byteSize: integer('byte_size'),
    /** Where each stretch of the file falls in the meeting. */
    timeline: jsonb('timeline').$type<{ fileMs: number; meetingMs: number }[]>(),
    failureReason: text('failure_reason'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    uploadedAt: timestamp('uploaded_at'),
    /** Set once the object is gone from storage. */
    objectDeletedAt: timestamp('object_deleted_at'),
    /** When the sweep last failed to delete it, so one that keeps failing goes to the back. */
    deleteFailedAt: timestamp('delete_failed_at'),
  },
  (table) => [
    primaryKey({
      name: 'meeting_audio_pk',
      columns: [table.meetingId, table.capture, table.track],
    }),
    index('meeting_audio_stored_idx')
      .on(table.createdAt)
      .where(sql`${table.objectDeletedAt} IS NULL`),
  ]
)

/**
 * The words of each run of `MEETING_PASSAGE_LINES` transcript lines, for search. A person's whole
 * history of passages is read through the primary key faster than an index on common words is.
 */
export const meetingPassage = pgTable(
  'meeting_passage',
  {
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    /** A passage holds the lines whose `seq` divided by its length is this. */
    passage: integer('passage').notNull(),
    search: tsvector('search').notNull(),
  },
  (table) => [primaryKey({ name: 'meeting_passage_pk', columns: [table.meetingId, table.passage] })]
)

/** The owner's private notes on a meeting. Nobody else can read them. */
export const meetingNote = pgTable(
  'meeting_note',
  {
    meetingId: text('meeting_id')
      .primaryKey()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    search: tsvector('search').generatedAlwaysAs(
      (): SQL => sql`to_tsvector('simple', ${meetingNote.content})`
    ),
  },
  (table) => [index('meeting_note_search_idx').using('gin', table.search)]
)

/** A meeting's current summary. */
export const meetingSummary = pgTable(
  'meeting_summary',
  {
    meetingId: text('meeting_id')
      .primaryKey()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    /** One sentence, for lists and search results. */
    gist: text('gist').notNull(),
    /** Markdown, with the action items under Next steps. */
    body: text('body').notNull(),
    version: integer('version').notNull().default(1),
    /** Set by the owner's first edit, after which no automatic rewrite touches the page. */
    editedByOwnerAt: timestamp('edited_by_owner_at'),
    /** The model that wrote it. Null for a summary imported with its meeting. */
    model: text('model'),
    generatedAt: timestamp('generated_at').notNull(),
    search: tsvector('search').generatedAlwaysAs(
      (): SQL => sql`to_tsvector('simple', ${meetingSummary.gist} || ' ' || ${meetingSummary.body})`
    ),
  },
  (table) => [index('meeting_summary_search_idx').using('gin', table.search)]
)

/**
 * The live editor's history of a meeting's notes or summary, as `workspace_file_collab_state` is of
 * a file. The text itself is in `meeting_note` and `meeting_summary`; without this it opens afresh.
 */
export const meetingDocState = pgTable(
  'meeting_doc_state',
  {
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    part: text('part').$type<'notes' | 'summary'>().notNull(),
    docState: bytea('doc_state').notNull(),
    /** sha256 (hex) of the Markdown `docState` was saved with. */
    sourceHash: text('source_hash').notNull(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'meeting_doc_state_pk', columns: [table.meetingId, table.part] }),
    check('meeting_doc_state_part_check', sql`${table.part} IN ('notes', 'summary')`),
  ]
)

/** The people a meeting is shared with. Reading it also takes current organization membership. */
export const meetingShare = pgTable(
  'meeting_share',
  {
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'meeting_share_pk', columns: [table.meetingId, table.userId] }),
    index('meeting_share_user_idx').on(table.userId),
  ]
)

/** Each person's own chat about a meeting. */
export const meetingChat = pgTable(
  'meeting_chat',
  {
    meetingId: text('meeting_id')
      .notNull()
      .references(() => meeting.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    chatId: uuid('chat_id')
      .notNull()
      .references(() => copilotChats.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'meeting_chat_pk', columns: [table.meetingId, table.userId] }),
    uniqueIndex('meeting_chat_chat_idx').on(table.chatId),
    index('meeting_chat_user_idx').on(table.userId),
  ]
)

export type SourceImportScope = (typeof SOURCE_IMPORT_SCOPES)[number]
export type SourceImportChoiceMode = (typeof SOURCE_IMPORT_CHOICE_MODES)[number]
export type SourceImportRunStatus = (typeof SOURCE_IMPORT_RUN_STATUSES)[number]
export type SourceImportItemStatus = (typeof SOURCE_IMPORT_ITEM_STATUSES)[number]
export type SourceImportObjectType = (typeof SOURCE_IMPORT_OBJECT_TYPES)[number]

/** A Sim object an import wrote, as its writer left it. */
export interface SourceImportObjectRef {
  type: SourceImportObjectType
  id: string
  /**
   * What the import last wrote, as opaque text that only the kind's own writer can read. Never
   * compare it outside that writer: a different value does not always mean the person edited it.
   */
  revision: string
  /** sha256 of the source content written to it. */
  contentHash?: string
}

/** One more Sim object an item became, such as the file beside a document with its comments. */
export interface SourceImportExtraObject {
  /** Stable within its item. */
  key: string
  /** Null once the person deleted it in Sim, after which it is not written again. */
  object: SourceImportObjectRef | null
  /** The copy written beside it after the person edited it. */
  conflictCopy: SourceImportObjectRef | null
}

/**
 * Whether an organization's members can import from one source, and how often their imports run. A
 * source with no row is off. It says nothing about who is signed in to the source, or about searching
 * it, which have their own records.
 */
export const sourceImportSettings = pgTable(
  'source_import_settings',
  {
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    source: text('source').$type<ImportSource>().notNull(),
    /** Off stops every run where it stands. Nothing already imported changes. */
    enabled: boolean('enabled').notNull().default(false),
    /** The least a source allows is the application's to say. */
    syncIntervalMinutes: integer('sync_interval_minutes').notNull().default(1440),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
    updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
  },
  (table) => [
    primaryKey({
      name: 'source_import_settings_pk',
      columns: [table.organizationId, table.source],
    }),
    check('source_import_settings_interval_check', sql`${table.syncIntervalMinutes} > 0`),
  ]
)

/**
 * One import from one source into one organization: a person's own, or the organization's, which any
 * of its admins may run and which outlives them all. The sign-in it reads with is not recorded here:
 * it is a person's own grant on the organization's connection, looked up when it is needed. "They"
 * below is that person, and what is said of them is never set on an organization's import.
 */
export const sourceImport = pgTable(
  'source_import',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    scope: text('scope').$type<SourceImportScope>().notNull().default('person'),
    /** Whose import it is; null for the organization's. */
    userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
    source: text('source').$type<ImportSource>().notNull(),
    /** When their account was first read. Null for someone who has only been reminded. */
    connectedAt: timestamp('connected_at'),
    /** Who they signed in to the source as. A later sign-in as someone else is refused. */
    externalAccountId: text('external_account_id'),
    /** The host the items were listed from. The import is never run against another. */
    externalHost: text('external_host'),
    /** What their sign-in could read when last checked. */
    capabilities: jsonb('capabilities'),
    /** Since when their sign-in has not worked; null once it does again. */
    signInLostAt: timestamp('sign_in_lost_at'),
    keepImporting: boolean('keep_importing').notNull().default(true),
    /** When the next scheduled run is due. */
    nextRunAt: timestamp('next_run_at'),
    /** Per kind: when its items were last listed in full, and where the next listing starts. */
    discoveryState: jsonb('discovery_state').notNull().default({}),
    /** The folders the import made for them, by role, so a renamed folder is not made again. */
    destinations: jsonb('destinations').$type<Record<string, string>>().notNull().default({}),
    firstImportedAt: timestamp('first_imported_at'),
    lastRunCompletedAt: timestamp('last_run_completed_at'),
    /** Items that have a Sim object, counted from the items when a run ends. */
    importedCount: integer('imported_count').notNull().default(0),
    /** Items whose last attempt failed, counted from the items when a run ends. */
    failedCount: integer('failed_count').notNull().default(0),
    lastRemindedAt: timestamp('last_reminded_at'),
    /**
     * When they last left the organization, which is when its deletion falls due. Null again once a
     * returning person opens it, so one still set can belong to a current member.
     */
    ownerLeftAt: timestamp('owner_left_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    /** The organization's import has no user, so this leaves it to the index after. */
    uniqueIndex('source_import_person_unique').on(table.organizationId, table.userId, table.source),
    uniqueIndex('source_import_organization_unique')
      .on(table.organizationId, table.source)
      .where(sql`${table.scope} = 'organization'`),
    index('source_import_user_idx').on(table.userId),
    index('source_import_due_idx')
      .on(table.nextRunAt)
      .where(sql`${table.keepImporting} AND ${table.nextRunAt} IS NOT NULL`),
    index('source_import_owner_left_idx')
      .on(table.ownerLeftAt)
      .where(sql`${table.ownerLeftAt} IS NOT NULL`),
    check(
      'source_import_scope_check',
      sql`${table.scope} IN (${sqlTextList(SOURCE_IMPORT_SCOPES)})`
    ),
    check(
      'source_import_owner_check',
      sql`(${table.scope} = 'person') = (${table.userId} IS NOT NULL)`
    ),
    /** Nothing that schedules people's imports, or clears up after them, can pick up this one. */
    check(
      'source_import_organization_check',
      sql`${table.scope} <> 'organization' OR (NOT ${table.keepImporting} AND ${table.nextRunAt} IS NULL AND ${table.ownerLeftAt} IS NULL)`
    ),
  ]
)

/** A section whose new items start otherwise than its default. */
export const sourceImportChoice = pgTable(
  'source_import_choice',
  {
    importId: text('import_id')
      .notNull()
      .references(() => sourceImport.id, { onDelete: 'cascade' }),
    /** A group of items the source's preview lists together. */
    section: text('section').notNull(),
    mode: text('mode').$type<SourceImportChoiceMode>().notNull(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    primaryKey({ name: 'source_import_choice_pk', columns: [table.importId, table.section] }),
    check(
      'source_import_choice_mode_check',
      sql`${table.mode} IN (${sqlTextList(SOURCE_IMPORT_CHOICE_MODES)})`
    ),
  ]
)

/**
 * One preview, import, scheduled run or retry of an import. Those that ended long ago are deleted,
 * so of old ones only its latest, and its latest that is not a preview, can be counted on.
 */
export const sourceImportRun = pgTable(
  'source_import_run',
  {
    id: text('id').primaryKey(),
    importId: text('import_id')
      .notNull()
      .references(() => sourceImport.id, { onDelete: 'cascade' }),
    trigger: text('trigger').notNull(),
    /** Who started it. Null for one nobody did, and once their account is deleted. */
    startedBy: text('started_by').references(() => user.id, { onDelete: 'set null' }),
    status: text('status').$type<SourceImportRunStatus>().notNull().default('queued'),
    /** Grows each time a worker takes the run over, so the one it replaced can no longer write. */
    lease: integer('lease').notNull().default(0),
    /** The step it has reached, saved before the next one starts. */
    progress: jsonb('progress').notNull().default({}),
    /**
     * The items an admin confirmed as they started the organization's import; null for any other run.
     * They never change, and can be thousands, so they are kept out of what is saved as it goes.
     */
    confirmedItemIds: jsonb('confirmed_item_ids').$type<string[]>(),
    /** What it has done so far, for the progress screen. The items are the record. */
    counts: jsonb('counts').notNull().default({}),
    error: text('error'),
    heartbeatAt: timestamp('heartbeat_at').notNull().defaultNow(),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    startedAt: timestamp('started_at'),
    completedAt: timestamp('completed_at'),
  },
  (table) => [
    /** One run per import at a time. Also how a watchdog finds the runs that could have stalled. */
    uniqueIndex('source_import_run_one_unfinished_idx')
      .on(table.importId)
      .where(sql`${table.status} IN (${sqlTextList(SOURCE_IMPORT_UNFINISHED_RUN_STATUSES)})`),
    index('source_import_run_import_created_idx').on(table.importId, table.createdAt),
    /** Deleting an account looks its runs up here. */
    index('source_import_run_started_by_idx')
      .on(table.startedBy)
      .where(sql`${table.startedBy} IS NOT NULL`),
    check(
      'source_import_run_status_check',
      sql`${table.status} IN (${sqlTextList(SOURCE_IMPORT_RUN_STATUSES)})`
    ),
  ]
)

/**
 * One item of an import, from the first time its source lists it. It records what the item became
 * in Sim and outlives that object, which is how an item deleted in Sim stays deleted.
 */
export const sourceImportItem = pgTable(
  'source_import_item',
  {
    id: text('id').primaryKey(),
    importId: text('import_id')
      .notNull()
      .references(() => sourceImport.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    /** Its ID in the source when first listed. It never changes afterwards. */
    externalId: text('external_id').notNull(),
    /**
     * A source may keep a meeting's AI summary and typed notes as two items, either of which may be
     * listed. An ID once known is never cleared or replaced, even after the source stops listing
     * that part.
     */
    summaryExternalId: text('summary_external_id'),
    notesExternalId: text('notes_external_id'),
    /** The group its source's preview lists it in, such as documents other people own. */
    section: text('section').notNull(),
    ownedByCaller: boolean('owned_by_caller').notNull(),
    /**
     * The email of whoever owns it in the source, so an admin can see who each item will belong to.
     * Only for the organization's import, which a check here cannot tell: a person's leaves it null
     * and has `ownedByCaller`.
     */
    ownerEmail: text('owner_email'),
    title: text('title').notNull(),
    sourceUrl: text('source_url'),
    /**
     * The person's tick. Listing the item again never takes it away, and gives it only to one found
     * to be the person's own that no import has got to.
     */
    selected: boolean('selected').notNull(),
    status: text('status').$type<SourceImportItemStatus>().notNull().default('found'),
    /** Set while the source no longer lists it. Its Sim object is kept. */
    goneAt: timestamp('gone_at'),
    /** Why the last attempt wrote nothing, as a code. */
    reason: text('reason'),
    /** The named field or short fact behind the reason. */
    detail: text('detail'),
    /** Short facts from the source's listing, shown beside it in the preview. Each listing replaces them. */
    previewNotes: jsonb('preview_notes').$type<string[]>().notNull().default([]),
    /** What the last write left out or changed, as codes the report shows. Each write replaces them. */
    notes: jsonb('notes').$type<string[]>().notNull().default([]),
    sourceCreatedAt: timestamp('source_created_at'),
    sourceUpdatedAt: timestamp('source_updated_at'),
    /** Its update time in the source, or when it was first listed if the source gives none. Lists page on it. */
    sortAt: timestamp('sort_at').notNull(),
    /** Its version as last listed. */
    versionKey: text('version_key').notNull(),
    /**
     * The last version dealt with for good: written, left alone on purpose, or failed for good.
     * Trying that version again starts by clearing it.
     */
    handledVersionKey: text('handled_version_key'),
    /** A ticked item whose listed version has not been dealt with, and that may still be written. */
    pending: boolean('pending').generatedAlwaysAs(
      (): SQL =>
        sql`${sourceImportItem.selected} AND ${sourceImportItem.status} <> 'deleted_in_sim' AND ${sourceImportItem.goneAt} IS NULL AND ${sourceImportItem.handledVersionKey} IS DISTINCT FROM ${sourceImportItem.versionKey}`
    ),
    simObjectType: text('sim_object_type').$type<SourceImportObjectType>(),
    /** Not a foreign key: this row has to outlive the object. */
    simObjectId: text('sim_object_id'),
    /** The object's revision as the import left it. */
    simRevision: text('sim_revision'),
    /** sha256 of the source content last written to the object. */
    contentHash: text('content_hash'),
    /** The copy written beside a file the person edited, in place of overwriting it. */
    conflictObjectId: text('conflict_object_id'),
    conflictRevision: text('conflict_revision'),
    conflictContentHash: text('conflict_content_hash'),
    extraObjects: jsonb('extra_objects').$type<SourceImportExtraObject[]>().notNull().default([]),
    attempts: integer('attempts').notNull().default(0),
    /** The last run that listed it. */
    lastSeenRunId: text('last_seen_run_id'),
    /** The last run that dealt with it, saved with the item so a run's counts survive a crash. */
    settledRunId: text('settled_run_id'),
    importedAt: timestamp('imported_at'),
    createdAt: timestamp('created_at').notNull().defaultNow(),
    updatedAt: timestamp('updated_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('source_import_item_identity_unique').on(
      table.importId,
      table.kind,
      table.externalId
    ),
    uniqueIndex('source_import_item_summary_unique')
      .on(table.importId, table.summaryExternalId)
      .where(sql`${table.summaryExternalId} IS NOT NULL`),
    uniqueIndex('source_import_item_notes_unique')
      .on(table.importId, table.notesExternalId)
      .where(sql`${table.notesExternalId} IS NOT NULL`),
    /** Read backward for newest first. */
    index('source_import_item_list_idx').on(table.importId, table.section, table.sortAt, table.id),
    /** The work a run has left. */
    index('source_import_item_pending_idx')
      .on(table.importId, table.kind, table.id)
      .where(sql`${table.pending}`),
    check(
      'source_import_item_status_check',
      sql`${table.status} IN (${sqlTextList(SOURCE_IMPORT_ITEM_STATUSES)})`
    ),
    /** A meeting is known by its parts, and its own ID is always one of them. */
    check(
      'source_import_item_parts_check',
      sql`CASE WHEN ${table.kind} = 'meeting' THEN (${table.externalId} IS NOT DISTINCT FROM ${table.summaryExternalId} OR ${table.externalId} IS NOT DISTINCT FROM ${table.notesExternalId}) AND ${table.summaryExternalId} IS DISTINCT FROM ${table.notesExternalId} ELSE ${table.summaryExternalId} IS NULL AND ${table.notesExternalId} IS NULL END`
    ),
    check(
      'source_import_item_object_check',
      sql`(${table.simObjectId} IS NULL) = (${table.simObjectType} IS NULL) AND (${table.simObjectId} IS NULL) = (${table.simRevision} IS NULL) AND (${table.status} <> 'imported' OR ${table.simObjectId} IS NOT NULL) AND (${table.simObjectId} IS NOT NULL OR ${table.contentHash} IS NULL)`
    ),
    check(
      'source_import_item_conflict_check',
      sql`(${table.conflictObjectId} IS NULL) = (${table.conflictRevision} IS NULL) AND (${table.conflictObjectId} IS NOT NULL OR ${table.conflictContentHash} IS NULL)`
    ),
  ]
)

/**
 * When a knowledge base document's content (a search hit, a chunk, its original) was last returned
 * to a person or an agent, at most once a day (`lib/content-use`). A narrow side table, so a stamp
 * never rewrites or locks the wide, heavily indexed `document` row; `fillfactor = 70` (set in the
 * migration) keeps the daily update HOT. No row means no use since `content_use_tracking` began.
 */
export const documentLastUsed = pgTable('document_last_used', {
  documentId: text('document_id')
    .primaryKey()
    .references(() => document.id, { onDelete: 'cascade' }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
})

/**
 * The unused document review of an uploaded knowledge base document (`lib/knowledge/documents/
 * unused-review`). A side table, so asking, keeping and answering never rewrite the wide `document`
 * row; only an archive does. Keyed to the document's base, never its workspace: a base moved to
 * another workspace takes its reviews with it, and that workspace's policy then applies.
 */
export const documentReview = pgTable(
  'document_review',
  {
    documentId: text('document_id')
      .primaryKey()
      .references(() => document.id, { onDelete: 'cascade' }),
    knowledgeBaseId: text('knowledge_base_id')
      .notNull()
      .references(() => knowledgeBase.id, { onDelete: 'cascade' }),
    /** When a digest first asked about the document; null when no answer is awaited. */
    requestedAt: timestamp('requested_at', { withTimezone: true }),
    /** When someone last chose Keep or restored it; the unused period counts from here. */
    keptAt: timestamp('kept_at', { withTimezone: true }),
    /**
     * Set while the review keeps the document archived. Restoring the document's knowledge base
     * leaves such a document archived.
     */
    archivedAt: timestamp('archived_at', { withTimezone: true }),
  },
  (table) => ({
    /** The 30-day sweep's queue: only documents awaiting an answer. */
    requestedAtIdx: index('document_review_requested_at_idx')
      .on(table.requestedAt)
      .where(sql`${table.requestedAt} IS NOT NULL`),
    /** The review page: a base's archived documents, newest first. */
    knowledgeBaseArchivedIdx: index('document_review_kb_archived_idx').on(
      table.knowledgeBaseId,
      table.archivedAt,
      table.documentId
    ),
  })
)

/**
 * One unused document digest claimed for a recipient in a workspace for a UTC week starting
 * Monday. The claim is what keeps the daily cron to one email a week.
 */
export const documentReviewDigest = pgTable(
  'document_review_digest',
  {
    workspaceId: text('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    weekStart: timestamp('week_start', { withTimezone: true }).notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.workspaceId, table.userId, table.weekStart] }),
    userIdx: index('document_review_digest_user_idx').on(table.userId),
  })
)

/**
 * When a workspace file's content (an open, a download, a read, a search or grep match) was last
 * returned to a person or an agent, at most once a day (`lib/content-use`). A side table for the
 * same reason as {@link documentLastUsed}.
 */
export const workspaceFileLastUsed = pgTable('workspace_file_last_used', {
  fileId: text('file_id')
    .primaryKey()
    .references(() => workspaceFiles.id, { onDelete: 'cascade' }),
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }).notNull(),
})

/**
 * A person's own connected account that the assistant's crawler is bound to, or that its owner
 * opted out. Its credential and owner null out rather than cascade, so the sweep can still withdraw
 * what the crawler found with it before it deletes the row, and an opt-out outlasts a reconnect
 * (`lib/mothership/sources`).
 */
export const assistantSourceAccount = pgTable(
  'assistant_source_account',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
    credentialId: text('credential_id').references(() => credential.id, { onDelete: 'set null' }),
    provider: text('provider').notNull(),
    /** The account's access token (`s:<provider>:<tenant>:<subject>`), carried by what it sees. */
    accountToken: text('account_token').notNull(),
    /**
     * Only an active account's observations count. A paused one is listed again from the start once
     * its connection works, a withdrawn one goes as soon as its observations have, and an opted-out
     * one stays, without observations, until its owner turns crawling back on.
     */
    status: text('status')
      .$type<'active' | 'paused' | 'withdrawn' | 'opted_out'>()
      .notNull()
      .default('active'),
    /** Renewed whenever its access is taken back, so access given before never passes for current. */
    epoch: text('epoch').notNull(),
    nextSyncAt: timestamp('next_sync_at').notNull().defaultNow(),
    /** When the oldest evidence behind its observations was gathered; null while it holds none. */
    confirmedAt: timestamp('confirmed_at'),
    /** The listing in progress, resumed by the next worker. */
    syncState: jsonb('sync_state').$type<AssistantSourceSyncState>(),
    /**
     * The listing whose removals wait for the next to agree: one that lost most of what the account
     * had, or did not finish its removals. What both miss goes.
     */
    heldRunId: text('held_run_id'),
    leaseToken: text('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    /** When the refresh last borrowed this account; the least recently used goes next. */
    lastUsedAt: timestamp('last_used_at'),
    failureCount: integer('failure_count').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('assistant_source_account_token_unique').on(
      table.organizationId,
      table.accountToken
    ),
    index('assistant_source_account_due_idx').on(table.nextSyncAt),
    index('assistant_source_account_user_idx').on(table.userId),
    index('assistant_source_account_credential_idx').on(table.credentialId),
  ]
)

/** A resumable access listing: what is left to list, and whether any of it could not be read. */
export interface AssistantSourceSyncState {
  runId: string
  startedAt: string
  partial: boolean
  tasks: Array<{ tenant?: string; parent?: string; cursor?: string }>
}

/**
 * A place (channel, repository, project, team, space, folder, drive) or a document (issue, pull
 * request, page) that a crawling-bound account has seen. `refreshAt` makes the table its own work queue. No
 * document text is kept here, not even a title: only what identifies an item, its version, what was
 * last delivered, and a place's name and description.
 */
export const assistantSourceItem = pgTable(
  'assistant_source_item',
  {
    id: text('id').primaryKey(),
    organizationId: text('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    tenant: text('tenant').notNull(),
    type: text('type').notNull(),
    externalId: text('external_id').notNull(),
    parentType: text('parent_type'),
    parentExternalId: text('parent_external_id'),
    name: text('name').notNull(),
    meta: jsonb('meta').$type<Record<string, string>>(),
    version: text('version').notNull(),
    isDocument: boolean('is_document').notNull(),
    status: text('status').$type<'active' | 'gone'>().notNull().default('active'),
    /** When the item is next due; null when nothing is pending. */
    refreshAt: timestamp('refresh_at'),
    progress: jsonb('progress').$type<AssistantSourceProgress>(),
    /**
     * What the assistant's memory last took: the version, a hash of the access, and its parts. For a
     * place, the access every document in it has been given, or been handed to be given in its own
     * claim.
     */
    deliveredVersion: text('delivered_version'),
    deliveredAccess: text('delivered_access'),
    deliveredParts: integer('delivered_parts').notNull().default(0),
    /**
     * The memory refused the last save and would not take its parts away either. They are still
     * its own, under access it was never told of, so they are taken away rather than passed on.
     */
    partsLeft: boolean('parts_left').notNull().default(false),
    leaseToken: text('lease_token'),
    leaseExpiresAt: timestamp('lease_expires_at'),
    /** Something asked for the item again while a worker held it, so finishing keeps it due. */
    requestedWhileHeld: boolean('requested_while_held').notNull().default(false),
    /** Failures in a row, of any kind, which set how long the item waits before it is tried again. */
    attempts: integer('attempts').notNull().default(0),
    /** Refusals of the item itself in a row, which alone give it up: an outage never does. */
    refusals: integer('refusals').notNull().default(0),
    createdAt: timestamp('created_at').notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('assistant_source_item_identity_unique').on(
      table.organizationId,
      table.provider,
      table.externalId,
      table.type,
      table.tenant
    ),
    index('assistant_source_item_parent_idx').on(
      table.organizationId,
      table.provider,
      table.tenant,
      table.parentExternalId,
      table.id
    ),
    /** Workers take what is due one source at a time, so a long queue at one holds up no other. */
    index('assistant_source_item_due_idx')
      .on(table.organizationId, table.provider, table.tenant, table.refreshAt)
      .where(sql`${table.refreshAt} IS NOT NULL`),
    index('assistant_source_item_place_idx')
      .on(table.organizationId, table.provider, table.tenant)
      .where(sql`NOT ${table.isDocument}`),
  ]
)

/** Where an item's refreshing stands, one record for everyone who can see it. */
export interface AssistantSourceProgress {
  /** A place: documents changed after this are still to be listed. Absent before the first listing. */
  since?: string
  /** A place: when a listing last found something changed, and when the next one starts. */
  changedAt?: string
  nextAt?: string
  /** A place: the listing in progress, with when it began and its next page. */
  run?: { startedAt: string; cursor?: string }
  /** A document: when it is read again though nothing says it changed. */
  rereadAt?: string
}

/**
 * That one crawling-bound account can see one item, from its latest listing or read. Its migration sets
 * `fillfactor = 70`, which drizzle cannot express: every listing stamps the rows it saw again, and
 * the room left on each page keeps those updates on the page. Keep it when regenerating.
 */
export const assistantSourceObservation = pgTable(
  'assistant_source_observation',
  {
    itemId: text('item_id')
      .notNull()
      .references(() => assistantSourceItem.id, { onDelete: 'cascade' }),
    accountId: text('account_id')
      .notNull()
      .references(() => assistantSourceAccount.id, { onDelete: 'cascade' }),
    /** The run that last saw it; a complete listing removes what it did not see. */
    runId: text('run_id').notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.accountId] }),
    index('assistant_source_observation_account_idx').on(table.accountId),
  ]
)
