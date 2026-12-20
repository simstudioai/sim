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
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { v2WorkflowErrorPolicies } from '@/lib/workflows/api'
import { activateWorkflowVersion, deployWorkflow } from '@/lib/workflows/application/deployments'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))

const ownerId = generateId()
const deployerId = generateId()
const organizationId = generateId()
const workspaceId = generateId()
const groupId = generateId()
const workflowId = generateId()
const liveVersionId = generateId()
const otherTriggerVersionId = generateId()
const liveWebhookId = generateId()
const liveHookId = generateId()
const addedHookId = generateId()
const otherHookId = generateId()

const deployer = createSessionPrincipal({ userId: deployerId })

/** A generic webhook that deploys without a token: its auth default would otherwise demand one. */
const openWebhookSubBlocks = {
  requireAuth: { id: 'requireAuth', type: 'switch', value: false },
}

function triggerBlock(id: string) {
  return {
    id,
    type: 'generic_webhook',
    name: `Webhook ${id}`,
    position: { x: 0, y: 0 },
    enabled: true,
    subBlocks: openWebhookSubBlocks,
    outputs: {},
  }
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

function deploy() {
  return deployWorkflow.execute({
    principal: deployer,
    input: { workflowId, requestId: generateId() },
  })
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

async function setLiveWebhookEnabled(isActive: boolean) {
  await db.update(webhook).set({ isActive }).where(eq(webhook.id, liveWebhookId))
}

/** Replaces the draft with generic webhook blocks of these ids, so each check states its own. */
async function setDraftTriggers(blockIds: string[]) {
  await db.delete(workflowBlocks).where(eq(workflowBlocks.workflowId, workflowId))
  await db.insert(workflowBlocks).values(
    blockIds.map((id) => ({
      id,
      workflowId,
      type: 'generic_webhook',
      name: `Webhook ${id}`,
      positionX: '0',
      positionY: '0',
      subBlocks: openWebhookSubBlocks,
    }))
  )
}

/** A refusal leaves the running webhook exactly as it was: same state, still the live version's. */
async function expectLiveWebhookUntouched(isActive = true) {
  const [row] = await db
    .select({
      isActive: webhook.isActive,
      deploymentVersionId: webhook.deploymentVersionId,
      archivedAt: webhook.archivedAt,
    })
    .from(webhook)
    .where(eq(webhook.id, liveWebhookId))
  expect(row).toEqual({ isActive, deploymentVersionId: liveVersionId, archivedAt: null })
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
  await db.insert(workflowDeploymentVersion).values([
    {
      id: liveVersionId,
      workflowId,
      version: 1,
      state: { ...emptyState, blocks: { [liveHookId]: triggerBlock(liveHookId) } },
      isActive: true,
    },
    {
      id: otherTriggerVersionId,
      workflowId,
      version: 2,
      state: { ...emptyState, blocks: { [otherHookId]: triggerBlock(otherHookId) } },
      isActive: false,
    },
  ])
  await db.insert(webhook).values({
    id: liveWebhookId,
    workflowId,
    deploymentVersionId: liveVersionId,
    blockId: liveHookId,
    provider: 'generic',
    providerConfig: { triggerId: 'generic_webhook' },
    path: liveHookId,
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
  'a deploy that adds a webhook trigger beside the live one is refused before anything is admitted',
  async () => {
    await setDraftTriggers([liveHookId, addedHookId])
    await refusal(deploy)
    expect(await versions()).toHaveLength(2)
    expect(await operations()).toEqual([])
    await expectLiveWebhookUntouched()
  }
)

check(
  'activating a version whose webhook trigger is not live is refused and leaves the live one',
  async () => {
    for (const transition of ['activate', 'rollback'] as const) {
      await refusal(() =>
        activateWorkflowVersion.execute({
          principal: deployer,
          input: { workflowId, version: 2, transition, requestId: generateId() },
        })
      )
      await expectLiveWebhookUntouched()
    }
    const rows = await versions()
    expect(rows.find((row) => row.id === liveVersionId)?.isActive).toBe(true)
    expect(rows.find((row) => row.id === otherTriggerVersionId)?.isActive).toBe(false)
    expect(await operations()).toEqual([])
  }
)

check('republishing a paused webhook trigger is refused, as resuming it is', async () => {
  await setDraftTriggers([liveHookId])
  await setLiveWebhookEnabled(false)
  try {
    await refusal(deploy)
    expect(await operations()).toEqual([])
    await expectLiveWebhookUntouched(false)
  } finally {
    await setLiveWebhookEnabled(true)
  }
})

check(
  'republishing a running generic webhook deploys, even without a stored trigger id',
  async () => {
    await setDraftTriggers([liveHookId])
    await db.update(webhook).set({ providerConfig: {} }).where(eq(webhook.id, liveWebhookId))
    await expect(deploy()).resolves.toMatchObject({ success: true })
  }
)
