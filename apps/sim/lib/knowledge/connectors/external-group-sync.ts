import { db } from '@sim/db'
import {
  knowledgeBase,
  knowledgeConnector,
  knowledgeExternalDirectory,
  knowledgeExternalGroup,
  knowledgeExternalGroupMember,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage, toError } from '@sim/utils/errors'
import { chunkArray } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, eq, gt, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm'
import { withResourceOutboundScope } from '@/lib/core/network/resource-scope.server'
import {
  resourceScopeColumns,
  resourceScopeFields,
  resourceScopeFromOwner,
} from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import type { DbTransaction } from '@/lib/db/types'
import { resolveKnowledgeAccessAvailability } from '@/lib/knowledge/access/availability'
import { CONFLUENCE_SPACE_GROUP_PREFIX } from '@/lib/knowledge/access/confluence-space-groups'
import { EXTERNAL_GROUP_SYNC_INTERVAL_MS } from '@/lib/knowledge/access/external-groups'
import { canonicalGroupId, isDirectoryMemberToken } from '@/lib/knowledge/access/tokens'
import { mirrorsSourceAcls } from '@/lib/knowledge/connectors/access-modes'
import {
  resolveConnectorAccessToken,
  resolveConnectorTokenUserId,
  syncContextForToken,
} from '@/lib/knowledge/connectors/access-token'
import { getConnectorFailureDiagnostic } from '@/lib/knowledge/connectors/error'
import { requiresConnectorIndexing } from '@/lib/knowledge/connectors/indexing-policy'
import { RUNNABLE_CONNECTOR_STATUSES } from '@/lib/knowledge/connectors/sync-lock'
import { isRateLimitError } from '@/lib/knowledge/documents/utils'
import { workspaceNotRetired } from '@/lib/workspaces/retirement/state'
import { CONNECTOR_REGISTRY } from '@/connectors/registry.server'
import {
  ConnectorDirectoryError,
  ConnectorDirectoryGroupAccessError,
} from '@/connectors/source-error'
import type {
  ConnectorAclGroupMembership,
  ConnectorConfig,
  ConnectorDirectory,
  ConnectorDirectoryGroup,
  ConnectorDirectoryMembership,
} from '@/connectors/types'

const logger = createLogger('ExternalGroupSync')

/** Member rows written per statement while replacing a group's membership. */
const MEMBER_WRITE_BATCH_SIZE = 500
const DIRECTORY_ERROR_PREFIX = 'Directory refresh failed: '
const DIRECTORY_WARNING_PREFIX = 'Directory refresh incomplete: '

export type DirectoryRefreshResult =
  | { status: 'refreshed' | 'skipped' }
  | { status: 'partial'; notice: string }

/** Directory workers replace only their notice, preserving content-sync diagnostics. */
function replaceDirectorySyncNotice(previous: string | null, notice: string | null) {
  const contentNotices = (previous ?? '')
    .split('\n')
    .filter(
      (line) =>
        line &&
        !line.startsWith(DIRECTORY_ERROR_PREFIX) &&
        !line.startsWith(DIRECTORY_WARNING_PREFIX)
    )
  return [notice, ...contentNotices].filter(Boolean).join('\n') || null
}

export function hasDirectorySyncNotice(notice: string | null | undefined): boolean {
  return (notice ?? '')
    .split('\n')
    .some(
      (line) => line.startsWith(DIRECTORY_ERROR_PREFIX) || line.startsWith(DIRECTORY_WARNING_PREFIX)
    )
}

/** A skipped lease has not established that an earlier directory failure recovered. */
export function directorySyncNotice(notice: string | null | undefined): string | null {
  return (
    (notice ?? '')
      .split('\n')
      .find(
        (line) =>
          line.startsWith(DIRECTORY_ERROR_PREFIX) || line.startsWith(DIRECTORY_WARNING_PREFIX)
      ) ?? null
  )
}

interface DirectorySyncResult {
  /** Groups whose membership was replaced from a complete enumeration. */
  refreshed: number
  /** Groups left on their previous membership because this run could not read them in full. */
  keptStale: number
  /** Groups the directory no longer has, removed along with their membership. */
  pruned: number
  /** The directory is already complete and fresh, or another worker holds its lease. */
  skipped: boolean
  /** Retained groups whose provider identified inaccessible external membership. */
  inaccessible: number
  error?: Error
}

