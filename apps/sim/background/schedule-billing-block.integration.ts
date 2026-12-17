/**
 * How a scheduled run refused at admission for billing counts toward auto-disable, against real
 * PostgreSQL and the real preprocessing gates (SIM-1398). A billing block (failed payment,
 * dispute) lifts as soon as billing is settled, so it never moves a schedule toward
 * `MAX_CONSECUTIVE_FAILURES`; a spent usage limit still does.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  organizationMemberUsageLimit,
  permissions,
  subscription,
  user,
  userStats,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowSchedule,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { Cron } from 'croner'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  type BillingAttributionSnapshot,
  resolveBillingAttribution,
  resolveSystemBillingAttribution,
} from '@/lib/billing/core/attribution'
import { executeScheduleJob } from '@/background/schedule-execution'
import { MAX_CONSECUTIVE_FAILURES } from '@/triggers/constants'

vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  isHosted: true,
  isBillingEnabled: true,
}))

vi.mock('@/lib/workflows/schedules/disable-notifications', () => ({
  notifyScheduleAutoDisabled: vi.fn(),
}))

const CRON = '0 0 * * *'

const DEPLOYED_STATE = {
  blocks: {
    trigger: {
      id: 'trigger',
      type: 'schedule',
      name: 'Schedule',
      enabled: true,
      position: { x: 0, y: 0 },
      outputs: {},
      subBlocks: {
        scheduleType: { id: 'scheduleType', type: 'dropdown', value: 'custom' },
        cronExpression: { id: 'cronExpression', type: 'short-input', value: CRON },
      },
    },
  },
  edges: [],
  loops: {},
  parallels: {},
}

const userIds: string[] = []
const workspaceIds: string[] = []
const organizationIds: string[] = []
const workflowIds: string[] = []

type BlockedReason = 'payment_failed' | 'dispute'

async function createUser(
  stats: { blockedReason?: BlockedReason; usageLimit?: string } = {}
): Promise<string> {
  const id = generateId()
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Schedule billing fixture',
    email: `${id}@schedule-billing.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({
    id: generateId(),
    userId: id,
    billingBlocked: stats.blockedReason !== undefined,
    billingBlockedReason: stats.blockedReason ?? null,
    ...(stats.usageLimit !== undefined ? { currentUsageLimit: stats.usageLimit } : {}),
  })
  userIds.push(id)
  return id
}

/** A personal workspace the actor pays for, or an organization's with `organizationOwnerId` paying. */
async function createWorkspace(actorId: string, organizationOwnerId?: string): Promise<string> {
  const id = generateId()
  let organizationId: string | null = null
  if (organizationOwnerId) {
    organizationId = generateId()
    organizationIds.push(organizationId)
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Schedule billing org', slug: organizationId })
    await db.insert(member).values([
      { id: generateId(), userId: organizationOwnerId, organizationId, role: 'owner' },
      { id: generateId(), userId: actorId, organizationId, role: 'member' },
    ])
  }
  await insertWorkspaceFixture(db, {
    id,
    ownerId: organizationOwnerId ?? actorId,
    billedAccountUserId: organizationOwnerId ?? actorId,
    organizationId,
    name: 'Schedule billing workspace',
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: actorId,
    entityType: 'workspace',
    entityId: id,
    permissionType: 'admin',
  })
  workspaceIds.push(id)
  return id
}

/**
 * Claims a deployed schedule sitting one refusal short of auto-disable and runs it, returning the
 * row the run left behind.
 */
async function runClaimedSchedule(
  actorId: string,
  workspaceId: string,
  billingAttribution?: BillingAttributionSnapshot
) {
  const workflowId = generateId()
  const versionId = generateId()
  const scheduleId = generateId()
  workflowIds.push(workflowId)
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: actorId,
    workspaceId,
    name: `Schedule billing fixture ${workflowId}`,
    isDeployed: true,
    deployedAt: now,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(workflowDeploymentVersion).values({
    id: versionId,
    workflowId,
    version: 1,
    state: DEPLOYED_STATE,
    isActive: true,
  })
  await db.insert(workflowSchedule).values({
    id: scheduleId,
    workflowId,
    deploymentVersionId: versionId,
    blockId: 'trigger',
    cronExpression: CRON,
    triggerType: 'schedule',
    failedCount: MAX_CONSECUTIVE_FAILURES - 1,
    nextRunAt: now,
    lastQueuedAt: now,
    createdAt: now,
    updatedAt: now,
  })
  await executeScheduleJob({
    scheduleId,
    workflowId,
    workspaceId,
    billingAttribution:
      billingAttribution ??
      (await resolveBillingAttribution({ actorUserId: actorId, workspaceId })),
    executionId: generateId(),
    blockId: 'trigger',
    deploymentVersionId: versionId,
    cronExpression: CRON,
    now: now.toISOString(),
  })
  const [row] = await db
    .select({
      failedCount: workflowSchedule.failedCount,
      status: workflowSchedule.status,
      disabledReason: workflowSchedule.disabledReason,
      lastQueuedAt: workflowSchedule.lastQueuedAt,
      nextRunAt: workflowSchedule.nextRunAt,
    })
    .from(workflowSchedule)
    .where(eq(workflowSchedule.id, scheduleId))
  return { row, claimedAt: now }
}

