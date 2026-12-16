import { db } from '@sim/db'
import type { DataRetentionSettings, WorkspaceMode } from '@sim/db/schema'
import {
  folder,
  organization,
  project,
  workspace,
  workspaceFiles,
  workspaceFileVersion,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { chunkArray } from '@sim/utils/helpers'
import { tasks } from '@trigger.dev/sdk'
import { and, asc, eq, gt, isNull, sql } from 'drizzle-orm'
import { validateCleanupLimits } from '@/lib/api/contracts/cleanup'
import { getOrganizationSubscription } from '@/lib/billing/core/billing'
import { getHighestPriorityPersonalSubscription } from '@/lib/billing/core/subscription'
import { getPlanType, type PlanCategory } from '@/lib/billing/plan-helpers'
import { type RetentionHoursKey, resolveEffectiveRetentionHours } from '@/lib/billing/retention'
import { resolveProjectStorageBillingContext } from '@/lib/billing/storage/context'
import { type CleanupBudgets, type CleanupLimits, createCleanupBudgets } from '@/lib/cleanup/limits'
import { getJobQueue } from '@/lib/core/async-jobs'
import { shouldExecuteInline } from '@/lib/core/async-jobs/config'
import { resolveTriggerRegion } from '@/lib/core/async-jobs/region'
import type { EnqueueOptions } from '@/lib/core/async-jobs/types'
import { isBillingEnabled, isDataRetentionEnabled } from '@/lib/core/config/env-flags'
import { isTriggerAvailable } from '@/lib/core/config/trigger-availability'
import { isOrganizationWorkspace, WORKSPACE_MODE } from '@/lib/workspaces/policy'

const logger = createLogger('RetentionDispatcher')

/** Trigger.dev's documented cap on items per `batchTrigger` call (SDK 4.3.1+). */
const BATCH_TRIGGER_CHUNK_SIZE = 1000
const WORKSPACE_SCOPE_PAGE_SIZE = 500
const PROJECT_PAYER_LOOKUP_CONCURRENCY = 10

/** Bounds per-run memory + DB connections regardless of plan size. */
const WORKSPACES_PER_CLEANUP_CHUNK = 500

export type CleanupJobType =
  | 'cleanup-logs'
  | 'cleanup-soft-deletes'
  | 'cleanup-tasks'
  | 'cleanup-file-versions'
  | 'cleanup-detached-connectors'

type NonEnterprisePlan = Exclude<PlanCategory, 'enterprise'>

const NON_ENTERPRISE_PLANS = ['free', 'pro', 'team'] as const satisfies readonly NonEnterprisePlan[]

export interface CleanupJobPayload {
  plan: PlanCategory
  workspaceIds: string[]
  /** Organization-owned Search data is retained independently of workspace membership. */
  organizationIds?: string[]
  /** Shared file retention follows the canonical Project payer. */
  projectIds?: string[]
  retentionHours: number
  label: string
  /** Set on exactly one chunk per dispatch so plan-wide housekeeping runs once. */
  runGlobalHousekeeping?: boolean
}

interface CleanupJobConfig {
  key: RetentionHoursKey
  defaults: Record<PlanCategory, number | null>
}

interface WorkspaceCleanupScopeRow {
  id: string
  billedAccountUserId: string
  organizationId: string | null
  workspaceMode: WorkspaceMode
  organizationSettings: DataRetentionSettings | null
}

const DAY = 24

type PlanResolutionEntry = readonly [string, PlanCategory]

function getCleanupConcurrencyKey(jobType: CleanupJobType): string | undefined {
  return jobType === 'cleanup-tasks' || isDateSweep(jobType) ? `cleanup:${jobType}` : undefined
}

/**
 * A job whose rows carry the expiry date they were given when the policy applied, so one run sweeps
 * every due row: neither a workspace's plan nor its current setting moves a date already promised.
 */
function isDateSweep(jobType: CleanupJobType): boolean {
  return jobType === 'cleanup-detached-connectors'
}

/**
 * Single source of truth for cleanup retention: which key each job type reads
 * from `organization.dataRetentionSettings`, and the default retention (in
 * hours) per plan. Enterprise is always `null` here — enterprise orgs must
 * set their own value.
 */
export const CLEANUP_CONFIG = {
  'cleanup-logs': {
    key: 'logRetentionHours',
    defaults: { free: 30 * DAY, pro: null, team: null, enterprise: null },
  },
  'cleanup-soft-deletes': {
    key: 'softDeleteRetentionHours',
    defaults: { free: 30 * DAY, pro: 90 * DAY, team: 90 * DAY, enterprise: null },
  },
  'cleanup-tasks': {
    key: 'taskCleanupHours',
    defaults: { free: null, pro: null, team: null, enterprise: null },
  },
  'cleanup-file-versions': {
    key: 'fileVersionRetentionHours',
    defaults: { free: 30 * DAY, pro: 180 * DAY, team: 180 * DAY, enterprise: null },
  },
  'cleanup-detached-connectors': {
    key: 'detachedConnectorDocumentRetentionHours',
    defaults: { free: null, pro: null, team: null, enterprise: null },
  },
} as const satisfies Record<CleanupJobType, CleanupJobConfig>

async function listActiveWorkspaceCleanupScopeRowsPage(
  afterId: string | null,
  pageSize: number
): Promise<WorkspaceCleanupScopeRow[]> {
  const rows = await db
    .select({
      id: workspace.id,
      billedAccountUserId: workspace.billedAccountUserId,
      organizationId: workspace.organizationId,
      workspaceMode: workspace.workspaceMode,
      organizationSettings: organization.dataRetentionSettings,
    })
    .from(workspace)
    .leftJoin(organization, eq(organization.id, workspace.organizationId))
    .where(
      afterId
        ? and(isNull(workspace.archivedAt), gt(workspace.id, afterId))
        : isNull(workspace.archivedAt)
    )
    .orderBy(asc(workspace.id))
    .limit(pageSize)

  return rows.map((row) => ({
    ...row,
    organizationSettings: (row.organizationSettings as DataRetentionSettings | null) ?? null,
  }))
}

async function resolvePersonalPlanTypesByBilledUserId(
  rows: WorkspaceCleanupScopeRow[],
  failOnLookupError: boolean
): Promise<Map<string, PlanCategory>> {
  const billedUserIds = Array.from(new Set(rows.map((row) => row.billedAccountUserId)))
  const entries = await Promise.all(
    billedUserIds.map(async (userId) => {
      try {
        const subscription = await getHighestPriorityPersonalSubscription(userId, {
          onError: 'throw',
        })
        return [userId, getPlanType(subscription?.plan)] as const
      } catch (error) {
        if (failOnLookupError) throw error
        logger.error('Skipping cleanup for billed user after plan lookup failed', {
          userId,
          error,
        })
        return null
      }
    })
  )

  return new Map(entries.filter((entry): entry is PlanResolutionEntry => entry !== null))
}

async function resolvePlanTypesByWorkspaceId(
  rows: WorkspaceCleanupScopeRow[],
  failOnLookupError: boolean
): Promise<Map<string, PlanCategory>> {
  /**
   * Without billing there are no subscription rows to read, and the per-plan
   * defaults describe hosted tiers the operator never bought — falling through
   * to them would expire logs on a 30-day free-tier window nobody chose.
   *
   * Classifying every workspace as enterprise gives the semantics a self-hosted
   * deployment actually wants: enterprise carries no default, so retention
   * comes only from explicitly configured `organization.dataRetentionSettings`
   * and a workspace with nothing configured keeps its data forever. It also
   * keeps org-owned workspaces in scope, which the subscription lookup below
   * would otherwise skip on every billing-free deployment.
   */
  if (!isBillingEnabled) {
    return new Map(rows.map((row) => [row.id, 'enterprise' as PlanCategory]))
  }

  const userScopedRows = rows.filter((row) => row.workspaceMode !== WORKSPACE_MODE.ORGANIZATION)
  const userPlanByBilledUserId = await resolvePersonalPlanTypesByBilledUserId(
    userScopedRows,
    failOnLookupError
  )
  const entries = await Promise.all(
    rows.map(async (row) => {
      if (row.workspaceMode === WORKSPACE_MODE.ORGANIZATION) {
        const organizationId = isOrganizationWorkspace(row) ? row.organizationId : null
        if (!organizationId) {
          if (failOnLookupError) throw new Error('Malformed organization workspace')
          logger.error('Skipping cleanup for malformed organization workspace', {
            workspaceId: row.id,
            organizationId: row.organizationId,
          })
          return null
        }

        try {
          const subscription = await getOrganizationSubscription(organizationId, {
            onError: 'throw',
          })
          if (!subscription) {
            logger.warn('Skipping cleanup for organization workspace without an org subscription', {
              workspaceId: row.id,
              organizationId,
            })
            return null
          }

          return [row.id, getPlanType(subscription?.plan)] as const
        } catch (error) {
          if (failOnLookupError) throw error
          logger.error('Skipping cleanup for organization workspace after plan lookup failed', {
            workspaceId: row.id,
            organizationId,
            error,
          })
          return null
        }
      }

      const plan = userPlanByBilledUserId.get(row.billedAccountUserId)
      if (plan === undefined) {
        return null
      }

      return [row.id, plan] as const
    })
  )

  return new Map(entries.filter((entry): entry is PlanResolutionEntry => entry !== null))
}

async function buildCleanupRunner(jobType: CleanupJobType): Promise<EnqueueOptions['runner']> {
  const cleanupRunner = await (async () => {
    switch (jobType) {
      case 'cleanup-logs':
        return (await import('@/background/cleanup-logs')).runCleanupLogs
      case 'cleanup-soft-deletes':
        return (await import('@/background/cleanup-soft-deletes')).runCleanupSoftDeletes
      case 'cleanup-tasks':
        return (await import('@/background/cleanup-tasks')).runCleanupTasks
      case 'cleanup-file-versions':
        return (await import('@/background/cleanup-file-versions')).runCleanupFileVersions
      case 'cleanup-detached-connectors':
        return (await import('@/background/cleanup-detached-connectors'))
          .runCleanupDetachedConnectors
    }
  })()
  return ((payload) => cleanupRunner(payload as CleanupJobPayload)) as EnqueueOptions['runner']
}

/** Job type → plan whose housekeeping is global, not per-workspace. */
const GLOBAL_HOUSEKEEPING_PLAN: Partial<Record<CleanupJobType, PlanCategory>> = {
  'cleanup-logs': 'free',
}

async function forEachCleanupChunk(
  jobType: CleanupJobType,
  onChunk: (payload: CleanupJobPayload) => Promise<void>,
  {
    shouldStop = () => false,
    pageSize = WORKSPACE_SCOPE_PAGE_SIZE,
    failOnLookupError = false,
  }: {
    shouldStop?: () => boolean
    pageSize?: number
    failOnLookupError?: boolean
  } = {}
): Promise<{ chunkCount: number; workspaceCount: number }> {
  if (isDateSweep(jobType)) {
    if (shouldStop()) return { chunkCount: 0, workspaceCount: 0 }
    await onChunk({ plan: 'enterprise', workspaceIds: [], retentionHours: 0, label: jobType })
    return { chunkCount: 1, workspaceCount: 0 }
  }
  const config = CLEANUP_CONFIG[jobType]
  const chunkCountByPlan: Partial<Record<NonEnterprisePlan, number>> = {}
  const housekeepingPlan = GLOBAL_HOUSEKEEPING_PLAN[jobType]
  let housekeepingAssigned = false
  let workspaceCount = 0
  let chunkCount = 0
  let afterId: string | null = null

  const emitChunk = async (payload: CleanupJobPayload) => {
    if (shouldStop()) return
    if (payload.plan === housekeepingPlan && !housekeepingAssigned) {
      payload.runGlobalHousekeeping = true
      housekeepingAssigned = true
    }
    chunkCount++
    await onChunk(payload)
  }

  while (!shouldStop()) {
    const rows = await listActiveWorkspaceCleanupScopeRowsPage(afterId, pageSize)
    if (rows.length === 0) break

    afterId = rows[rows.length - 1].id
    const planByWorkspaceId = await resolvePlanTypesByWorkspaceId(rows, failOnLookupError)

    for (const plan of NON_ENTERPRISE_PLANS) {
      const retentionHours = config.defaults[plan]
      if (retentionHours === null) continue

      const workspaceIds = rows
        .filter((row) => planByWorkspaceId.get(row.id) === plan)
        .map((row) => row.id)
      if (workspaceIds.length === 0) continue

      workspaceCount += workspaceIds.length
      const planChunks = chunkArray(workspaceIds, WORKSPACES_PER_CLEANUP_CHUNK)
      for (const ws of planChunks) {
        const chunkNumber = (chunkCountByPlan[plan] ?? 0) + 1
        chunkCountByPlan[plan] = chunkNumber
        await emitChunk({
          plan,
          workspaceIds: ws,
          retentionHours,
          label: `${plan}/${chunkNumber}`,
        })
      }
    }

    for (const row of rows) {
      if (planByWorkspaceId.get(row.id) !== 'enterprise') continue
      const hours = resolveEffectiveRetentionHours({
        orgSettings: row.organizationSettings,
        workspaceId: row.id,
        key: config.key,
      })
      if (hours == null) continue
      workspaceCount++
      await emitChunk({
        plan: 'enterprise',
        workspaceIds: [row.id],
        retentionHours: hours,
        label: `enterprise/${row.id}`,
      })
    }
  }

  if (jobType === 'cleanup-soft-deletes' || jobType === 'cleanup-file-versions') {
    let afterProjectId: string | null = null
    while (!shouldStop()) {
      const rows = await db
        .select({
          id: project.id,
          ownerId: project.ownerId,
          organizationId: project.organizationId,
          settings: organization.dataRetentionSettings,
        })
        .from(project)
        .leftJoin(organization, eq(organization.id, project.organizationId))
        .where(
          and(
            isNull(project.archivedAt),
            jobType === 'cleanup-soft-deletes'
              ? sql`(EXISTS (SELECT 1 FROM ${workspaceFiles}
                  WHERE ${workspaceFiles.projectId} = ${project.id} AND ${workspaceFiles.deletedAt} IS NOT NULL)
                OR EXISTS (SELECT 1 FROM ${folder}
                  WHERE ${folder.projectId} = ${project.id} AND ${folder.resourceType} = 'file' AND ${folder.deletedAt} IS NOT NULL))`
              : sql`EXISTS (SELECT 1 FROM ${workspaceFiles}
                  WHERE ${workspaceFiles.projectId} = ${project.id}
                    AND EXISTS (SELECT 1 FROM ${workspaceFileVersion}
                      WHERE ${workspaceFileVersion.fileId} = ${workspaceFiles.id}
                        AND ${workspaceFileVersion.supersededAt} IS NOT NULL))`,
            afterProjectId ? gt(project.id, afterProjectId) : undefined
          )
        )
        .orderBy(asc(project.id))
        .limit(pageSize)
      if (!rows.length) break
      afterProjectId = rows[rows.length - 1].id
      const scopes = await mapWithConcurrency(
        rows,
        PROJECT_PAYER_LOOKUP_CONCURRENCY,
        async (row) => {
          if (shouldStop()) return null
          try {
            let plan: PlanCategory = 'enterprise'
            if (isBillingEnabled) {
              const billing = await resolveProjectStorageBillingContext({
                projectId: row.id,
                ownerId: row.ownerId,
                organizationId: row.organizationId,
              })
              if (row.organizationId && billing.plan === null) return null
              plan = getPlanType(billing.plan)
            }
            const retentionHours =
              plan === 'enterprise' ? (row.settings?.[config.key] ?? null) : config.defaults[plan]
            if (retentionHours === null) return null
            if (!Number.isFinite(retentionHours) || retentionHours < 0)
              throw new Error('Invalid Project retention policy')
            return { projectId: row.id, plan, retentionHours }
          } catch (error) {
            if (failOnLookupError) throw error
            logger.error('Skipping Project cleanup after payer policy lookup failed', {
              projectId: row.id,
              error,
            })
            return null
          }
        }
      )
      const groups = new Map<string, CleanupJobPayload>()
      for (const scope of scopes) {
        if (!scope) continue
        const key = `${scope.plan}/${scope.retentionHours}`
        const group = groups.get(key)
        if (group) group.projectIds?.push(scope.projectId)
        else
          groups.set(key, {
            plan: scope.plan,
            retentionHours: scope.retentionHours,
            projectIds: [scope.projectId],
            workspaceIds: [],
            label: `${scope.plan}/projects/${scope.projectId}`,
          })
      }
      for (const group of groups.values()) {
        if (shouldStop()) break
        for (const projectIds of chunkArray(group.projectIds ?? [], WORKSPACES_PER_CLEANUP_CHUNK))
          await emitChunk({ ...group, projectIds })
      }
    }
  }

  if (jobType === 'cleanup-soft-deletes' || jobType === 'cleanup-tasks') {
    let afterOrganizationId: string | null = null
    while (!shouldStop()) {
      const organizations = await db
        .select({ id: organization.id, settings: organization.dataRetentionSettings })
        .from(organization)
        .where(afterOrganizationId ? gt(organization.id, afterOrganizationId) : undefined)
        .orderBy(asc(organization.id))
        .limit(pageSize)
      if (organizations.length === 0) break
      afterOrganizationId = organizations[organizations.length - 1].id
      for (const row of organizations) {
        if (shouldStop()) break
        let plan: PlanCategory = 'enterprise'
        if (isBillingEnabled) {
          try {
            const subscription = await getOrganizationSubscription(row.id, { onError: 'throw' })
            if (!subscription) continue
            plan = getPlanType(subscription.plan)
          } catch (error) {
            if (failOnLookupError) throw error
            logger.error('Skipping organization cleanup after plan lookup failed', {
              organizationId: row.id,
              error,
            })
            continue
          }
        }
        const retentionHours =
          plan === 'enterprise' ? (row.settings?.[config.key] ?? null) : config.defaults[plan]
        if (retentionHours == null) continue
        await emitChunk({
          plan,
          workspaceIds: [],
          organizationIds: [row.id],
          retentionHours,
          label: `${plan}/organization/${row.id}`,
        })
      }
    }
  }

  /**
   * Global housekeeping is keyed to a plan's default retention window, so it
   * only makes sense where those plans exist. Emitting it with billing off
   * would reach for the hosted free-tier window — the same 30 days the
   * per-workspace pass deliberately refuses to apply — and act on it, which is
   * exactly the rule `resolvePlanTypesByWorkspaceId` exists to enforce.
   */
  if (
    isBillingEnabled &&
    housekeepingPlan &&
    housekeepingPlan !== 'enterprise' &&
    !housekeepingAssigned
  ) {
    const retentionHours = config.defaults[housekeepingPlan]
    if (retentionHours != null) {
      await emitChunk({
        plan: housekeepingPlan,
        workspaceIds: [],
        retentionHours,
        label: `${housekeepingPlan}/housekeeping`,
        runGlobalHousekeeping: true,
      })
    }
  }

  return { chunkCount, workspaceCount }
}

/**
 * Resolve the workspace set + retention cutoff once, then fan out one task
 * run per `WORKSPACES_PER_CLEANUP_CHUNK` workspaces via `tasks.batchTrigger`.
 * Falls back to `JobQueueBackend` enqueue when Trigger.dev isn't available.
 */
export async function dispatchCleanupJobs(jobType: CleanupJobType): Promise<{
  jobIds: string[]
  jobCount: number
  chunkCount: number
  workspaceCount: number
}> {
  /**
   * Plan-based retention is a hosted billing policy, so a billing-disabled
   * deployment must never start expiring data on hosted defaults it never
   * chose. Retention is therefore opt-in off-hosted: the operator turns it on
   * with `DATA_RETENTION_ENABLED` (or the `ENTERPRISE_ENABLED` suite switch)
   * after configuring the windows they want. A date sweep only removes what a
   * policy already scheduled under that switch, so it runs either way.
   */
  if (!isBillingEnabled && !isDataRetentionEnabled && !isDateSweep(jobType)) {
    logger.info(
      'Skipping cleanup dispatch: billing is disabled and data retention is not enabled',
      { jobType }
    )
    return { jobIds: [], jobCount: 0, chunkCount: 0, workspaceCount: 0 }
  }

  const jobIds: string[] = []
  let succeeded = 0
  let failed = 0

  if (isTriggerAvailable()) {
    let batch: CleanupJobPayload[] = []
    const flushBatch = async () => {
      if (batch.length === 0) return
      const currentBatch = batch
      batch = []
      const region = await resolveTriggerRegion()
      const batchResult = await tasks.batchTrigger(
        jobType,
        currentBatch.map((payload) => ({
          payload,
          options: {
            tags: [`plan:${payload.plan}`, `jobType:${jobType}`],
            concurrencyKey: getCleanupConcurrencyKey(jobType),
            region,
          },
        }))
      )
      jobIds.push(batchResult.batchId)
      succeeded += currentBatch.length
    }

    const { chunkCount, workspaceCount } = await forEachCleanupChunk(jobType, async (payload) => {
      batch.push(payload)
      if (batch.length >= BATCH_TRIGGER_CHUNK_SIZE) {
        await flushBatch()
      }
    })
    await flushBatch()

    logger.info(`Trigger cleanup chunks: ${succeeded} dispatched in ${jobIds.length} batch(es)`, {
      jobType,
    })
    return { jobIds, jobCount: jobIds.length, chunkCount, workspaceCount }
  }

  const inlineRunner = shouldExecuteInline() ? await buildCleanupRunner(jobType) : undefined
  if (inlineRunner) {
    const { chunkCount, workspaceCount } = await forEachCleanupChunk(jobType, async (payload) => {
      try {
        await inlineRunner(payload, new AbortController().signal)
        jobIds.push(`inline:${jobType}:${payload.label}`)
        succeeded++
      } catch (error) {
        failed++
        logger.error('Inline cleanup chunk failed:', {
          jobType,
          plan: payload.plan,
          label: payload.label,
          error,
        })
      }
    })

    logger.info(`Inline cleanup chunks: ${succeeded} succeeded, ${failed} failed`, { jobType })
    return { jobIds, jobCount: jobIds.length, chunkCount, workspaceCount }
  }

  const jobQueue = await getJobQueue()
  const { chunkCount, workspaceCount } = await forEachCleanupChunk(jobType, async (payload) => {
    try {
      const jobId = await jobQueue.enqueue(jobType, payload, {
        concurrencyKey: getCleanupConcurrencyKey(jobType),
      })
      jobIds.push(jobId)
      succeeded++
    } catch (reason) {
      failed++
      logger.error('Failed to enqueue chunk:', { jobType, reason })
    }
  })
  logger.info(`Chunk enqueue: ${succeeded} succeeded, ${failed} failed`, { jobType })

  return { jobIds, jobCount: jobIds.length, chunkCount, workspaceCount }
}

/** Enqueue one job; owner discovery and all deletion happen in the worker. */
export async function dispatchBoundedCleanup(
  jobType: 'cleanup-logs' | 'cleanup-soft-deletes',
  input: CleanupLimits
) {
  const limits = validateCleanupLimits(jobType, input)
  if (!isBillingEnabled && !isDataRetentionEnabled) throw new Error('Data retention is disabled')
  if (!isTriggerAvailable()) throw new Error('Queued cleanup requires Trigger.dev')
  const run = await tasks.trigger(
    jobType,
    { limits },
    {
      maxAttempts: 1,
      region: await resolveTriggerRegion(),
    }
  )
  return { triggered: true as const, runId: run.id, limits }
}

/** Reuse existing cleanup functions with one budget across all workspace/organization chunks. */
export async function runCleanupWithLimits(
  jobType: 'cleanup-logs' | 'cleanup-soft-deletes',
  input: CleanupLimits,
  runScope: (payload: CleanupJobPayload, budgets: CleanupBudgets) => Promise<void>
): Promise<void> {
  const limits = validateCleanupLimits(jobType, input)
  if (!isBillingEnabled && !isDataRetentionEnabled) throw new Error('Data retention is disabled')
  const budgets = createCleanupBudgets(limits)
  await forEachCleanupChunk(jobType, (scope) => runScope(scope, budgets), {
    shouldStop: () => Object.values(budgets).every((budget) => budget.remaining === 0),
    pageSize: 25,
    failOnLookupError: true,
  })
}
