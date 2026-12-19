import { db } from '@sim/db'
import {
  webhook,
  workflow,
  workflowDeploymentOperation,
  workflowDeploymentVersion,
} from '@sim/db/schema'
import { generateShortId } from '@sim/utils/id'
import { isPlainRecord, toRecord } from '@sim/utils/object'
import type { DbOrTx } from '@sim/workflow-persistence/types'
import { and, eq, exists, gt, inArray, isNull, lt, lte, notExists, sql } from 'drizzle-orm'
import type { StoredDigest } from '@/lib/core/security/keyed-digest'
import { claimWebhookPath, WebhookPathClaimConflictError } from '@/lib/webhooks/path-claims'
import { mergedProviderConfigSql } from '@/lib/webhooks/provider-config-merge'
import { projectDesiredWebhookProviderConfig } from '@/lib/webhooks/provider-subscriptions'
import {
  fingerprintDesiredWebhookRegistration,
  normalizeWebhookRegistrationPath,
} from '@/lib/webhooks/registration-identity'
import {
  fingerprintMatches,
  planWebhookRegistrationReconciliation,
} from '@/lib/webhooks/registration-reconciliation'
import type { SubscriptionActivationFailure } from '@/lib/webhooks/subscription-activation'
import { findConflictingWebhookPathOwner } from '@/lib/webhooks/utils.server'
import { normalizedStringify } from '@/lib/workflows/comparison/normalize'
import type { DeploymentOperationStatus } from '@/lib/workflows/deployment-lifecycle'
import {
  isDeploymentOperationCurrent,
  setDeploymentTxTimeouts,
} from '@/lib/workflows/persistence/deployment-operations'

export type WebhookRegistrationRow = typeof webhook.$inferSelect
export type WebhookRegistrationStatus = 'active' | 'candidate' | 'retired' | 'orphaned'

export interface WebhookRegistrationOperationFence {
  workflowId: string
  operationId: string
  generation: number
  deploymentVersionId: string
}

export interface DesiredWebhookRegistrationIntent {
  blockId: string
  provider: string
  path: string | null
  routingKey: string | null
  providerConfig: Record<string, unknown>
  configFingerprint: string
  /** The same registration's fingerprint in its other stored form (`storedDigest`). */
  alternateConfigFingerprint?: string | null
}

export interface PreparedWebhookCandidate {
  desired: DesiredWebhookRegistrationIntent
  row: WebhookRegistrationRow
}

export interface PreparedWebhookRegistrationWork {
  candidates: PreparedWebhookCandidate[]
  orphanedCandidates: WebhookRegistrationRow[]
}

export class StaleWebhookRegistrationOperationError extends Error {
  readonly code = 'stale_webhook_registration_operation'

  constructor(message = 'Webhook registration operation is stale') {
    super(message)
    this.name = 'StaleWebhookRegistrationOperationError'
  }
}

function assertOperationGeneration(generation: number): void {
  if (!Number.isSafeInteger(generation) || generation <= 0) {
    throw new TypeError('Webhook registration generation must be a positive safe integer')
  }
}

async function assertCurrentOperation(
  tx: DbOrTx,
  fence: WebhookRegistrationOperationFence,
  allowedStatuses: readonly DeploymentOperationStatus[]
): Promise<void> {
  assertOperationGeneration(fence.generation)

  const [workflowRow] = await tx
    .select({ id: workflow.id })
    .from(workflow)
    .where(eq(workflow.id, fence.workflowId))
    .for('update')
  if (!workflowRow) {
    throw new StaleWebhookRegistrationOperationError('Webhook registration workflow is missing')
  }

  const isCurrent = await isDeploymentOperationCurrent(
    {
      workflowId: fence.workflowId,
      operationId: fence.operationId,
      generation: fence.generation,
      deploymentVersionId: fence.deploymentVersionId,
      statuses: allowedStatuses,
    },
    tx
  )
  if (!isCurrent) {
    throw new StaleWebhookRegistrationOperationError()
  }
}

function rowProviderConfig(row: WebhookRegistrationRow): Record<string, unknown> {
  return isPlainRecord(row.providerConfig) ? row.providerConfig : {}
}