/** The lease covers the directory worker's maximum provider wait; every write checks expiry. */
const DIRECTORY_LEASE_MS = 30 * 60 * 1000
const GROUP_DELETE_BATCH_SIZE = 500

type DirectoryIdentity = Pick<ConnectorDirectory, 'providerId' | 'tenantId'> & {
  workspaceId?: string
  organizationId?: string
}
interface DirectoryLease extends DirectoryIdentity {
  token: string
}

function directoryIdentity(identity: DirectoryIdentity) {
  return and(
    resourceScopeCondition(knowledgeExternalDirectory, resourceScopeFromOwner(identity)),
    eq(knowledgeExternalDirectory.providerId, identity.providerId),
    eq(knowledgeExternalDirectory.tenantId, identity.tenantId)
  )
}

function unexpiredDirectoryLease(lease: DirectoryLease) {
  return and(
    directoryIdentity(lease),
    eq(knowledgeExternalDirectory.syncLockToken, lease.token),
    gt(
      knowledgeExternalDirectory.syncLockLeaseAt,
      sql`clock_timestamp() - ${DIRECTORY_LEASE_MS} * interval '1 millisecond'`
    )
  )
}

/** Short transactions fence every write against both replacement and expiry of its directory lease. */
async function withDirectoryLease<T>(
  lease: DirectoryLease,
  write: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  return db.transaction(async (tx) => {
    const [held] = await tx
      .update(knowledgeExternalDirectory)
      .set({ syncLockLeaseAt: sql`clock_timestamp()` })
      .where(unexpiredDirectoryLease(lease))
      .returning({ token: knowledgeExternalDirectory.syncLockToken })
    if (!held) throw new Error('Directory sync lease expired or was replaced')
    return write(tx)
  })
}

async function claimDirectory(
  identity: DirectoryIdentity,
  force: boolean
): Promise<DirectoryLease | null> {
  await db
    .insert(knowledgeExternalDirectory)
    .values({ ...identity, ...resourceScopeColumns(resourceScopeFromOwner(identity)) })
    .onConflictDoNothing()
  const lease = { ...identity, token: generateId() }
  const [claimed] = await db
    .update(knowledgeExternalDirectory)
    .set({
      syncLockToken: lease.token,
      syncLockLeaseAt: sql`clock_timestamp()`,
      lastStartedAt: sql`clock_timestamp()`,
    })
    .where(
      and(
        directoryIdentity(identity),
        or(
          isNull(knowledgeExternalDirectory.syncLockToken),
          isNull(knowledgeExternalDirectory.syncLockLeaseAt),
          lt(
            knowledgeExternalDirectory.syncLockLeaseAt,
            sql`clock_timestamp() - ${DIRECTORY_LEASE_MS} * interval '1 millisecond'`
          )
        ),
        force
          ? undefined
          : or(
              isNull(knowledgeExternalDirectory.lastCompleteSyncAt),
              gt(
                knowledgeExternalDirectory.lastStartedAt,
                knowledgeExternalDirectory.lastCompleteSyncAt
              ),
              lt(
                knowledgeExternalDirectory.lastCompleteSyncAt,
                sql`clock_timestamp() - ${EXTERNAL_GROUP_SYNC_INTERVAL_MS} * interval '1 millisecond'`
              )
            )
      )
    )
    .returning({ token: knowledgeExternalDirectory.syncLockToken })
  return claimed ? lease : null
}

/**
 * A directory has one shared writer across all connectors. Completion is recorded
 * only after the full group listing and every membership are confirmed, including
 * empty directories. Interrupted passes cannot turn a fresh subset into completion.
 */
