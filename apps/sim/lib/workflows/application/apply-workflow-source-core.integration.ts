/** `applyWorkflowSource` against real PostgreSQL: the get → edit → apply round trip, row-lock races and refusals. */
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  webhook,
  workflow,
  workflowBlocks,
  workflowEdges,
  workflowSourceMeta,
} from '@sim/db/schema'
import { createWorkspaceApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import { CONTAINER_DIMENSIONS } from '@sim/workflow-renderer/dimensions'
import type { BlockState } from '@sim/workflow-types/workflow'
import { eq, sql } from 'drizzle-orm'
import { isEqual } from 'es-toolkit'
import { expect, vi } from 'vitest'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import { createTableUseCase } from '@/lib/table/application/tables'
import {
  applyWorkflowSource,
  createWorkflowFromSource,
} from '@/lib/workflows/application/apply-workflow-source'
import {
  apply,
  canvasSubBlockSet,
  canvasSubBlockWrite,
  check,
  edit,
  expectRejected,
  getSource,
  notifiedFor,
  ownerId,
  principal,
  registerSourceApplyFixture,
  SCORE_CODE,
  seedWorkflow,
  settledAuditRows,
  snapshot,
  waitForBlocked,
  workspaceId,
} from '@/lib/workflows/application/apply-workflow-source.test-helpers'
import { deployWorkflow } from '@/lib/workflows/application/deployments'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'
import { claimResourceKey } from '@/lib/workspaces/resource-keys'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

registerSourceApplyFixture(
  'WORKFLOW_SOURCE_APPLY_CORE_REPORT_PATH',
  'workflow-source-apply-core.json'
)

check('get → apply unchanged is a no-op that writes, audits and notifies nothing', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)
  const before = await snapshot(seeded.workflowId)

  const result = await apply(source, source.files)

  expect(result.applied).toBe(false)
  expect(result.diff.noop).toBe(true)
  expect(result.base.fingerprint).toBe(source.base.fingerprint)
  expect(await snapshot(seeded.workflowId)).toEqual(before)
  expect(await settledAuditRows(seeded.workflowId, 0)).toHaveLength(0)
  expect(notifiedFor(seeded.workflowId)).toBe(0)
})

check('create → apply the files it wrote is a no-op for a forEach loop', async () => {
  const created = await withPermissionGroupScope(() =>
    createWorkflowFromSource.execute({
      principal,
      input: {
        workspaceId,
        name: `Source create ${generateId()}`,
        files: {
          'workflow.ts': `// @sim-sdk 1
import { fn, loop, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Each item', {}, () => {
  const start = trigger.start('Start', { inputFormat: { items: 'array' } })
  const each = loop.forEach('Each Item', { collection: start.items }, (item) => {
    const echo = fn('Echo', { code: 'return 1' })
    item.to(echo)
  })
  start.to(each)
})
`,
        },
      },
    })
  )
  expect(created.applied).toBe(true)
  const stored = await loadWorkflowFromNormalizedTables(created.workflowId)
  const loopBlock = Object.values(stored?.blocks ?? {}).find((block) => block.type === 'loop')
  expect(loopBlock?.data?.whileCondition).toBe('')

  const result = await apply(created, created.files, { dryRun: true })

  expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
  expect(result.diff.blocks.modified).toEqual([])
  expect(result.diff.noop).toBe(true)
})