function rowRegistrationGeneration(row: WebhookRegistrationRow): number {
  if (
    row.registrationGeneration === null ||
    !Number.isSafeInteger(row.registrationGeneration) ||
    row.registrationGeneration < 0
  ) {
    throw new StaleWebhookRegistrationOperationError(
      `Webhook registration ${row.id} has no valid generation`
    )
  }
  return row.registrationGeneration
}

/**
 * A stored registration's fingerprint in both forms (`storedDigest`), from the user-controlled
 * projection of its persisted config.
 */
export function persistedWebhookFingerprint(row: WebhookRegistrationRow): StoredDigest {
  if (!row.provider) {
    throw new Error(`Webhook registration ${row.id} has no provider`)
  }
  return fingerprintDesiredWebhookRegistration({
    provider: row.provider,
    path: row.path,
    routingKey: row.routingKey,
    desiredConfig: projectDesiredWebhookProviderConfig(row.provider, rowProviderConfig(row)),
  })
}

function fingerprintPersistedWebhook(row: WebhookRegistrationRow): string {
  return persistedWebhookFingerprint(row).value
}

async function adoptLegacyActiveRows(
  tx: DbOrTx,
  fence: WebhookRegistrationOperationFence
): Promise<void> {
  const [activeVersion] = await tx
    .select({ id: workflowDeploymentVersion.id })
    .from(workflowDeploymentVersion)
    .where(
      and(
        eq(workflowDeploymentVersion.workflowId, fence.workflowId),
        eq(workflowDeploymentVersion.isActive, true)
      )
    )
    .limit(1)

  if (!activeVersion) return

  const legacyRows = await tx
    .select()
    .from(webhook)
    .where(
      and(
        eq(webhook.workflowId, fence.workflowId),
        eq(webhook.deploymentVersionId, activeVersion.id),
        isNull(webhook.registrationStatus),
        eq(webhook.isActive, true),
        isNull(webhook.archivedAt)
      )
    )

  const adoptedGeneration = fence.generation - 1
  for (const row of legacyRows) {
    if (!row.blockId || !row.provider) continue
    if (row.path) {
      await claimWebhookPath(tx, {
        path: row.path,
        workflowId: fence.workflowId,
        generation: adoptedGeneration,
      })
    }

    const [adopted] = await tx
      .update(webhook)
      .set({
        registrationStatus: 'active',
        registrationGeneration: adoptedGeneration,
        configFingerprint: fingerprintPersistedWebhook(row),
        preparedAt: row.updatedAt,
      })
      .where(and(eq(webhook.id, row.id), isNull(webhook.registrationStatus)))
      .returning({ id: webhook.id })

    if (!adopted) {
      throw new StaleWebhookRegistrationOperationError(
        `Legacy webhook registration ${row.id} changed during adoption`
      )
    }
  }
}

/**
 * Builds the insert shape that keeps a candidate invisible to every legacy delivery query.
 */
export function buildLegacyInvisibleCandidateValues(input: {
  id: string
  fence: WebhookRegistrationOperationFence
  desired: DesiredWebhookRegistrationIntent
  now: Date
}) {
  return {
    id: input.id,
    workflowId: input.fence.workflowId,
    deploymentVersionId: input.fence.deploymentVersionId,
    registrationStatus: 'candidate' as const,
    registrationGeneration: input.fence.generation,
    configFingerprint: input.desired.configFingerprint,
    preparedAt: null,
    blockId: input.desired.blockId,
    path: normalizeWebhookRegistrationPath(input.desired.path),
    routingKey: input.desired.routingKey,
    provider: input.desired.provider,
    providerConfig: input.desired.providerConfig,
    isActive: false,
    failedCount: 0,
    archivedAt: input.now,
    createdAt: input.now,
    updatedAt: input.now,
  }
}

/**
 * Persists one generation's registration intent before any provider call is made.
 */
