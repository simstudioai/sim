import { db } from '@sim/db'
import {
  peopleDirectoryScimChange as change,
  peopleDirectoryEntry as entry,
  foldedEmail,
  peopleDirectoryIssue as issue,
  member,
  memberProfile,
  scimConnection,
  peopleDirectorySync as sync,
  user,
} from '@sim/db/schema'
import { omit } from '@sim/utils/object'
import { and, eq, sql } from 'drizzle-orm'
import {
  type DirectoryIssueField,
  PEOPLE_SYNC_ISSUE_CATEGORIES,
  PEOPLE_SYNC_ISSUE_PREVIEW_SIZE,
  type PeopleSyncConfig,
  type PeopleSyncIssue,
  type PeopleSyncIssueCategory,
  type PeopleSyncIssuePreview,
  type PeopleSyncStatus,
} from '@/lib/api/contracts/people-sync'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { encryptSecret } from '@/lib/core/security/encryption'
import { oktaDirectoryHost } from '@/lib/people/provider-import'
import { lockProfiles } from '@/lib/people/repository'
import { CLEARED_RUN, RELEASED, runDirectorySync } from '@/lib/people/sync/runner'
import { pendingScimChange, scimSyncPaused } from '@/lib/people/sync/scim-changes'
import { discardStage } from '@/lib/people/sync/stage'
import { isScimEntitledForOrganization } from '@/ee/scim/lib/entitlement'

const statusColumns = {
  source: sync.source,
  changedAt: pendingScimChange,
  paused: scimSyncPaused,
  sourceTarget: sync.sourceTarget,
  clientId: sync.clientId,
  lastAttemptAt: sync.lastAttemptAt,
  lastSuccessAt: sync.lastSuccessAt,
  lastFailedAt: sync.lastFailedAt,
  lastError: sync.lastError,
  phase: sync.phase,
  usersRead: sync.usersRead,
  unmatchedManagers: sync.unmatchedManagers,
  retryCount: sync.retryCount,
  nextSyncAt: sync.nextSyncAt,
  leaseExpiresAt: sync.leaseExpiresAt,
}

/**
 * Which list an issue belongs to, the one rule the counts, the preview and the export share: an
 * email a login settled is resolved; an account the publish could not take by its email is kept
 * when the chart still shows it and skipped when it doesn't; any other issue changed the account.
 */
const ISSUE_CATEGORY = sql`CASE WHEN resolution = 'auto' THEN 'resolved'
  WHEN kind = 'invalid_email' OR resolution = 'needs_review'
    THEN CASE WHEN kept_previous THEN 'kept' ELSE 'skipped' END
  ELSE 'changed' END`

/** The organization's issues, each with its category. */
function categorizedIssues(organizationId: string) {
  return sql`SELECT t.*, ${ISSUE_CATEGORY} AS category FROM ${issue} t
    WHERE t.organization_id = ${organizationId}`
}

/** Categories in the order the dialog and the export list them, then by email within each. */
const ISSUE_ORDER = sql`array_position(ARRAY[${sql.join(
  PEOPLE_SYNC_ISSUE_CATEGORIES.map((category) => sql`${category}`),
  sql`, `
)}]::text[], i.category), coalesce(i.email, ''), i.external_id, i.kind`

const ISSUE_SINCE = sql`to_char(i.since, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`

/** The organization's published people and its issue counts; the dialog polls these with the status. */
async function issueSummary(organizationId: string) {
  const [summary] = await db.execute<
    PeopleSyncStatus['issueCounts'] & { peopleCount: number; peopleWithoutManager: number }
  >(sql`
    SELECT (SELECT count(*)::int FROM ${entry} WHERE organization_id = ${organizationId}) AS "peopleCount",
      (SELECT count(*)::int FROM ${entry} e WHERE e.organization_id = ${organizationId}
        AND e.manager_external_id IS NULL AND NOT EXISTS (
          SELECT 1 FROM ${entry} r WHERE r.organization_id = e.organization_id
            AND r.manager_external_id = e.external_id
        ) AND NOT EXISTS (
          SELECT 1 FROM ${memberProfile} mp
          JOIN ${member} m ON m.id = mp.manager_member_id AND m.organization_id = e.organization_id
          JOIN ${user} u ON u.id = m.user_id
          WHERE ${foldedEmail(sql`u.email`)} = ${foldedEmail(sql`e.email`)}
        )) AS "peopleWithoutManager",
      count(DISTINCT email) FILTER (WHERE category = 'resolved')::int AS resolved,
      count(*) FILTER (WHERE category = 'kept')::int AS kept,
      count(*) FILTER (WHERE category = 'skipped')::int AS skipped,
      count(DISTINCT external_id) FILTER (WHERE category = 'changed')::int AS changed
    FROM (${categorizedIssues(organizationId)}) i
  `)
  return summary
}

