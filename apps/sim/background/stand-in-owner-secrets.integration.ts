/**
 * Whose personal secrets a run nobody started reads, against real PostgreSQL and the real executor:
 * a workflow lends its author's, and nobody's once Sim fills in the owner. Observed in the
 * secret usage trail, which names the owner of every secret a run resolved.
 */
import { serializePrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  environment,
  pausedExecutions,
  permissions,
  secretUsage,
  user,
  webhook,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workspace,
  workspaceEnvironment,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createWorkspaceApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { resolveBillingAttribution } from '@/lib/billing/core/attribution'
import { encryptSecret } from '@/lib/core/security/encryption'
import { resolveBackgroundWebhookEnv } from '@/lib/webhooks/env-resolver'
import { createWebhookExecutionPrincipal } from '@/lib/webhooks/execution-principal'
import { createWorkflow } from '@/lib/workflows/application/create-workflow'
import { duplicateWorkflow } from '@/lib/workflows/application/duplicate-workflow'
import { importWorkflow } from '@/lib/workflows/application/import-export'
import { PauseResumeManager } from '@/lib/workflows/executor/human-in-the-loop-manager'
import { revokeWorkspaceAccessTx } from '@/lib/workspaces/access/workspace-access'
import { executeWebhookJob } from '@/background/webhook-execution'

const payerId = generateId()
const workspaceId = generateId()
const userIds = [payerId]
const keyPrincipal = createWorkspaceApiKeyPrincipal({ workspaceId, keyId: generateId() })
const APPROVAL_ID = 'approval'

/** What a run that read only the workspace's secret leaves in the usage trail. */
const WORKSPACE_ONLY = [{ name: 'SHARED', scope: 'workspace', ownerId: '' }]
const withPersonalSecretOf = (ownerId: string) => [
  { name: 'SHARED', scope: 'workspace', ownerId: '' },
  { name: 'TOKEN', scope: 'personal', ownerId },
]

function block(id: string, type: string, subBlocks: Record<string, unknown> = {}) {
  return {
    id,
    type,
    name: id,
    enabled: true,
    position: { x: 0, y: 0 },
    outputs: {},
    subBlocks: Object.fromEntries(
      Object.entries(subBlocks).map(([key, value]) => [
        key,
        { id: key, type: 'short-input', value },
      ])
    ),
  }
}

/** Webhook into a Response naming both secrets, with an approval between them when `pauses`. */
function deployedState(pauses: boolean) {
  const trigger = { ...block('trigger', 'generic_webhook'), triggerMode: true }
  const respond = block('respond', 'response', {
    dataMode: 'json',
    data: '{"shared": "{{SHARED}}", "token": "{{TOKEN}}"}',
    status: '200',
  })
  const approval = block(APPROVAL_ID, 'human_in_the_loop')
  return {
    blocks: pauses ? { trigger, [APPROVAL_ID]: approval, respond } : { trigger, respond },
    edges: pauses
      ? [
          { id: 'trigger-approval', source: 'trigger', target: APPROVAL_ID },
          { id: 'approval-respond', source: APPROVAL_ID, target: 'respond' },
        ]
      : [{ id: 'trigger-respond', source: 'trigger', target: 'respond' }],
    loops: {},
    parallels: {},
    variables: {},
  }
}

async function addUser(id: string) {
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Stand-in owner fixture',
    email: `${id}@stand-in-owner.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(environment).values({
    id,
    userId: id,
    variables: { TOKEN: (await encryptSecret(`token-of-${id}`)).encrypted },
  })
}

async function grantAdmin(userId: string) {
  await db.insert(permissions).values({
    id: generateId(),
    userId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
}

async function addMember() {
  const memberId = generateId()
  userIds.push(memberId)
  await addUser(memberId)
  await grantAdmin(memberId)
  return memberId
}

async function removeMember(userId: string) {
  const result = await db.transaction((tx) => revokeWorkspaceAccessTx(tx, { workspaceId, userId }))
  expect(result.revoked).toBe(true)
}

async function workflowAuthoredBy(userId: string) {
  const workflowId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId,
    workspaceId,
    name: `Stand-in owner fixture ${workflowId}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  return workflowId
}

async function deploy(workflowId: string, { pauses = false } = {}) {
  await db
    .update(workflow)
    .set({ isDeployed: true, deployedAt: new Date() })
    .where(eq(workflow.id, workflowId))
  const deploymentVersionId = generateId()
  await db.insert(workflowDeploymentVersion).values({
    id: deploymentVersionId,
    workflowId,
    version: 1,
    state: deployedState(pauses),
    isActive: true,
  })
  const webhookId = generateId()
  await db.insert(webhook).values({
    id: webhookId,
    workflowId,
    deploymentVersionId,
    blockId: 'trigger',
    path: `stand-in-owner-${webhookId}`,
    provider: 'generic',
    providerConfig: {},
  })
  return { workflowId, deploymentVersionId, webhookId }
}

async function deliver({
  workflowId,
  deploymentVersionId,
  webhookId,
}: Awaited<ReturnType<typeof deploy>>) {
  const executionId = generateId()
  await executeWebhookJob({
    webhookId,
    workflowId,
    principal: serializePrincipal(
      createWebhookExecutionPrincipal({ webhookId, workflowId, workspaceId, provider: 'generic' })
    ),
    userId: payerId,
    billingAttribution: await resolveBillingAttribution({ actorUserId: payerId, workspaceId }),
    executionId,
    provider: 'generic',
    body: { event: 'ping' },
    headers: {},
    method: 'POST',
    path: `stand-in-owner-${webhookId}`,
    blockId: 'trigger',
    deploymentVersionId,
    workspaceId,
  })
  return executionId
}

/** Every secret of a run is recorded in one statement, so the first row means all of them. */
async function secretsReadBy(executionId: string) {
  return vi.waitFor(
    async () => {
      const rows = await db
        .select({
          name: secretUsage.secretName,
          scope: secretUsage.secretScope,
          ownerId: secretUsage.secretOwnerUserId,
        })
        .from(secretUsage)
        .where(eq(secretUsage.lastExecutionId, executionId))
        .orderBy(secretUsage.secretName)
      expect(rows).not.toHaveLength(0)
      return rows
    },
    { timeout: 20_000, interval: 250 }
  )
}

beforeAll(async () => {
  await addUser(payerId)
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Stand-in owner fixture',
    ownerId: payerId,
    billedAccountUserId: payerId,
  })
  await grantAdmin(payerId)
  await db.insert(workspaceEnvironment).values({
    id: generateId(),
    workspaceId,
    variables: { SHARED: (await encryptSecret('shared-value')).encrypted },
  })
})