check(
  'a create naming tables by id answers with the fingerprint its next read and a pinned deploy see',
  async () => {
    const tableNamed = async (keyed: boolean) => {
      const name = `tool_rows_${generateId().slice(0, 8)}`
      const created = await createTableUseCase.execute({
        principal,
        input: { workspaceId, name, schema: { columns: [{ name: 'email', type: 'string' }] } },
      })
      if (keyed) {
        await claimResourceKey({
          workspaceId,
          kind: 'table',
          key: name,
          resourceId: created.table.id,
          origin: 'adopted',
          createdBy: ownerId,
        })
      }
      return created.table.id
    }
    const keyed = await tableNamed(true)
    const unkeyed = await tableNamed(false)
    const tableTool = (tableId: string) =>
      `raw({ type: 'table_v2', toolId: 'table_query_rows', operation: 'query_rows', modes: {}, params: { tableId: '${tableId}' } })`
    const created = await withPermissionGroupScope(() =>
      createWorkflowFromSource.execute({
        principal,
        input: {
          workspaceId,
          name: `Source create ${generateId()}`,
          files: {
            'workflow.ts': `// @sim-sdk 1
import { agent, raw, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Table tools ${generateId().slice(0, 8)}', {}, () => {
  const start = trigger.start('Start', { inputFormat: { q: 'string' } })
  const lookup = agent('Lookup', {
    model: 'claude-sonnet-4-5',
    messages: [{ role: 'user', content: start.q }],
    tools: [${tableTool(keyed)}, ${tableTool(unkeyed)}],
  })
  start.to(lookup)
})
`,
          },
        },
      })
    )
    expect(created.applied).toBe(true)

    const deployed = await deployWorkflow.execute({
      principal,
      input: {
        workflowId: created.workflowId,
        requestId: generateId(),
        expectedDraftFingerprint: created.base.fingerprint,
      },
    })
    expect(deployed.success).toBe(true)
    expect((await getSource(created.workflowId)).base.fingerprint).toBe(created.base.fingerprint)
  }
)

check('create keeps the function file name the source wrote', async () => {
  const created = await withPermissionGroupScope(() =>
    createWorkflowFromSource.execute({
      principal,
      input: {
        workspaceId,
        name: `Source create ${generateId()}`,
        files: {
          'workflow.ts': `// @sim-sdk 1
import { codeFile, fn, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Normalize', {}, () => {
  const start = trigger.start('Start', { inputFormat: { email: 'string' } })
  const normalize = fn('Normalize Domain', { code: codeFile('./functions/normalize-domain.js') })
  start.to(normalize)
})
`,
          'functions/normalize-domain.js': "return String($ref.start.email ?? '').toLowerCase()\n",
        },
      },
    })
  )

  expect(created.applied).toBe(true)
  expect(Object.keys(created.files).sort()).toEqual([
    'functions/normalize-domain.js',
    'workflow.ts',
  ])
  expect(created.files['workflow.ts']).toContain("codeFile('./functions/normalize-domain.js')")
  expect(Object.values(created.lock.blocks).map((block) => block.codeFile)).toContain(
    'functions/normalize-domain.js'
  )
})

check('a create warns on an env name the workspace and the caller do not hold', async () => {
  const result = await withPermissionGroupScope(() =>
    createWorkflowFromSource.execute({
      principal,
      input: {
        workspaceId,
        name: `Source create ${generateId()}`,
        dryRun: true,
        files: {
          'workflow.ts': `// @sim-sdk 1
import { env, response, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Env', {}, () => {
  const start = trigger.start('Start', {})
  const done = response('Done', { body: { key: env.SOURCE_APPLY_UNSET_KEY } })
  start.to(done)
})
`,
        },
      },
    })
  )

  const unknown = result.diagnostics.filter((d) => d.code === 'W_ENV_UNKNOWN')
  expect(unknown).toHaveLength(1)
  expect(unknown[0]).toMatchObject({ severity: 'warning', file: 'workflow.ts', line: 6 })
})

check(
  'a literal secret in a password field warns on create, get and a dry run, never printed',
  async () => {
    const agentSource = (apiKey: string) => `// @sim-sdk 1
import { agent, env, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Secret', {}, () => {
  const start = trigger.start('Start', {})
  const answer = agent('Answer', { model: 'gpt-4o', messages: [], apiKey: ${apiKey} })
  start.to(answer)
})
`
    const secrets = (diagnostics: ReadonlyArray<{ code: string; param?: string }>) =>
      diagnostics.filter((d) => d.code === 'W_LITERAL_SECRET').map((d) => d.param)
    const created = await withPermissionGroupScope(() =>
      createWorkflowFromSource.execute({
        principal,
        input: {
          workspaceId,
          name: `Source create ${generateId()}`,
          files: { 'workflow.ts': agentSource("'placeholder-not-a-real-key'") },
        },
      })
    )
    expect(created.applied).toBe(true)
    expect(secrets(created.diagnostics)).toEqual(['apiKey'])

    const source = await getSource(created.workflowId)
    expect(source.files['workflow.ts']).toContain('apiKey: stored()')
    expect(Object.values(source.files).join('\n')).not.toContain('placeholder-not-a-real-key')
    expect(secrets(source.diagnostics)).toEqual(['apiKey'])
    const dryRun = await apply(source, source.files, { dryRun: true })
    expect(secrets(dryRun.diagnostics)).toEqual(['apiKey'])

    const fixed = await apply(
      source,
      edit(source.files, 'apiKey: stored()', 'apiKey: env.OPENAI_API_KEY'),
      { dryRun: true }
    )
    expect(secrets(fixed.diagnostics)).toEqual([])
  }
)

