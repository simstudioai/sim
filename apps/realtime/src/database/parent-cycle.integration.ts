/** Real PostgreSQL coverage: no realtime write stores a block inside itself, and a graph that already holds one still takes edits. */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { db } from '@sim/db'
import { user, workflow, workflowBlocks, workflowSubflows, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  BLOCK_OPERATIONS,
  BLOCKS_OPERATIONS,
  OPERATION_TARGETS,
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
const outer = generateId()
const inner = generateId()
const child = generateId()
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

function persist(target: string, operation: string, payload: unknown) {
  return persistWorkflowOperation(workflowId, {
    target,
    operation,
    payload,
    timestamp: Date.now(),
    userId,
  })
}

function payloadLoop(id: string, parentId?: string) {
  return {
    id,
    type: 'loop',
    name: `Loop ${id}`,
    position: { x: 10, y: 10 },
    subBlocks: {},
    outputs: {},
    enabled: true,
    data: parentId ? { parentId, extent: 'parent' as const } : {},
  }
}

async function readParents(): Promise<Record<string, unknown>> {
  const rows = await db
    .select({ id: workflowBlocks.id, data: workflowBlocks.data })
    .from(workflowBlocks)
    .where(eq(workflowBlocks.workflowId, workflowId))
  return Object.fromEntries(
    rows.map((row) => [row.id, (row.data as { parentId?: string } | null)?.parentId ?? null])
  )
}

/** Stores `outer` and `inner` inside each other, as a write could before cycles were refused. */
async function storeCycle() {
  for (const [id, parentId] of [
    [outer, inner],
    [inner, outer],
  ]) {
    await db
      .update(workflowBlocks)
      .set({ data: { parentId, extent: 'parent' } })
      .where(eq(workflowBlocks.id, id))
    await db
      .update(workflowSubflows)
      .set({ config: { id, nodes: id === inner ? [outer, child] : [inner], iterations: 5 } })
      .where(eq(workflowSubflows.id, id))
  }
}

const NESTED = { [outer]: null, [inner]: outer, [child]: inner }

describe('parent cycles against PostgreSQL', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Cycle fixture',
      email: `${userId}@parent-cycle.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Cycle target',
      ownerId: userId,
      billedAccountUserId: userId,
    })
    await db.insert(workflow).values({
      id: workflowId,
      userId,
      workspaceId,
      name: 'Nested loops',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
  })

  beforeEach(async () => {
    await db.delete(workflowSubflows).where(eq(workflowSubflows.workflowId, workflowId))
    await db.delete(workflowBlocks).where(eq(workflowBlocks.workflowId, workflowId))
    const row = (id: string, type: string, parentId?: string) => ({
      id,
      workflowId,
      type,
      name: id,
      positionX: '0',
      positionY: '0',
      data: parentId ? { parentId, extent: 'parent' } : {},
    })
    await db
      .insert(workflowBlocks)
      .values([row(outer, 'loop'), row(inner, 'loop', outer), row(child, 'function', inner)])
    await db.insert(workflowSubflows).values([
      { id: outer, workflowId, type: 'loop', config: { id: outer, nodes: [inner], iterations: 5 } },
      { id: inner, workflowId, type: 'loop', config: { id: inner, nodes: [child], iterations: 5 } },
    ])
  })

  afterAll(async () => {
    const reportPath =
      process.env.REALTIME_PARENT_CYCLE_REPORT_PATH ??
      resolve('test-results/realtime-parent-cycle.json')
    await mkdir(dirname(reportPath), { recursive: true })
    await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
    await deleteWorkspaceFixture(db, eq(workspace.ownerId, userId))
    await db.delete(user).where(eq(user.id, userId))
  })

  check(
    'batch-update-parent refuses a cycle and re-syncs, leaving the graph as it was',
    async () => {
      const result = await persist(
        OPERATION_TARGETS.BLOCKS,
        BLOCKS_OPERATIONS.BATCH_UPDATE_PARENT,
        {
          updates: [{ id: outer, parentId: inner, position: { x: 1, y: 1 } }],
        }
      )
      expect(await readParents()).toEqual(NESTED)
      expect(result).toEqual({ reconcile: true })
    }
  )

  check('batch-update-parent judges the whole batch, so two containers can swap', async () => {
    const result = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_UPDATE_PARENT, {
      updates: [
        { id: outer, parentId: inner, position: { x: 1, y: 1 } },
        { id: inner, parentId: null, position: { x: 1, y: 1 } },
      ],
    })
    expect(await readParents()).toEqual({ [outer]: inner, [inner]: null, [child]: inner })
    expect(result).toEqual({ reconcile: false })
  })

  check('update-parent refuses a block as its own parent and re-syncs', async () => {
    const result = await persist(OPERATION_TARGETS.BLOCK, BLOCK_OPERATIONS.UPDATE_PARENT, {
      id: outer,
      parentId: outer,
      extent: 'parent',
    })
    expect(await readParents()).toEqual(NESTED)
    expect(result).toEqual({ reconcile: true })
  })

  check('batch-add-blocks refuses blocks that contain each other', async () => {
    const [a, b] = [generateId(), generateId()]
    const result = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS, {
      blocks: [payloadLoop(a, b), payloadLoop(b, a)],
      edges: [],
      loops: {},
      parallels: {},
    })
    expect(await readParents()).toEqual(NESTED)
    expect(result).toEqual({ reconcile: true })
  })

  check('replace-state refuses a cyclic graph without deleting the stored one', async () => {
    const [a, b] = [generateId(), generateId()]
    const result = await persist(OPERATION_TARGETS.WORKFLOW, WORKFLOW_OPERATIONS.REPLACE_STATE, {
      state: {
        blocks: { [a]: payloadLoop(a, b), [b]: payloadLoop(b, a) },
        edges: [],
        loops: {},
        parallels: {},
      },
    })
    expect(await readParents()).toEqual(NESTED)
    expect(result).toEqual({ reconcile: true })
  })

  check('a stored cycle does not refuse an unrelated add, and can be undone', async () => {
    await storeCycle()
    const added = generateId()
    const add = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_ADD_BLOCKS, {
      blocks: [payloadLoop(added)],
      edges: [],
      loops: {},
      parallels: {},
    })
    const detach = await persist(OPERATION_TARGETS.BLOCKS, BLOCKS_OPERATIONS.BATCH_UPDATE_PARENT, {
      updates: [{ id: outer, parentId: null, position: { x: 1, y: 1 } }],
    })
    expect(await readParents()).toEqual({ ...NESTED, [added]: null })
    expect([add, detach]).toEqual([{ reconcile: false }, { reconcile: false }])
  })
})