export async function getDirectorySync(organizationId: string): Promise<PeopleSyncStatus | null> {
  const [row] = await db
    .select(statusColumns)
    .from(sync)
    .where(eq(sync.organizationId, organizationId))
  if (!row) return null
  const summary = await issueSummary(organizationId)
  const now = Date.now()
  const nextSyncAt =
    row.changedAt && row.changedAt < row.nextSyncAt ? row.changedAt : row.nextSyncAt
  const running = row.leaseExpiresAt && row.leaseExpiresAt.getTime() > now
  return {
    source: row.source,
    ...(row.source === 'okta' ? { domain: row.sourceTarget } : {}),
    ...(row.source === 'entra'
      ? { tenantId: row.sourceTarget, clientId: row.clientId ?? undefined }
      : {}),
    state: row.paused
      ? 'paused'
      : running
        ? 'syncing'
        : row.lastError
          ? 'failed'
          : row.phase || row.changedAt || row.nextSyncAt.getTime() <= now
            ? 'queued'
            : 'scheduled',
    progress: !row.paused && row.phase ? { phase: row.phase, usersRead: row.usersRead } : null,
    retryAt: !row.paused && row.lastError && !running ? nextSyncAt.toISOString() : null,
    retryBlocked: !row.paused && !row.changedAt && row.retryCount > 0 && nextSyncAt.getTime() > now,
    lastAttemptAt: row.lastAttemptAt?.toISOString() ?? null,
    lastSuccessAt: row.lastSuccessAt?.toISOString() ?? null,
    lastFailedAt: row.lastFailedAt?.toISOString() ?? null,
    lastError: row.lastError,
    nextSyncAt: row.paused ? null : nextSyncAt.toISOString(),
    peopleCount: summary.peopleCount,
    peopleWithoutManager: summary.peopleWithoutManager,
    unmatchedManagers: row.unmatchedManagers,
    issueCounts: {
      resolved: summary.resolved,
      kept: summary.kept,
      skipped: summary.skipped,
      changed: summary.changed,
    },
  }
}

/** The first kept and skipped accounts, the warnings the dialog lists; the rest are in the export. */
export async function previewDirectorySyncIssues(organizationId: string) {
  const rows = await db.execute<PeopleSyncIssuePreview & { category: 'kept' | 'skipped' }>(sql`
    WITH ranked AS (
      SELECT i.*, row_number() OVER (PARTITION BY i.category ORDER BY ${ISSUE_ORDER}) AS rank
      FROM (${categorizedIssues(organizationId)}) i WHERE i.category IN ('kept', 'skipped')
    )
    SELECT i.category, i.kind, i.external_id AS "externalId", i.email, i.login, i.name, i.title,
      ${ISSUE_SINCE} AS since
    FROM ranked i WHERE i.rank <= ${PEOPLE_SYNC_ISSUE_PREVIEW_SIZE}
    ORDER BY ${ISSUE_ORDER}
  `)
  const section = (category: 'kept' | 'skipped') =>
    rows.filter((row) => row.category === category).map((row) => omit(row, ['category']))
  return { kept: section('kept'), skipped: section('skipped') }
}

const EXPORT_MAX_ISSUES = 100_000

/**
 * Every issue in list order, up to a bound, with the source that holds them, read from one snapshot
 * so a disconnect or reconfigure mid-export cannot pair one source's issues with another's config.
 */
