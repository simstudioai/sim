/**
 * Trigger redeploys against real PostgreSQL: a redeploy that changes only a
 * trigger's signing secret or event filter must store the new value on the
 * live registration, while a secret a provider issued with its subscription
 * survives redeploys that do not mention it.
 */
import { db } from '@sim/db'
import {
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

/** A Stripe trigger block as the editor saves it; an event filter is stored as a string array. */
function stripeTriggerBlock(
  blockId: string,
  fields: { webhookSecret?: string; eventTypes?: string[] }
) {
  return {
    id: blockId,
    type: 'stripe',
    name: 'Stripe',
    position: { x: 0, y: 0 },
    enabled: true,
    triggerMode: true,
    outputs: {},
    subBlocks: {
      selectedTriggerId: {
        id: 'selectedTriggerId',
        type: 'dropdown',
        value: 'stripe_webhook',
      },
      webhookSecret: {
        id: 'webhookSecret',
        type: 'short-input',
        value: fields.webhookSecret ?? null,
      },
      eventTypes: {
        id: 'eventTypes',
        type: 'dropdown',
        value: fields.eventTypes ?? null,
      },
    },
  }
}

/**
 * Runs one deploy of `block` the way the deployment outbox does: save the version, read its
 * blocks back, prepare the registrations, then activate them.
 */
async function deploy(input: {
  workflowId: string
  version: number
  block: ReturnType<typeof stripeTriggerBlock>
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

describe('redeploying a trigger whose provider issues the signing secret', () => {
  it('keeps the issued secret on the live registration', async () => {
    const workflowId = await insertWorkflow()
    const activeVersionId = generateId()
    const nextVersionId = generateId()
    const path = `attio-${generateId()}`
    const desiredConfig = { triggerId: 'attio_record_created' }
    const issuedConfig = {
      ...desiredConfig,
      externalId: 'attio-hook-1',
      webhookSecret: 'issued-by-attio',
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
      provider: 'attio',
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
          provider: 'attio',
          path,
          routingKey: null,
          providerConfig: desiredConfig,
          configFingerprint: fingerprintDesiredWebhookRegistration({
            provider: 'attio',
            path,
            routingKey: null,
            desiredConfig: projectDesiredWebhookProviderConfig('attio', desiredConfig),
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
  })
})
