/**
 * Trigger redeploys against real PostgreSQL: a redeploy that changes only a
 * trigger's signing secret or event filter must store the new value on the
 * live registration (including a subscription provider's manual mode), while a
 * secret a provider issued with its subscription survives redeploys that do not
 * mention it.
 */
import { db } from '@sim/db'
import {
  permissions,
  user,
  webhook,
  workflow,
  workflowDeploymentOperation,
  workflowDeploymentVersion,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { prepareStableTriggerWebhooksForDeploy } from '@/lib/webhooks/deploy'
import { projectDesiredWebhookProviderConfig } from '@/lib/webhooks/provider-subscriptions'
import { fingerprintDesiredWebhookRegistration } from '@/lib/webhooks/registration-identity'
import {
  activateWebhookRegistrations,
  prepareWebhookRegistrationIntents,
} from '@/lib/webhooks/registration-store'
import type { BlockState } from '@/stores/workflows/workflow/types'

const owner = `trigger-redeploy-owner-${generateId()}`
const workspaceId = generateId()

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: owner,
    name: 'Trigger Redeploy',
    email: `${owner}@trigger-redeploy.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Trigger Redeploy',
    ownerId: owner,
    billedAccountUserId: owner,
  })
  // A subscription provider resolves the deployer's workspace variables before registering.
  await db.insert(permissions).values({
    id: generateId(),
    entityType: 'workspace',
    entityId: workspaceId,
    userId: owner,
    permissionType: 'admin',
  })
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, owner))
})

async function insertWorkflow(): Promise<string> {
  const id = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id,
    userId: owner,
    workspaceId,
    name: id,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
    isDeployed: true,
  })
  return id
}

async function insertOperation(input: {
  workflowId: string
  versionId: string
  version: number
  generation: number
}): Promise<string> {
  const id = generateId()
  await db.insert(workflowDeploymentOperation).values({
    id,
    workflowId: input.workflowId,
    deploymentVersionId: input.versionId,
    version: input.version,
    action: 'deploy',
    protocolVersion: 2,
    generation: input.generation,
    status: 'preparing',
    requestHash: generateId(),
    actorId: owner,
  })
  return id
}

/** A trigger block as the editor saves it, holding `values` as its subblock values. */
function triggerBlock(
  type: string,
  triggerId: string,
  blockId: string,
  values: Record<string, unknown>
) {
  const subBlocks: Record<string, { id: string; type: string; value: unknown }> = {
    selectedTriggerId: { id: 'selectedTriggerId', type: 'dropdown', value: triggerId },
  }
  for (const [id, value] of Object.entries(values)) {
    subBlocks[id] = { id, type: 'short-input', value }
  }
  return {
    id: blockId,
    type,
    name: type,
    position: { x: 0, y: 0 },
    enabled: true,
    triggerMode: true,
    outputs: {},
    subBlocks,
  }
}

/** A Stripe trigger block; an event filter is stored as a string array. */
function stripeTriggerBlock(
  blockId: string,
  fields: { webhookSecret?: string; eventTypes?: string[] }
) {
  return triggerBlock('stripe', 'stripe_webhook', blockId, {
    webhookSecret: fields.webhookSecret ?? null,
    eventTypes: fields.eventTypes ?? null,
  })
}

/**
 * Runs one deploy of `block` the way the deployment outbox does: save the version, read its
 * blocks back, prepare the registrations, then activate them.
 */
async function deploy(input: {
  workflowId: string
  version: number
  block: ReturnType<typeof triggerBlock>
}): Promise<void> {
  const versionId = generateId()
  const generation = input.version
  await db.insert(workflowDeploymentVersion).values({
    id: versionId,
    workflowId: input.workflowId,
    version: input.version,
    isActive: false,
    state: { blocks: { [input.block.id]: input.block }, edges: [], loops: {}, parallels: {} },
  })
  const operationId = await insertOperation({
    workflowId: input.workflowId,
    versionId,
    version: input.version,
    generation,
  })
  const [savedVersion] = await db
    .select({ state: workflowDeploymentVersion.state })
    .from(workflowDeploymentVersion)
    .where(eq(workflowDeploymentVersion.id, versionId))
  const { blocks } = savedVersion.state as { blocks: Record<string, BlockState> }

  const result = await prepareStableTriggerWebhooksForDeploy({
    request: new NextRequest(new URL('/api/webhooks', 'https://test.sim.ai')),
    workflowId: input.workflowId,
    workflow: { id: input.workflowId, workspaceId, userId: owner },
    userId: owner,
    blocks,
    requestId: generateId(),
    deploymentVersionId: versionId,
    operationId,
    generation,
  })
  expect(result).toEqual({ success: true })

  await db.transaction(async (tx) => {
    await tx
      .update(workflowDeploymentOperation)
      .set({ status: 'active' })
      .where(eq(workflowDeploymentOperation.id, operationId))
    await activateWebhookRegistrations(tx, {
      workflowId: input.workflowId,
      operationId,
      generation,
      deploymentVersionId: versionId,
    })
  })
}

async function liveRegistration(workflowId: string) {
  const rows = await db
    .select({ id: webhook.id, providerConfig: webhook.providerConfig })
    .from(webhook)
    .where(
      and(
        eq(webhook.workflowId, workflowId),
        eq(webhook.registrationStatus, 'active'),
        eq(webhook.isActive, true)
      )
    )
  expect(rows).toHaveLength(1)
  return rows[0]
}

describe('redeploying a Stripe trigger', () => {
  it('stores a signing secret added after the first deploy', async () => {
    const workflowId = await insertWorkflow()
    const blockId = generateId()
    await deploy({ workflowId, version: 1, block: stripeTriggerBlock(blockId, {}) })
    const first = await liveRegistration(workflowId)
    expect(first.providerConfig).not.toHaveProperty('webhookSecret')

    await deploy({
      workflowId,
      version: 2,
      block: stripeTriggerBlock(blockId, { webhookSecret: '{{STRIPE_WEBHOOK_SECRET}}' }),
    })

    const second = await liveRegistration(workflowId)
    expect(second.providerConfig).toMatchObject({ webhookSecret: '{{STRIPE_WEBHOOK_SECRET}}' })
  })

  it('stores a changed event filter', async () => {
    const workflowId = await insertWorkflow()
    const blockId = generateId()
    await deploy({
      workflowId,
      version: 1,
      block: stripeTriggerBlock(blockId, {
        webhookSecret: 'whsec_test',
        eventTypes: ['charge.succeeded'],
      }),
    })

    await deploy({
      workflowId,
      version: 2,
      block: stripeTriggerBlock(blockId, {
        webhookSecret: 'whsec_test',
        eventTypes: ['invoice.paid'],
      }),
    })

    const live = await liveRegistration(workflowId)
    expect(live.providerConfig).toMatchObject({ eventTypes: ['invoice.paid'] })
  })

  it('keeps the same registration when nothing changed', async () => {
    const workflowId = await insertWorkflow()
    const blockId = generateId()
    const block = stripeTriggerBlock(blockId, { webhookSecret: 'whsec_test' })
    await deploy({ workflowId, version: 1, block })
    const first = await liveRegistration(workflowId)

    await deploy({ workflowId, version: 2, block })

    const second = await liveRegistration(workflowId)
    expect(second.id).toBe(first.id)
  })
})

describe('redeploying a manual-mode trigger on a provider that creates subscriptions', () => {
  it.each([
    { name: 'Linear v1', type: 'linear', triggerId: 'linear_issue_created', values: {} },
    {
      name: 'Plane manual',
      type: 'plane',
      triggerId: 'plane_webhook',
      values: { autoRegister: false },
    },
  ])('stores a changed signing secret on $name', async ({ type, triggerId, values }) => {
    const workflowId = await insertWorkflow()
    const blockId = generateId()
    await deploy({
      workflowId,
      version: 1,
      block: triggerBlock(type, triggerId, blockId, { ...values, webhookSecret: 'typed-1' }),
    })

    await deploy({
      workflowId,
      version: 2,
      block: triggerBlock(type, triggerId, blockId, { ...values, webhookSecret: 'typed-2' }),
    })

    const live = await liveRegistration(workflowId)
    expect(live.providerConfig).toMatchObject({ webhookSecret: 'typed-2' })
  })
})

describe('redeploying a trigger whose provider issues the signing secret', () => {
  it.each([
    { name: 'Attio', provider: 'attio', desiredConfig: { triggerId: 'attio_record_created' } },
    {
      name: 'Plane automatic',
      provider: 'plane',
      desiredConfig: { triggerId: 'plane_webhook', autoRegister: true },
    },
    {
      name: 'Linear v2',
      provider: 'linear',
      desiredConfig: { triggerId: 'linear_issue_created_v2' },
    },
    {
      name: 'RevenueCat',
      provider: 'revenuecat',
      secretKey: 'authHeaderSecret',
      desiredConfig: { triggerId: 'revenuecat_webhook' },
    },
  ])(
    'keeps the issued secret on the live $name registration',
    async ({ provider, desiredConfig, secretKey = 'webhookSecret' }) => {
      const workflowId = await insertWorkflow()
      const activeVersionId = generateId()
      const nextVersionId = generateId()
      const path = `${provider}-${generateId()}`
      const issuedConfig = {
        ...desiredConfig,
        externalId: `${provider}-hook-1`,
        [secretKey]: `issued-by-${provider}`,
      }
      const emptyState = { blocks: {}, edges: [], loops: {}, parallels: {} }
      await db.insert(workflowDeploymentVersion).values([
        { id: activeVersionId, workflowId, version: 1, isActive: true, state: emptyState },
        { id: nextVersionId, workflowId, version: 2, state: emptyState },
      ])
      const webhookId = generateId()
      await db.insert(webhook).values({
        id: webhookId,
        workflowId,
        deploymentVersionId: activeVersionId,
        blockId: 'trigger',
        path,
        provider,
        providerConfig: issuedConfig,
      })
      const operationId = await insertOperation({
        workflowId,
        versionId: nextVersionId,
        version: 2,
        generation: 2,
      })

      const work = await prepareWebhookRegistrationIntents({
        fence: { workflowId, operationId, generation: 2, deploymentVersionId: nextVersionId },
        desired: [
          {
            blockId: 'trigger',
            provider,
            path,
            routingKey: null,
            providerConfig: desiredConfig,
            configFingerprint: fingerprintDesiredWebhookRegistration({
              provider,
              path,
              routingKey: null,
              desiredConfig: projectDesiredWebhookProviderConfig(provider, desiredConfig),
            }).value,
          },
        ],
      })

      expect(work.candidates).toHaveLength(0)
      const [row] = await db
        .select({ providerConfig: webhook.providerConfig })
        .from(webhook)
        .where(eq(webhook.id, webhookId))
      expect(row.providerConfig).toEqual(issuedConfig)
    }
  )
})
