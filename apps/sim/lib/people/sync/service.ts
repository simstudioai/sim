import { db } from '@sim/db'
import {
  peopleDirectoryScimChange as change,
  peopleDirectoryEntry as entry,
  peopleDirectoryIssue as issue,
  scimConnection,
  peopleDirectorySync as sync,
} from '@sim/db/schema'
import { and, eq, sql } from 'drizzle-orm'
import {
  type DirectoryIssueField,
  directoryIssueFieldSchema,
  PEOPLE_SYNC_ISSUE_CATEGORIES,
  PEOPLE_SYNC_ISSUE_PREVIEW_SIZE,
  type PeopleSyncConfig,
  type PeopleSyncIssue,
  type PeopleSyncIssueCategory,
  type PeopleSyncStatus,
} from '@/lib/api/contracts/people-sync'
import {
  type CursorKey,
  keysetOrderBy,
  keysetPage,
  numberKey,
  resumeKeyset,
  textKey,
} from '@/lib/api/list-query'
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
  retryCount: sync.retryCount,
  nextSyncAt: sync.nextSyncAt,
  leaseExpiresAt: sync.leaseExpiresAt,
}

/** Accounts the publish could not take by their email: no usable one, or one no login settles. */
const UNPUBLISHED = sql`(kind = 'invalid_email' OR resolution = 'needs_review')`

/** The organization's published people and its issue counts; the dialog polls these with the status. */
function issueSummary(organizationId: string) {
  return db.execute<PeopleSyncStatus['issueCounts'] & { peopleCount: number }>(sql`
    SELECT (SELECT count(*)::int FROM ${entry} WHERE organization_id = ${organizationId}) AS "peopleCount",
      count(DISTINCT email) FILTER (WHERE resolution = 'auto')::int AS resolved,
      count(*) FILTER (WHERE ${UNPUBLISHED} AND kept_previous)::int AS kept,
      count(*) FILTER (WHERE ${UNPUBLISHED} AND NOT kept_previous)::int AS skipped,
      count(DISTINCT external_id) FILTER (WHERE kind IN ('field_cleared', 'manager_cleared'))::int AS changed
    FROM ${issue} WHERE organization_id = ${organizationId}
  `)
}

export async function getDirectorySync(organizationId: string): Promise<PeopleSyncStatus | null> {
  const [[row], [summary]] = await Promise.all([
    db.select(statusColumns).from(sync).where(eq(sync.organizationId, organizationId)),
    issueSummary(organizationId),
  ])
  if (!row) return null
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
    issueCounts: {
      resolved: summary.resolved,
      kept: summary.kept,
      skipped: summary.skipped,
      changed: summary.changed,
    },
  }
}

type IssueRow = Omit<PeopleSyncIssue, 'fields'> & {
  field: string | null
  section: number
  sortEmail: string
}

/** Automatically settled emails first, then kept, skipped and changed accounts. */
const ISSUE_KEYS = [
  numberKey<IssueRow>(sql`i.section`, (row) => row.section),
  textKey<IssueRow>(sql`i.sort_email`, (row) => row.sortEmail),
  textKey<IssueRow>(sql`i.external_id`, (row) => row.externalId),
  textKey<IssueRow>(sql`i.kind`, (row) => row.kind),
]

function issueFields(field: string | null): DirectoryIssueField[] {
  return (field?.split(',') ?? []).flatMap((value) => {
    const parsed = directoryIssueFieldSchema.safeParse(value)
    return parsed.success ? [parsed.data] : []
  })
}

const KEPT_SECTION = PEOPLE_SYNC_ISSUE_CATEGORIES.indexOf('kept')
const SKIPPED_SECTION = PEOPLE_SYNC_ISSUE_CATEGORIES.indexOf('skipped')

/**
 * Every issue the organization's last publish recorded, with its sort email and its section: the
 * index of its category in `PEOPLE_SYNC_ISSUE_CATEGORIES`.
 */