export async function prepareWebhookRegistrationIntents(input: {
  fence: WebhookRegistrationOperationFence
  desired: readonly DesiredWebhookRegistrationIntent[]
}): Promise<PreparedWebhookRegistrationWork> {
  return db.transaction(async (tx) => {
    await setDeploymentTxTimeouts(tx)
    await assertCurrentOperation(tx, input.fence, ['preparing'])
    await adoptLegacyActiveRows(tx, input.fence)

    for (const desired of input.desired) {
      if (desired.path) {
        // Unclaimed legacy rows of other workflows still own their path.
        const path = normalizeWebhookRegistrationPath(desired.path) ?? desired.path
        const conflictingOwner = await findConflictingWebhookPathOwner({
          path,
          workflowId: input.fence.workflowId,
          tx,
        })
        if (conflictingOwner) {
          throw new WebhookPathClaimConflictError(path, conflictingOwner)
        }
        await claimWebhookPath(tx, {
          path,
          workflowId: input.fence.workflowId,
          generation: input.fence.generation,
        })
      }
    }

    const activeRows = await tx
      .select()
      .from(webhook)
      .where(
        and(
          eq(webhook.workflowId, input.fence.workflowId),
          eq(webhook.registrationStatus, 'active'),
          eq(webhook.isActive, true),
          isNull(webhook.archivedAt)
        )
      )

    const activeRegistrations = activeRows
      .filter(
        (row): row is WebhookRegistrationRow & { blockId: string } =>
          typeof row.blockId === 'string'
      )
      .map((row) => ({
        triggerId: row.blockId,
        generation: rowRegistrationGeneration(row),
        fingerprint: row.configFingerprint,
        row,
      }))

    const plan = planWebhookRegistrationReconciliation({
      generation: input.fence.generation,
      desired: input.desired.map((desired) => ({
        triggerId: desired.blockId,
        fingerprint: desired.configFingerprint,
        alternateFingerprint: desired.alternateConfigFingerprint,
        desired,
      })),
      existing: activeRegistrations,
    })

    const candidateRows = await tx
      .select()
      .from(webhook)
      .where(
        and(
          eq(webhook.workflowId, input.fence.workflowId),
          eq(webhook.registrationStatus, 'candidate')
        )
      )
    const candidatesByBlockId = new Map(
      candidateRows
        .filter(
          (row): row is WebhookRegistrationRow & { blockId: string } =>
            typeof row.blockId === 'string'
        )
        .map((row) => [row.blockId, row])
    )

    /**
     * Orphans left by earlier attempts (their cleanup failed or the process
     * died) are re-collected on every preparation so they cannot leak forever
     * — cleanup itself stays generation-fenced, so racing operations at most
     * duplicate a best-effort provider delete.
     */
    const staleOrphanRows = await tx
      .select()
      .from(webhook)
      .where(
        and(
          eq(webhook.workflowId, input.fence.workflowId),
          eq(webhook.registrationStatus, 'orphaned')
        )
      )

    const candidates: PreparedWebhookCandidate[] = []
    const orphanedCandidates: WebhookRegistrationRow[] = [...staleOrphanRows]
    const now = new Date()

    for (const action of plan.actions) {
      if (action.kind === 'reuse') {
        const currentGeneration = rowRegistrationGeneration(action.existing.row)
        /**
         * `updatedAt` stays until cutover: it dates the live deployment's activation attempts, which
         * a deployment that fails before going live must not restart.
         */
        const [updated] = await tx
          .update(webhook)
          .set({
            registrationGeneration: input.fence.generation,
            configFingerprint: action.desired.fingerprint,
            preparedAt: now,
          })
          .where(
            and(
              eq(webhook.id, action.existing.row.id),
              eq(webhook.registrationStatus, 'active'),
              eq(webhook.registrationGeneration, currentGeneration),
              lte(webhook.registrationGeneration, input.fence.generation)
            )
          )
          .returning()
        if (!updated) throw new StaleWebhookRegistrationOperationError()
        continue
      }

      const desired = action.desired.desired
      const existingCandidate = candidatesByBlockId.get(action.triggerId)
      if (
        existingCandidate &&
        fingerprintMatches(existingCandidate.configFingerprint, action.desired)
      ) {
        if (existingCandidate.registrationGeneration === input.fence.generation) {
          let row = existingCandidate
          if (row.configFingerprint !== action.desired.fingerprint) {
            const [upgraded] = await tx
              .update(webhook)
              .set({ configFingerprint: action.desired.fingerprint, updatedAt: now })
              .where(and(eq(webhook.id, row.id), eq(webhook.registrationStatus, 'candidate')))
              .returning({ id: webhook.id })
            if (!upgraded) throw new StaleWebhookRegistrationOperationError()
            row = { ...row, configFingerprint: action.desired.fingerprint, updatedAt: now }
          }
          candidates.push({ desired, row })
          continue
        }
        /**
         * A fingerprint-identical candidate from a superseded attempt is
         * adopted rather than orphaned and reinserted: this preserves any
         * checkpointed provider progress (an external subscription it already
         * created keeps serving instead of being deleted and recreated) and
         * avoids insert churn against the path uniqueness index.
         */
        const [adopted] = await tx
          .update(webhook)
          .set({
            registrationGeneration: input.fence.generation,
            deploymentVersionId: input.fence.deploymentVersionId,
            configFingerprint: action.desired.fingerprint,
            updatedAt: now,
          })
          .where(
            and(
              eq(webhook.id, existingCandidate.id),
              eq(webhook.registrationStatus, 'candidate'),
              eq(webhook.registrationGeneration, rowRegistrationGeneration(existingCandidate))
            )
          )
          .returning()
        if (!adopted) throw new StaleWebhookRegistrationOperationError()
        candidates.push({ desired, row: adopted })
        continue
      }

      if (existingCandidate) {
        const existingGeneration = rowRegistrationGeneration(existingCandidate)
        const [orphaned] = await tx
          .update(webhook)
          .set({
            registrationStatus: 'orphaned',
            updatedAt: now,
          })
          .where(
            and(
              eq(webhook.id, existingCandidate.id),
              eq(webhook.registrationStatus, 'candidate'),
              eq(webhook.registrationGeneration, existingGeneration)
            )
          )
          .returning()
        if (!orphaned) throw new StaleWebhookRegistrationOperationError()
        orphanedCandidates.push(orphaned)
      }

      const [candidate] = await tx
        .insert(webhook)
        .values(
          buildLegacyInvisibleCandidateValues({
            id: generateShortId(),
            fence: input.fence,
            desired,
            now,
          })
        )
        .returning()
      if (!candidate) throw new Error('Failed to persist webhook registration candidate')
      candidates.push({ desired, row: candidate })
    }

    return { candidates, orphanedCandidates }
  })
}