check('a legacy ~n key block keeps its stored secret through get → apply unchanged', async () => {
  const workflowId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: `Source apply ${workflowId}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const crawler = (id: string, name: string, secret: string): BlockState => ({
    id,
    type: 'firecrawl',
    name,
    position: { x: 0, y: 0 },
    subBlocks: { apiKey: { id: 'apiKey', type: 'short-input', value: secret } },
    outputs: {},
    enabled: true,
  })
  const winnerId = generateId()
  const loserId = generateId()
  // Stored blocks load in heap order; only a dotted name loses its key in every order.
  const saved = await saveWorkflowToNormalizedTables(workflowId, {
    blocks: {
      [winnerId]: crawler(winnerId, 'crawl1', 'sk-winner-secret'),
      [loserId]: crawler(loserId, 'Crawl.1', 'sk-loser-secret'),
    },
    edges: [],
    loops: {},
    parallels: {},
  })
  if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)

  const source = await getSource(workflowId)
  const printed = Object.values(source.files).join('\n')
  expect(printed).toContain("key: 'crawl1~2'")
  expect(printed).not.toContain('sk-winner-secret')
  expect(printed).not.toContain('sk-loser-secret')
  const before = await snapshot(workflowId)

  const result = await apply(source, source.files)

  expect(result.diagnostics.map((d) => d.code)).not.toContain('E_STORED_VALUE_MISSING')
  expect(result.applied).toBe(false)
  expect(result.diff.noop).toBe(true)
  expect(await snapshot(workflowId)).toEqual(before)
  expect(before.state?.blocks[loserId]?.subBlocks.apiKey?.value).toBe('sk-loser-secret')
})

check('a refusal on a legacy ~n key block points at that block, not its namesake', async () => {
  const workflowId = generateId()
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: `Source apply ${workflowId}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const fn = (id: string, name: string, code: string, locked: boolean): BlockState => ({
    id,
    type: 'function',
    name,
    position: { x: 0, y: 0 },
    subBlocks: { code: { id: 'code', type: 'code', value: code } },
    outputs: {},
    enabled: true,
    locked,
  })
  const winnerId = generateId()
  const loserId = generateId()
  // Stored blocks load in heap order; only a dotted name loses its key in every order.
  const saved = await saveWorkflowToNormalizedTables(workflowId, {
    blocks: {
      [winnerId]: fn(winnerId, 'score1', 'return 1', false),
      [loserId]: fn(loserId, 'Score.1', 'return 2', true),
    },
    edges: [],
    loops: {},
    parallels: {},
  })
  if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
  const source = await getSource(workflowId)
  const files = edit(source.files, 'return 2', 'return 3')

  const error = await expectRejected(apply(source, files), 'E_APPLY_LOCKED_BLOCK')

  const refusal = error.diagnostics.find((d) => d.code === 'E_APPLY_LOCKED_BLOCK')
  expect(refusal).toMatchObject({ blockId: loserId, blockKey: 'score1~2', file: 'workflow.ts' })
  const framed = files['workflow.ts']
    .split('\n')
    .slice((refusal?.line ?? 0) - 1, refusal?.endLine ?? 0)
    .join('\n')
  expect(framed).toContain("'score1~2'")
  expect(framed).not.toContain("'Score 1'")
})

