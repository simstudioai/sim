/**
 * Every path by which Copilot writes a workflow, against real PostgreSQL: none of them may store a
 * confirmation of a destructive operation that a person did not give for exactly what is stored.
 * The rules live in one function with its own unit tests; this proves each path calls it and
 * persists its answer.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { db, runOutsideTransactionContext } from '@sim/db'
import { permissions, user, workflow, workflowBlocks, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createDelegatedPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import type { BlockState } from '@sim/workflow-types/workflow'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)

import { markCopilotWorkspaceInvocation } from '@/lib/core/application/copilot-workspace-invocation'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import { applyWorkflowOperations } from '@/lib/workflows/application/apply-workflow-operations'
import { applyWorkflowSource } from '@/lib/workflows/application/apply-workflow-source'
import { importWorkflow } from '@/lib/workflows/application/import-export'
import { previewWorkflowImport } from '@/lib/workflows/application/mapped-import'
import { readWorkflowSource } from '@/lib/workflows/application/read-workflow-source'
import { replaceWorkflowState } from '@/lib/workflows/application/replace-workflow-state'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'

const userId = generateId()
const workspaceId = generateId()
const person = createSessionPrincipal({ userId, sessionId: generateId() })
const copilot = createDelegatedPrincipal({
  subjectUserId: userId,
  workspaceId,
  audience: 'sim:workflows',
})

const checks: { name: string; status: string; durationMs: number; error?: string }[] = []

function check(name: string, run: () => Promise<void>) {
  it(name, async () => {
    const started = performance.now()
    try {
      await withPermissionGroupScope(run)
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

function block(
  type: string,
  name: string,
  values: Record<string, [type: string, value: unknown]> = {}
): BlockState {
  return {
    id: generateId(),
    type,
    name,
    position: { x: 0, y: 0 },
    subBlocks: Object.fromEntries(
      Object.entries(values).map(([id, [subType, value]]) => [id, { id, type: subType, value }])
    ) as BlockState['subBlocks'],
    outputs: {},
    enabled: true,
  }
}

/** Start, then a device wipe a person confirmed for `device-1`, then a function block. */
function confirmedGraph() {
  const start = block('start_trigger', 'Start')
  const wipe = block('intune', 'Wipe', {
    operation: ['dropdown', 'intune_wipe_device'],
    managedDeviceId: ['short-input', 'device-1'],
    confirmAction: ['switch', true],
  })
  const note = block('function', 'Note', { code: ['code', 'return 1'] })
  return {
    wipeId: wipe.id,
    noteId: note.id,
    state: {
      blocks: { [start.id]: start, [wipe.id]: wipe, [note.id]: note },
      edges: [
        { id: generateId(), source: start.id, target: wipe.id },
        { id: generateId(), source: wipe.id, target: note.id },
      ],
      loops: {},
      parallels: {},
    },
  }
}