/**
 * Predicate asserting the fence's operation is still the workflow's current
 * preparing attempt, evaluated inside the same statement that carries it.
 * Mirrors `isDeploymentOperationCurrent` (exact operation identity + no newer
 * generation) without a separate round trip or the workflow-row lock.
 */
function currentPreparingOperationPredicate(fence: WebhookRegistrationOperationFence) {
  return and(
    exists(
      db
        .select({ id: workflowDeploymentOperation.id })
        .from(workflowDeploymentOperation)
        .where(
          and(
            eq(workflowDeploymentOperation.id, fence.operationId),
            eq(workflowDeploymentOperation.workflowId, fence.workflowId),
            eq(workflowDeploymentOperation.generation, fence.generation),
            eq(workflowDeploymentOperation.deploymentVersionId, fence.deploymentVersionId),
            eq(workflowDeploymentOperation.status, 'preparing')
          )
        )
    ),
    notExists(
      db
        .select({ id: workflowDeploymentOperation.id })
        .from(workflowDeploymentOperation)
        .where(
          and(
            eq(workflowDeploymentOperation.workflowId, fence.workflowId),
            gt(workflowDeploymentOperation.generation, fence.generation)
          )
        )
    )
  )
}

/**
 * Checkpoints provider-managed candidate state under the operation and
 * generation fences.
 *
 * Runs as ONE fenced UPDATE — no transaction and no workflow-row lock. This
 * is the hottest write on the deployment path (it follows every external
 * provider call), so it must not hold locks across client round trips. The
 * row fence (`candidate` + exact generation) is the authoritative guard: any
 * newer preparation either adopts the row (bumping its generation) or orphans
 * it (flipping its status) before touching provider state, so a stale
 * checkpoint can never match. The operation-currency predicate rejects writes
 * from superseded attempts up front.
 */
