/**
 * Every path by which Copilot writes, copies, restores or runs a workflow, against real
 * PostgreSQL: none of them may keep or act on a person's confirmation of a destructive operation
 * once anything the workflow runs differs from what that person confirmed. The rules live in
 * `human-confirmation.ts` with its own unit tests; this proves each path applies them.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  permissions,
  user,
  workflow,
  workflowBlocks,
  workflowDeploymentVersion,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createDelegatedPrincipal,
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import type { BlockState } from '@sim/workflow-types/workflow'
import { and, asc, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

import { markCopilotWorkspaceInvocation } from '@/lib/core/application/copilot-workspace-invocation'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import { applyWorkflowOperations } from '@/lib/workflows/application/apply-workflow-operations'
import { applyWorkflowSource } from '@/lib/workflows/application/apply-workflow-source'
import { deleteWorkflow } from '@/lib/workflows/application/delete-workflow'
import {
  activateWorkflowVersion,
  deployWorkflow,
  revertWorkflowVersion,
} from '@/lib/workflows/application/deployments'
import { duplicateWorkflow } from '@/lib/workflows/application/duplicate-workflow'
import { executeManualWorkflowOperation } from '@/lib/workflows/application/execute-manual-workflow'
import { importWorkflow } from '@/lib/workflows/application/import-export'
import { previewWorkflowImport } from '@/lib/workflows/application/mapped-import'
import { readWorkflowSource } from '@/lib/workflows/application/read-workflow-source'
import { replaceWorkflowState } from '@/lib/workflows/application/replace-workflow-state'
import { restoreWorkflow } from '@/lib/workflows/application/restore-workflow'
import { applyWorkflowVariableOperations } from '@/lib/workflows/application/update-workflow-content'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'

const userId = generateId()
const workspaceId = generateId()
const person = createSessionPrincipal({ userId, sessionId: generateId() })
/** A person running a workflow through the API, which a session cannot. */
const personsKey = createPersonalApiKeyPrincipal({ userId })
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
const UNCONFIRMED = { device: 'device-1', confirmed: null }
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

check("every path clears a person's confirmation when Copilot changes another block", async () => {
  const edited = await seed()
  const result = await applyWorkflowOperations.execute({
    principal: copilot,
    input: {
      workflowId: edited.workflowId,
      operations: [
        {
          operation_type: 'edit',
          block_id: edited.noteId,
          params: { type: 'function', inputs: { code: 'return 2' } },
        },
      ],
    },
  })
  expect(result.warnings).toContainEqual(CLEARED)
  expect(await wipeFields(edited.workflowId, edited.wipeId)).toEqual(UNCONFIRMED)

  const sourced = await seed()
  await applySourceEdit(sourced.workflowId, 'return 1', 'return 2')
  expect(await wipeFields(sourced.workflowId, sourced.wipeId)).toEqual(UNCONFIRMED)

  const replaced = await seed()
  const { blocks, edges } = await stored(replaced.workflowId)
  blocks[replaced.noteId].subBlocks.code.value = 'return 2'
  await replaceWorkflowState.execute({
    principal: copilot,
    input: { workflowId: replaced.workflowId, blocks, edges },
  })
  expect(await wipeFields(replaced.workflowId, replaced.wipeId)).toEqual(UNCONFIRMED)
})