afterAll(async () => {
  if (workflowIds.length > 0) {
    await db
      .delete(workflowExecutionLogs)
      .where(inArray(workflowExecutionLogs.workflowId, workflowIds))
  }
  if (workspaceIds.length > 0) await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  if (organizationIds.length > 0) {
    await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  }
  if (userIds.length > 0) await db.delete(user).where(inArray(user.id, userIds))
  await db.$client.end()
})

describe('a scheduled run refused for billing', () => {
  it.each<{ name: string; reason: BlockedReason; payer: 'user' | 'organization' }>([
    { name: 'a failed payment on the actor', reason: 'payment_failed', payer: 'user' },
    { name: 'a dispute on the actor', reason: 'dispute', payer: 'user' },
    {
      name: 'a failed payment on the organization paying for the workspace',
      reason: 'payment_failed',
      payer: 'organization',
    },
    {
      name: 'a dispute on the organization paying for the workspace',
      reason: 'dispute',
      payer: 'organization',
    },
  ])(
    'keeps the schedule on its cadence without counting a failure for $name',
    async ({ reason, payer }) => {
      const ownerId =
        payer === 'organization' ? await createUser({ blockedReason: reason }) : undefined
      const actorId = await createUser(payer === 'user' ? { blockedReason: reason } : {})
      const workspaceId = await createWorkspace(actorId, ownerId)

      const { row, claimedAt } = await runClaimedSchedule(actorId, workspaceId)

      expect(row).toMatchObject({
        failedCount: MAX_CONSECUTIVE_FAILURES - 1,
        status: 'active',
        disabledReason: null,
        lastQueuedAt: null,
      })
      expect(row.nextRunAt).toEqual(new Cron(CRON, { timezone: 'UTC' }).nextRun(claimedAt))
    }
  )

  describe('under an organization default member limit the owner is over', () => {
    /** A schedule as the dispatcher attributes it: to the workspace's billed account, the owner. */
    async function runOwnerSchedule(ownLimit?: string) {
      const [ownerId, actorId] = [await createUser(), await createUser()]
      const workspaceId = await createWorkspace(actorId, ownerId)
      const [{ organizationId }] = await db
        .select({ organizationId: workspace.organizationId })
        .from(workspace)
        .where(eq(workspace.id, workspaceId))
      if (!organizationId) throw new Error('Expected an organization workspace')
      const now = Date.now()
      await db.insert(subscription).values({
        id: generateId(),
        plan: 'enterprise',
        referenceId: organizationId,
        status: 'active',
        metadata: { workspaces: 'unlimited' },
        periodStart: new Date(now - 86_400_000),
        periodEnd: new Date(now + 86_400_000),
      })
      await db
        .update(organization)
        .set({ orgUsageLimit: '1000', defaultMemberUsageLimit: '0' })
        .where(eq(organization.id, organizationId))
      if (ownLimit !== undefined)
        await db
          .insert(organizationMemberUsageLimit)
          .values({ id: generateId(), organizationId, userId: ownerId, usageLimit: ownLimit })
      const attribution = await resolveSystemBillingAttribution(workspaceId)
      expect(attribution.actorUserId).toBe(ownerId)
      return runClaimedSchedule(ownerId, workspaceId, attribution)
    }

    it('runs the schedule without counting a failure', async () => {
      const { row } = await runOwnerSchedule()

      expect(row).toMatchObject({ failedCount: 0, status: 'active', disabledReason: null })
    })

    it('still refuses and counts a run over a cap set on the owner', async () => {
      const { row } = await runOwnerSchedule('0')

      expect(row).toMatchObject({
        failedCount: MAX_CONSECUTIVE_FAILURES,
        status: 'disabled',
        disabledReason: 'consecutive_failures',
      })
    })
  })

  it('still counts a spent usage limit toward auto-disable', async () => {
    const actorId = await createUser({ usageLimit: '0' })
    const workspaceId = await createWorkspace(actorId)

    const { row } = await runClaimedSchedule(actorId, workspaceId)

    expect(row).toMatchObject({
      failedCount: MAX_CONSECUTIVE_FAILURES,
      status: 'disabled',
      disabledReason: 'consecutive_failures',
      lastQueuedAt: null,
    })
  })
})