export async function checkpointWebhookCandidate(input: {
  fence: WebhookRegistrationOperationFence
  webhookId: string
  providerConfig: Record<string, unknown>
  prepared?: boolean
}): Promise<WebhookRegistrationRow> {
  assertOperationGeneration(input.fence.generation)
  const now = new Date()
  const [updated] = await db
    .update(webhook)
    .set({
      providerConfig: input.providerConfig,
      ...(input.prepared === false ? {} : { preparedAt: now }),
      updatedAt: now,
    })
    .where(
      and(
        eq(webhook.id, input.webhookId),
        eq(webhook.workflowId, input.fence.workflowId),
        eq(webhook.registrationStatus, 'candidate'),
        eq(webhook.registrationGeneration, input.fence.generation),
        currentPreparingOperationPredicate(input.fence)
      )
    )
    .returning()
  if (!updated) throw new StaleWebhookRegistrationOperationError()
  return updated
}

/**
 * Atomically promotes prepared candidates, repoints reused rows, and retires superseded rows.
 *
 * This is designed to be passed directly to a v2 deployment operation's activation transaction.
 */
export async function activateWebhookRegistrations(
  tx: DbOrTx,
  fence: WebhookRegistrationOperationFence
): Promise<void> {
  await assertCurrentOperation(tx, fence, ['active'])

  const unpreparedCandidates = await tx
    .select({ id: webhook.id })
    .from(webhook)
    .where(
      and(
        eq(webhook.workflowId, fence.workflowId),
        eq(webhook.registrationStatus, 'candidate'),
        eq(webhook.registrationGeneration, fence.generation),
        isNull(webhook.preparedAt)
      )
    )
    .limit(1)
  if (unpreparedCandidates.length > 0) {
    throw new Error('Webhook registration candidates are not fully prepared')
  }

  const newerRows = await tx
    .select({ id: webhook.id })
    .from(webhook)
    .where(
      and(
        eq(webhook.workflowId, fence.workflowId),
        inArray(webhook.registrationStatus, ['active', 'candidate']),
        gt(webhook.registrationGeneration, fence.generation)
      )
    )
    .limit(1)
  if (newerRows.length > 0) throw new StaleWebhookRegistrationOperationError()

  /**
   * Retire (generation < fence) and repoint (generation = fence) touch
   * disjoint subsets of the active rows, so they fold into one statement.
   * Promotion of candidates stays a SEPARATE statement below: promoting a
   * candidate inserts a live entry into the non-deferrable partial unique
   * index `webhook_active_registration_unique` for the same (workflowId,
   * blockId) the retired row is vacating, and a single statement offers no
   * ordering guarantee between those two row versions — retire must be fully
   * applied first.
   *
   * A repointed row drops the activation failure an earlier deployment recorded,
   * because this one is about to try again.
   */
  const now = new Date()
  const isCurrentGeneration = sql`${webhook.registrationGeneration} = ${fence.generation}`
  await tx
    .update(webhook)
    .set({
      registrationStatus: sql`CASE WHEN ${isCurrentGeneration} THEN ${webhook.registrationStatus} ELSE 'retired' END`,
      deploymentVersionId: sql`CASE WHEN ${isCurrentGeneration} THEN ${fence.deploymentVersionId}::text ELSE ${webhook.deploymentVersionId} END`,
      isActive: sql<boolean>`${isCurrentGeneration}`,
      archivedAt: sql`CASE WHEN ${isCurrentGeneration} THEN NULL ELSE ${now.toISOString()}::timestamp END`,
      providerConfig: sql`CASE WHEN ${isCurrentGeneration} AND ${webhook.providerConfig}->>'subscriptionActivationFailure' IS NOT NULL THEN ${mergedProviderConfigSql({ subscriptionActivationFailure: undefined })} ELSE ${webhook.providerConfig} END`,
      updatedAt: now,
    })
    .where(
      and(
        eq(webhook.workflowId, fence.workflowId),
        eq(webhook.registrationStatus, 'active'),
        lte(webhook.registrationGeneration, fence.generation)
      )
    )

  await tx
    .update(webhook)
    .set({
      registrationStatus: 'active',
      deploymentVersionId: fence.deploymentVersionId,
      isActive: true,
      archivedAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(webhook.workflowId, fence.workflowId),
        eq(webhook.registrationStatus, 'candidate'),
        eq(webhook.registrationGeneration, fence.generation)
      )
    )
}

