/**
 * Moving a knowledge base to another workspace while work on it runs, against real PostgreSQL
 * (SIM-1559). Queued work is billed to the workspace the base is in when it is queued, so it fails
 * once the base is in another: the move waits for it instead.
 */
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  document,
  knowledgeBase,
  knowledgeBaseImport,
  knowledgeConnector,
  permissions,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Hands a queued sync to a fake queue, so a claim is the last thing a dispatch does here. */
vi.mock('@/lib/core/config/trigger-availability', () => ({ isTriggerAvailable: () => true }))
vi.mock('@/lib/core/async-jobs/region', () => ({ resolveTriggerRegion: async () => 'us-east-1' }))
vi.mock('@trigger.dev/sdk', async (importOriginal) => {
  const original = await importOriginal<typeof import('@trigger.dev/sdk')>()
  return { ...original, tasks: { ...original.tasks, trigger: vi.fn(async () => ({ id: 'run' })) } }
})

import { resolveSystemBillingAttribution } from '@/lib/billing/core/attribution'
import { asOrchestrationError } from '@/lib/core/orchestration/types'
import { dispatchMemberSync } from '@/lib/knowledge/connectors/member-queue'
import { dispatchSync } from '@/lib/knowledge/connectors/queue'
import { updateKnowledgeBase } from '@/lib/knowledge/service'

const DAY_MS = 24 * 60 * 60 * 1000
const BUSY =
  'This knowledge base can’t move while its documents are being synced, imported or indexed. Try again once that finishes.'
const MOVED = 'The knowledge base moved to another workspace'
const ago = (milliseconds: number) => new Date(Date.now() - milliseconds)

