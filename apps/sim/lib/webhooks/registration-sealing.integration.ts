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
import { fingerprintDesiredWebhookRegistration } from '@/lib/webhooks/registration-identity'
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
  await db.delete(webhook).where(eq(webhook.workflowId, workflowId))
  await db
    .delete(workflowDeploymentOperation)
    .where(eq(workflowDeploymentOperation.workflowId, workflowId))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

/** The fingerprint's two forms with sealing on: the keyed one written, the unkeyed one accepted. */
function fingerprintsWhileSealing() {
  vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
  const { value, alternate } = fingerprintDesiredWebhookRegistration(identity)
  if (!alternate) throw new Error('Sealing should yield an unkeyed alternate')
  return { keyed: value, unkeyed: alternate }
}

function desired(withAlternate = true) {
  const fingerprint = fingerprintDesiredWebhookRegistration(identity)
  return {
    blockId: 'trigger',
    provider: identity.provider,
    path: identity.path,
    routingKey: identity.routingKey,
    providerConfig: { ...identity.desiredConfig },
    configFingerprint: fingerprint.value,
    ...(withAlternate ? { alternateConfigFingerprint: fingerprint.alternate } : {}),
  }
}

describe('the stored fingerprint across turning sealing on and off', () => {
  it('stays the unkeyed fingerprint earlier releases stored while sealing is off', () => {
    const { unkeyed } = fingerprintsWhileSealing()
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', undefined)
    expect(fingerprintDesiredWebhookRegistration(identity).value).toBe(unkeyed)
    vi.stubEnv('ENCRYPTION_KEY', 'not-a-hex-key')
    expect(fingerprintDesiredWebhookRegistration(identity)).toEqual({
      value: unkeyed,
      alternate: null,
    })
  })

  it('keeps an unkeyed row on a redeploy with sealing on and stores the keyed fingerprint', async () => {
    const { keyed, unkeyed } = fingerprintsWhileSealing()
    const rowId = await insertActiveRow({
      fingerprint: unkeyed,
      providerConfig: { ...identity.desiredConfig },
      deploymentVersionId: liveVersion,
    })
    const fence = await beginOperation(nextVersion)

    const work = await prepareWebhookRegistrationIntents({ fence, desired: [desired()] })
    const [row] = await db.select().from(webhook).where(eq(webhook.id, rowId))

    expect(work.candidates).toEqual([])
    expect(row.registrationGeneration).toBe(fence.generation)
    expect(row.configFingerprint).toBe(keyed)
  })

  it('keeps a keyed row on a redeploy after sealing is turned off', async () => {
    const { keyed, unkeyed } = fingerprintsWhileSealing()
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', undefined)
    const rowId = await insertActiveRow({
      fingerprint: keyed,
      providerConfig: { ...identity.desiredConfig },
      deploymentVersionId: liveVersion,
    })
    const fence = await beginOperation(nextVersion)

    const work = await prepareWebhookRegistrationIntents({ fence, desired: [desired()] })
    const [row] = await db.select().from(webhook).where(eq(webhook.id, rowId))

    expect(work.candidates).toEqual([])
    expect(row.configFingerprint).toBe(unkeyed)
  })

  it('upgrades a same-generation candidate stored in the other form when reusing it', async () => {
    const { keyed, unkeyed } = fingerprintsWhileSealing()
    const fence = await beginOperation(nextVersion)
    const candidateId = generateId()
    await db.insert(webhook).values({
      id: candidateId,
      workflowId,
      deploymentVersionId: nextVersion,
      blockId: 'trigger',
      path: identity.path,
      provider: identity.provider,
      providerConfig: { ...identity.desiredConfig },
      registrationStatus: 'candidate',
      registrationGeneration: fence.generation,
      configFingerprint: unkeyed,
      isActive: false,
      archivedAt: new Date(),
    })

    const work = await prepareWebhookRegistrationIntents({ fence, desired: [desired()] })

    expect(work.candidates.map((candidate) => candidate.row.id)).toEqual([candidateId])
    expect(work.candidates[0].row.configFingerprint).toBe(keyed)
  })

  it('re-registers when the other form is not offered', async () => {
    const { unkeyed } = fingerprintsWhileSealing()
    await insertActiveRow({
      fingerprint: unkeyed,
      providerConfig: { ...identity.desiredConfig },
      deploymentVersionId: liveVersion,
    })
    const fence = await beginOperation(nextVersion)

    const work = await prepareWebhookRegistrationIntents({ fence, desired: [desired(false)] })

    expect(work.candidates).toHaveLength(1)
  })
})

describe('activating a subscription whose config holds a sealed secret', () => {
  beforeEach(() => {
    vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
  })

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