/** Lists retired rows only while the supplied activation is still the current generation. */
export async function listRetiredWebhookRegistrationsForCleanup(
  input: WebhookRegistrationOperationFence & { limit?: number }
): Promise<WebhookRegistrationRow[]> {
  return db.transaction(async (tx) => {
    await setDeploymentTxTimeouts(tx)
    await assertCurrentOperation(tx, input, ['active'])
    return tx
      .select()
      .from(webhook)
      .where(
        and(
          eq(webhook.workflowId, input.workflowId),
          eq(webhook.registrationStatus, 'retired'),
          lt(webhook.registrationGeneration, input.generation)
        )
      )
      .orderBy(webhook.registrationGeneration, webhook.id)
      .limit(input.limit ?? 100)
  })
}

/**
 * Reloads an exact cleanup snapshot. A row advanced or reused by a newer
 * generation is rejected. A plain fenced SELECT suffices: cleanup actions run
 * after this returns (so a row lock could not protect them anyway), and the
 * delete that follows is independently fenced on the same predicates.
 */
export async function getWebhookCleanupSnapshotIfCurrent(input: {
  workflowId: string
  webhookId: string
  expectedGeneration: number
  statuses: readonly WebhookRegistrationStatus[]
}): Promise<WebhookRegistrationRow | null> {
  const [row] = await db
    .select()
    .from(webhook)
    .where(
      and(
        eq(webhook.workflowId, input.workflowId),
        eq(webhook.id, input.webhookId),
        eq(webhook.registrationGeneration, input.expectedGeneration),
        inArray(webhook.registrationStatus, input.statuses)
      )
    )
    .limit(1)
  return row ?? null
}

/** Deletes an externally cleaned row while preserving sticky path ownership. */
export async function deleteWebhookRegistrationAfterCleanup(input: {
  workflowId: string
  webhookId: string
  expectedGeneration: number
  statuses: readonly WebhookRegistrationStatus[]
}): Promise<boolean> {
  const [deleted] = await db
    .delete(webhook)
    .where(
      and(
        eq(webhook.workflowId, input.workflowId),
        eq(webhook.id, input.webhookId),
        eq(webhook.registrationGeneration, input.expectedGeneration),
        inArray(webhook.registrationStatus, input.statuses)
      )
    )
    .returning({ id: webhook.id })
  return Boolean(deleted)
}

const WEBHOOK_ACTIVATION_BATCH_SIZE = 50

function liveSubscriptionActivationCondition(
  fence: Pick<WebhookRegistrationOperationFence, 'workflowId' | 'deploymentVersionId'>
) {
  return and(
    eq(webhook.workflowId, fence.workflowId),
    eq(webhook.deploymentVersionId, fence.deploymentVersionId),
    eq(webhook.registrationStatus, 'active'),
    eq(webhook.isActive, true),
    isNull(webhook.archivedAt),
    sql`${webhook.providerConfig}->>'subscriptionActivationPending' = 'true'`,
    exists(
      db
        .select({ id: workflowDeploymentVersion.id })
        .from(workflowDeploymentVersion)
        .where(
          and(
            eq(workflowDeploymentVersion.workflowId, fence.workflowId),
            eq(workflowDeploymentVersion.id, fence.deploymentVersionId),
            eq(workflowDeploymentVersion.isActive, true)
          )
        )
    )
  )
}

/** Selects one bounded batch from the actual live version, even when a newer version is preparing. */
export async function listPendingWebhookSubscriptionActivations(
  fence: WebhookRegistrationOperationFence
): Promise<WebhookRegistrationRow[]> {
  return db
    .select()
    .from(webhook)
    .where(liveSubscriptionActivationCondition(fence))
    .limit(WEBHOOK_ACTIVATION_BATCH_SIZE)
}

/** Reads every webhook of the live version whose activation is pending, to report its state. */
export async function listPendingWebhookActivationStates(
  live: Pick<WebhookRegistrationOperationFence, 'workflowId' | 'deploymentVersionId'>
) {
  return db
    .select({
      blockId: webhook.blockId,
      provider: webhook.provider,
      deploymentVersionId: webhook.deploymentVersionId,
      providerConfig: webhook.providerConfig,
      isActive: webhook.isActive,
      updatedAt: webhook.updatedAt,
    })
    .from(webhook)
    .where(liveSubscriptionActivationCondition(live))
}