export async function syncExternalDirectoryGroups(input: {
  workspaceId?: string
  organizationId?: string
  directory: ConnectorDirectory
  force?: boolean
}): Promise<DirectorySyncResult> {
  const { workspaceId, directory } = input
  const owner = resourceScopeFields(resourceScopeFromOwner(input))
  const { providerId, tenantId } = directory
  const lease = await claimDirectory({ ...owner, providerId, tenantId }, Boolean(input.force))
  if (!lease) return { refreshed: 0, keptStale: 0, pruned: 0, skipped: true, inaccessible: 0 }

  try {
    const groups = await directory.listGroups()
    logger.info('Enumerating directory groups', {
      workspaceId,
      providerId,
      tenantId,
      groups: groups.length,
    })
    let refreshed = 0
    let keptStale = 0
    let inaccessible = 0
    let firstError: Error | undefined
    let blockingError: Error | undefined
    for (const group of groups) {
      const groupId = await withDirectoryLease(lease, (tx) =>
        upsertGroup({ ...owner, providerId, tenantId, group }, tx)
      )
      if (!groupId) throw new Error('Directory group could not be persisted')
      let membership: ConnectorDirectoryMembership
      try {
        membership = await directory.listGroupMembers(group)
      } catch (error) {
        if (isRateLimitError(error)) throw error
        keptStale += 1
        if (error instanceof ConnectorDirectoryGroupAccessError) inaccessible += 1
        else blockingError ??= toError(error)
        firstError ??= toError(error)
        const diagnostic = getConnectorFailureDiagnostic(error)
        logger.warn('Keeping last-known-good membership for a group that failed to enumerate', {
          workspaceId,
          providerId,
          externalGroupId: group.id,
          error: diagnostic?.message ?? getErrorMessage(error),
          diagnostic,
        })
        continue
      }
      if (!membership.complete) {
        keptStale += 1
        blockingError ??= new Error('A group membership listing was incomplete')
        continue
      }
      await withDirectoryLease(lease, (tx) =>
        replaceGroupMembers(
          groupId,
          membership.memberTokens,
          { ...lease, externalGroupId: group.id },
          tx
        )
      )
      refreshed += 1
    }

    const pruned = await pruneRemovedGroups(
      lease,
      groups.map((group) => canonicalGroupId(group.id))
    )
    await withDirectoryLease(lease, async (tx) => {
      await tx
        .update(knowledgeExternalDirectory)
        .set({
          ...(keptStale === 0 ? { lastCompleteSyncAt: sql`clock_timestamp()` } : {}),
          syncLockToken: null,
          syncLockLeaseAt: null,
        })
        .where(directoryIdentity(lease))
    })
    const error = blockingError ?? firstError
    return {
      refreshed,
      keptStale,
      pruned,
      skipped: false,
      inaccessible,
      ...(error && { error }),
    }
  } finally {
    await db
      .update(knowledgeExternalDirectory)
      .set({ syncLockToken: null, syncLockLeaseAt: null })
      .where(
        and(directoryIdentity(lease), eq(knowledgeExternalDirectory.syncLockToken, lease.token))
      )
  }
}

async function upsertGroup(
  input: DirectoryIdentity & { group: ConnectorDirectoryGroup },
  tx: DbTransaction,
  observedAt?: Date
): Promise<string | undefined> {
  const { providerId, tenantId, group } = input
  const [row] = await tx
    .insert(knowledgeExternalGroup)
    .values({
      id: generateId(),
      ...resourceScopeColumns(resourceScopeFromOwner(input)),
      providerId,
      tenantId,
      externalGroupId: canonicalGroupId(group.id),
    })
    .onConflictDoUpdate({
      target: [
        input.organizationId
          ? knowledgeExternalGroup.organizationId
          : knowledgeExternalGroup.workspaceId,
        knowledgeExternalGroup.providerId,
        knowledgeExternalGroup.tenantId,
        knowledgeExternalGroup.externalGroupId,
      ],
      set: { updatedAt: new Date() },
      ...(observedAt
        ? {
            setWhere: or(
              isNull(knowledgeExternalGroup.lastSyncedAt),
              lt(knowledgeExternalGroup.lastSyncedAt, observedAt)
            ),
          }
        : {}),
    })
    .returning({ id: knowledgeExternalGroup.id })
  return row?.id
}

/** The caller owns the transaction and fences it with its directory or content-sync lease. */
export async function persistExternalGroupMembership(
  input: DirectoryIdentity & ConnectorAclGroupMembership & { observedAt: Date },
  tx: DbTransaction
): Promise<void> {
  const groupId = await upsertGroup(input, tx, input.observedAt)
  if (!groupId) return
  await replaceGroupMembers(
    groupId,
    input.memberTokens,
    { ...input, externalGroupId: input.group.id },
    tx,
    input.observedAt
  )
}

