/**
 * Real PostgreSQL coverage for what an operations batch persists when it renames a block, sets a
 * loop or parallel count from a string, moves a connected block into a loop, or sets an agent's
 * response format, read back from the normalized tables.
 */
import { db } from '@sim/db'
import { auditLog, permissions, user, workflow, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createDelegatedPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import type { BlockState, WorkflowState } from '@sim/workflow-types/workflow'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import { applyWorkflowOperations } from '@/lib/workflows/application/apply-workflow-operations'
import { readWorkflowOutline } from '@/lib/workflows/application/read-workflow-graph'
import type { EditWorkflowOperation } from '@/lib/workflows/editing/types'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)

const ownerId = generateId()
const workspaceId = generateId()
const principal = createSessionPrincipal({ userId: ownerId, sessionId: generateId() })

function block(id: string, type: string, name: string, code?: string): BlockState {
  return {
    id,
    type,
    name,
    position: { x: 0, y: 0 },
    subBlocks: code === undefined ? {} : { code: { id: 'code', type: 'code', value: code } },
    outputs: {},
    enabled: true,
    data: {},
  }
}

async function seedWorkflow(
  blocks: BlockState[],
  edges: WorkflowState['edges'] = []
): Promise<string> {
  const id = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id,
    userId: ownerId,
    workspaceId,
    name: `Operations edits ${id}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const state: WorkflowState = {
    blocks: Object.fromEntries(blocks.map((entry) => [entry.id, entry])),
    edges,
    loops: {},
    parallels: {},
  }
  const saved = await saveWorkflowToNormalizedTables(id, state)
  if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
  return id
}

function apply(workflowId: string, operations: EditWorkflowOperation[], atomic = false) {
  return withPermissionGroupScope(() =>
    applyWorkflowOperations.execute({ principal, input: { workflowId, operations, atomic } })
  )
}

async function stored(workflowId: string) {
  const loaded = await loadWorkflowFromNormalizedTables(workflowId)
  if (!loaded) throw new Error('The workflow did not load')
  return loaded
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Operations edits fixture',
    email: `${ownerId}@operations-edits.invalid`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Operations edits',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: ownerId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
})

afterAll(async () => {
  await db.delete(auditLog).where(eq(auditLog.workspaceId, workspaceId))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, ownerId))
})

describe('renaming a block through an operations batch', () => {
  it('rewrites the references other blocks hold to it, as the editor does', async () => {
    const save = generateId()
    const respond = generateId()
    const unrelated = generateId()
    const workflowId = await seedWorkflow([
      block(generateId(), 'starter', 'Start'),
      block(save, 'function', 'Save Order', 'return { row: 1 }'),
      block(
        respond,
        'function',
        'Respond',
        'return { saved: <saveorder.row>, all: <saveorder.result> }'
      ),
      block(unrelated, 'function', 'Unrelated', 'return <saveorders.row>'),
    ])

    await apply(workflowId, [
      { operation_type: 'edit', block_id: save, params: { name: 'Save Order Edited' } },
    ])

    const { blocks } = await stored(workflowId)
    expect(blocks[save].name).toBe('Save Order Edited')
    expect(blocks[respond].subBlocks.code.value).toBe(
      'return { saved: <saveorderedited.row>, all: <saveorderedited.result> }'
    )
    expect(blocks[unrelated].subBlocks.code.value).toBe('return <saveorders.row>')
  })
})

describe('setting an agent response format through an operations batch', () => {
  it('keeps the key order the author wrote, in storage and in the outline the agent reads', async () => {
    const agent = generateId()
    const workflowId = await seedWorkflow([block(agent, 'agent', 'Review')])
    const authored = {
      name: 'review_step',
      strict: true,
      schema: {
        type: 'object',
        properties: {
          title: { type: 'string' },
          summary: { type: 'string' },
          findings: {
            type: 'array',
            items: {
              type: 'object',
              properties: {
                title: { type: 'string' },
                evidence: { type: 'string' },
                critical: { type: 'boolean' },
              },
              required: ['title', 'evidence', 'critical'],
              additionalProperties: false,
            },
          },
        },
        required: ['title', 'summary', 'findings'],
        additionalProperties: false,
      },
    }

    await apply(workflowId, [
      {
        operation_type: 'edit',
        block_id: agent,
        params: { inputs: { responseFormat: JSON.stringify(authored, null, 2) } },
      },
    ])

    // JSON.stringify writes keys in object order, so equal text means equal key order.
    const { blocks } = await stored(workflowId)
    const storedFormat = blocks[agent].subBlocks.responseFormat?.value
    expect(JSON.stringify(JSON.parse(String(storedFormat)))).toBe(JSON.stringify(authored))

    const outline = await readWorkflowOutline.execute({ principal, input: { workflowId } })
    expect(JSON.stringify(outline.blocks[agent]?.inputs?.responseFormat)).toBe(
      JSON.stringify(authored)
    )
  })
})

describe('moving a connected block into a loop', () => {
  it('removes the edges the move leaves crossing the boundary, names them, and applies atomically', async () => {
    const start = generateId()
    const fetch = generateId()
    const notify = generateId()
    const loop = generateId()
    const edge = (source: string, target: string) => ({
      id: generateId(),
      source,
      target,
      sourceHandle: 'source',
      targetHandle: 'target',
    })
    const kept = edge(start, fetch)
    const workflowId = await seedWorkflow(
      [
        block(start, 'starter', 'Start'),
        block(fetch, 'function', 'Fetch', 'return 1'),
        block(notify, 'function', 'Notify', 'return 2'),
        { ...block(loop, 'loop', 'Repeat'), data: { loopType: 'for', count: 2 } },
      ],
      [kept, edge(fetch, notify)]
    )

    const result = await apply(
      workflowId,
      [{ operation_type: 'edit', block_id: notify, params: { parentId: loop } }],
      true
    )

    expect(result.skipped).toEqual([])
    expect(result.warnings).toContainEqual(
      expect.stringContaining(
        'Removed 1 existing edge(s) this batch left invalid: "Fetch" -> "Notify"'
      )
    )
    expect(result.warnings).toContainEqual(expect.stringContaining('wire into its body from'))
    const { blocks, edges } = await stored(workflowId)
    expect(blocks[notify].data?.parentId).toBe(loop)
    expect(edges.map(({ id }) => id)).toEqual([kept.id])
  })

  it('gives loop and parallel wiring advice only when a removed edge crossed a boundary', async () => {
    const fetch = generateId()
    const note = generateId()
    const workflowId = await seedWorkflow([
      block(fetch, 'function', 'Fetch', 'return 1'),
      block(note, 'note', 'Note'),
    ])
    const base = await stored(workflowId)
    const baseGraph = {
      ...base,
      edges: [{ id: generateId(), source: fetch, target: note, sourceHandle: 'source' }],
    }

    const result = await withPermissionGroupScope(() =>
      applyWorkflowOperations.execute({
        principal: createDelegatedPrincipal({
          subjectUserId: ownerId,
          workspaceId,
          audience: 'sim:workflows',
        }),
        input: {
          workflowId,
          baseGraph,
          operations: [{ operation_type: 'edit', block_id: fetch, params: { name: 'Fetch rows' } }],
        },
      })
    )

    const removed = result.warnings.filter((warning) => warning.startsWith('Removed 1 existing'))
    expect(removed).toEqual([expect.stringContaining('"Fetch rows" -> "Note"')])
    expect(removed[0]).not.toContain('loop')
    expect((await stored(workflowId)).edges).toEqual([])
  })
})

describe('a loop or parallel count given as a string', () => {
  it('stores a numeric string as its number on add and on edit', async () => {
    const workflowId = await seedWorkflow([block(generateId(), 'starter', 'Start')])
    const loop = generateId()
    const parallel = generateId()

    await apply(
      workflowId,
      [
        {
          operation_type: 'add',
          block_id: loop,
          params: { type: 'loop', name: 'Repeat', inputs: { loopType: 'for', iterations: '3' } },
        },
        {
          operation_type: 'add',
          block_id: parallel,
          params: {
            type: 'parallel',
            name: 'Fan Out',
            inputs: { parallelType: 'count', count: '2' },
          },
        },
      ],
      true
    )

    const added = await stored(workflowId)
    expect(added.loops[loop]).toMatchObject({ iterations: 3 })
    expect(added.parallels[parallel]).toMatchObject({ count: 2 })

    await apply(workflowId, [
      { operation_type: 'edit', block_id: loop, params: { inputs: { iterations: ' 4 ' } } },
    ])

    expect((await stored(workflowId)).loops[loop]).toMatchObject({ iterations: 4 })
  })

  it('refuses a non-numeric count instead of silently resetting it', async () => {
    const workflowId = await seedWorkflow([block(generateId(), 'starter', 'Start')])

    await expect(
      apply(
        workflowId,
        [
          {
            operation_type: 'add',
            block_id: generateId(),
            params: {
              type: 'loop',
              name: 'Repeat',
              inputs: { loopType: 'for', iterations: 'three' },
            },
          },
        ],
        true
      )
    ).rejects.toMatchObject({
      droppedInputs: [expect.objectContaining({ field: 'iterations', value: 'three' })],
    })
    expect(Object.keys((await stored(workflowId)).loops)).toEqual([])
  })

  it.each(['1e3', '0x10', '2.5', '-1', '0', 2.5, -1])(
    'refuses %j, which is no whole number of at least 1',
    async (iterations) => {
      const workflowId = await seedWorkflow([block(generateId(), 'starter', 'Start')])

      await expect(
        apply(
          workflowId,
          [
            {
              operation_type: 'add',
              block_id: generateId(),
              params: { type: 'loop', name: 'Repeat', inputs: { loopType: 'for', iterations } },
            },
          ],
          true
        )
      ).rejects.toMatchObject({
        droppedInputs: [expect.objectContaining({ field: 'iterations', value: iterations })],
      })
      expect(Object.keys((await stored(workflowId)).loops)).toEqual([])
    }
  )
})