/** Rechecks live ownership immediately before contacting a provider. */
export async function getPendingWebhookSubscriptionActivation(
  input: WebhookRegistrationOperationFence & { webhookId: string }
): Promise<WebhookRegistrationRow | null> {
  const [row] = await db
    .select()
    .from(webhook)
    .where(and(liveSubscriptionActivationCondition(input), eq(webhook.id, input.webhookId)))
    .limit(1)
  return row ?? null
}

/**
 * Clears pending activation only if the observed subscription still owns the live registration.
 * Returns whether that removed a recorded failure.
 */
export async function markWebhookSubscriptionActivated(input: {
  fence: WebhookRegistrationOperationFence
  row: WebhookRegistrationRow
}): Promise<boolean> {
  const generation = input.row.registrationGeneration
  if (generation === null) return false
  return db.transaction(async (tx) => {
    const locked = await lockObservedPendingWebhook(tx, input)
    if (locked?.registrationGeneration !== generation) return false
    return settlePendingActivation(tx, locked, {
      subscriptionActivationPending: false,
      subscriptionActivationFailure: undefined,
    })
  })
}

/**
 * Records why the provider never confirmed the observed subscription, once the fence's deployment
 * has no attempt left. The webhook stays pending and keeps accepting deliveries. Nothing is
 * recorded once a newer deployment went live, even one of the same version, since that deployment
 * makes its own attempts; one still preparing may yet fail, and its cutover drops the failure.
 * Returns whether the recorded failure changed.
 */
export async function markWebhookSubscriptionActivationFailed(input: {
  fence: WebhookRegistrationOperationFence
  row: WebhookRegistrationRow
  failure: SubscriptionActivationFailure
}): Promise<boolean> {
  return db.transaction(async (tx) => {
    const locked = await lockObservedPendingWebhook(tx, input)
    if (!locked) return false
    /**
     * A statement of its own, after the lock: a cutover holds this row until it commits, and a
     * statement that waited for it would still read operations as they were before.
     */
    const [newerLive] = await tx
      .select({ id: workflowDeploymentOperation.id })
      .from(workflowDeploymentOperation)
      .where(
        and(
          eq(workflowDeploymentOperation.workflowId, input.fence.workflowId),
          gt(workflowDeploymentOperation.generation, input.fence.generation),
          eq(workflowDeploymentOperation.status, 'active')
        )
      )
      .limit(1)
    if (newerLive) return false
    return settlePendingActivation(tx, locked, { subscriptionActivationFailure: input.failure })
  })
}

/** Locks a pending row and returns it, or null when it is no longer the observed live one. */
async function lockObservedPendingWebhook(
  tx: DbOrTx,
  input: { fence: WebhookRegistrationOperationFence; row: WebhookRegistrationRow }
): Promise<WebhookRegistrationRow | null> {
  const [current] = await tx
    .select()
    .from(webhook)
    .where(and(liveSubscriptionActivationCondition(input.fence), eq(webhook.id, input.row.id)))
    .for('update')
  /**
   * The config is compared as read, not in SQL: a sealed secret is stored under a fresh nonce on
   * every write, so stored bytes never equal the observed plaintext. The row lock holds the config
   * between the comparison and the update.
   */
  const observed = normalizedStringify(toRecord(input.row.providerConfig))
  if (!current || normalizedStringify(toRecord(current.providerConfig)) !== observed) return null
  return current
}

/** Merges `updates` into a locked row's config. Returns whether the recorded failure changed. */
async function settlePendingActivation(
  tx: DbOrTx,
  locked: WebhookRegistrationRow,
  updates: {
    subscriptionActivationPending?: false
    subscriptionActivationFailure: SubscriptionActivationFailure | undefined
  }
): Promise<boolean> {
  await tx
    .update(webhook)
    .set({ providerConfig: mergedProviderConfigSql(updates), updatedAt: new Date() })
    .where(eq(webhook.id, locked.id))
  const recorded = toRecord(locked.providerConfig).subscriptionActivationFailure
  return recorded !== updates.subscriptionActivationFailure
}
