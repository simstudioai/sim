/**
 * Scheduled runs under a permission group that withholds the Schedule trigger, fired by the cron
 * tick against real PostgreSQL: claimed, queued, preprocessed and executed as in production, and
 * judged by the run each leaves in the logs (SIM-2089).
 */
import { db } from '@sim/db'
import {
  accessGrant,
  accessGrantItem,
  accessGrantMember,
  accessGrantScope,
  asyncJobs,
  member,
  organization,
  permissionGroup,
  permissions,
  user,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workflowSchedule,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

/** The tick spreads runs over up to 30 seconds; read once, when its module loads. */
vi.hoisted(() => {
  process.env.SCHEDULE_JITTER_MAX_MS = '1'
})

import { createAccessGrant } from '@/lib/access-grants/application/use-cases'
import { getWorkflowExecutionStatus } from '@/lib/workflows/executor/execution-status'
import { runScheduleTick } from '@/app/api/schedules/execute/route'

const organizationId = generateId()
const workspaceId = generateId()
const billedId = generateId()
const workflowIds: string[] = []

const SCHEDULE = 'integration:schedule'
const GROUP_CONFIG = { allowedIntegrations: ['response'] }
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
    respond: {
      id: 'respond',
      type: 'response',
      name: 'Respond',
      enabled: true,
      position: { x: 300, y: 0 },
      outputs: {},
      subBlocks: {
        dataMode: { id: 'dataMode', type: 'dropdown', value: 'json' },
        data: { id: 'data', type: 'code', value: '{"ran": true}' },
        status: { id: 'status', type: 'short-input', value: '200' },
      },
    },
  },
  edges: [{ id: 'trigger-respond', source: 'trigger', target: 'respond' }],
  loops: {},
  parallels: {},
}

/** Fires a newly deployed schedule that is due, and returns the run it logged. */
async function fireDueSchedule() {
  const workflowId = generateId()
  const deploymentVersionId = generateId()
  workflowIds.push(workflowId)
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: billedId,
    workspaceId,
    name: `Schedule grants fixture ${workflowId}`,
    isDeployed: true,
    deployedAt: now,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(workflowDeploymentVersion).values({
    id: deploymentVersionId,
    workflowId,
    version: 1,
    state: DEPLOYED_STATE,
    isActive: true,
  })
  await db.insert(workflowSchedule).values({
    id: generateId(),
    workflowId,
    deploymentVersionId,
    blockId: 'trigger',
    cronExpression: CRON,
    triggerType: 'schedule',
    nextRunAt: new Date(now.getTime() - 60_000),
    createdAt: now,
    updatedAt: now,
  })

  await runScheduleTick(generateId())

  return vi.waitFor(
    async () => {
      const [log] = await db
        .select({
          executionId: workflowExecutionLogs.executionId,
          trigger: workflowExecutionLogs.trigger,
          endedAt: workflowExecutionLogs.endedAt,
        })
        .from(workflowExecutionLogs)
        .where(eq(workflowExecutionLogs.workflowId, workflowId))
      if (!log?.endedAt) throw new Error('The scheduled run has not ended')
      const status = await getWorkflowExecutionStatus({
        workflowId,
        executionId: log.executionId,
        includeOutput: true,
        selectedOutputs: [],
        workspaceId,
        viewer: { userId: billedId, grants: true },
      })
      return {
        trigger: log.trigger,
        status: status?.status,
        error: status?.error,
        output: status?.finalOutput,
      }
    },
    { timeout: 20_000, interval: 250 }
  )
}

const REFUSED = {
  trigger: 'schedule',
  status: 'failed',
  error: expect.stringMatching(
    /Integration "schedule" is not allowed.*\. Automated runs don't use personal grants\. Ask an admin to grant this to the workspace\.$/
  ),
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: billedId,
    name: 'Schedule grants fixture',
    email: `${billedId}@schedule-grants.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Schedule grants fixture', slug: organizationId })
  await db
    .insert(member)
    .values({ id: generateId(), userId: billedId, organizationId, role: 'owner' })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Schedule grants fixture',
    ownerId: billedId,
    billedAccountUserId: billedId,
    organizationId,
    workspaceMode: 'organization',
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: billedId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  await db.insert(permissionGroup).values({
    id: generateId(),
    organizationId,
    name: 'Basic',
    createdBy: billedId,
    isDefault: true,
    config: GROUP_CONFIG,
  })
})

afterEach(async () => {
  await db.delete(accessGrant).where(eq(accessGrant.organizationId, organizationId))
})

afterAll(async () => {
  if (workflowIds.length > 0) {
    await db
      .delete(asyncJobs)
      .where(inArray(sql<string>`${asyncJobs.payload}->>'workflowId'`, workflowIds))
    await db
      .delete(workflowExecutionLogs)
      .where(inArray(workflowExecutionLogs.workflowId, workflowIds))
    await db
      .delete(workflowExecutionSnapshots)
      .where(inArray(workflowExecutionSnapshots.workflowId, workflowIds))
  }
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, billedId))
  await db.$client.end()
})

describe('a due schedule whose group withholds the Schedule trigger', () => {
  it('is refused with no grant', async () => {
    expect(await fireDueSchedule()).toMatchObject(REFUSED)
  })

  it('is refused when only the billed account holds Schedule, even in this workspace', async () => {
    const grantId = generateId()
    /** Written directly: people grants made before workspace grants hold it, and none can now. */
    await db.insert(accessGrant).values({
      id: grantId,
      organizationId,
      name: 'Billed account',
      reason: 'Fixture',
      audience: 'people',
      appliesEverywhere: false,
    })
    await db.insert(accessGrantScope).values({ id: generateId(), grantId, workspaceId })
    await db.insert(accessGrantItem).values({ id: generateId(), grantId, targetKey: SCHEDULE })
    await db.insert(accessGrantMember).values({ id: generateId(), grantId, userId: billedId })

    expect(await fireDueSchedule()).toMatchObject(REFUSED)
  })

  it('is not told to ask for a grant when the group withholds Schedule from requests', async () => {
    const setConfig = (config: Record<string, unknown>) =>
      db
        .update(permissionGroup)
        .set({ config })
        .where(eq(permissionGroup.organizationId, organizationId))
    await setConfig({ ...GROUP_CONFIG, deniedAccessRequests: [SCHEDULE] })
    try {
      const run = await fireDueSchedule()
      expect(run).toMatchObject({
        status: 'failed',
        error: expect.stringMatching(
          /Integration "schedule" is not allowed based on your permission group settings$/
        ),
      })
    } finally {
      await setConfig(GROUP_CONFIG)
    }
  })

  it('completes with a workspace grant', async () => {
    await createAccessGrant.execute({
      principal: createSessionPrincipal({ userId: billedId }),
      input: {
        organizationId,
        name: 'Automation',
        reason: 'Fixture',
        items: [SCHEDULE],
        audience: 'workspaces',
        workspaceIds: [workspaceId],
      },
    })

    expect(await fireDueSchedule()).toMatchObject({
      trigger: 'schedule',
      status: 'completed',
      output: { data: { ran: true } },
    })
  })
})