afterAll(async () => {
  const ids = db
    .select({ id: workflow.id })
    .from(workflow)
    .where(eq(workflow.workspaceId, workspaceId))
  await db.delete(pausedExecutions).where(inArray(pausedExecutions.workflowId, ids))
  await db.delete(workflowExecutionLogs).where(inArray(workflowExecutionLogs.workflowId, ids))
  await db
    .delete(workflowExecutionSnapshots)
    .where(inArray(workflowExecutionSnapshots.workflowId, ids))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, userIds))
  await db.$client.end()
})

describe('personal secrets of a run nobody started', () => {
  it('reads the author’s, the billing owner included', async () => {
    const deployed = await deploy(await workflowAuthoredBy(payerId))

    expect(await secretsReadBy(await deliver(deployed))).toEqual(withPersonalSecretOf(payerId))
  })

  it.each([
    {
      made: 'created',
      make: async () =>
        (
          await createWorkflow.execute({
            principal: keyPrincipal,
            input: { workspaceId, name: `Created ${generateId()}` },
          })
        ).workflow.id,
    },
    {
      made: 'imported',
      make: async () =>
        (
          await importWorkflow.execute({
            principal: keyPrincipal,
            input: {
              workspaceId,
              name: `Imported ${generateId()}`,
              workflow: deployedState(false),
            },
          })
        ).workflow.id,
    },
    {
      made: 'duplicated',
      make: async () => {
        const sourceWorkflowId = await workflowAuthoredBy(payerId)
        await duplicateWorkflow.execute({
          principal: keyPrincipal,
          input: { sourceWorkflowId, name: `Duplicated ${sourceWorkflowId}` },
        })
        const [copy] = await db
          .select({ id: workflow.id })
          .from(workflow)
          .where(
            and(
              eq(workflow.workspaceId, workspaceId),
              eq(workflow.name, `Duplicated ${sourceWorkflowId}`)
            )
          )
        return copy.id
      },
    },
  ])('reads nobody’s for a workflow a workspace API key $made', async ({ make }) => {
    const deployed = await deploy(await make())

    expect(await secretsReadBy(await deliver(deployed))).toEqual(WORKSPACE_ONLY)
  })

  it('stops reading any once its author is removed and the billing owner takes over', async () => {
    const memberId = await addMember()
    const deployed = await deploy(await workflowAuthoredBy(memberId))
    expect(await secretsReadBy(await deliver(deployed))).toEqual(withPersonalSecretOf(memberId))

    await removeMember(memberId)

    expect(await secretsReadBy(await deliver(deployed))).toEqual(WORKSPACE_ONLY)
    const [owned] = await db.select().from(workflow).where(eq(workflow.id, deployed.workflowId))
    expect(owned.userId).toBe(payerId)
    expect(await resolveBackgroundWebhookEnv(owned, workspaceId)).toEqual({
      SHARED: 'shared-value',
    })
  })

  it('reads nobody’s in a paused run once its owner becomes a stand-in, though it paused under them', async () => {
    const { workflowId, ...rest } = await deploy(await workflowAuthoredBy(payerId), {
      pauses: true,
    })
    const executionId = await deliver({ workflowId, ...rest })
    await vi.waitFor(
      async () => {
        const rows = await db
          .select({ id: pausedExecutions.id })
          .from(pausedExecutions)
          .where(eq(pausedExecutions.executionId, executionId))
        expect(rows).toHaveLength(1)
      },
      { timeout: 20_000, interval: 250 }
    )
    await db.update(workflow).set({ ownerIsStandIn: true }).where(eq(workflow.id, workflowId))

    const started = await PauseResumeManager.enqueueOrStartResume({
      executionId,
      workflowId,
      contextId: APPROVAL_ID,
      resumeInput: {},
      userId: payerId,
    })
    if (started.status !== 'starting') throw new Error('Expected the resume to start')
    await PauseResumeManager.startResumeExecution(started)

    expect(await secretsReadBy(executionId)).toEqual(WORKSPACE_ONLY)
  })
})