check('a one-field edit changes exactly that stored field and keeps every id', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)
  const before = await snapshot(seeded.workflowId)

  const result = await apply(source, edit(source.files, SCORE_CODE, 'return 7'))

  expect(result.applied).toBe(true)
  expect(result.diff.blocks.modified.map((block) => block.id)).toEqual([seeded.scoreId])
  const after = await snapshot(seeded.workflowId)
  expect(after.updatedAt).toBeGreaterThan(before.updatedAt)
  expect(after.variables).toEqual(before.variables)
  expect(Object.keys(after.state?.blocks ?? {}).sort()).toEqual(
    [seeded.startId, seeded.scoreId].sort()
  )
  expect(after.state?.edges.map((e) => e.id)).toEqual([seeded.edgeId])
  expect(after.state?.blocks[seeded.startId]).toEqual(before.state?.blocks[seeded.startId])
  const beforeScore = before.state?.blocks[seeded.scoreId]
  const afterScore = after.state?.blocks[seeded.scoreId]
  expect(afterScore?.subBlocks.code?.value).toBe('return 7')
  expect(
    isEqual(
      { ...afterScore, subBlocks: { ...afterScore?.subBlocks, code: undefined } },
      { ...beforeScore, subBlocks: { ...beforeScore?.subBlocks, code: undefined } }
    )
  ).toBe(true)
  expect(result.lock.variables).toEqual(source.lock.variables)
  expect(
    Object.values(result.lock.blocks)
      .map((b) => b.id)
      .sort()
  ).toEqual(
    Object.values(source.lock.blocks)
      .map((b) => b.id)
      .sort()
  )

  const reread = await getSource(seeded.workflowId)
  expect(reread.base.fingerprint).toBe(result.base.fingerprint)
  expect(await settledAuditRows(seeded.workflowId, 1)).toHaveLength(1)
  expect(notifiedFor(seeded.workflowId)).toBe(1)
})

check('a canvas write that commits while the apply waits on the row lock is a 409', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)
  let outcome: Promise<unknown> = Promise.resolve()
  let settled = false

  await db.transaction(async (tx) => {
    const [self] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    await tx
      .select({ id: workflow.id })
      .from(workflow)
      .where(eq(workflow.id, seeded.workflowId))
      .for('update')
    outcome = runOutsideTransactionContext(() =>
      apply(source, edit(source.files, SCORE_CODE, 'return 8')).finally(() => {
        settled = true
      })
    )
    await waitForBlocked(Number(self?.pid), () => settled)
    await canvasSubBlockWrite(tx, seeded.scoreId, 'return 9')
  })

  await expect(outcome).rejects.toMatchObject({ code: 'conflict' })
  const after = await snapshot(seeded.workflowId)
  expect(after.state?.blocks[seeded.scoreId]?.subBlocks.code?.value).toBe('return 9')
})

check(
  'a canvas write the fingerprint ignores, committed under the row lock, is a 409 and is kept',
  async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    let outcome: Promise<unknown> = Promise.resolve()
    let settled = false

    await db.transaction(async (tx) => {
      const [self] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      await tx
        .select({ id: workflow.id })
        .from(workflow)
        .where(eq(workflow.id, seeded.workflowId))
        .for('update')
      outcome = runOutsideTransactionContext(() =>
        apply(source, edit(source.files, SCORE_CODE, 'return 8')).finally(() => {
          settled = true
        })
      )
      await waitForBlocked(Number(self?.pid), () => settled)
      await canvasSubBlockSet(tx, seeded.scoreId, 'triggerPath', 'kept-webhook-path')
    })

    await expect(outcome).rejects.toMatchObject({ code: 'conflict' })
    const after = await snapshot(seeded.workflowId)
    const score = after.state?.blocks[seeded.scoreId]
    expect(score?.subBlocks.triggerPath?.value).toBe('kept-webhook-path')
    expect(score?.subBlocks.code?.value).toBe(SCORE_CODE)
  }
)