check("a person's own edit to another block keeps their confirmation", async () => {
  const { workflowId, wipeId, noteId } = await seed()
  await applyWorkflowOperations.execute({
    principal: person,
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
})

check('Copilot cannot change the variables of a workflow a person confirmed', async () => {
  const { workflowId, wipeId } = await seed()
  const operations = [{ name: 'device', operation: 'add' as const, value: 'device-2' }]
  await expect(
    applyWorkflowVariableOperations.execute({
      principal: copilot,
      input: { workflowId, operations },
    })
  ).rejects.toThrow('its variables can change')
  await applyWorkflowVariableOperations.execute({
    principal: person,
    input: { workflowId, operations },
  })
  expect(await wipeFields(workflowId, wipeId)).toEqual(CONFIRMED)

  const { blocks, edges } = await stored(workflowId)
  const variable = { id: generateId(), name: 'device', type: 'plain', value: 'device-3' }
  const result = await replaceWorkflowState.execute({
    principal: copilot,
    input: { workflowId, blocks, edges, variables: { [variable.id]: variable } },
  })
  expect(result.warnings).toContainEqual(CLEARED)
  expect(await wipeFields(workflowId, wipeId)).toEqual(UNCONFIRMED)
})

check("a copy Copilot makes holds no person's confirmation; a person's copy keeps it", async () => {
  const { workflowId } = await seed()
  const confirmedIn = async (copyId: string) => {
    const copied = Object.values((await stored(copyId)).blocks).find(
      ({ type }) => type === 'intune'
    )
    expect(copied, 'the copy holds the wipe').toBeDefined()
    return copied?.subBlocks.confirmAction?.value ?? null
  }

  const byCopilot = await duplicateWorkflow.execute({
    principal: copilot,
    input: { sourceWorkflowId: workflowId },
  })
  expect(await confirmedIn(byCopilot.id)).toBeNull()

  const byPerson = await duplicateWorkflow.execute({
    principal: person,
    input: { sourceWorkflowId: workflowId },
  })
  expect(await confirmedIn(byPerson.id)).toBe(true)
})

check("Copilot cannot bring back a deployed version holding a person's confirmation", async () => {
  const { workflowId, wipeId } = await seed()
  const deploy = () =>
    deployWorkflow.execute({ principal: person, input: { workflowId, requestId: generateId() } })
  await deploy()
  await applyWorkflowOperations.execute({
    principal: person,
    input: {
      workflowId,
      operations: [
        {
          operation_type: 'edit',
          block_id: wipeId,
          params: { type: 'intune', inputs: { confirmAction: false } },
        },
      ],
    },
  })
  await deploy()
  const [confirmed] = await db
    .select({ version: workflowDeploymentVersion.version })
    .from(workflowDeploymentVersion)
    .where(eq(workflowDeploymentVersion.workflowId, workflowId))
    .orderBy(asc(workflowDeploymentVersion.version))
    .limit(1)
  const activate = (principal: typeof copilot | typeof person) =>
    activateWorkflowVersion.execute({
      principal,
      input: {
        workflowId,
        version: confirmed.version,
        transition: 'activate',
        requestId: generateId(),
      },
    })

  await expect(activate(copilot)).rejects.toThrow('has an action a person confirmed')
  await expect(
    revertWorkflowVersion.execute({
      principal: copilot,
      input: { workflowId, version: confirmed.version },
    })
  ).rejects.toThrow('has an action a person confirmed')
  expect(await wipeFields(workflowId, wipeId)).toEqual({ device: 'device-1', confirmed: false })
  await expect(activate(person)).resolves.toMatchObject({ success: true })
  // Activating the version already live changes nothing, so Copilot may.
  await expect(activate(copilot)).resolves.toMatchObject({ success: true })
})

check("Copilot cannot restore a deleted workflow holding a person's confirmation", async () => {
  const { workflowId } = await seed()
  await deleteWorkflow.execute({ principal: person, input: { workflowId } })
  await expect(
    restoreWorkflow.execute({ principal: copilot, input: { workflowId } })
  ).rejects.toThrow('which restoring it would bring back')
  await expect(
    restoreWorkflow.execute({ principal: person, input: { workflowId } })
  ).resolves.toBeTruthy()
})

check(
  "a Copilot write that changes nothing the workflow runs keeps a person's confirmation",
  async () => {
    const { workflowId, wipeId } = await seed()
    const { blocks, edges } = await stored(workflowId)
    const result = await replaceWorkflowState.execute({
      principal: copilot,
      input: { workflowId, blocks, edges },
    })
    expect(result.warnings).not.toContainEqual(CLEARED)
    expect(await wipeFields(workflowId, wipeId)).toEqual(CONFIRMED)
  }
)

check('a run Copilot starts never sends an action a person confirmed', async () => {
  const { workflowId, wipeId } = await seed()
  // A credential that resolves to nothing, so the block reaches the tool and a person's run fails there.
  const credential = { id: 'credential', type: 'oauth-input', value: generateId() }
  await db
    .update(workflowBlocks)
    .set({
      subBlocks: sql`jsonb_set(${workflowBlocks.subBlocks}::jsonb, '{credential}', ${JSON.stringify(credential)}::jsonb)`,
    })
    .where(and(eq(workflowBlocks.workflowId, workflowId), eq(workflowBlocks.id, wipeId)))
  const run = async (principal: typeof copilot | typeof personsKey) =>
    JSON.stringify(
      await executeManualWorkflowOperation.execute({
        principal,
        input: {
          workflowId,
          requestId: generateId(),
          executionId: generateId(),
          input: {},
          mode: 'sync',
          requestHeaders: new Headers(),
          sample: false,
        },
      })
    )
  const refusal = 'A run Copilot starts cannot send \\"intune_wipe_device\\"'
  expect(await run(copilot)).toContain(refusal)
  expect(await run(personsKey)).not.toContain(refusal)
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