export async function readDirectorySyncIssues(organizationId: string) {
  return db.transaction(
    async (tx) => {
      const [config] = await tx
        .select({ source: sync.source, sourceTarget: sync.sourceTarget })
        .from(sync)
        .where(eq(sync.organizationId, organizationId))
      const rows = await tx.execute<
        PeopleSyncIssue & {
          category: PeopleSyncIssueCategory
          fields: DirectoryIssueField[] | null
        }
      >(sql`
        SELECT i.category, i.kind, i.external_id AS "externalId", i.email, i.login, i.name, i.title,
          to_jsonb(i.fields) AS fields, i.resolution, i.reference, i.kept_previous AS "keptPrevious",
          ${ISSUE_SINCE} AS since,
          CASE WHEN i.category = 'resolved' THEN (
            SELECT e.name FROM ${entry} e WHERE e.organization_id = ${organizationId} AND e.email = i.email
            ORDER BY e.external_id LIMIT 1
          ) END AS "chosenName"
        FROM (${categorizedIssues(organizationId)}) i
        ORDER BY ${ISSUE_ORDER} LIMIT ${EXPORT_MAX_ISSUES + 1}
      `)
      return {
        source: config ?? null,
        issues: rows
          .slice(0, EXPORT_MAX_ISSUES)
          .map((row) => ({ ...row, fields: row.fields ?? [] })),
        truncated: rows.length > EXPORT_MAX_ISSUES,
      }
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' }
  )
}

async function storedConfig(organizationId: string, config: PeopleSyncConfig) {
  if (config.source === 'scim') {
    if (!(await isScimEntitledForOrganization(organizationId)))
      throw new OrchestrationError(
        'forbidden',
        'Directory provisioning is unavailable for this organization.'
      )
    const [connection] = await db
      .select({ id: scimConnection.id })
      .from(scimConnection)
      .where(
        and(eq(scimConnection.organizationId, organizationId), eq(scimConnection.status, 'active'))
      )
    if (!connection)
      throw new OrchestrationError(
        'validation',
        'Enable SCIM provisioning before connecting People.'
      )
    return { sourceTarget: connection.id, clientId: null, encryptedCredential: null }
  }
  if (config.source === 'entra') {
    const { encrypted } = await encryptSecret(config.clientSecret)
    return {
      sourceTarget: config.tenantId.toLowerCase(),
      clientId: config.clientId,
      encryptedCredential: encrypted,
    }
  }
  const domain = oktaDirectoryHost(config.domain)
  const { encrypted } = await encryptSecret(config.token)
  return { sourceTarget: domain, clientId: null, encryptedCredential: encrypted }
}

/** Rotating a credential fences the previous run without discarding its last successful chart. */
export async function configureDirectorySync(
  organizationId: string,
  config: PeopleSyncConfig,
  actorUserId: string
) {
  const stored = await storedConfig(organizationId, config)
  await db.transaction(async (tx) => {
    await lockProfiles(tx, organizationId)
    const [existing] = await tx
      .select({
        source: sync.source,
        target: sync.sourceTarget,
        retryCount: sync.retryCount,
        nextSyncAt: sync.nextSyncAt,
        lastError: sync.lastError,
      })
      .from(sync)
      .where(eq(sync.organizationId, organizationId))
      .for('update')
    if (
      existing &&
      (existing.source !== config.source || existing.target !== stored.sourceTarget)
    ) {
      throw new OrchestrationError(
        'conflict',
        'Disconnect the current directory before connecting a different source or tenant.'
      )
    }
    await discardStage(tx, organizationId)
    const coolingDown =
      existing && existing.retryCount > 0 && existing.nextSyncAt.getTime() > Date.now()
    const values = {
      ...CLEARED_RUN,
      ...RELEASED,
      ...stored,
      configuredBy: actorUserId,
      nextSyncAt: coolingDown ? existing.nextSyncAt : new Date(),
      retryCount: coolingDown ? existing.retryCount : 0,
      lastError: coolingDown ? existing.lastError : null,
    }
    await tx
      .insert(sync)
      .values({ organizationId, source: config.source, ...values })
      .onConflictDoUpdate({
        target: sync.organizationId,
        set: values,
      })
  })
  return requestDirectorySync(organizationId)
}

export async function disconnectDirectorySync(organizationId: string) {
  await db.transaction(async (tx) => {
    await lockProfiles(tx, organizationId)
    await tx.delete(sync).where(eq(sync.organizationId, organizationId))
    await tx.delete(change).where(eq(change.organizationId, organizationId))
  })
}

export async function requestDirectorySync(organizationId: string): Promise<PeopleSyncStatus> {
  await runDirectorySync(organizationId, 'manual')
  const status = await getDirectorySync(organizationId)
  if (!status) throw new OrchestrationError('not_found', 'No directory is connected.')
  return status
}