check('a canvas drag committed under the row lock survives the apply', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)
  let outcome: Promise<unknown> = Promise.resolve()
  let settled = false

  await db.transaction(async (tx) => {
    const [self] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    await tx
      .select({ id: workflow.id })
      .from(workflow)
      .where(eq(workflow.id, seeded.workflowId))
      .for('update')
    outcome = runOutsideTransactionContext(() =>
      apply(source, edit(source.files, SCORE_CODE, 'return 8')).finally(() => {
        settled = true
      })
    )
    await waitForBlocked(Number(self?.pid), () => settled)
    await tx
      .update(workflowBlocks)
      .set({ updatedAt: new Date(), positionX: '777', positionY: '333' })
      .where(eq(workflowBlocks.id, seeded.scoreId))
  })

  await expect(outcome).resolves.toMatchObject({ applied: true })
  const after = await snapshot(seeded.workflowId)
  expect(after.state?.blocks[seeded.scoreId]?.position).toEqual({ x: 777, y: 333 })
  expect(after.state?.blocks[seeded.scoreId]?.subBlocks.code?.value).toBe('return 8')
})

check(
  'a canvas handle flip committed under the row lock survives the apply, like a drag',
  async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    let outcome: Promise<unknown> = Promise.resolve()
    let settled = false

    await db.transaction(async (tx) => {
      const [self] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      await tx
        .select({ id: workflow.id })
        .from(workflow)
        .where(eq(workflow.id, seeded.workflowId))
        .for('update')
      outcome = runOutsideTransactionContext(() =>
        apply(source, edit(source.files, SCORE_CODE, 'return 8')).finally(() => {
          settled = true
        })
      )
      await waitForBlocked(Number(self?.pid), () => settled)
      await tx
        .update(workflowBlocks)
        .set({ updatedAt: new Date(), horizontalHandles: false })
        .where(eq(workflowBlocks.id, seeded.scoreId))
    })

    await expect(outcome).resolves.toMatchObject({ applied: true })
    const after = await snapshot(seeded.workflowId)
    expect(after.state?.blocks[seeded.scoreId]?.horizontalHandles).toBe(false)
    expect(after.state?.blocks[seeded.scoreId]?.subBlocks.code?.value).toBe('return 8')
  }
)

check(
  'an edge row rewritten unchanged while the apply waits on the row lock is no change',
  async () => {
    const seeded = await seedWorkflow()
    const otherId = generateId()
    await db.insert(workflowBlocks).values({
      id: otherId,
      workflowId: seeded.workflowId,
      type: 'function',
      name: 'Other',
      positionX: '0',
      positionY: '240',
      subBlocks: { code: { id: 'code', type: 'code', value: 'return 0' } },
    })
    await db.insert(workflowEdges).values({
      id: generateId(),
      workflowId: seeded.workflowId,
      sourceBlockId: seeded.startId,
      targetBlockId: otherId,
    })
    const source = await getSource(seeded.workflowId)
    const [firstRead] = await db
      .select({ id: workflowEdges.id })
      .from(workflowEdges)
      .where(eq(workflowEdges.workflowId, seeded.workflowId))
    let outcome: Promise<unknown> = Promise.resolve()
    let settled = false

    await db.transaction(async (tx) => {
      const [self] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      await tx
        .select({ id: workflow.id })
        .from(workflow)
        .where(eq(workflow.id, seeded.workflowId))
        .for('update')
      outcome = runOutsideTransactionContext(() =>
        apply(source, edit(source.files, SCORE_CODE, 'return 8')).finally(() => {
          settled = true
        })
      )
      await waitForBlocked(Number(self?.pid), () => settled)
      // An in-place rewrite moves the row to the end of the heap, so the edges read reorders.
      await tx
        .update(workflowEdges)
        .set({ targetHandle: sql`${workflowEdges.targetHandle}` })
        .where(eq(workflowEdges.id, firstRead.id))
    })

    await expect(outcome).resolves.toMatchObject({ applied: true })
    const after = await snapshot(seeded.workflowId)
    expect(after.state?.blocks[seeded.scoreId]?.subBlocks.code?.value).toBe('return 8')
  }
)

