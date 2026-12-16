/**
 * Rewriting stored hashes into the keyed form once workflow secrets are sealed (SIM-1392), against
 * real PostgreSQL: a rewritten webhook fingerprint still names its registration, so the next deploy
 * reuses the row and nothing re-registers; snapshot hashes convert without breaking dedupe.
 */
import { db } from '@sim/db'
import {
  user,
  webhook,
  workflow,
  workflowDeploymentOperation,
  workflowDeploymentVersion,
  workflowExecutionSnapshots,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  convertSnapshotStateHashes,
  convertWebhookFingerprints,
} from '@/lib/core/security/stored-digest-backfill'
import { snapshotService } from '@/lib/logs/execution/snapshot/service'
import type { WorkflowState } from '@/lib/logs/types'
import { projectDesiredWebhookProviderConfig } from '@/lib/webhooks/provider-subscriptions'
import { fingerprintDesiredWebhookRegistration } from '@/lib/webhooks/registration-identity'
import {
  persistedWebhookFingerprint,
  prepareWebhookRegistrationIntents,
} from '@/lib/webhooks/registration-store'

const ownerId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const liveVersion = generateId()
const nextVersion = generateId()

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Stored digests',
    email: `${ownerId}@stored-digests.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Stored digests',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: 'digests',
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
  await db
    .delete(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.workflowId, workflowId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, ownerId))
})

beforeEach(async () => {
  vi.stubEnv('ENCRYPT_WORKFLOW_SECRETS', 'true')
  await db.delete(webhook).where(eq(webhook.workflowId, workflowId))
  await db
    .delete(workflowDeploymentOperation)
    .where(eq(workflowDeploymentOperation.workflowId, workflowId))
  await db
    .delete(workflowExecutionSnapshots)
    .where(eq(workflowExecutionSnapshots.workflowId, workflowId))
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('rewriting webhook fingerprints', () => {
  const providerConfig = {
    token: 'shared-token-0987654321',
    webhookSecret: 'user-typed-signing-secret-0123',
    requireAuth: true,
  }

  /** An active registration stored with its unkeyed fingerprint, as releases before keying did. */
  async function insertLegacyRegistration(path: string) {
    const id = generateId()
    await db.insert(webhook).values({
      id,
      workflowId,
      deploymentVersionId: liveVersion,
      blockId: `trigger-${path}`,
      path,
      provider: 'generic',
      providerConfig,
      registrationStatus: 'active',
      registrationGeneration: 0,
      configFingerprint: 'placeholder',
    })
    const [row] = await db.select().from(webhook).where(eq(webhook.id, id))
    const digest = persistedWebhookFingerprint(row)
    if (!digest.alternate) throw new Error('Sealing should yield an unkeyed alternate')
    await db.update(webhook).set({ configFingerprint: digest.alternate }).where(eq(webhook.id, id))
    return { id, digest }
  }

  it('keys a legacy fingerprint, and the next deploy reuses the row without re-registering', async () => {
    const path = `digest-${generateId()}`
    const { id, digest } = await insertLegacyRegistration(path)
    const stale = generateId()
    await db.insert(webhook).values({
      id: stale,
      workflowId,
      deploymentVersionId: liveVersion,
      blockId: 'trigger-stale',
      path: `stale-${generateId()}`,
      provider: 'generic',
      providerConfig,
      registrationStatus: 'active',
      registrationGeneration: 0,
      configFingerprint: 'f'.repeat(64),
    })

    await convertWebhookFingerprints({ pauseMs: 0 })

    const rows = await db
      .select()
      .from(webhook)
      .where(inArray(webhook.id, [id, stale]))
    const byId = Object.fromEntries(rows.map((row) => [row.id, row.configFingerprint]))
    expect(byId[id]).toBe(digest.value)
    expect(byId[stale]).toBe('f'.repeat(64))

    const operationId = generateId()
    await db.insert(workflowDeploymentOperation).values({
      id: operationId,
      workflowId,
      deploymentVersionId: nextVersion,
      version: 2,
      action: 'deploy',
      protocolVersion: 2,
      generation: 1,
      status: 'preparing',
      requestHash: generateId(),
      actorId: ownerId,
    })
    const fingerprint = fingerprintDesiredWebhookRegistration({
      provider: 'generic',
      path,
      routingKey: null,
      desiredConfig: projectDesiredWebhookProviderConfig('generic', providerConfig),
    })
    const work = await prepareWebhookRegistrationIntents({
      fence: { workflowId, operationId, generation: 1, deploymentVersionId: nextVersion },
      desired: [
        {
          blockId: `trigger-${path}`,
          provider: 'generic',
          path,
          routingKey: null,
          providerConfig,
          configFingerprint: fingerprint.value,
        },
      ],
    })

    expect(work.candidates).toEqual([])
  })

  it('leaves fingerprints as they are in a dry run and on a rerun', async () => {
    const { id, digest } = await insertLegacyRegistration(`dry-${generateId()}`)

    const fingerprintOf = async () =>
      (await db.select().from(webhook).where(eq(webhook.id, id)))[0].configFingerprint

    await convertWebhookFingerprints({ dryRun: true, pauseMs: 0 })
    const afterDryRun = await fingerprintOf()
    await convertWebhookFingerprints({ pauseMs: 0 })
    const afterRun = await fingerprintOf()
    await convertWebhookFingerprints({ pauseMs: 0 })

    expect(afterDryRun).toBe(digest.alternate)
    expect(afterRun).toBe(digest.value)
    expect(await fingerprintOf()).toBe(digest.value)
  })
})

describe('a fingerprint row another transaction holds', () => {
  it('stops at the lock timeout and returns where to resume', async () => {
    const path = `held-${generateId()}`
    const id = generateId()
    await db.insert(webhook).values({
      id,
      workflowId,
      deploymentVersionId: liveVersion,
      blockId: `trigger-${path}`,
      path,
      provider: 'generic',
      providerConfig: { token: 'held-token-1234567890' },
      registrationStatus: 'active',
      registrationGeneration: 0,
      configFingerprint: 'placeholder',
    })
    const [row] = await db.select().from(webhook).where(eq(webhook.id, id))
    const digest = persistedWebhookFingerprint(row)
    await db.update(webhook).set({ configFingerprint: digest.alternate }).where(eq(webhook.id, id))
    const startAfter = id.slice(0, -1)
    const locked = createDeferred<void>()
    const released = createDeferred<void>()
    const holding = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM webhook WHERE id = ${id} FOR UPDATE`)
      locked.resolve()
      await released.promise
    })
    let result: Awaited<ReturnType<typeof convertWebhookFingerprints>>
    try {
      await locked.promise
      result = await convertWebhookFingerprints({ afterId: startAfter, batchSize: 1, pauseMs: 0 })
    } finally {
      released.resolve()
      await holding
    }

    expect(result).toMatchObject({ stoppedBy: 'lock_timeout', done: false, lastId: startAfter })
    const resumed = await convertWebhookFingerprints({
      afterId: result.lastId,
      batchSize: 1,
      pauseMs: 0,
      deadline: 0,
    })
    expect(resumed.updated).toBe(1)
  }, 20_000)
})

