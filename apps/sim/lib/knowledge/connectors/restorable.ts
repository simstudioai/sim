import { db } from '@sim/db'
import { knowledgeBase, knowledgeConnector, organization, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, asc, eq, gt, isNotNull, isNull, lte, or, sql } from 'drizzle-orm'
import { isOrganizationOnEnterprisePlan } from '@/lib/billing/core/subscription'
import { resolveEffectiveRetentionHours } from '@/lib/billing/retention'
import { isBillingEnabled, isDataRetentionEnabled } from '@/lib/core/config/env-flags'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { enqueueConnectorDeletion } from '@/lib/knowledge/connectors/deletion'
import { connectorIsHeld, connectorIsLive } from '@/lib/knowledge/connectors/sync-lock'

const logger = createLogger('RestorableConnectors')

const HOUR_MS = 60 * 60 * 1000
const EXPIRY_PAGE_SIZE = 100
const MAX_EXPIRED_PER_RUN = 5_000

/**
 * How long a connector disconnected with its documents kept holds them hidden and restorable, or
 * `null` to release them as standalone documents at once. A workspace override wins over the
 * organization's value. Like every data-retention setting, it applies on billing-enabled
 * deployments to Enterprise organizations, and elsewhere only with data retention turned on.
 */
export async function resolveDetachedDocumentRetentionHours(owner: {
  workspaceId: string | null
  organizationId: string | null
}): Promise<number | null> {
  if (!isBillingEnabled && !isDataRetentionEnabled) return null
  const [row] = owner.organizationId
    ? await db
        .select({ id: organization.id, settings: organization.dataRetentionSettings })
        .from(organization)
        .where(eq(organization.id, owner.organizationId))
        .limit(1)
    : owner.workspaceId
      ? await db
          .select({ id: organization.id, settings: organization.dataRetentionSettings })
          .from(workspace)
          .innerJoin(organization, eq(organization.id, workspace.organizationId))
          .where(eq(workspace.id, owner.workspaceId))
          .limit(1)
      : []
  if (!row) return null
  const hours = owner.workspaceId
    ? resolveEffectiveRetentionHours({
        orgSettings: row.settings,
        workspaceId: owner.workspaceId,
        key: 'detachedConnectorDocumentRetentionHours',
      })
    : (row.settings?.detachedConnectorDocumentRetentionHours ?? null)
  if (hours === null) return null
  if (isBillingEnabled && !(await isOrganizationOnEnterprisePlan(row.id))) return null
  return hours
}

/** When documents of a connector disconnected at `detachedAt` stop being restorable. */
export function restorableUntilFor(detachedAt: Date, retentionHours: number): Date {
  return new Date(detachedAt.getTime() + retentionHours * HOUR_MS)
}

/**
 * Re-attaches a restorable connector: its documents, which never left it, are readable again,
 * and the scheduler syncs it on its next pass. The deadline is judged at the time of the request,
 * not after waiting for a lock. Locks the base, then the connector, in the order removal and
 * expiry take them, so a restore racing the expiry of the same connector either restores it
 * first, and the expiry finds nothing due, or finds it already deleted and refuses. A connector
 * that is already live, such as one a repeated request restored, is left as it is.
 */