check('a block added to a loop stores the loop resized by the targeted layout', async () => {
  const workflowId = generateId()
  const ids = { start: generateId(), loop: generateId(), inner: generateId() }
  const now = new Date()
  await db.insert(workflow).values({
    id: workflowId,
    userId: ownerId,
    workspaceId,
    name: `Source apply ${workflowId}`,
    lastSynced: now,
    createdAt: now,
    updatedAt: now,
  })
  const base = (id: string, type: string, name: string): BlockState => ({
    id,
    type,
    name,
    position: { x: 0, y: 0 },
    subBlocks: {},
    outputs: {},
    enabled: true,
  })
  const saved = await saveWorkflowToNormalizedTables(workflowId, {
    blocks: {
      [ids.start]: base(ids.start, 'start_trigger', 'Start'),
      [ids.loop]: {
        ...base(ids.loop, 'loop', 'Each'),
        position: { x: 400, y: 0 },
        data: { width: 100, height: 100 },
      },
      [ids.inner]: {
        ...base(ids.inner, 'function', 'Inner'),
        position: { x: 50, y: 50 },
        subBlocks: { code: { id: 'code', type: 'code', value: 'return 1' } },
        data: { parentId: ids.loop, extent: 'parent' },
      },
    },
    edges: [
      { id: generateId(), source: ids.start, target: ids.loop },
      {
        id: generateId(),
        source: ids.loop,
        target: ids.inner,
        sourceHandle: 'loop-start-source',
      },
    ],
    loops: {},
    parallels: {},
  })
  if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
  const source = await getSource(workflowId)
  const innerIdent = source.lock.blocks.inner.ident
  const workflowFile = source.files['workflow.ts']
  const innerLine = new RegExp(`\\n(\\s*)const ${innerIdent} = [^\\n]*\\n`)
  expect(workflowFile).toMatch(innerLine)

  const result = await apply(source, {
    ...source.files,
    'workflow.ts': workflowFile.replace(innerLine, (line, indent: string) => {
      const extra = line
        .trim()
        .replace(`const ${innerIdent} =`, 'const extra =')
        .replace("'Inner'", "'Extra'")
      return `${line}${indent}${extra}\n${indent}${innerIdent}.to(extra)\n`
    }),
  })

  expect(result.applied).toBe(true)
  const after = await snapshot(workflowId)
  const extraId = result.mintedIds.extra
  expect(after.state?.blocks[extraId]?.data?.parentId).toBe(ids.loop)
  const loop = after.state?.blocks[ids.loop]
  expect(loop?.data?.width).toBeGreaterThanOrEqual(CONTAINER_DIMENSIONS.DEFAULT_WIDTH)
  expect(loop?.data?.height).toBeGreaterThanOrEqual(CONTAINER_DIMENSIONS.DEFAULT_HEIGHT)
})

check('a block lock toggled between get and apply is a 409', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)
  await db
    .update(workflowBlocks)
    .set({ updatedAt: new Date(), locked: true })
    .where(eq(workflowBlocks.id, seeded.startId))

  await expect(apply(source, edit(source.files, SCORE_CODE, 'return 10'))).rejects.toMatchObject({
    code: 'conflict',
    currentFingerprint: expect.stringMatching(/^sf1:/),
  })
})

check('editing a locked block is refused with diagnostics and writes nothing', async () => {
  const seeded = await seedWorkflow()
  await db
    .update(workflowBlocks)
    .set({ updatedAt: new Date(), locked: true })
    .where(eq(workflowBlocks.id, seeded.scoreId))
  const source = await getSource(seeded.workflowId)
  const before = await snapshot(seeded.workflowId)

  const error = await expectRejected(
    apply(source, edit(source.files, SCORE_CODE, 'return 11')),
    'E_APPLY_LOCKED_BLOCK'
  )

  expect(error.code).toBe('validation')
  expect(error.diagnostics.find((d) => d.code === 'E_APPLY_LOCKED_BLOCK')?.blockId).toBe(
    seeded.scoreId
  )
  expect(await snapshot(seeded.workflowId)).toEqual(before)
  expect(await settledAuditRows(seeded.workflowId, 0)).toHaveLength(0)
})