describe('rewriting snapshot hashes', () => {
  const state = (key: string) =>
    ({
      blocks: {
        a: {
          id: 'a',
          type: 'openai',
          name: 'OpenAI',
          position: { x: 0, y: 0 },
          enabled: true,
          outputs: {},
          subBlocks: { apiKey: { id: 'apiKey', type: 'short-input', value: key } },
        },
      },
      edges: [],
      loops: {},
      parallels: {},
    }) as WorkflowState

  async function insertSnapshot(stateHash: string, stateData: WorkflowState) {
    const id = generateId()
    await db.insert(workflowExecutionSnapshots).values({ id, workflowId, stateHash, stateData })
    return id
  }

  it('keys a legacy hash, and skips one whose keyed twin already exists', async () => {
    const lone = state('sk-test-lone-key-1234567890')
    const twin = state('sk-test-twin-key-1234567890')
    const loneDigest = snapshotService.computeStateDigest(lone)
    const twinDigest = snapshotService.computeStateDigest(twin)
    if (!loneDigest.alternate || !twinDigest.alternate) throw new Error('Expected both forms')
    const loneId = await insertSnapshot(loneDigest.alternate, lone)
    await insertSnapshot(twinDigest.value, twin)
    const twinLegacyId = await insertSnapshot(twinDigest.alternate, twin)

    expect(await convertSnapshotStateHashes({ dryRun: true, pauseMs: 0 })).toMatchObject({
      pending: 1,
      duplicate: 1,
    })
    await convertSnapshotStateHashes({ pauseMs: 0 })
    expect(await convertSnapshotStateHashes({ dryRun: true, pauseMs: 0 })).toMatchObject({
      pending: 0,
      duplicate: 1,
    })

    const rows = await db
      .select({ id: workflowExecutionSnapshots.id, hash: workflowExecutionSnapshots.stateHash })
      .from(workflowExecutionSnapshots)
      .where(inArray(workflowExecutionSnapshots.id, [loneId, twinLegacyId]))
    const byId = Object.fromEntries(rows.map((row) => [row.id, row.hash]))
    expect(byId[loneId]).toBe(loneDigest.value)
    expect(byId[twinLegacyId]).toBe(twinDigest.alternate)
    const resolved = await snapshotService.resolveSnapshot(workflowId, lone, { fresh: true })
    expect(resolved.id).toBe(loneId)
  })
})