describe('moving a knowledge base to another workspace', () => {
  let userId: string
  let sourceId: string
  let targetId: string

  beforeEach(async () => {
    userId = generateId()
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Move fixture',
      email: `${userId}@kb-move.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(userStats).values({ id: generateId(), userId, billingBlocked: false })
    sourceId = generateId()
    targetId = generateId()
    await insertWorkspaceFixture(
      db,
      [sourceId, targetId].map((id) => ({
        id,
        name: 'Move fixture',
        ownerId: userId,
        billedAccountUserId: userId,
      }))
    )
    await db.insert(permissions).values(
      [sourceId, targetId].map((entityId) => ({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId,
        permissionType: 'admin' as const,
      }))
    )
  })

  afterEach(async () => {
    await deleteWorkspaceFixture(db, inArray(workspace.id, [sourceId, targetId]))
    await db.delete(user).where(eq(user.id, userId))
  })

  async function insertKnowledgeBase(name: string): Promise<string> {
    const id = generateId()
    await db.insert(knowledgeBase).values({ id, userId, workspaceId: sourceId, name })
    return id
  }

  async function withDocument(name: string, values: Partial<typeof document.$inferInsert>) {
    const id = await insertKnowledgeBase(name)
    await db.insert(document).values({
      id: generateId(),
      knowledgeBaseId: id,
      filename: 'playbook.txt',
      fileUrl: '/api/files/serve/kb/playbook.txt',
      fileSize: 0,
      mimeType: 'text/plain',
      uploadedAt: ago(DAY_MS),
      ...values,
    })
    return id
  }

  async function withConnector(
    name: string,
    values: Partial<typeof knowledgeConnector.$inferInsert>
  ) {
    const id = await insertKnowledgeBase(name)
    await db.insert(knowledgeConnector).values({
      id: generateId(),
      knowledgeBaseId: id,
      connectorType: 'confluence',
      sourceConfig: {},
      encryptedApiKey: 'sealed',
      ...values,
    })
    return id
  }

  /** `moved`, or the message of the error that refused the move. */
  function move(knowledgeBaseId: string) {
    return updateKnowledgeBase(knowledgeBaseId, { workspaceId: targetId }, 'fixture', {
      actorUserId: userId,
    }).then(
      () => 'moved',
      (error: unknown) => {
        const refused = asOrchestrationError(error)
        if (!refused) throw error
        return refused.message
      }
    )
  }

  async function workspaceOf(knowledgeBaseId: string) {
    const [row] = await db
      .select({ workspaceId: knowledgeBase.workspaceId })
      .from(knowledgeBase)
      .where(eq(knowledgeBase.id, knowledgeBaseId))
    return row.workspaceId
  }

  async function expectOnlyFinishedWorkMoves(active: string[], settled: string[]) {
    for (const id of active) expect(await move(id)).toBe(BUSY)
    expect(await Promise.all(active.map(workspaceOf))).toEqual(active.map(() => sourceId))
    for (const id of settled) expect(await move(id)).toBe('moved')
    expect(await Promise.all(settled.map(workspaceOf))).toEqual(settled.map(() => targetId))
  }

  it('waits while its documents are being indexed, but not for indexing that died', async () => {
    const active = [
      await withDocument('Just uploaded', { processingStatus: 'pending', uploadedAt: new Date() }),
      await withDocument('Queued', {
        processingStatus: 'pending',
        processingQueuedAt: ago(60_000),
      }),
      await withDocument('Deferred', {
        processingStatus: 'pending',
        processingQueuedAt: ago(DAY_MS),
        processingDeferredUntil: new Date(Date.now() + 60_000),
      }),
      await withDocument('Running', {
        processingStatus: 'processing',
        processingStartedAt: ago(60_000),
      }),
    ]
    const settled = [
      await withDocument('Indexed', { processingStatus: 'completed' }),
      await withDocument('Queue lost', {
        processingStatus: 'pending',
        processingQueuedAt: ago(DAY_MS),
      }),
      await withDocument('Died', {
        processingStatus: 'processing',
        processingStartedAt: ago(DAY_MS),
      }),
      await withDocument('Failed', { processingStatus: 'failed', processingQueuedAt: ago(60_000) }),
      await withDocument('Deleted', {
        processingStatus: 'pending',
        processingQueuedAt: ago(60_000),
        deletedAt: new Date(),
      }),
    ]

    await expectOnlyFinishedWorkMoves(active, settled)
  })

  it('waits while a connector sync is queued or running, but not for one whose lease went stale', async () => {
    const lease = (at: Date) => ({ syncLockToken: generateId(), syncLockLeaseAt: at })
    const active = [
      await withConnector('Queued', { status: 'pending', ...lease(new Date()) }),
      await withConnector('Syncing', { status: 'syncing', ...lease(new Date()) }),
    ]
    const settled = [
      await withConnector('Idle', { status: 'active' }),
      await withConnector('Queue died', { status: 'pending', ...lease(ago(DAY_MS)) }),
      await withConnector('Sync died', { status: 'syncing', ...lease(ago(DAY_MS)) }),
    ]

    await expectOnlyFinishedWorkMoves(active, settled)
  })

  it('waits while a members-mode sync is queued or running, but not for one whose lease went stale', async () => {
    const memberSync = (memberSyncStatus: string, at: Date) => ({
      accessMode: 'members',
      memberSyncStatus,
      memberSyncLockToken: generateId(),
      memberSyncLockLeaseAt: at,
    })
    const active = [
      await withConnector('Members queued', memberSync('pending', new Date())),
      await withConnector('Members syncing', memberSync('running', new Date())),
    ]
    const settled = [
      await withConnector('Members idle', { accessMode: 'members', memberSyncStatus: 'idle' }),
      await withConnector('Members queue died', memberSync('pending', ago(DAY_MS))),
      await withConnector('Members sync died', memberSync('running', ago(DAY_MS))),
    ]

    await expectOnlyFinishedWorkMoves(active, settled)
  })

  it('waits while an import is writing to it, but not for one that stopped making progress', async () => {
    const importing = await insertKnowledgeBase('Importing')
    const imported = await insertKnowledgeBase('Imported')
    const stalled = await insertKnowledgeBase('Stalled')
    for (const [knowledgeBaseId, status, updatedAt] of [
      [importing, 'running', new Date()],
      [imported, 'completed', new Date()],
      [stalled, 'running', ago(DAY_MS)],
    ] as const) {
      await db.insert(knowledgeBaseImport).values({
        id: generateId(),
        workspaceId: sourceId,
        userId,
        sourceKey: 'bundle',
        knowledgeBaseId,
        status,
        updatedAt,
      })
    }

    await expectOnlyFinishedWorkMoves([importing], [imported, stalled])
  })

  it('waits for an import that created the base and has not linked it yet', async () => {
    const created = await insertKnowledgeBase('Created by an import')
    /** The runner creates the base under the import's id, then links it in a later write. */
    await db.insert(knowledgeBaseImport).values({
      id: created,
      workspaceId: sourceId,
      userId,
      sourceKey: 'bundle',
      knowledgeBaseId: null,
      status: 'running',
    })

    await expectOnlyFinishedWorkMoves([created], [])
  })

  /**
   * Holds the base the way a move does, FOR UPDATE while it changes workspace, and queues a sync
   * meanwhile. Returns whether the queueing waited on this move, and what it answered once the
   * move committed.
   */
  async function queueDuringMove(knowledgeBaseId: string, queue: () => Promise<unknown>) {
    let queued: Promise<unknown> = Promise.resolve()
    let settled = false
    let waited = false
    await db.transaction(async (tx) => {
      await tx
        .select({ id: knowledgeBase.id })
        .from(knowledgeBase)
        .where(eq(knowledgeBase.id, knowledgeBaseId))
        .for('update')
      await tx
        .update(knowledgeBase)
        .set({ workspaceId: targetId })
        .where(eq(knowledgeBase.id, knowledgeBaseId))
      /** The queueing runs on connections of its own, as it would in another request. */
      queued = runOutsideTransactionContext(queue).finally(() => {
        settled = true
      })
      const deadline = Date.now() + 5000
      while (!settled && !waited && Date.now() < deadline) {
        /** Only a backend this move's own connection blocks counts, not any lock waiter. */
        const [{ blocked }] = await tx.execute<{ blocked: number }>(sql`
          SELECT count(*)::int AS blocked FROM pg_stat_activity
          WHERE datname = current_database() AND pg_backend_pid() = ANY(pg_blocking_pids(pid))`)
        waited = blocked > 0
        if (!waited) await sleep(20)
      }
    })
    return { waited, answer: await queued }
  }

  async function connectorOf(knowledgeBaseId: string) {
    const [row] = await db
      .select({
        id: knowledgeConnector.id,
        status: knowledgeConnector.status,
        memberSyncStatus: knowledgeConnector.memberSyncStatus,
      })
      .from(knowledgeConnector)
      .where(eq(knowledgeConnector.knowledgeBaseId, knowledgeBaseId))
    return row
  }

  it('queues no sync that a move commits under, billed to the workspace it left', async () => {
    const base = await withConnector('Racing a sync', { status: 'active' })
    const { id } = await connectorOf(base)
    const billingAttribution = await resolveSystemBillingAttribution(sourceId)

    const { waited, answer } = await queueDuringMove(base, () =>
      dispatchSync(id, { billingAttribution })
    )

    expect(waited).toBe(true)
    expect(answer).toEqual({ queued: false, reason: MOVED })
    expect((await connectorOf(base)).status).toBe('active')
  })

  it('queues no members-mode sync that a move commits under, billed to the workspace it left', async () => {
    const base = await withConnector('Racing a member sync', {
      status: 'active',
      accessMode: 'members',
      memberSyncStatus: 'idle',
    })
    const { id } = await connectorOf(base)
    const billingAttribution = await resolveSystemBillingAttribution(sourceId)

    const { waited, answer } = await queueDuringMove(base, () =>
      dispatchMemberSync(id, { billingAttribution })
    )

    expect(waited).toBe(true)
    expect(answer).toEqual({ queued: false, reason: MOVED })
    expect((await connectorOf(base)).memberSyncStatus).toBe('idle')
  })
})
