import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { db } from '@sim/db'
import {
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  user,
  webhook,
  workflow,
  workflowBlocks,
  workflowDeploymentOperation,
  workflowDeploymentVersion,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { v2WorkflowErrorPolicies } from '@/lib/workflows/api'
import { activateWorkflowVersion, deployWorkflow } from '@/lib/workflows/application/deployments'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)

const ownerId = generateId()
const deployerId = generateId()
const organizationId = generateId()
const workspaceId = generateId()
const groupId = generateId()
const workflowId = generateId()
const liveVersionId = generateId()
const webhookVersionId = generateId()
const liveWebhookId = generateId()

const deployer = createSessionPrincipal({ userId: deployerId })

const triggerBlock = {
  id: 'hook',
  type: 'generic_webhook',
  name: 'Webhook',
  position: { x: 0, y: 0 },
  enabled: true,
  subBlocks: {},
  outputs: {},
}
const emptyState = { blocks: {}, edges: [], loops: {}, parallels: {} }

const checks: { name: string; status: string; durationMs: number; error?: string }[] = []

function check(name: string, run: () => Promise<void>) {
  it(name, async () => {
    const started = performance.now()
    try {
      await run()
      checks.push({ name, status: 'passed', durationMs: performance.now() - started })
    } catch (error) {
      checks.push({
        name,
        status: 'failed',
        durationMs: performance.now() - started,
        error: getErrorMessage(error),
      })
      throw error
    }
  })
}

async function refusal(run: () => Promise<unknown>) {
  const error = await run().then(
    () => null,
    (caught: unknown) => caught
  )
  expect(error).toMatchObject({
    capability: 'triggers.webhook',
    detailCode: 'PERMISSION_GROUP_CAPABILITY_BLOCKED',
  })
  expect(v2WorkflowErrorPolicies.concealWorkflowAuthorization.render(error)?.status).toBe(403)
}

async function versions() {
  return db
    .select({ id: workflowDeploymentVersion.id, isActive: workflowDeploymentVersion.isActive })
    .from(workflowDeploymentVersion)
    .where(eq(workflowDeploymentVersion.workflowId, workflowId))
}

async function operations() {
  return db
    .select({ id: workflowDeploymentOperation.id })
    .from(workflowDeploymentOperation)
    .where(eq(workflowDeploymentOperation.workflowId, workflowId))
}

async function webhooks() {
  return db
    .select({ id: webhook.id, isActive: webhook.isActive })
    .from(webhook)
    .where(eq(webhook.workflowId, workflowId))
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [ownerId, deployerId].map((id) => ({
      id,
      name: 'Deploy webhook gate fixture',
      email: `${id}@deploy-webhook-gate.invalid`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: organizationId,
    name: 'Deploy webhook gate',
    slug: organizationId,
    createdAt: now,
  })
  await db.insert(member).values([
    { id: generateId(), organizationId, userId: ownerId, role: 'owner', createdAt: now },
    { id: generateId(), organizationId, userId: deployerId, role: 'member', createdAt: now },
  ])
  await insertWorkspaceFixture(db, [
    {
      id: workspaceId,
      organizationId,
      ownerId,
      billedAccountUserId: ownerId,
      workspaceMode: 'organization',
      name: 'Deploy webhook gate',
    },
  ])
  await db.insert(permissions).values({
    id: generateId(),
    entityType: 'workspace',
    entityId: workspaceId,
    userId: deployerId,
    permissionType: 'admin',
  })
  await db.insert(permissionGroup).values({
    id: groupId,
    organizationId,
    createdBy: ownerId,
    name: 'Deploy webhook gate fixture',
    config: { disableWebhookTriggers: true },
    membershipMode: 'inherit',
  })
  await db.insert(permissionGroupWorkspace).values({
    id: generateId(),
    permissionGroupId: groupId,
    workspaceId,
    organizationId,
  })

  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'Deploy webhook gate fixture',
    isDeployed: true,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(workflowBlocks).values({
    id: triggerBlock.id,
    workflowId,
    type: triggerBlock.type,
    name: triggerBlock.name,
    positionX: '0',
    positionY: '0',
  })
  await db.insert(workflowDeploymentVersion).values([
    { id: liveVersionId, workflowId, version: 1, state: emptyState, isActive: true },
    {
      id: webhookVersionId,
      workflowId,
      version: 2,
      state: { ...emptyState, blocks: { [triggerBlock.id]: triggerBlock } },
      isActive: false,
    },
  ])
  await db.insert(webhook).values({
    id: liveWebhookId,
    workflowId,
    deploymentVersionId: liveVersionId,
    blockId: 'existing',
    provider: 'generic',
    path: `deploy-webhook-gate-${generateId()}`,
    isActive: true,
    failedCount: 0,
    registrationStatus: 'active',
  })
})

afterAll(async () => {
  const reportPath =
    process.env.DEPLOY_WEBHOOK_GATE_REPORT_PATH ?? resolve('test-results/deploy-webhook-gate.json')
  await mkdir(dirname(reportPath), { recursive: true })
  await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [ownerId, deployerId]))
})

check(
  'a deploy whose draft has a webhook trigger is refused before anything is admitted',
  async () => {
    await refusal(() =>
      deployWorkflow.execute({
        principal: deployer,
        input: { workflowId, requestId: generateId() },
      })
    )
    expect(await versions()).toHaveLength(2)
    expect(await operations()).toEqual([])
  }
)

check(
  'activating a version with a webhook trigger is refused and leaves the live one',
  async () => {
    for (const transition of ['activate', 'rollback'] as const) {
      await refusal(() =>
        activateWorkflowVersion.execute({
          principal: deployer,
          input: { workflowId, version: 2, transition, requestId: generateId() },
        })
      )
    }
    const rows = await versions()
    expect(rows.find((row) => row.id === liveVersionId)?.isActive).toBe(true)
    expect(rows.find((row) => row.id === webhookVersionId)?.isActive).toBe(false)
    expect(await operations()).toEqual([])
  }
)

check('a refusal leaves a webhook that is already live as it was', async () => {
  expect(await webhooks()).toEqual([{ id: liveWebhookId, isActive: true }])
})
