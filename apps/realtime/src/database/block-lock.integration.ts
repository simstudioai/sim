/** Real PostgreSQL coverage: realtime single-block and edge operations, batch-add, subflow updates and replace-state never change what a block lock protects. */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { db } from '@sim/db'
import {
  user,
  workflow,
  workflowBlocks,
  workflowEdges,
  workflowSubflows,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  BLOCK_OPERATIONS,
  BLOCKS_OPERATIONS,
  EDGE_OPERATIONS,
  EDGES_OPERATIONS,
  OPERATION_TARGETS,
  SUBFLOW_OPERATIONS,
  WORKFLOW_OPERATIONS,
} from '@sim/realtime-protocol/constants'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { persistWorkflowOperation } from '@/database/operations'

const userId = generateId()
const workspaceId = generateId()
const workflowId = generateId()
const ids = {
  locked: generateId(),
  container: generateId(),
  child: generateId(),
  free: generateId(),
  edgeIntoLocked: generateId(),
  unlockedParent: generateId(),
  lockedChild: generateId(),
}
const lockedLoopConfig = { id: ids.container, nodes: [ids.child], iterations: 3, loopType: 'for' }
const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []

/** Registers a test and records its status and duration in the suite report. */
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

function blockRow(
  id: string,
  name: string,
  extra: Partial<typeof workflowBlocks.$inferInsert> = {}
) {
  return {
    id,
    workflowId,
    type: 'function',
    name,
    positionX: '0',
    positionY: '0',
    ...extra,
  }
}

function payloadBlock(id: string, name: string, extra: Record<string, unknown> = {}) {
  return { id, type: 'function', name, position: { x: 10, y: 10 }, subBlocks: {}, ...extra }
}

function persist(target: string, operation: string, payload: unknown) {
  return persistWorkflowOperation(workflowId, {
    target,
    operation,
    payload,
    timestamp: Date.now(),
    userId,
  })
}

async function readBlocks() {
  const rows = await db
    .select()
    .from(workflowBlocks)
    .where(eq(workflowBlocks.workflowId, workflowId))
  return Object.fromEntries(rows.map((row) => [row.id, row]))
}

async function readSubflows() {
  return db
    .select({ id: workflowSubflows.id, config: workflowSubflows.config })
    .from(workflowSubflows)
    .where(eq(workflowSubflows.workflowId, workflowId))
}

async function readEdges() {
  return db
    .select({ id: workflowEdges.id, target: workflowEdges.targetBlockId })
    .from(workflowEdges)
    .where(eq(workflowEdges.workflowId, workflowId))
}

