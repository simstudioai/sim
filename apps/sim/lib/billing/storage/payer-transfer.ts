import {
  document,
  knowledgeBase,
  knowledgeConnector,
  organization,
  project,
  userStats,
  workspace,
  workspaceFiles,
  workspaceUsageBudget,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { selectPayerOrganizationIds } from '@/lib/billing/core/payer-organization'
import type { BillingEntity } from '@/lib/billing/core/usage-log'
import type { ProjectStorageOwnerSnapshot } from '@/lib/billing/storage/context'
import { compareStoragePayerKeys, getStoragePayerKey } from '@/lib/billing/storage/entity'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { lockProjects } from '@/lib/projects/membership'

const logger = createLogger('WorkspaceStoragePayerTransfer')

interface ExactWorkspaceStorageRow {
  [key: string]: unknown
  document_bytes: number | string
  workspace_file_bytes: number | string
  workspace_file_missing_size_count: number | string
}

interface BatchExactWorkspaceStorageRow extends ExactWorkspaceStorageRow {
  workspace_id: string
}

interface WorkspaceStoragePayer {
  billedAccountUserId: string
  organizationId: string | null
}

export interface ChangeWorkspaceStoragePayerParams extends WorkspaceStoragePayer {
  workspaceId: string
  expectedCurrentPayer?: WorkspaceStoragePayer
}

export interface ChangeWorkspaceStoragePayerResult {
  billableBytes: number
  newPayer: BillingEntity
  oldPayer: BillingEntity
  repairedWorkspaceLedger: boolean
}

export interface ChangeProjectStoragePayerParams extends ProjectStorageOwnerSnapshot {
  expectedCurrentOwner: Pick<ProjectStorageOwnerSnapshot, 'ownerId' | 'organizationId'>
}

/** Payer transfer contribution: current file heads, including archived files, excluding historical versions. */
export interface ChangeProjectStoragePayerResult {
  projectId: string
  billableBytes: number
  oldPayer: BillingEntity
  newPayer: BillingEntity
}

interface RemovedProjectStorageContribution {
  projectId: string
  billableBytes: number
  payer: BillingEntity
}

interface PayerStorageDelta {
  incomingBytes: number
  outgoingBytes: number
}

/**
 * `payerOrganizationIds` holds the organizations among the rows that pay for their own resources
 * ({@link selectPayerOrganizationIds}); a personal organization's workspaces and Projects bill
 * their billed account and owner personally.
 */
function getWorkspacePayer(
  row: WorkspaceStoragePayer,
  payerOrganizationIds: ReadonlySet<string>
): BillingEntity {
  return row.organizationId && payerOrganizationIds.has(row.organizationId)
    ? { type: 'organization', id: row.organizationId }
    : { type: 'user', id: row.billedAccountUserId }
}

function getProjectPayer(
  row: { ownerId: string; organizationId: string | null },
  payerOrganizationIds: ReadonlySet<string>
): BillingEntity {
  return row.organizationId && payerOrganizationIds.has(row.organizationId)
    ? { type: 'organization', id: row.organizationId }
    : { type: 'user', id: row.ownerId }
}

function parseExactBytes(value: number | string, label: string): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${label} storage total: ${String(value)}`)
  }
  return parsed
}

/**
 * Computes one workspace's live billable bytes with two index-bounded scalar
 * aggregates. Archived workspace files and documents remain billable while
 * their objects are retained; mothership files, connector documents, and
 * deleted documents are excluded. A detaching connector's reservation counts:
 * it was charged when the connector was removed with its documents kept.
 */
async function getExactWorkspaceStorageBytes(tx: DbOrTx, workspaceId: string): Promise<number> {
  const [row] = await tx.execute<ExactWorkspaceStorageRow>(sql`
    SELECT
      COALESCE((
        SELECT SUM(${workspaceFiles.sizeBytes})
        FROM ${workspaceFiles}
        WHERE ${workspaceFiles.workspaceId} = ${workspaceId}
          AND ${workspaceFiles.context} = 'workspace'
      ), 0)::bigint AS workspace_file_bytes,
      (
        SELECT COUNT(*)
        FROM ${workspaceFiles}
        WHERE ${workspaceFiles.workspaceId} = ${workspaceId}
          AND ${workspaceFiles.context} = 'workspace'
          AND ${workspaceFiles.sizeBytes} IS NULL
      )::bigint AS workspace_file_missing_size_count,
      COALESCE((
        SELECT SUM(${document.fileSize}::bigint)
        FROM ${document}
        INNER JOIN ${knowledgeBase}
          ON ${knowledgeBase.id} = ${document.knowledgeBaseId}
        WHERE ${knowledgeBase.workspaceId} = ${workspaceId}
          AND ${document.connectorId} IS NULL
          AND ${document.deletedAt} IS NULL
      ), 0)::bigint + COALESCE((
        SELECT SUM(${knowledgeConnector.detachReservedBytes})
        FROM ${knowledgeConnector}
        INNER JOIN ${knowledgeBase}
          ON ${knowledgeBase.id} = ${knowledgeConnector.knowledgeBaseId}
        WHERE ${knowledgeBase.workspaceId} = ${workspaceId}
          AND ${knowledgeConnector.detachedAt} IS NOT NULL
      ), 0)::bigint AS document_bytes
  `)

  if (!row) {
    throw new Error(`Could not recompute storage for workspace ${workspaceId}`)
  }
  if (parseExactBytes(row.workspace_file_missing_size_count, 'missing workspace file size') > 0) {
    throw new Error(`Workspace ${workspaceId} has files missing canonical size_bytes metadata`)
  }

  const workspaceFileBytes = parseExactBytes(row.workspace_file_bytes, 'workspace file')
  const documentBytes = parseExactBytes(row.document_bytes, 'knowledge document')
  const total = workspaceFileBytes + documentBytes
  if (!Number.isSafeInteger(total)) {
    throw new Error(`Workspace ${workspaceId} storage total exceeds the safe integer range`)
  }
  return total
}

/**
 * Locks a payer row and returns its current aggregate. A missing source can be
 * historical drift and is represented as `null`; callers must reject a
 * missing destination. `FOR NO KEY UPDATE` avoids upgrading the implicit
 * foreign-key `FOR KEY SHARE` this transaction may already hold; see the
 * module header of `lib/billing/storage/tracking.ts`.
 */
async function lockStoragePayer(tx: DbOrTx, payer: BillingEntity): Promise<number | null> {
  if (payer.type === 'organization') {
    const [row] = await tx
      .select({ storageUsedBytes: organization.storageUsedBytes })
      .from(organization)
      .where(eq(organization.id, payer.id))
      .for('no key update')
      .limit(1)
    return row?.storageUsedBytes ?? null
  }

  const [row] = await tx
    .select({ storageUsedBytes: userStats.storageUsedBytes })
    .from(userStats)
    .where(eq(userStats.userId, payer.id))
    .for('no key update')
    .limit(1)
  return row?.storageUsedBytes ?? null
}

async function setStoragePayerUsage(
  tx: DbOrTx,
  payer: BillingEntity,
  storageUsedBytes: number
): Promise<void> {
  if (payer.type === 'organization') {
    await tx.update(organization).set({ storageUsedBytes }).where(eq(organization.id, payer.id))
    return
  }

  await tx.update(userStats).set({ storageUsedBytes }).where(eq(userStats.userId, payer.id))
}

/**
 * Computes exact live storage totals for all payer-changing workspaces with one
 * grouped query. Workspaces absent from both aggregate branches correctly
 * remain at zero.
 */
async function getExactWorkspaceStorageBytesBatch(
  tx: DbOrTx,
  workspaceIds: string[]
): Promise<Map<string, number>> {
  const exactBytesByWorkspaceId = new Map(workspaceIds.map((workspaceId) => [workspaceId, 0]))
  if (workspaceIds.length === 0) return exactBytesByWorkspaceId

  const rows = await tx.execute<BatchExactWorkspaceStorageRow>(sql`
    SELECT
      storage_by_workspace.workspace_id,
      COALESCE(SUM(storage_by_workspace.workspace_file_bytes), 0)::bigint
        AS workspace_file_bytes,
      COALESCE(SUM(storage_by_workspace.document_bytes), 0)::bigint
        AS document_bytes,
      COALESCE(SUM(storage_by_workspace.workspace_file_missing_size_count), 0)::bigint
        AS workspace_file_missing_size_count
    FROM (
      SELECT
        ${workspaceFiles.workspaceId} AS workspace_id,
        SUM(${workspaceFiles.sizeBytes}) AS workspace_file_bytes,
        0::bigint AS document_bytes,
        COUNT(*) FILTER (WHERE ${workspaceFiles.sizeBytes} IS NULL)::bigint
          AS workspace_file_missing_size_count
      FROM ${workspaceFiles}
      WHERE ${inArray(workspaceFiles.workspaceId, workspaceIds)}
        AND ${workspaceFiles.context} = 'workspace'
      GROUP BY ${workspaceFiles.workspaceId}

      UNION ALL

      SELECT
        ${knowledgeBase.workspaceId} AS workspace_id,
        0::bigint AS workspace_file_bytes,
        SUM(${document.fileSize}::bigint) AS document_bytes,
        0::bigint AS workspace_file_missing_size_count
      FROM ${document}
      INNER JOIN ${knowledgeBase}
        ON ${knowledgeBase.id} = ${document.knowledgeBaseId}
      WHERE ${inArray(knowledgeBase.workspaceId, workspaceIds)}
        AND ${document.connectorId} IS NULL
        AND ${document.deletedAt} IS NULL
      GROUP BY ${knowledgeBase.workspaceId}

      UNION ALL

      SELECT
        ${knowledgeBase.workspaceId} AS workspace_id,
        0::bigint AS workspace_file_bytes,
        SUM(${knowledgeConnector.detachReservedBytes}) AS document_bytes,
        0::bigint AS workspace_file_missing_size_count
      FROM ${knowledgeConnector}
      INNER JOIN ${knowledgeBase}
        ON ${knowledgeBase.id} = ${knowledgeConnector.knowledgeBaseId}
      WHERE ${inArray(knowledgeBase.workspaceId, workspaceIds)}
        AND ${knowledgeConnector.detachedAt} IS NOT NULL
      GROUP BY ${knowledgeBase.workspaceId}
    ) storage_by_workspace
    GROUP BY storage_by_workspace.workspace_id
    ORDER BY storage_by_workspace.workspace_id
  `)

  for (const row of rows) {
    if (parseExactBytes(row.workspace_file_missing_size_count, 'missing workspace file size') > 0) {
      throw new Error(
        `Workspace ${row.workspace_id} has files missing canonical size_bytes metadata`
      )
    }
    const workspaceFileBytes = parseExactBytes(row.workspace_file_bytes, 'workspace file')
    const documentBytes = parseExactBytes(row.document_bytes, 'knowledge document')
    const total = workspaceFileBytes + documentBytes
    if (!Number.isSafeInteger(total)) {
      throw new Error(`Workspace ${row.workspace_id} storage total exceeds the safe integer range`)
    }
    exactBytesByWorkspaceId.set(row.workspace_id, total)
  }

  return exactBytesByWorkspaceId
}

/**
 * Locks all distinct payer rows with every user payer first, followed by every
 * organization payer, and ascending IDs within each payer type.
 */
async function lockStoragePayers(
  tx: DbOrTx,
  payerByKey: Map<string, BillingEntity>
): Promise<Map<string, number | null>> {
  const usageByKey = new Map<string, number | null>(
    [...payerByKey.keys()].map((key) => [key, null])
  )
  const sortedPayers = [...payerByKey.entries()].sort(([left], [right]) =>
    compareStoragePayerKeys(left, right)
  )
  const userIds = sortedPayers
    .filter(([, payer]) => payer.type === 'user')
    .map(([, payer]) => payer.id)
  const organizationIds = sortedPayers
    .filter(([, payer]) => payer.type === 'organization')
    .map(([, payer]) => payer.id)

  if (userIds.length > 0) {
    const rows = await tx
      .select({ id: userStats.userId, storageUsedBytes: userStats.storageUsedBytes })
      .from(userStats)
      .where(inArray(userStats.userId, userIds))
      .orderBy(asc(userStats.userId))
      .for('no key update')
    for (const row of rows) {
      usageByKey.set(getStoragePayerKey({ type: 'user', id: row.id }), row.storageUsedBytes)
    }
  }

  if (organizationIds.length > 0) {
    const rows = await tx
      .select({ id: organization.id, storageUsedBytes: organization.storageUsedBytes })
      .from(organization)
      .where(inArray(organization.id, organizationIds))
      .orderBy(asc(organization.id))
      .for('no key update')
    for (const row of rows) {
      usageByKey.set(getStoragePayerKey({ type: 'organization', id: row.id }), row.storageUsedBytes)
    }
  }

  return usageByKey
}

/**
 * Applies all payer aggregate updates with one conditional update per payer
 * table.
 */
async function setStoragePayerUsagesBatch(
  tx: DbOrTx,
  payerByKey: Map<string, BillingEntity>,
  nextUsageByKey: Map<string, number>
): Promise<void> {
  const sortedUpdates = [...nextUsageByKey.entries()].sort(([left], [right]) =>
    compareStoragePayerKeys(left, right)
  )
  const organizationUpdates = sortedUpdates.flatMap(([key, storageUsedBytes]) => {
    const payer = payerByKey.get(key)
    return payer?.type === 'organization' ? [{ payerId: payer.id, storageUsedBytes }] : []
  })
  const userUpdates = sortedUpdates.flatMap(([key, storageUsedBytes]) => {
    const payer = payerByKey.get(key)
    return payer?.type === 'user' ? [{ payerId: payer.id, storageUsedBytes }] : []
  })

  if (userUpdates.length > 0) {
    await tx
      .update(userStats)
      .set({
        storageUsedBytes: sql`CASE ${userStats.userId} ${sql.join(
          userUpdates.map(
            ({ payerId, storageUsedBytes }) => sql`WHEN ${payerId} THEN ${storageUsedBytes}`
          ),
          sql.raw(' ')
        )} ELSE ${userStats.storageUsedBytes} END`,
      })
      .where(
        inArray(
          userStats.userId,
          userUpdates.map(({ payerId }) => payerId)
        )
      )
  }

  if (organizationUpdates.length > 0) {
    await tx
      .update(organization)
      .set({
        storageUsedBytes: sql`CASE ${organization.id} ${sql.join(
          organizationUpdates.map(
            ({ payerId, storageUsedBytes }) => sql`WHEN ${payerId} THEN ${storageUsedBytes}`
          ),
          sql.raw(' ')
        )} ELSE ${organization.storageUsedBytes} END`,
      })
      .where(
        inArray(
          organization.id,
          organizationUpdates.map(({ payerId }) => payerId)
        )
      )
  }
}

/**
 * A workspace that changes organization stops being its member's member workspace, is no longer
 * retired there, and is no longer managed by the organization it left or tied to that
 * organization's request reference. Every organization move and detach changes the payer through
 * this batch.
 */
function organizationMarkerResets(movedOrganization: Array<{ workspaceId: string }>) {
  if (movedOrganization.length === 0) return {}
  const moved = sql`${workspace.id} IN (${sql.join(
    movedOrganization.map((update) => sql`${update.workspaceId}`),
    sql.raw(', ')
  )})`
  return {
    memberUserId: sql`CASE WHEN ${moved} THEN NULL ELSE ${workspace.memberUserId} END`,
    retiredAt: sql`CASE WHEN ${moved} THEN NULL ELSE ${workspace.retiredAt} END`,
    managedByOrganization: sql`CASE WHEN ${moved} THEN false ELSE ${workspace.managedByOrganization} END`,
    externalRef: sql`CASE WHEN ${moved} THEN NULL ELSE ${workspace.externalRef} END`,
    externalRequestFingerprint: sql`CASE WHEN ${moved} THEN NULL ELSE ${workspace.externalRequestFingerprint} END`,
  }
}

/**
 * A workspace that leaves its organization leaves its credit budget behind (SIM-1156): the row is
 * deleted in the move's transaction, so no usage after the move is stamped against it.
 */
async function dropMovedWorkspaceBudgets(tx: DbOrTx, workspaceIds: string[]): Promise<void> {
  if (workspaceIds.length === 0) return
  await tx
    .delete(workspaceUsageBudget)
    .where(inArray(workspaceUsageBudget.workspaceId, workspaceIds))
}

/**
 * Locks workspace rows in ascending ID order and changes their payer metadata and exact
 * live byte totals. The caller already holds every affected payer row and applies the
 * returned contributions once, so no payer ledger is written here.
 */
async function changeWorkspaceStoragePayers(
  tx: DbOrTx,
  changes: ChangeWorkspaceStoragePayerParams[]
): Promise<ChangeWorkspaceStoragePayerResult[]> {
  if (changes.length === 0) return []

  const changesByWorkspaceId = new Map(
    changes.map((change) => [change.workspaceId, change] as const)
  )
  if (changesByWorkspaceId.size !== changes.length) {
    throw new Error('Storage payer batch contains duplicate workspace IDs')
  }

  const workspaceIds = [...changesByWorkspaceId.keys()].sort()
  const lockedWorkspaces = await tx
    .select({
      id: workspace.id,
      billedAccountUserId: workspace.billedAccountUserId,
      organizationId: workspace.organizationId,
      storageUsedBytes: workspace.storageUsedBytes,
    })
    .from(workspace)
    .where(inArray(workspace.id, workspaceIds))
    .orderBy(asc(workspace.id))
    .for('no key update')

  const workspaceById = new Map(lockedWorkspaces.map((row) => [row.id, row]))
  const payerOrganizationIds = await selectPayerOrganizationIds(tx, [
    ...lockedWorkspaces.map((row) => row.organizationId),
    ...changes.map((change) => change.organizationId),
  ])
  for (const workspaceId of workspaceIds) {
    const lockedWorkspace = workspaceById.get(workspaceId)
    const change = changesByWorkspaceId.get(workspaceId)
    if (!lockedWorkspace || !change) {
      throw new Error(`Workspace ${workspaceId} not found during storage payer change`)
    }
    if (
      change.expectedCurrentPayer &&
      (lockedWorkspace.organizationId !== change.expectedCurrentPayer.organizationId ||
        lockedWorkspace.billedAccountUserId !== change.expectedCurrentPayer.billedAccountUserId)
    ) {
      throw new Error(`Workspace ${workspaceId} payer changed before the transaction lock`)
    }
  }

  const payerChangingWorkspaceIds = workspaceIds.filter((workspaceId) => {
    const lockedWorkspace = workspaceById.get(workspaceId)
    const change = changesByWorkspaceId.get(workspaceId)
    if (!lockedWorkspace || !change) return false
    return (
      getStoragePayerKey(getWorkspacePayer(lockedWorkspace, payerOrganizationIds)) !==
      getStoragePayerKey(getWorkspacePayer(change, payerOrganizationIds))
    )
  })

  const exactBytesByWorkspaceId = await getExactWorkspaceStorageBytesBatch(
    tx,
    payerChangingWorkspaceIds
  )

  const resultsByWorkspaceId = new Map<string, ChangeWorkspaceStoragePayerResult>()
  const workspaceUpdates = workspaceIds.map((workspaceId) => {
    const lockedWorkspace = workspaceById.get(workspaceId)
    const change = changesByWorkspaceId.get(workspaceId)
    if (!lockedWorkspace || !change) {
      throw new Error(`Workspace ${workspaceId} disappeared during storage payer change`)
    }
    const oldPayer = getWorkspacePayer(lockedWorkspace, payerOrganizationIds)
    const newPayer = getWorkspacePayer(change, payerOrganizationIds)
    const payerChanged = getStoragePayerKey(oldPayer) !== getStoragePayerKey(newPayer)
    const billableBytes = payerChanged
      ? (exactBytesByWorkspaceId.get(workspaceId) ?? 0)
      : lockedWorkspace.storageUsedBytes
    const repairedWorkspaceLedger =
      payerChanged && lockedWorkspace.storageUsedBytes !== billableBytes
    resultsByWorkspaceId.set(workspaceId, {
      billableBytes,
      newPayer,
      oldPayer,
      repairedWorkspaceLedger,
    })
    return { ...change, storageUsedBytes: billableBytes }
  })

  const movedOrganization = workspaceUpdates.filter(
    (update) => workspaceById.get(update.workspaceId)?.organizationId !== update.organizationId
  )
  await tx
    .update(workspace)
    .set({
      billedAccountUserId: sql`CASE ${workspace.id} ${sql.join(
        workspaceUpdates.map(
          (update) => sql`WHEN ${update.workspaceId} THEN ${update.billedAccountUserId}`
        ),
        sql.raw(' ')
      )} ELSE ${workspace.billedAccountUserId} END`,
      organizationId: sql`CASE ${workspace.id} ${sql.join(
        workspaceUpdates.map(
          (update) => sql`WHEN ${update.workspaceId} THEN ${update.organizationId}`
        ),
        sql.raw(' ')
      )} ELSE ${workspace.organizationId} END`,
      storageUsedBytes: sql`CASE ${workspace.id} ${sql.join(
        workspaceUpdates.map(
          (update) => sql`WHEN ${update.workspaceId} THEN ${update.storageUsedBytes}`
        ),
        sql.raw(' ')
      )} ELSE ${workspace.storageUsedBytes} END`,
      ...organizationMarkerResets(movedOrganization),
    })
    .where(inArray(workspace.id, workspaceIds))
  await dropMovedWorkspaceBudgets(
    tx,
    movedOrganization.map((update) => update.workspaceId)
  )

  logger.info('Changed workspace storage payers in batch', {
    workspaceCount: workspaceIds.length,
    payerChangingWorkspaceCount: payerChangingWorkspaceIds.length,
  })

  return changes.map((change) => {
    const result = resultsByWorkspaceId.get(change.workspaceId)
    if (!result) {
      throw new Error(`Workspace ${change.workspaceId} result missing after storage payer change`)
    }
    return result
  })
}

/**
 * Updates organization-workspace billed-account metadata without touching
 * storage ledgers. The organization remains the payer, so one conditional
 * update is both the concurrency check and the complete mutation.
 */
export async function changeOrganizationWorkspaceBilledAccountsInTx(
  tx: DbOrTx,
  params: {
    organizationId: string
    expectedCurrentBilledAccountUserId: string
    billedAccountUserId: string
  }
): Promise<string[]> {
  await tx
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, params.organizationId),
        eq(workspace.billedAccountUserId, params.expectedCurrentBilledAccountUserId)
      )
    )
    .orderBy(asc(workspace.id))
    .for('no key update')

  const rows = await tx
    .update(workspace)
    .set({ billedAccountUserId: params.billedAccountUserId })
    .where(
      and(
        eq(workspace.organizationId, params.organizationId),
        eq(workspace.billedAccountUserId, params.expectedCurrentBilledAccountUserId)
      )
    )
    .returning({ id: workspace.id })

  return rows.map((row) => row.id)
}

/**
 * Changes one workspace's storage payer inside the caller's short database
 * transaction.
 *
 * The workspace row is locked first. If its billing entity is unchanged, only
 * payer metadata is updated; no aggregate query or payer lock is needed.
 * Otherwise, live bytes are recomputed and distinct old/new payer rows are
 * locked with users before organizations and ascending IDs within each type.
 * The exact live workspace total is assigned to the workspace ledger and
 * transferred without a destination quota check. Historical source drift is
 * repaired conservatively by clamping an underfunded source to zero; a missing
 * destination always fails the transaction.
 */
export async function changeWorkspaceStoragePayerInTx(
  tx: DbOrTx,
  params: ChangeWorkspaceStoragePayerParams
): Promise<ChangeWorkspaceStoragePayerResult> {
  const [lockedWorkspace] = await tx
    .select({
      id: workspace.id,
      billedAccountUserId: workspace.billedAccountUserId,
      organizationId: workspace.organizationId,
      storageUsedBytes: workspace.storageUsedBytes,
    })
    .from(workspace)
    .where(eq(workspace.id, params.workspaceId))
    .for('no key update')
    .limit(1)

  if (!lockedWorkspace) {
    throw new Error(`Workspace ${params.workspaceId} not found during storage payer change`)
  }

  if (
    params.expectedCurrentPayer &&
    (lockedWorkspace.organizationId !== params.expectedCurrentPayer.organizationId ||
      lockedWorkspace.billedAccountUserId !== params.expectedCurrentPayer.billedAccountUserId)
  ) {
    throw new Error(`Workspace ${params.workspaceId} payer changed before the transaction lock`)
  }

  const payerOrganizationIds = await selectPayerOrganizationIds(tx, [
    lockedWorkspace.organizationId,
    params.organizationId,
  ])
  const oldPayer = getWorkspacePayer(lockedWorkspace, payerOrganizationIds)
  const newPayer = getWorkspacePayer(params, payerOrganizationIds)
  const oldPayerKey = getStoragePayerKey(oldPayer)
  const newPayerKey = getStoragePayerKey(newPayer)

  if (oldPayerKey === newPayerKey) {
    await tx
      .update(workspace)
      .set({
        billedAccountUserId: params.billedAccountUserId,
        organizationId: params.organizationId,
      })
      .where(eq(workspace.id, params.workspaceId))

    logger.info('Updated workspace storage payer metadata', {
      workspaceId: params.workspaceId,
      payer: oldPayerKey,
    })

    return {
      billableBytes: lockedWorkspace.storageUsedBytes,
      newPayer,
      oldPayer,
      repairedWorkspaceLedger: false,
    }
  }

  const exactBytes = await getExactWorkspaceStorageBytes(tx, params.workspaceId)
  const payerByKey = new Map<string, BillingEntity>([
    [oldPayerKey, oldPayer],
    [newPayerKey, newPayer],
  ])
  const payerUsageByKey = new Map<string, number | null>()
  const sortedPayers = [...payerByKey.entries()].sort(([left], [right]) =>
    compareStoragePayerKeys(left, right)
  )

  for (const [key, payer] of sortedPayers) {
    payerUsageByKey.set(key, await lockStoragePayer(tx, payer))
  }

  const destinationUsage = payerUsageByKey.get(newPayerKey)
  if (destinationUsage === null || destinationUsage === undefined) {
    throw new Error(`Storage destination payer ${newPayerKey} not found`)
  }

  const repairedWorkspaceLedger = lockedWorkspace.storageUsedBytes !== exactBytes
  if (repairedWorkspaceLedger) {
    logger.warn('Repairing workspace storage ledger during payer change', {
      workspaceId: params.workspaceId,
      previousBytes: lockedWorkspace.storageUsedBytes,
      exactBytes,
      oldPayer: oldPayerKey,
      newPayer: newPayerKey,
    })
  }

  const sourceUsage = payerUsageByKey.get(oldPayerKey)
  if (sourceUsage === null || sourceUsage === undefined) {
    logger.warn('Storage source payer is missing during workspace payer change', {
      workspaceId: params.workspaceId,
      sourcePayer: oldPayerKey,
      destinationPayer: newPayerKey,
      transferredBytes: exactBytes,
    })
  } else {
    const nextSourceUsage = Math.max(0, sourceUsage - exactBytes)
    if (sourceUsage < exactBytes) {
      logger.warn('Clamping drifted source storage aggregate during workspace payer change', {
        workspaceId: params.workspaceId,
        sourcePayer: oldPayerKey,
        sourceUsage,
        transferredBytes: exactBytes,
      })
    }
    await setStoragePayerUsage(tx, oldPayer, nextSourceUsage)
  }

  const nextDestinationUsage = destinationUsage + exactBytes
  if (!Number.isSafeInteger(nextDestinationUsage)) {
    throw new Error(`Storage destination payer ${newPayerKey} exceeds the safe integer range`)
  }
  await setStoragePayerUsage(tx, newPayer, nextDestinationUsage)

  await tx
    .update(workspace)
    .set({
      billedAccountUserId: params.billedAccountUserId,
      organizationId: params.organizationId,
      storageUsedBytes: exactBytes,
    })
    .where(eq(workspace.id, params.workspaceId))
  if (lockedWorkspace.organizationId !== params.organizationId) {
    await dropMovedWorkspaceBudgets(tx, [params.workspaceId])
  }

  logger.info('Changed workspace storage payer', {
    workspaceId: params.workspaceId,
    oldPayer: oldPayerKey,
    newPayer: newPayerKey,
    transferredBytes: exactBytes,
    repairedWorkspaceLedger,
  })

  return {
    billableBytes: exactBytes,
    newPayer,
    oldPayer,
    repairedWorkspaceLedger,
  }
}

/**
 * Transfers each Project's retained current heads once and changes its owner in the same
 * transaction. Callers acquire all affected owner locks before any payer or file locks;
 * environment ownership changes required by Project lifecycle checks share this transaction.
 * History is retained without an additional charge, and ownership transfers do not enforce quota.
 */
export async function changeProjectStoragePayersInTx(
  tx: DbTransaction,
  changes: readonly ChangeProjectStoragePayerParams[]
): Promise<ChangeProjectStoragePayerResult[]> {
  await lockProjects(
    tx,
    changes.map((change) => change.projectId)
  )
  return changeProjectStoragePayers(tx, changes, false)
}

/** The caller holds every changed Project's lock. */
async function changeProjectStoragePayers(
  tx: DbTransaction,
  changes: readonly ChangeProjectStoragePayerParams[],
  deferPayerUpdates: boolean
): Promise<ChangeProjectStoragePayerResult[]> {
  if (!changes.length) return []
  const changesById = new Map(changes.map((change) => [change.projectId, change]))
  if (changesById.size !== changes.length)
    throw new Error('Storage payer batch contains duplicate Project IDs')
  const projectIds = [...changesById.keys()].sort()
  const owners = await tx
    .select({ id: project.id, ownerId: project.ownerId, organizationId: project.organizationId })
    .from(project)
    .where(inArray(project.id, projectIds))
    .orderBy(asc(project.id))
    .for('update')
  const ownersById = new Map(owners.map((owner) => [owner.id, owner]))
  const payerOrganizationIds = await selectPayerOrganizationIds(tx, [
    ...owners.map((owner) => owner.organizationId),
    ...changes.map((change) => change.organizationId),
  ])
  const resultById = new Map<string, ChangeProjectStoragePayerResult>()
  for (const id of projectIds) {
    const owner = ownersById.get(id)
    const change = changesById.get(id)
    if (!owner || !change) throw new Error(`Project ${id} not found during storage payer change`)
    if (
      owner.ownerId !== change.expectedCurrentOwner.ownerId ||
      owner.organizationId !== change.expectedCurrentOwner.organizationId
    )
      throw new Error(`Project ${id} owner changed before the transaction lock`)
    const oldPayer = getProjectPayer(owner, payerOrganizationIds)
    const newPayer = getProjectPayer(change, payerOrganizationIds)
    resultById.set(id, { projectId: id, billableBytes: 0, oldPayer, newPayer })
  }
  const totals = await getExactProjectStorageBytes(tx, projectIds)
  for (const [projectId, bytes] of totals) {
    const result = resultById.get(projectId)
    if (!result) throw new Error('Unexpected Project storage aggregate')
    result.billableBytes = bytes
  }
  if (!deferPayerUpdates) {
    await applyPayerContributionTransfers(tx, [...resultById.values()])
  }

  for (const id of projectIds) {
    const change = changesById.get(id)
    if (!change) throw new Error(`Project ${id} change is missing`)
    await tx
      .update(project)
      .set({
        ownerId: change.ownerId,
        organizationId: change.organizationId,
        updatedAt: new Date(),
      })
      .where(eq(project.id, id))
  }
  return changes.map((change) => {
    const result = resultById.get(change.projectId)
    if (!result) throw new Error(`Project ${change.projectId} result is missing`)
    return result
  })
}

async function getExactProjectStorageBytes(tx: DbTransaction, projectIds: string[]) {
  const bytesById = new Map<string, number>(projectIds.map((id) => [id, 0]))
  if (!projectIds.length) return bytesById
  const totals = await tx
    .select({
      projectId: workspaceFiles.projectId,
      bytes: sql<string>`coalesce(sum(${workspaceFiles.sizeBytes}), 0)::text`,
      invalidCount: sql<number>`count(*) FILTER (WHERE ${workspaceFiles.sizeBytes} IS NULL OR ${workspaceFiles.sizeBytes} < 0)::integer`,
    })
    .from(workspaceFiles)
    .where(
      and(eq(workspaceFiles.context, 'project'), inArray(workspaceFiles.projectId, projectIds))
    )
    .groupBy(workspaceFiles.projectId)
  for (const total of totals) {
    if (!total.projectId || total.invalidCount > 0)
      throw new Error('Project has invalid canonical size metadata')
    if (!bytesById.has(total.projectId)) throw new Error('Unexpected Project storage aggregate')
    bytesById.set(total.projectId, parseExactBytes(total.bytes, 'Project file'))
  }
  return bytesById
}

/** Source repair clamps the entire outgoing batch before any incoming contribution is added. */
async function applyPayerContributionTransfers(
  tx: DbTransaction,
  contributions: readonly {
    billableBytes: number
    oldPayer: BillingEntity
    newPayer: BillingEntity | null
  }[]
): Promise<void> {
  const payerByKey = new Map<string, BillingEntity>()
  for (const { oldPayer, newPayer } of contributions) {
    if (newPayer && getStoragePayerKey(oldPayer) === getStoragePayerKey(newPayer)) continue
    payerByKey.set(getStoragePayerKey(oldPayer), oldPayer)
    if (newPayer) payerByKey.set(getStoragePayerKey(newPayer), newPayer)
  }
  const usageByKey = await lockStoragePayers(tx, payerByKey)
  const deltas = new Map<string, PayerStorageDelta>()
  for (const result of contributions) {
    if (result.billableBytes === 0) continue
    const sourceKey = getStoragePayerKey(result.oldPayer)
    const destinationKey = result.newPayer ? getStoragePayerKey(result.newPayer) : null
    if (sourceKey === destinationKey) continue
    if (destinationKey && usageByKey.get(destinationKey) == null)
      throw new Error(`Storage destination payer ${destinationKey} not found`)
    const source = deltas.get(sourceKey) ?? { incomingBytes: 0, outgoingBytes: 0 }
    source.outgoingBytes += result.billableBytes
    deltas.set(sourceKey, source)
    if (destinationKey) {
      const destination = deltas.get(destinationKey) ?? { incomingBytes: 0, outgoingBytes: 0 }
      destination.incomingBytes += result.billableBytes
      deltas.set(destinationKey, destination)
    }
  }
  const nextUsageByKey = new Map<string, number>()
  for (const [key, delta] of deltas) {
    if (!Number.isSafeInteger(delta.incomingBytes) || !Number.isSafeInteger(delta.outgoingBytes)) {
      throw new Error(`Storage payer ${key} delta exceeds the safe integer range`)
    }
    const current = usageByKey.get(key)
    if (current == null) {
      logger.warn('Storage source payer is missing during Project ownership transfer', {
        payer: key,
        outgoingBytes: delta.outgoingBytes,
      })
      continue
    }
    if (current < delta.outgoingBytes) {
      logger.warn('Clamping drifted resource source storage aggregate', {
        payer: key,
        currentBytes: current,
        outgoingBytes: delta.outgoingBytes,
      })
    }
    const next = Math.max(0, current - delta.outgoingBytes) + delta.incomingBytes
    if (!Number.isSafeInteger(next))
      throw new Error(`Storage payer ${key} total exceeds the safe integer range`)
    nextUsageByKey.set(key, next)
  }
  await setStoragePayerUsagesBatch(tx, payerByKey, nextUsageByKey)
}

/** Locks every owner, then every payer, before folding lifecycle transfers and removals once. */
export async function changeProjectAndWorkspaceStoragePayersInTx(
  tx: DbTransaction,
  changes: {
    projectChanges: readonly ChangeProjectStoragePayerParams[]
    workspaceChanges: ChangeWorkspaceStoragePayerParams[]
    /** The caller retires these Projects and their objects in this same transaction. */
    projectRemovals?: readonly ProjectStorageOwnerSnapshot[]
  }
): Promise<{
  projects: ChangeProjectStoragePayerResult[]
  workspaces: ChangeWorkspaceStoragePayerResult[]
  removedProjects: RemovedProjectStorageContribution[]
}> {
  const removals = changes.projectRemovals ?? []
  const projectIds = [...changes.projectChanges, ...removals]
    .map((change) => change.projectId)
    .sort()
  if (new Set(projectIds).size !== projectIds.length)
    throw new Error('Storage lifecycle batch contains duplicate Project IDs')
  await lockProjects(tx, projectIds)
  const projects = projectIds.length
    ? await tx
        .select({
          id: project.id,
          ownerId: project.ownerId,
          organizationId: project.organizationId,
        })
        .from(project)
        .where(inArray(project.id, projectIds))
        .orderBy(asc(project.id))
        .for('update')
    : []
  const projectById = new Map(projects.map((owner) => [owner.id, owner]))
  const workspaceIds = [
    ...new Set(changes.workspaceChanges.map((change) => change.workspaceId)),
  ].sort()
  const workspaces = workspaceIds.length
    ? await tx
        .select({
          id: workspace.id,
          billedAccountUserId: workspace.billedAccountUserId,
          organizationId: workspace.organizationId,
        })
        .from(workspace)
        .where(inArray(workspace.id, workspaceIds))
        .orderBy(asc(workspace.id))
        .for('no key update')
    : []
  const workspaceById = new Map(workspaces.map((owner) => [owner.id, owner]))
  const payerOrganizationIds = await selectPayerOrganizationIds(tx, [
    ...projects.map((owner) => owner.organizationId),
    ...changes.projectChanges.map((change) => change.organizationId),
    ...workspaces.map((owner) => owner.organizationId),
    ...changes.workspaceChanges.map((change) => change.organizationId),
  ])
  const payerByKey = new Map<string, BillingEntity>()
  const removedProjects: RemovedProjectStorageContribution[] = []
  for (const removal of removals) {
    const owner = projectById.get(removal.projectId)
    if (
      !owner ||
      owner.ownerId !== removal.ownerId ||
      owner.organizationId !== removal.organizationId
    )
      throw new Error(`Project ${removal.projectId} owner changed before retirement`)
    const payer = getProjectPayer(owner, payerOrganizationIds)
    payerByKey.set(getStoragePayerKey(payer), payer)
    removedProjects.push({ projectId: removal.projectId, billableBytes: 0, payer })
  }
  for (const change of changes.projectChanges) {
    const owner = projectById.get(change.projectId)
    if (!owner) throw new Error(`Project ${change.projectId} not found during storage payer change`)
    for (const value of [owner, change]) {
      const payer = getProjectPayer(value, payerOrganizationIds)
      payerByKey.set(getStoragePayerKey(payer), payer)
    }
  }
  for (const change of changes.workspaceChanges) {
    const owner = workspaceById.get(change.workspaceId)
    if (!owner)
      throw new Error(`Workspace ${change.workspaceId} not found during storage payer change`)
    for (const value of [owner, change]) {
      const payer = getWorkspacePayer(value, payerOrganizationIds)
      payerByKey.set(getStoragePayerKey(payer), payer)
    }
  }
  await lockStoragePayers(tx, payerByKey)
  const removedBytes = await getExactProjectStorageBytes(
    tx,
    removals.map((removal) => removal.projectId)
  )
  for (const removal of removedProjects) {
    const bytes = removedBytes.get(removal.projectId)
    if (bytes === undefined) throw new Error('Project retirement storage total is missing')
    removal.billableBytes = bytes
  }
  const projectResults = await changeProjectStoragePayers(tx, changes.projectChanges, true)
  const workspaceResults = await changeWorkspaceStoragePayers(tx, changes.workspaceChanges)
  await applyPayerContributionTransfers(tx, [
    ...projectResults,
    ...workspaceResults,
    ...removedProjects.map((removal) => ({
      billableBytes: removal.billableBytes,
      oldPayer: removal.payer,
      newPayer: null,
    })),
  ])
  return { projects: projectResults, workspaces: workspaceResults, removedProjects }
}