check('a canvas drag between get and apply survives an edit', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)
  await db
    .update(workflowBlocks)
    .set({ updatedAt: new Date(), positionX: '999', positionY: '555' })
    .where(eq(workflowBlocks.id, seeded.scoreId))

  const result = await apply(source, edit(source.files, SCORE_CODE, 'return 12'))

  expect(result.applied).toBe(true)
  const after = await snapshot(seeded.workflowId)
  expect(after.state?.blocks[seeded.scoreId]?.position).toEqual({ x: 999, y: 555 })
  expect(after.state?.blocks[seeded.startId]?.position).toEqual({ x: 0, y: 0 })
})

check('a rename keeps the block id, so a webhook row bound to it stays valid', async () => {
  const seeded = await seedWorkflow()
  const webhookId = generateId()
  await db.insert(webhook).values({
    id: webhookId,
    workflowId: seeded.workflowId,
    blockId: seeded.scoreId,
    path: `source-apply-${webhookId}`,
  })
  const source = await getSource(seeded.workflowId)
  const workflowFile = source.files['workflow.ts']
  expect(workflowFile.split("'Score'")).toHaveLength(2)

  const result = await apply(source, {
    ...source.files,
    'workflow.ts': workflowFile.replace("'Score'", "'Scorer'"),
  })

  expect(result.applied).toBe(true)
  expect(result.diff.blocks.renamed).toEqual([{ id: seeded.scoreId, from: 'score', to: 'scorer' }])
  const after = await snapshot(seeded.workflowId)
  expect(after.state?.blocks[seeded.scoreId]?.name).toBe('Scorer')
  const [row] = await db
    .select({ blockId: webhook.blockId })
    .from(webhook)
    .where(eq(webhook.id, webhookId))
  expect(after.state?.blocks[row.blockId ?? '']).toBeDefined()
})

check(
  'an apply stores its idents, order and comments in source meta, and the next get prints them',
  async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    const scoreIdent = source.lock.blocks.score.ident
    const renamed = source.files['workflow.ts']
      .replace(new RegExp(`(?<![\\w/])${scoreIdent}(?![\\w]|\\.js)`, 'g'), 'scoring')
      .replace(/(\n\s*)const scoring = /, '$1// kept across reads$1const scoring = ')

    const result = await apply(source, { ...source.files, 'workflow.ts': renamed })

    expect(result.lock.blocks.score.ident).toBe('scoring')
    const [row] = await db
      .select({ meta: workflowSourceMeta.meta })
      .from(workflowSourceMeta)
      .where(eq(workflowSourceMeta.workflowId, seeded.workflowId))
    expect(row.meta).toMatchObject({ version: 1, idents: { [seeded.scoreId]: 'scoring' } })
    const again = await getSource(seeded.workflowId)
    expect(again.lock.blocks.score.ident).toBe('scoring')
    expect(again.files['workflow.ts']).toContain('const scoring = ')
    expect(again.files['workflow.ts']).toContain('// kept across reads')
    expect(again.base.fingerprint).toBe(result.base.fingerprint)
  }
)

check('a workspace API key is refused before anything is read', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)

  await expect(
    withPermissionGroupScope(() =>
      applyWorkflowSource.execute({
        principal: createWorkspaceApiKeyPrincipal({ workspaceId, keyId: generateId() }),
        input: {
          workflowId: seeded.workflowId,
          files: source.files,
          lock: source.lock,
          base: source.base,
        },
      })
    )
  ).rejects.toMatchObject({ code: 'forbidden' })
})

check('a dry run reports the outcome and never writes', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)
  const before = await snapshot(seeded.workflowId)

  const result = await apply(source, edit(source.files, SCORE_CODE, 'return 13'), {
    dryRun: true,
  })

  expect(result.dryRun).toBe(true)
  expect(result.applied).toBe(false)
  expect(result.diff.blocks.modified.map((block) => block.id)).toEqual([seeded.scoreId])
  expect(result.base.fingerprint).not.toBe(source.base.fingerprint)
  expect(await snapshot(seeded.workflowId)).toEqual(before)
  expect(await settledAuditRows(seeded.workflowId, 0)).toHaveLength(0)
  expect(notifiedFor(seeded.workflowId)).toBe(0)
})