async function seed() {
  const workflowId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId,
    workspaceId,
    name: `Confirmation ${workflowId}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const { state, ...ids } = confirmedGraph()
  const saved = await saveWorkflowToNormalizedTables(workflowId, state)
  if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
  return { workflowId, ...ids }
}

async function stored(workflowId: string) {
  const graph = await loadWorkflowFromNormalizedTables(workflowId)
  if (!graph) throw new Error('The workflow has no stored graph')
  return graph
}

async function wipeFields(workflowId: string, wipeId: string) {
  const { subBlocks } = (await stored(workflowId)).blocks[wipeId]
  return { device: subBlocks.managedDeviceId.value, confirmed: subBlocks.confirmAction?.value }
}

const CONFIRMED = { device: 'device-1', confirmed: true }
const RETARGETED = { device: 'device-2', confirmed: null }
const CLEARED = expect.stringContaining('"confirmAction" was cleared')
const REFUSED = expect.objectContaining({
  message: expect.stringContaining("needs a person's explicit confirmation"),
})

async function applySourceEdit(workflowId: string, from: string, to: string) {
  const source = await readWorkflowSource.execute({
    principal: copilot,
    input: { workflowId, functionCode: 'inline' },
  })
  const text = source.files['workflow.ts']
  expect(text.split(from), `workflow.ts holds "${from}" once`).toHaveLength(2)
  return applyWorkflowSource.execute({
    principal: copilot,
    input: {
      workflowId,
      files: { ...source.files, 'workflow.ts': text.replace(from, to) },
      lock: source.lock,
      base: source.base,
    },
  })
}

function retarget(principal: typeof copilot | typeof person, workflowId: string, wipeId: string) {
  return applyWorkflowOperations.execute({
    principal,
    input: {
      workflowId,
      operations: [
        {
          operation_type: 'edit',
          block_id: wipeId,
          params: { type: 'intune', inputs: { managedDeviceId: 'device-2' } },
        },
      ],
    },
  })
}

beforeAll(async () => {
  // As the CLI Copilot runs admits its principal, so the nested reads of an import are allowed.
  markCopilotWorkspaceInvocation(copilot)
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Confirmation fixture',
    email: `${userId}@confirmation.invalid`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await insertWorkspaceFixture(db, [
    {
      id: workspaceId,
      name: 'Confirmation fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    },
  ])
  await db.insert(permissions).values({
    id: generateId(),
    userId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
})

afterAll(async () => {
  const reportPath =
    process.env.HUMAN_CONFIRMATION_WRITES_REPORT_PATH ??
    resolve('test-results/human-confirmation-writes.json')
  await mkdir(dirname(reportPath), { recursive: true })
  await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, userId))
})

check(
  'editing operations clear a confirmation Copilot retargets, not one a person does',
  async () => {
    const byCopilot = await seed()
    const result = await retarget(copilot, byCopilot.workflowId, byCopilot.wipeId)
    expect(result.warnings).toContainEqual(CLEARED)
    expect(await wipeFields(byCopilot.workflowId, byCopilot.wipeId)).toEqual(RETARGETED)

    const byPerson = await seed()
    await retarget(person, byPerson.workflowId, byPerson.wipeId)
    expect(await wipeFields(byPerson.workflowId, byPerson.wipeId)).toEqual({
      device: 'device-2',
      confirmed: true,
    })
  }
)

check('state replace clears a confirmation Copilot retargets', async () => {
  const { workflowId, wipeId } = await seed()
  const { blocks, edges } = await stored(workflowId)
  blocks[wipeId].subBlocks.managedDeviceId.value = 'device-2'

  const result = await replaceWorkflowState.execute({
    principal: copilot,
    input: { workflowId, blocks, edges },
  })

  expect(result.warnings).toContainEqual(CLEARED)
  expect(await wipeFields(workflowId, wipeId)).toEqual(RETARGETED)
})

check('source apply clears a confirmation Copilot retargets', async () => {
  const { workflowId, wipeId } = await seed()
  const result = await applySourceEdit(workflowId, 'device-1', 'device-2')

  expect(result.diagnostics).toContainEqual(expect.objectContaining({ message: CLEARED }))
  expect(await wipeFields(workflowId, wipeId)).toEqual(RETARGETED)
})

check("every path keeps a person's confirmation when Copilot changes another block", async () => {
  const { workflowId, wipeId, noteId } = await seed()

  await applyWorkflowOperations.execute({
    principal: copilot,
    input: {
      workflowId,
      operations: [
        {
          operation_type: 'edit',
          block_id: noteId,
          params: { type: 'function', inputs: { code: 'return 2' } },
        },
      ],
    },
  })
  expect(await wipeFields(workflowId, wipeId)).toEqual(CONFIRMED)

  await applySourceEdit(workflowId, 'return 2', 'return 3')
  expect(await wipeFields(workflowId, wipeId)).toEqual(CONFIRMED)

  const { blocks, edges } = await stored(workflowId)
  blocks[noteId].subBlocks.code.value = 'return 4'
  await replaceWorkflowState.execute({
    principal: copilot,
    input: { workflowId, blocks, edges },
  })
  expect(await wipeFields(workflowId, wipeId)).toEqual(CONFIRMED)
})

check('state replace refuses to undo a person unconfirming while it ran', async () => {
  const { workflowId, wipeId } = await seed()
  const { blocks, edges } = await stored(workflowId)
  let replaced: Promise<unknown> | undefined

  // The held row lock keeps the replace waiting after it has judged the stored graph.
  await db.transaction(async (tx) => {
    await tx.select().from(workflow).where(eq(workflow.id, workflowId)).for('update')
    const [{ pid }] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    replaced = runOutsideTransactionContext(() =>
      replaceWorkflowState.execute({
        principal: copilot,
        input: { workflowId, blocks, edges },
      })
    ).catch((error: unknown) => error)
    await runOutsideTransactionContext(async () => {
      for (let attempt = 0; attempt < 200; attempt++) {
        const [{ waiting }] = await db.execute<{ waiting: boolean }>(
          sql`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))) AS waiting`
        )
        if (waiting) return
        await sleep(25)
      }
      throw new Error('The replace never waited on the workflow row')
    })
    await tx
      .update(workflowBlocks)
      .set({
        subBlocks: sql`jsonb_set(${workflowBlocks.subBlocks}::jsonb, '{confirmAction,value}', 'false')`,
      })
      .where(and(eq(workflowBlocks.workflowId, workflowId), eq(workflowBlocks.id, wipeId)))
  })

  expect(await replaced).toMatchObject({ code: 'conflict' })
  expect(await wipeFields(workflowId, wipeId)).toEqual({ device: 'device-1', confirmed: false })
})

check('import refuses a confirmation Copilot brings in', async () => {
  const request = { workspaceId, name: 'Imported', workflow: confirmedGraph().state }
  await expect(importWorkflow.execute({ principal: copilot, input: request })).rejects.toEqual(
    REFUSED
  )
})

check('mapped import refuses a confirmation Copilot brings in', async () => {
  const request = { workspaceId, name: 'Imported', workflow: confirmedGraph().state }
  const preview = await previewWorkflowImport.execute({ principal: copilot, input: request })
  expect(preview.ready).toBe(true)
  await expect(
    importWorkflow.execute({
      principal: copilot,
      input: {
        ...request,
        requestId: generateId(),
        previewFingerprint: preview.previewFingerprint,
      },
    })
  ).rejects.toEqual(REFUSED)
})