export async function restoreDetachedConnector(target: {
  knowledgeBaseId: string
  connectorId: string
}): Promise<{ restored: boolean; status: string }> {
  const requestedAt = new Date()
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`)
    const [base] = await tx
      .select({ id: knowledgeBase.id })
      .from(knowledgeBase)
      .where(and(eq(knowledgeBase.id, target.knowledgeBaseId), isNull(knowledgeBase.deletedAt)))
      .for('share')
      .limit(1)
    if (!base) throw new OrchestrationError('not_found', 'Knowledge base not found')
    const [connector] = await tx
      .select({
        status: knowledgeConnector.status,
        detachedAt: knowledgeConnector.detachedAt,
        restorableUntil: knowledgeConnector.restorableUntil,
      })
      .from(knowledgeConnector)
      .where(
        and(
          eq(knowledgeConnector.id, target.connectorId),
          eq(knowledgeConnector.knowledgeBaseId, target.knowledgeBaseId),
          or(connectorIsLive(), connectorIsHeld())
        )
      )
      .for('update')
      .limit(1)
    if (connector && !connector.detachedAt) {
      return { restored: false, status: connector.status }
    }
    if (!connector?.restorableUntil) {
      throw new OrchestrationError('not_found', 'Connector not found')
    }
    if (connector.restorableUntil <= requestedAt) {
      throw new OrchestrationError('conflict', 'This source can no longer be restored')
    }
    const now = new Date()
    const [restored] = await tx
      .update(knowledgeConnector)
      .set({
        detachedAt: null,
        restorableUntil: null,
        status: 'active',
        memberSyncStatus: 'idle',
        nextSyncAt: now,
        updatedAt: now,
      })
      .where(eq(knowledgeConnector.id, target.connectorId))
      .returning({ status: knowledgeConnector.status })
    return { restored: true, status: restored.status }
  })
}

/**
 * Retires one connector whose restore window has passed into the ordinary connector deletion,
 * which deletes its documents in bounded batches. Returns whether this call retired it; a
 * connector restored or already retired since it was listed is left alone.
 */
async function expireConnector(
  target: { id: string; knowledgeBaseId: string },
  now: Date
): Promise<boolean> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SET LOCAL lock_timeout = '5s'`)
    await tx.execute(sql`SET LOCAL statement_timeout = '10s'`)
    await tx
      .select({ id: knowledgeBase.id })
      .from(knowledgeBase)
      .where(eq(knowledgeBase.id, target.knowledgeBaseId))
      .for('share')
    const [due] = await tx
      .select({ id: knowledgeConnector.id })
      .from(knowledgeConnector)
      .where(
        and(
          eq(knowledgeConnector.id, target.id),
          eq(knowledgeConnector.knowledgeBaseId, target.knowledgeBaseId),
          isNotNull(knowledgeConnector.detachedAt),
          isNull(knowledgeConnector.deletedAt),
          lte(knowledgeConnector.restorableUntil, now)
        )
      )
      .for('update')
      .limit(1)
    if (!due) return false
    const deletedAt = new Date()
    await tx
      .update(knowledgeConnector)
      .set({ deletedAt, restorableUntil: null, updatedAt: deletedAt })
      .where(eq(knowledgeConnector.id, target.id))
    await enqueueConnectorDeletion(tx, {
      knowledgeBaseId: target.knowledgeBaseId,
      connectorId: target.id,
      deletedAt: deletedAt.toISOString(),
    })
    return true
  })
}

/**
 * Deletes, through the ordinary connector deletion, every connector whose restore window had
 * passed when the run started. Each connector is retired in its own transaction and re-checked
 * under its lock, so a rerun or an overlapping run retires nothing twice; one that fails is
 * logged and retried by the next run.
 */
export async function expireRestorableConnectors(
  signal?: AbortSignal
): Promise<{ expired: number; failed: number }> {
  const now = new Date()
  let expired = 0
  let failed = 0
  let after: { restorableUntil: Date; id: string } | null = null
  while (expired + failed < MAX_EXPIRED_PER_RUN) {
    const page: Array<{ id: string; knowledgeBaseId: string; restorableUntil: Date | null }> =
      await db
        .select({
          id: knowledgeConnector.id,
          knowledgeBaseId: knowledgeConnector.knowledgeBaseId,
          restorableUntil: knowledgeConnector.restorableUntil,
        })
        .from(knowledgeConnector)
        .where(
          and(
            lte(knowledgeConnector.restorableUntil, now),
            after
              ? or(
                  gt(knowledgeConnector.restorableUntil, after.restorableUntil),
                  and(
                    eq(knowledgeConnector.restorableUntil, after.restorableUntil),
                    gt(knowledgeConnector.id, after.id)
                  )
                )
              : undefined
          )
        )
        .orderBy(asc(knowledgeConnector.restorableUntil), asc(knowledgeConnector.id))
        .limit(EXPIRY_PAGE_SIZE)
    for (const row of page) {
      signal?.throwIfAborted()
      try {
        if (await expireConnector(row, now)) expired++
      } catch (error) {
        failed++
        logger.warn('Restorable connector expiry failed; the next run retries it', {
          connectorId: row.id,
          error,
        })
      }
    }
    const last = page.at(-1)
    if (page.length < EXPIRY_PAGE_SIZE || !last?.restorableUntil) break
    after = { restorableUntil: last.restorableUntil, id: last.id }
  }
  return { expired, failed }
}