/**
 * Membership replacement and its freshness watermark commit together.
 *
 * Writes only the difference. Rewriting a whole group per sync costs two row
 * writes per member every time, and a directory sync overwhelmingly re-observes
 * membership that has not changed. Unconditional replacement had taken this
 * table to ~55M lifetime inserts and ~55M deletes against ~127k live rows —
 * roughly 430x write amplification, holding it at ~91% dead tuples through
 * 2,447 autovacuum cycles, an order of magnitude more than any comparable
 * table. That vacuum load is charged to the same I/O every other query on the
 * instance competes for. The extra read is one index scan of the group's
 * primary-key prefix, and it is what lets an unchanged group write nothing.
 *
 * `created_at` therefore becomes first-observed rather than last-observed. No
 * reader projects it; the group's own `lastSyncedAt` below is the freshness
 * signal, and it is still written every pass.
 */
async function replaceGroupMembers(
  groupId: string,
  memberTokens: string[],
  directory: DirectoryIdentity & { externalGroupId: string },
  tx: DbTransaction,
  observedAt?: Date
): Promise<void> {
  if (memberTokens.some((token) => !isDirectoryMemberToken(token, directory))) {
    throw new Error('Directory membership contains an invalid identity token')
  }
  /**
   * Serializes membership writes for this group before the set is read.
   *
   * The two callers fence on different leases — the directory lease and the
   * connector sync lease — so neither excludes the other, and on the directory
   * path the group upsert commits in a separate transaction from this one, so
   * its row lock is already gone. Without this, the removal set is computed
   * from a snapshot a concurrent pass may have moved past, and a subject that
   * pass inserted would survive a complete enumeration that did not observe it:
   * membership retained rather than revoked. The blind delete this replaced was
   * immune because it never read first.
   */
  await tx
    .select({ id: knowledgeExternalGroup.id })
    .from(knowledgeExternalGroup)
    .where(eq(knowledgeExternalGroup.id, groupId))
    .for('update')
  const desired = new Set(memberTokens)
  const existing = await tx
    .select({ subjectToken: knowledgeExternalGroupMember.subjectToken })
    .from(knowledgeExternalGroupMember)
    .where(eq(knowledgeExternalGroupMember.groupId, groupId))
  const retained = new Set<string>()
  const removed: string[] = []
  for (const row of existing) {
    if (desired.has(row.subjectToken)) retained.add(row.subjectToken)
    else removed.push(row.subjectToken)
  }
  const added = [...desired].filter((subjectToken) => !retained.has(subjectToken))

  for (const batch of chunkArray(removed, MEMBER_WRITE_BATCH_SIZE)) {
    await tx
      .delete(knowledgeExternalGroupMember)
      .where(
        and(
          eq(knowledgeExternalGroupMember.groupId, groupId),
          inArray(knowledgeExternalGroupMember.subjectToken, batch)
        )
      )
  }
  for (const batch of chunkArray(added, MEMBER_WRITE_BATCH_SIZE)) {
    await tx
      .insert(knowledgeExternalGroupMember)
      .values(batch.map((subjectToken) => ({ groupId, subjectToken })))
      .onConflictDoNothing()
  }
  await tx
    .update(knowledgeExternalGroup)
    .set({ lastSyncedAt: observedAt ?? sql`clock_timestamp()`, updatedAt: sql`clock_timestamp()` })
    .where(eq(knowledgeExternalGroup.id, groupId))
}

/** Only a complete provider group listing may prune; each bounded deletion rechecks ownership. */
async function pruneRemovedGroups(lease: DirectoryLease, keep: readonly string[]): Promise<number> {
  let count = 0
  while (true) {
    const removed = await withDirectoryLease(lease, async (tx) => {
      const rows = await tx
        .select({ id: knowledgeExternalGroup.id })
        .from(knowledgeExternalGroup)
        .where(
          and(
            resourceScopeCondition(knowledgeExternalGroup, resourceScopeFromOwner(lease)),
            eq(knowledgeExternalGroup.providerId, lease.providerId),
            eq(knowledgeExternalGroup.tenantId, lease.tenantId),
            ...(keep.length > 0
              ? [notInArray(knowledgeExternalGroup.externalGroupId, [...keep])]
              : []),
            ...(lease.providerId === 'confluence'
              ? [
                  sql`NOT starts_with(${knowledgeExternalGroup.externalGroupId}, ${CONFLUENCE_SPACE_GROUP_PREFIX})`,
                ]
              : [])
          )
        )
        .limit(GROUP_DELETE_BATCH_SIZE)
      if (rows.length === 0) return 0
      await tx.delete(knowledgeExternalGroup).where(
        inArray(
          knowledgeExternalGroup.id,
          rows.map((row) => row.id)
        )
      )
      return rows.length
    })
    count += removed
    if (removed < GROUP_DELETE_BATCH_SIZE) return count
  }
}