describe('block locks against PostgreSQL', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Lock fixture',
      email: `${userId}@block-lock.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Lock target',
      ownerId: userId,
      billedAccountUserId: userId,
    })
    await db.insert(workflow).values({
      id: workflowId,
      userId,
      workspaceId,
      name: 'Locked blocks',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
  })

  beforeEach(async () => {
    await db.delete(workflowSubflows).where(eq(workflowSubflows.workflowId, workflowId))
    await db.delete(workflowBlocks).where(eq(workflowBlocks.workflowId, workflowId))
    await db.insert(workflowBlocks).values([
      blockRow(ids.locked, 'Locked', { locked: true }),
      blockRow(ids.container, 'Locked loop', { type: 'loop', locked: true }),
      blockRow(ids.child, 'Child', { data: { parentId: ids.container, extent: 'parent' } }),
      blockRow(ids.free, 'Free'),
      blockRow(ids.unlockedParent, 'Unlocked loop', { type: 'loop' }),
      blockRow(ids.lockedChild, 'Locked child', {
        locked: true,
        data: { parentId: ids.unlockedParent, extent: 'parent' },
      }),
    ])
    await db.insert(workflowEdges).values({
      id: ids.edgeIntoLocked,
      workflowId,
      sourceBlockId: ids.free,
      targetBlockId: ids.locked,
    })
    await db.insert(workflowSubflows).values({
      id: ids.container,
      workflowId,
      type: 'loop',
      config: lockedLoopConfig,
    })
  })

  afterAll(async () => {
    const reportPath =
      process.env.REALTIME_BLOCK_LOCK_REPORT_PATH ??
      resolve('test-results/realtime-block-lock.json')
    await mkdir(dirname(reportPath), { recursive: true })
    await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
    await deleteWorkspaceFixture(db, eq(workspace.ownerId, userId))
    await db.delete(user).where(eq(user.id, userId))
  })

  /** Every single-block operation the lock covers; positions stay editable by design. */
  const singleBlockPayloads: Record<
    Exclude<
      (typeof BLOCK_OPERATIONS)[keyof typeof BLOCK_OPERATIONS],
      typeof BLOCK_OPERATIONS.UPDATE_POSITION
    >,
    object
  > = {
    [BLOCK_OPERATIONS.UPDATE_NAME]: { name: 'Hijacked' },
    [BLOCK_OPERATIONS.TOGGLE_ENABLED]: {},
    [BLOCK_OPERATIONS.UPDATE_PARENT]: { parentId: ids.unlockedParent, extent: 'parent' },
    [BLOCK_OPERATIONS.UPDATE_ADVANCED_MODE]: { advancedMode: true },
    [BLOCK_OPERATIONS.UPDATE_ERROR_ENABLED]: { errorEnabled: true },
    [BLOCK_OPERATIONS.UPDATE_RETRY]: {
      retry: { enabled: true, maxRetries: 2, retryInterval: 1000 },
    },
    [BLOCK_OPERATIONS.UPDATE_CANONICAL_MODE]: { canonicalId: 'file', canonicalMode: 'advanced' },
    [BLOCK_OPERATIONS.REPLACE_CANONICAL_MODES]: { data: { canonicalModes: { file: 'advanced' } } },
    [BLOCK_OPERATIONS.TOGGLE_HANDLES]: { horizontalHandles: false },
  }

  for (const [operation, payload] of Object.entries(singleBlockPayloads)) {
    check(`${operation} changes a free block but no locked or contained one`, async () => {
      const before = await readBlocks()
      for (const id of [ids.locked, ids.child]) {
        const refused = await persist(OPERATION_TARGETS.BLOCK, operation, { id, ...payload })
        expect(refused).toEqual({ reconcile: true })
      }
      expect(await readBlocks()).toEqual(before)

      const saved = await persist(OPERATION_TARGETS.BLOCK, operation, { id: ids.free, ...payload })
      expect(saved).toEqual({ reconcile: false })
      expect((await readBlocks())[ids.free]).not.toEqual({
        ...before[ids.free],
        updatedAt: expect.any(Date),
      })
    })
  }

  check('update-parent cannot place a block inside a locked container', async () => {
    const before = await readBlocks()
    const result = await persist(OPERATION_TARGETS.BLOCK, BLOCK_OPERATIONS.UPDATE_PARENT, {
      id: ids.free,
      parentId: ids.container,
      extent: 'parent',
    })

    expect(await readBlocks()).toEqual(before)
    expect(result).toEqual({ reconcile: true })
  })

  check('batch-update-parent saves the free moves and re-syncs over the locked ones', async () => {
    const result = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_UPDATE_PARENT, {
      updates: [ids.free, ids.locked].map((id) => ({
        id,
        parentId: ids.unlockedParent,
        position: { x: 5, y: 5 },
      })),
    })

    const after = await readBlocks()
    expect(after[ids.free].data).toMatchObject({ parentId: ids.unlockedParent })
    expect(after[ids.locked].data).not.toMatchObject({ parentId: ids.unlockedParent })
    expect(result).toEqual({ reconcile: true })
  })

  const batchChanges = [
    { operation: BLOCKS_OPERATIONS.BATCH_REMOVE_BLOCKS, key: 'ids' },
    { operation: BLOCKS_OPERATIONS.BATCH_TOGGLE_ENABLED, key: 'blockIds' },
    { operation: BLOCKS_OPERATIONS.BATCH_TOGGLE_HANDLES, key: 'blockIds' },
  ]
  for (const { operation, key } of batchChanges) {
    check(`${operation} re-syncs only when a lock refused part of it`, async () => {
      const before = await readBlocks()
      const change = (blockIds: string[]) =>
        persist(OPERATION_TARGETS.BLOCKS, operation, { [key]: blockIds })

      expect(await change([ids.locked, ids.child])).toEqual({ reconcile: true })
      expect(await readBlocks()).toEqual(before)

      expect(await change([ids.free, ids.locked])).toEqual({ reconcile: true })
      const after = await readBlocks()
      expect(after[ids.locked]).toEqual(before[ids.locked])
      expect({ ...after[ids.free], updatedAt: before[ids.free].updatedAt }).not.toEqual(
        before[ids.free]
      )

      expect(await change([ids.unlockedParent])).toEqual({ reconcile: false })
    })
  }

  check(
    'batch-toggle-enabled re-syncs a sender who missed a lock inside the container',
    async () => {
      const toggle = (previousStates: Record<string, boolean>) =>
        persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_TOGGLE_ENABLED, {
          blockIds: [ids.unlockedParent],
          previousStates,
        })

      expect(await toggle({ [ids.unlockedParent]: true, [ids.lockedChild]: true })).toEqual({
        reconcile: true,
      })
      expect(await toggle({ [ids.unlockedParent]: false })).toEqual({ reconcile: false })
      expect((await readBlocks())[ids.lockedChild]).toMatchObject({ enabled: true })
    }
  )

  check('removing an unlocked container with its locked child is not a refusal', async () => {
    const result = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_REMOVE_BLOCKS, {
      ids: [ids.unlockedParent, ids.lockedChild],
    })

    const blocks = await readBlocks()
    expect(blocks[ids.unlockedParent]).toBeUndefined()
    expect(blocks[ids.lockedChild]).toBeUndefined()
    expect(result).toEqual({ reconcile: false })
  })

  check('an added edge cannot take over the id of an edge into a locked block', async () => {
    const hijacked = { id: ids.edgeIntoLocked, source: ids.free, target: ids.unlockedParent }
    const redirected = await persist(OPERATION_TARGETS.EDGES, EDGES_OPERATIONS.BATCH_ADD_EDGES, {
      edges: [hijacked],
    })
    const added = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS, {
      blocks: [],
      edges: [hijacked],
      loops: {},
      parallels: {},
    })

    expect(await readEdges()).toEqual([{ id: ids.edgeIntoLocked, target: ids.locked }])
    expect(redirected).toEqual({ reconcile: true })
    expect(added).toEqual({ reconcile: true })
  })

  check('edges of a block under a locked outer container cannot be added or removed', async () => {
    const inner = generateId()
    const [source, target] = [generateId(), generateId()]
    const nested = { data: { parentId: inner, extent: 'parent' } }
    await db.insert(workflowBlocks).values([
      blockRow(inner, 'Inner loop', {
        type: 'loop',
        data: { parentId: ids.container, extent: 'parent' },
      }),
      blockRow(source, 'Nested source', nested),
      blockRow(target, 'Nested target', nested),
    ])
    const stored = { id: generateId(), target }
    await db
      .insert(workflowEdges)
      .values({ id: stored.id, workflowId, sourceBlockId: source, targetBlockId: target })

    const refused = [
      await persist(OPERATION_TARGETS.EDGE, EDGE_OPERATIONS.REMOVE, { id: stored.id }),
      await persist(OPERATION_TARGETS.EDGES, EDGES_OPERATIONS.BATCH_REMOVE_EDGES, {
        ids: [stored.id],
      }),
      await persist(OPERATION_TARGETS.EDGES, EDGES_OPERATIONS.BATCH_ADD_EDGES, {
        edges: [{ id: generateId(), source, target, sourceHandle: 'error' }],
      }),
    ]

    expect(refused).toEqual(Array(3).fill({ reconcile: true }))
    const edges = await readEdges()
    expect(edges).toHaveLength(2)
    expect(edges).toContainEqual(stored)
  })

  check('batch-add-blocks cannot unlock or overwrite a locked block', async () => {
    const result = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS, {
      blocks: [
        payloadBlock(ids.locked, 'Hijacked', { locked: false }),
        payloadBlock(ids.child, 'Hijacked child'),
      ],
      edges: [],
      loops: {},
      parallels: {},
    })

    const blocks = await readBlocks()
    expect(blocks[ids.locked]).toMatchObject({ locked: true, name: 'Locked' })
    expect(blocks[ids.child]).toMatchObject({ name: 'Child' })
    expect(result).toEqual({ reconcile: true })
  })

  check('batch-add-blocks and subflow updates cannot rewrite a locked loop config', async () => {
    const result = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS, {
      blocks: [payloadBlock(generateId(), 'Throwaway')],
      edges: [],
      loops: { [ids.container]: { ...lockedLoopConfig, iterations: 99 } },
      parallels: {},
    })
    const updated = await persist(OPERATION_TARGETS.SUBFLOW, SUBFLOW_OPERATIONS.UPDATE, {
      id: ids.container,
      type: 'loop',
      config: { iterations: 42 },
    })

    expect(await readSubflows()).toEqual([{ id: ids.container, config: lockedLoopConfig }])
    expect(result).toEqual({ reconcile: true })
    expect(updated).toEqual({ reconcile: true })
  })

  check('an add that touches no lock keeps collaborators on the payload', async () => {
    const result = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS, {
      blocks: [payloadBlock(generateId(), 'Plain')],
      edges: [],
      loops: {},
      parallels: {},
    })

    expect(result).toEqual({ reconcile: false })
  })

  check('an add whose only rejected part is an edge into a locked block re-syncs', async () => {
    const result = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS, {
      blocks: [],
      edges: [{ id: generateId(), source: ids.free, target: ids.locked, sourceHandle: 'source' }],
      loops: {},
      parallels: {},
    })

    expect(result).toEqual({ reconcile: true })
  })

  check(
    'batch-add-blocks never takes the lock flag from the client nor nests under a locked ancestor',
    async () => {
      const lockedNew = generateId()
      const nestedNew = generateId()
      const nestedChild = generateId()
      await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS, {
        blocks: [
          payloadBlock(lockedNew, 'Self-locked', { locked: true }),
          payloadBlock(nestedNew, 'Nested loop', { type: 'loop', data: { parentId: ids.child } }),
          payloadBlock(nestedChild, 'Nested child', { data: { parentId: nestedNew } }),
        ],
        edges: [],
        loops: { [nestedNew]: { id: nestedNew, nodes: [nestedChild], iterations: 2 } },
        parallels: {},
      })

      const blocks = await readBlocks()
      expect(blocks[lockedNew]).toMatchObject({ locked: false })
      expect(blocks[nestedNew]).toBeUndefined()
      expect(blocks[nestedChild]).toBeUndefined()
      expect(await readSubflows()).toEqual([{ id: ids.container, config: lockedLoopConfig }])
    }
  )

  check(
    'replace-state keeps protected blocks, their incoming edges and loop config as stored, and drops what a lock or a removed parent no longer allows',
    async () => {
      const added = generateId()
      const nestedNew = generateId()
      const result = await persist(OPERATION_TARGETS.WORKFLOW, WORKFLOW_OPERATIONS.REPLACE_STATE, {
        state: {
          blocks: {
            [ids.locked]: payloadBlock(ids.locked, 'Hijacked', { locked: false }),
            [ids.free]: payloadBlock(ids.free, 'Free renamed', { locked: true }),
            [added]: payloadBlock(added, 'Added'),
            [nestedNew]: payloadBlock(nestedNew, 'Nested', {
              data: { parentId: ids.container, extent: 'parent' },
            }),
          },
          edges: [
            { id: generateId(), source: ids.free, target: nestedNew },
            // Retargets the protected edge under its own id.
            { id: ids.edgeIntoLocked, source: ids.free, target: added },
          ],
          loops: { [ids.container]: { ...lockedLoopConfig, iterations: 99 } },
          parallels: {},
        },
      })

      const blocks = await readBlocks()
      expect(blocks[ids.locked]).toMatchObject({ locked: true, name: 'Locked' })
      expect(blocks[ids.container]).toMatchObject({ locked: true, name: 'Locked loop' })
      expect(blocks[ids.child]).toMatchObject({ name: 'Child' })
      expect(blocks[ids.free]).toMatchObject({ locked: false, name: 'Free renamed' })
      expect(blocks[added]).toMatchObject({ locked: false })
      expect(blocks[nestedNew]).toBeUndefined()
      // The replacement removed its unlocked parent, so the locked child goes with it.
      expect(blocks[ids.lockedChild]).toBeUndefined()

      expect(await readEdges()).toEqual([{ id: ids.edgeIntoLocked, target: ids.locked }])

      expect(await readSubflows()).toEqual([{ id: ids.container, config: lockedLoopConfig }])
      expect(result).toEqual({ reconcile: true })
    }
  )
})