check('a dry run with a compile error answers with line-pinned diagnostics', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)

  const result = await apply(
    source,
    { ...source.files, 'workflow.ts': `${source.files['workflow.ts']}\nconst = \n` },
    { dryRun: true }
  )

  const error = result.diagnostics.find((d) => d.severity === 'error')
  expect(error?.file).toBe('workflow.ts')
  expect(error?.line).toBeGreaterThan(1)
  expect(result.applied).toBe(false)
  expect(result.diff.noop).toBe(false)
})

check(
  "a responding child's result.<key> is a warning naming result.data.<key>, not a refusal",
  async () => {
    const childId = generateId()
    const childStartId = generateId()
    const replyId = generateId()
    const now = new Date()
    await db.insert(workflow).values({
      id: childId,
      userId: ownerId,
      workspaceId,
      name: `Responder ${childId}`,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
    const child = await saveWorkflowToNormalizedTables(childId, {
      blocks: {
        [childStartId]: {
          id: childStartId,
          type: 'start_trigger',
          name: 'Start',
          position: { x: 0, y: 0 },
          subBlocks: {},
          outputs: {},
          enabled: true,
        },
        [replyId]: {
          id: replyId,
          type: 'response',
          name: 'Reply',
          position: { x: 400, y: 0 },
          subBlocks: {},
          outputs: {},
          enabled: true,
        },
      },
      edges: [{ id: generateId(), source: childStartId, target: replyId }],
      loops: {},
      parallels: {},
    })
    if (!child.success) throw new Error(`Seeding the child failed: ${child.error}`)
    const seeded = await seedWorkflow()
    const callId = generateId()
    const stored = await loadWorkflowFromNormalizedTables(seeded.workflowId)
    if (!stored) throw new Error('The seeded workflow did not load')
    const saved = await saveWorkflowToNormalizedTables(seeded.workflowId, {
      ...stored,
      blocks: {
        ...stored.blocks,
        [callId]: {
          id: callId,
          type: 'workflow_input',
          name: 'Call',
          position: { x: 200, y: 40 },
          subBlocks: {
            workflowId: { id: 'workflowId', type: 'workflow-selector', value: childId },
          },
          outputs: {},
          enabled: true,
        },
      },
      edges: [
        { id: generateId(), source: seeded.startId, target: callId },
        { id: seeded.edgeId, source: callId, target: seeded.scoreId },
      ],
    })
    if (!saved.success) throw new Error(`Adding the call failed: ${saved.error}`)
    const source = await getSource(seeded.workflowId)

    const result = await apply(
      source,
      edit(source.files, SCORE_CODE, 'return $ref.call.result.mobile'),
      {
        dryRun: true,
      }
    )

    expect(result.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
    expect(result.diagnostics).toContainEqual(
      expect.objectContaining({
        code: 'W_APPLY_LINT',
        blockKey: 'score',
        message: expect.stringContaining('Did you mean <call.result.data.mobile>?'),
      })
    )
  }
)

check('a new block of an unknown type is one error, at its source line', async () => {
  const seeded = await seedWorkflow()
  const source = await getSource(seeded.workflowId)
  const added = edit(
    source.files,
    '  start.to(score)',
    "  const ghost = block('qa_nonexistent_type', 'Ghost', {})\n  start.to(score)\n  score.to(ghost)"
  )
  const files = {
    ...added,
    'workflow.ts': added['workflow.ts'].replace(/import \{ /, 'import { block, '),
  }

  const result = await apply(source, files, { dryRun: true })

  const errors = result.diagnostics.filter((d) => d.severity === 'error')
  expect(errors.map((d) => d.code)).toEqual(['E_APPLY_INVALID_BLOCK_TYPE'])
  const ghostLine =
    files['workflow.ts']
      .split('\n')
      .findIndex((line) => line.includes("block('qa_nonexistent_type'")) + 1
  expect(ghostLine).toBeGreaterThan(0)
  expect(errors[0]).toMatchObject({ file: 'workflow.ts', line: ghostLine, blockKey: 'ghost' })
  expect(errors[0]?.message).toContain('qa_nonexistent_type')
  expect(result.applied).toBe(false)
})