/**
 * Refreshes the directory groups the mirrored ACLs refer to.
 *
 * A `g:` token grants nobody until the directory says who is in that group, so
 * the refresh runs in the same pass that writes the tokens — a crawl can never
 * publish grants against membership this workspace has never read.
 *
 * It is rate-limited on its own clock rather than the connector's, so a
 * frequently-syncing connector does not re-read the whole directory every run.
 * Inaccessible external groups retain their previous membership and report a
 * partial refresh; other failures propagate to the caller's retry policy.
 */
export async function refreshMirroredDirectory(input: {
  workspaceId?: string
  organizationId?: string
  connectorConfig: ConnectorConfig
  sourceConfig: Record<string, unknown>
  syncContext: Record<string, unknown>
  accessToken: string
  force?: boolean
}): Promise<DirectoryRefreshResult> {
  const { workspaceId, connectorConfig } = input
  if (!connectorConfig.openDirectory) return { status: 'skipped' }

  try {
    const directory = await connectorConfig.openDirectory(
      input.accessToken,
      input.sourceConfig,
      input.syncContext
    )
    if (!directory) {
      logger.warn('Skipping directory refresh: the connector names no directory', {
        workspaceId,
        connector: connectorConfig.id,
      })
      return { status: 'skipped' }
    }
    const result = await syncExternalDirectoryGroups({
      ...resourceScopeFields(resourceScopeFromOwner(input)),
      directory,
      force: input.force,
    })
    if (result.keptStale > 0) {
      if (result.refreshed > 0 && result.inaccessible === result.keptStale) {
        const notice = `${DIRECTORY_WARNING_PREFIX}${result.keptStale} group memberships could not be verified. Previously verified access expires normally; unverified memberships grant no access. Other groups continue to sync.`
        logger.warn('Directory refreshed with inaccessible external groups', {
          workspaceId,
          tenantId: directory.tenantId,
          refreshed: result.refreshed,
          keptStale: result.keptStale,
        })
        return { status: 'partial', notice }
      }
      throw new Error(`${result.keptStale} group memberships could not be refreshed`, {
        cause: result.error,
      })
    }
    logger.info('Refreshed mirrored directory groups', {
      workspaceId,
      tenantId: directory.tenantId,
      ...result,
    })
    return { status: result.skipped ? 'skipped' : 'refreshed' }
  } catch (error) {
    const diagnostic = getConnectorFailureDiagnostic(error)
    logger.error('Directory refresh failed; serving last-known-good group membership', {
      workspaceId,
      connector: connectorConfig.id,
      error: diagnostic?.message ?? getErrorMessage(error),
      diagnostic,
    })
    throw new ConnectorDirectoryError(`${DIRECTORY_ERROR_PREFIX}${getErrorMessage(error)}`, {
      cause: error,
    })
  }
}

type ConnectorDirectoryRefreshOutcome = 'refreshed' | 'skipped' | 'partial' | 'unusable'

/**
 * Refreshes the directory one admin-mode connector mirrors, from its row.
 *
 * The scheduler's unit of work, run in the background. Resolves the credential
 * the connector syncs as — the credential's own account owner, not the
 * knowledge base owner, since token reads are scoped to `account.userId` and a
 * service account ignores the argument entirely — and opens the directory with
 * the same context a content sync would.
 */