function issueRows(organizationId: string) {
  return sql`
    SELECT t.*, coalesce(t.email, '') AS sort_email,
      CASE WHEN t.resolution = 'auto' THEN 0
        WHEN t.kind = 'invalid_email' OR t.resolution = 'needs_review'
          THEN CASE WHEN t.kept_previous THEN 1 ELSE 2 END
        ELSE 3 END AS section
    FROM ${issue} t WHERE t.organization_id = ${organizationId}
  `
}

function issueColumns(organizationId: string) {
  return sql`
    i.kind, i.external_id AS "externalId", i.email, i.login, i.name, i.title, i.field,
    i.resolution, i.kept_previous AS "keptPrevious", i.section, i.sort_email AS "sortEmail",
    to_char(i.since, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS since,
    CASE WHEN i.kind = 'duplicate_email' AND i.resolution = 'auto' THEN (
      SELECT e.name FROM ${entry} e WHERE e.organization_id = ${organizationId} AND e.email = i.email
      ORDER BY e.external_id LIMIT 1
    ) END AS "chosenName"
  `
}

const issueOrder = sql.join(keysetOrderBy(ISSUE_KEYS, 'asc'), sql`, `)

function toIssue(row: IssueRow): PeopleSyncIssue {
  return {
    kind: row.kind,
    externalId: row.externalId,
    email: row.email,
    login: row.login,
    name: row.name,
    title: row.title,
    fields: issueFields(row.field),
    resolution: row.resolution,
    keptPrevious: row.keptPrevious,
    since: row.since,
    chosenName: row.chosenName,
  }
}

/**
 * The first kept and skipped accounts, the warnings the dialog lists; automatically settled emails
 * and changed accounts appear only in the export.
 */
export async function previewDirectorySyncIssues(organizationId: string) {
  const rows = await db.execute<IssueRow>(sql`
    WITH i AS (${issueRows(organizationId)}), ranked AS (
      SELECT i.*, row_number() OVER (PARTITION BY i.section ORDER BY ${issueOrder}) AS section_rank
      FROM i WHERE i.section IN (${KEPT_SECTION}, ${SKIPPED_SECTION})
    )
    SELECT ${issueColumns(organizationId)}
    FROM ranked i WHERE i.section_rank <= ${PEOPLE_SYNC_ISSUE_PREVIEW_SIZE}
    ORDER BY ${issueOrder}
  `)
  return rows.map(toIssue)
}

const EXPORT_PAGE_SIZE = 1_000
const EXPORT_MAX_ISSUES = 100_000

/** Every issue in list order, up to a bound, with the source that holds them. */
export async function readDirectorySyncIssues(organizationId: string) {
  // One snapshot for every page, so a publish between pages can't skip or repeat an account.
  return db.transaction(
    async (tx) => {
      const [config] = await tx
        .select({ source: sync.source, sourceTarget: sync.sourceTarget })
        .from(sync)
        .where(eq(sync.organizationId, organizationId))
      const issues: Array<PeopleSyncIssue & { category: PeopleSyncIssueCategory }> = []
      let cursorKeys: CursorKey[] | undefined
      do {
        const after = resumeKeyset(ISSUE_KEYS, cursorKeys, 'asc')
        const rows = await tx.execute<IssueRow>(sql`
          WITH i AS (${issueRows(organizationId)})
          SELECT ${issueColumns(organizationId)}
          FROM i ${after ? sql`WHERE ${after}` : sql``}
          ORDER BY ${issueOrder} LIMIT ${EXPORT_PAGE_SIZE + 1}
        `)
        const page = keysetPage(ISSUE_KEYS, [...rows], EXPORT_PAGE_SIZE)
        for (const row of page.data)
          issues.push({ category: PEOPLE_SYNC_ISSUE_CATEGORIES[row.section], ...toIssue(row) })
        cursorKeys = page.nextCursorKeys ?? undefined
      } while (cursorKeys && issues.length < EXPORT_MAX_ISSUES)
      return { source: config ?? null, issues, truncated: cursorKeys !== undefined }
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
