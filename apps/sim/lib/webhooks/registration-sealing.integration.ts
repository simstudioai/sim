/**
 * Webhook registration once fingerprints are keyed and secrets sealed (SIM-1392), against real
 * PostgreSQL: an unchanged trigger keeps its row (no re-registration) across the fingerprint
 * change, and a subscription activates although its sealed config never equals itself in SQL.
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
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  fingerprintDesiredWebhookRegistration,
  legacyFingerprintDesiredWebhookRegistration,
} from '@/lib/webhooks/registration-identity'
import {
  markWebhookSubscriptionActivated,
  prepareWebhookRegistrationIntents,
  type WebhookRegistrationOperationFence,
} from '@/lib/webhooks/registration-store'

const owner = `registration-sealing-owner-${generateId()}`
const workspaceId = generateId()
const workflowId = generateId()
const liveVersion = generateId()
const nextVersion = generateId()

const identity = {
  provider: 'generic',
  path: `sealed-${generateId()}`,
  routingKey: null,
  desiredConfig: { token: 'shared-token-1234567890', requireAuth: true },
}

let operationGeneration = 0

async function beginOperation(
  deploymentVersionId: string
): Promise<WebhookRegistrationOperationFence> {
  operationGeneration += 1
  const fence = {
    workflowId,
    operationId: generateId(),
    generation: operationGeneration,
    deploymentVersionId,
  }
  await db.insert(workflowDeploymentOperation).values({
    id: fence.operationId,
    workflowId,
    deploymentVersionId,
    version: 2,
    action: 'deploy',
    protocolVersion: 2,
    generation: fence.generation,
    status: 'preparing',
    requestHash: generateId(),
    actorId: owner,
  })
  return fence
}

async function insertActiveRow(input: {
  fingerprint: string
  providerConfig: Record<string, unknown>
  deploymentVersionId: string
}) {
  const id = generateId()
  await db.insert(webhook).values({
    id,
    workflowId,
    deploymentVersionId: input.deploymentVersionId,
    blockId: 'trigger',
    path: identity.path,
    provider: identity.provider,
    providerConfig: input.providerConfig,
    registrationStatus: 'active',
    registrationGeneration: 0,
    configFingerprint: input.fingerprint,
  })
  return id
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: owner,
    name: 'Registration Sealing',
    email: `${owner}@registration-sealing.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Registration Sealing',
    ownerId: owner,
    billedAccountUserId: owner,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: owner,
    workspaceId,
    name: 'sealed',
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
    isDeployed: true,
  })
  const emptyState = { blocks: {}, edges: [], loops: {}, parallels: {} }
  await db.insert(workflowDeploymentVersion).values([
    { id: liveVersion, workflowId, version: 1, isActive: true, state: emptyState },
    { id: nextVersion, workflowId, version: 2, state: emptyState },
  ])
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, owner))
})

beforeEach(async () => {
  vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
  await db.delete(webhook).where(eq(webhook.workflowId, workflowId))
  await db
    .delete(workflowDeploymentOperation)
    .where(eq(workflowDeploymentOperation.workflowId, workflowId))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('a trigger registered before fingerprints were keyed', () => {
  const desired = (withLegacy: boolean) => ({
    blockId: 'trigger',
    provider: identity.provider,
    path: identity.path,
    routingKey: identity.routingKey,
    providerConfig: { ...identity.desiredConfig },
    configFingerprint: fingerprintDesiredWebhookRegistration(identity),
    ...(withLegacy
      ? { legacyConfigFingerprint: legacyFingerprintDesiredWebhookRegistration(identity) }
      : {}),
  })

  it('keeps its row on redeploy and stores the keyed fingerprint', async () => {
    const rowId = await insertActiveRow({
      fingerprint: legacyFingerprintDesiredWebhookRegistration(identity),
      providerConfig: { ...identity.desiredConfig },
      deploymentVersionId: liveVersion,
    })
    const fence = await beginOperation(nextVersion)

    const work = await prepareWebhookRegistrationIntents({ fence, desired: [desired(true)] })
    const [row] = await db.select().from(webhook).where(eq(webhook.id, rowId))

    expect(work.candidates).toEqual([])
    expect(row.registrationGeneration).toBe(fence.generation)
    expect(row.configFingerprint).toBe(fingerprintDesiredWebhookRegistration(identity))
    expect(row.configFingerprint).not.toBe(legacyFingerprintDesiredWebhookRegistration(identity))
  })

  it('re-registers when the legacy fingerprint is not offered', async () => {
    await insertActiveRow({
      fingerprint: legacyFingerprintDesiredWebhookRegistration(identity),
      providerConfig: { ...identity.desiredConfig },
      deploymentVersionId: liveVersion,
    })
    const fence = await beginOperation(nextVersion)

    const work = await prepareWebhookRegistrationIntents({ fence, desired: [desired(false)] })

    expect(work.candidates).toHaveLength(1)
  })
})

describe('activating a subscription whose config holds a sealed secret', () => {
  it('clears the pending flag when the config is unchanged since it was read', async () => {
    const fence = await beginOperation(liveVersion)
    const rowId = await insertActiveRow({
      fingerprint: 'fp',
      providerConfig: { webhookSecret: 'whsec_123', subscriptionActivationPending: true },
      deploymentVersionId: liveVersion,
    })
    await db
      .update(webhook)
      .set({ registrationGeneration: fence.generation })
      .where(eq(webhook.id, rowId))
    const [read] = await db.select().from(webhook).where(eq(webhook.id, rowId))

    await markWebhookSubscriptionActivated({ fence, row: read })

    const [after] = await db.select().from(webhook).where(eq(webhook.id, rowId))
    expect(after.providerConfig).toEqual({
      webhookSecret: 'whsec_123',
      subscriptionActivationPending: false,
    })
  })

  it('leaves the flag when the config changed after it was read', async () => {
    const fence = await beginOperation(liveVersion)
    const rowId = await insertActiveRow({
      fingerprint: 'fp',
      providerConfig: { webhookSecret: 'whsec_123', subscriptionActivationPending: true },
      deploymentVersionId: liveVersion,
    })
    await db
      .update(webhook)
      .set({ registrationGeneration: fence.generation })
      .where(eq(webhook.id, rowId))
    const [read] = await db.select().from(webhook).where(eq(webhook.id, rowId))
    await db
      .update(webhook)
      .set({
        providerConfig: { webhookSecret: 'whsec_rotated', subscriptionActivationPending: true },
      })
      .where(eq(webhook.id, rowId))

    await markWebhookSubscriptionActivated({ fence, row: read })

    const [after] = await db.select().from(webhook).where(eq(webhook.id, rowId))
    expect(after.providerConfig).toEqual({
      webhookSecret: 'whsec_rotated',
      subscriptionActivationPending: true,
    })
  })
})