export async function refreshConnectorDirectory(
  connectorId: string,
  requestId: string
): Promise<ConnectorDirectoryRefreshOutcome> {
  const [connector] = await db
    .select({
      id: knowledgeConnector.id,
      connectorType: knowledgeConnector.connectorType,
      accessMode: knowledgeConnector.accessMode,
      credentialId: knowledgeConnector.credentialId,
      encryptedApiKey: knowledgeConnector.encryptedApiKey,
      sourceConfig: knowledgeConnector.sourceConfig,
      workspaceId: knowledgeBase.workspaceId,
      organizationId: knowledgeBase.organizationId,
      knowledgeBaseOwnerId: knowledgeBase.userId,
      isSearchIndex: knowledgeBase.isSearchIndex,
      updatedAt: knowledgeConnector.updatedAt,
      lastSyncError: knowledgeConnector.lastSyncError,
    })
    .from(knowledgeConnector)
    .innerJoin(knowledgeBase, eq(knowledgeConnector.knowledgeBaseId, knowledgeBase.id))
    .where(
      and(
        eq(knowledgeConnector.id, connectorId),
        inArray(knowledgeConnector.status, RUNNABLE_CONNECTOR_STATUSES),
        isNull(knowledgeConnector.archivedAt),
        isNull(knowledgeConnector.deletedAt),
        isNull(knowledgeBase.deletedAt),
        /** Queued before its workspace retired; nothing in a retired workspace syncs. */
        workspaceNotRetired(knowledgeBase.workspaceId)
      )
    )
    .limit(1)
  if (
    !connector ||
    !requiresConnectorIndexing(connector.isSearchIndex) ||
    !mirrorsSourceAcls(connector.accessMode) ||
    (!connector.workspaceId && !connector.organizationId)
  ) {
    return 'skipped'
  }

  return withResourceOutboundScope(
    connector,
    async (): Promise<ConnectorDirectoryRefreshOutcome> => {
      if (
        !(
          await resolveKnowledgeAccessAvailability(
            resourceScopeFields(resourceScopeFromOwner(connector))
          )
        ).sourceMirrored
      ) {
        return 'skipped'
      }

      const connectorConfig = CONNECTOR_REGISTRY[connector.connectorType]
      if (!connectorConfig?.openDirectory) return 'skipped'

      const credentialUserId = await resolveConnectorTokenUserId({
        credentialId: connector.credentialId,
        ...resourceScopeFields(resourceScopeFromOwner(connector)),
        fallbackUserId: connector.knowledgeBaseOwnerId,
      })
      if (!credentialUserId) return 'unusable'

      const sourceConfig = connector.sourceConfig as Record<string, unknown>
      const token = await resolveConnectorAccessToken({
        auth: connectorConfig.auth,
        accessMode: 'admin',
        connector,
        userId: credentialUserId,
        requestId,
        scope: resourceScopeFromOwner(connector),
        sourceConfig,
      })
      if (!token) return 'unusable'

      const recordError = async (lastSyncError: string | null) => {
        await db
          .update(knowledgeConnector)
          .set({ lastSyncError, updatedAt: new Date() })
          .where(
            and(
              eq(knowledgeConnector.id, connector.id),
              eq(knowledgeConnector.updatedAt, connector.updatedAt),
              isNull(knowledgeConnector.syncLockToken),
              isNull(knowledgeConnector.memberSyncLockToken),
              isNull(knowledgeConnector.archivedAt),
              isNull(knowledgeConnector.deletedAt)
            )
          )
      }
      try {
        const syncContext = syncContextForToken(token)
        await connectorConfig.permissionConfig?.populateSyncContext(connector.id, syncContext)
        const outcome = await refreshMirroredDirectory({
          ...resourceScopeFields(resourceScopeFromOwner(connector)),
          connectorConfig,
          sourceConfig,
          syncContext,
          accessToken: token.accessToken,
          force: hasDirectorySyncNotice(connector.lastSyncError),
        })
        if (outcome.status === 'partial') {
          await recordError(replaceDirectorySyncNotice(connector.lastSyncError, outcome.notice))
        } else if (
          outcome.status === 'refreshed' &&
          hasDirectorySyncNotice(connector.lastSyncError)
        ) {
          await recordError(replaceDirectorySyncNotice(connector.lastSyncError, null))
        }
        return outcome.status
      } catch (error) {
        const diagnostic = getConnectorFailureDiagnostic(error)
        await recordError(
          replaceDirectorySyncNotice(
            connector.lastSyncError,
            diagnostic ? `${DIRECTORY_ERROR_PREFIX}${diagnostic.message}` : getErrorMessage(error)
          )
        )
        throw error
      }
    }
  )
}
