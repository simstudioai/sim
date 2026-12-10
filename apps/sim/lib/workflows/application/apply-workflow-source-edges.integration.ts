/** `applyWorkflowSource` against real PostgreSQL: identity and row-lock edges, iteration scope, variables and dropped edges. */
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  chat,
  webhook,
  workflow,
  workflowBlocks,
  workflowDeploymentVersion,
  workflowEdges,
  workflowSchedule,
  workflowSourceMeta,
} from '@sim/db/schema'
import { createPersonalApiKeyPrincipal } from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock, posthogServerMockFns } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { compareStrings } from '@sim/utils/string'
import { saveWorkflowToNormalizedTables } from '@sim/workflow-persistence/save'
import type { BlockState } from '@sim/workflow-types/workflow'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import {
  type ApplyWorkflowSourceInput,
  applyWorkflowSource,
  createWorkflowFromSource,
} from '@/lib/workflows/application/apply-workflow-source'
import type { ReadWorkflowSourceResult } from '@/lib/workflows/application/apply-workflow-source.test-helpers'
import {
  apply,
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
import { workflowSourceUpdate } from '@/lib/workflows/application/source-pipeline'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

registerSourceApplyFixture(
  'WORKFLOW_SOURCE_APPLY_EDGES_REPORT_PATH',
  'workflow-source-apply-edges.json'
)

/**
 * Edge cases of the write itself (polish phase E2): the base names its workflow, the workflow lock
 * and the source-meta-only write are re-checked under the row lock, a removed block with a live
 * deployment warns, and refusals reach analytics.
 */
describe('apply edges: identity, row lock, live triggers', () => {
  /** Renames the Score block's ident: a graph no-op that changes only source meta. */
  function renameScoreIdent(source: ReadWorkflowSourceResult): Record<string, string> {
    const ident = source.lock.blocks.score.ident
    return {
      ...source.files,
      'workflow.ts': source.files['workflow.ts'].replace(
        new RegExp(`(?<![\\w/])${ident}(?![\\w]|\\.js)`, 'g'),
        'scoring'
      ),
    }
  }

  /** Drops the Score block: every line naming its ident, and its function file. */
  function deleteScore(source: ReadWorkflowSourceResult): Record<string, string> {
    const ident = source.lock.blocks.score.ident
    const mentions = new RegExp(`(?<![\\w/])${ident}(?![\\w])`)
    const files = Object.fromEntries(
      Object.entries(source.files).filter(([path]) => !path.startsWith('functions/'))
    )
    return {
      ...files,
      'workflow.ts': source.files['workflow.ts']
        .split('\n')
        .filter((line) => !mentions.test(line))
        .join('\n'),
    }
  }

  async function storedSourceMeta(workflowId: string) {
    const [row] = await db
      .select({ meta: workflowSourceMeta.meta })
      .from(workflowSourceMeta)
      .where(eq(workflowSourceMeta.workflowId, workflowId))
    return row?.meta ?? null
  }

  check('a base read from another workflow is refused with 400 and writes nothing', async () => {
    const [target, other] = await Promise.all([seedWorkflow(), seedWorkflow()])
    const otherSource = await getSource(other.workflowId)
    const before = await snapshot(target.workflowId)

    const error = await expectRejected(
      apply(
        { ...otherSource, workflowId: target.workflowId },
        edit(otherSource.files, SCORE_CODE, 'return 20')
      ),
      'E_APPLY_WORKFLOW_MISMATCH'
    )

    expect(error.code).toBe('validation')
    expect(await snapshot(target.workflowId)).toEqual(before)
    expect(await settledAuditRows(target.workflowId, 0)).toHaveLength(0)
  })

  check('a workflow locked while the apply waits on the row lock refuses it with 423', async () => {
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
        apply(source, edit(source.files, SCORE_CODE, 'return 21')).finally(() => {
          settled = true
        })
      )
      await waitForBlocked(Number(self?.pid), () => settled)
      await tx.update(workflow).set({ locked: true }).where(eq(workflow.id, seeded.workflowId))
    })

    await expect(outcome).rejects.toMatchObject({ code: 'locked' })
    const after = await snapshot(seeded.workflowId)
    expect(after.state?.blocks[seeded.scoreId]?.subBlocks.code?.value).toBe(SCORE_CODE)
  })

  check(
    'a source-meta-only apply queues on the row lock and refuses a draft that moved meanwhile',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const metaBefore = await storedSourceMeta(seeded.workflowId)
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
          apply(source, renameScoreIdent(source)).finally(() => {
            settled = true
          })
        )
        await waitForBlocked(Number(self?.pid), () => settled)
        await canvasSubBlockWrite(tx, seeded.scoreId, 'return 22')
      })

      await expect(outcome).rejects.toMatchObject({ code: 'conflict' })
      expect(await storedSourceMeta(seeded.workflowId)).toEqual(metaBefore)
    }
  )

  check('a source-meta-only apply stores the meta and notifies open Code tabs', async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    const before = await snapshot(seeded.workflowId)

    const result = await apply(source, renameScoreIdent(source))

    expect(result.applied).toBe(false)
    expect(result.lock.blocks.score.ident).toBe('scoring')
    expect(await storedSourceMeta(seeded.workflowId)).toMatchObject({
      idents: { [seeded.scoreId]: 'scoring' },
    })
    expect(await snapshot(seeded.workflowId)).toEqual(before)
    expect(notifiedFor(seeded.workflowId)).toBe(1)
    expect(await settledAuditRows(seeded.workflowId, 0)).toHaveLength(0)
  })

  check(
    'deleting a block the live deployment serves warns with its webhook, schedule and chat output',
    async () => {
      const seeded = await seedWorkflow()
      const versionId = generateId()
      await db.insert(workflowDeploymentVersion).values({
        id: versionId,
        workflowId: seeded.workflowId,
        version: 1,
        state: {},
        isActive: true,
      })
      await db.insert(webhook).values({
        id: generateId(),
        workflowId: seeded.workflowId,
        deploymentVersionId: versionId,
        blockId: seeded.scoreId,
        path: `source-live-${generateId()}`,
      })
      await db.insert(workflowSchedule).values({
        id: generateId(),
        workflowId: seeded.workflowId,
        deploymentVersionId: versionId,
        blockId: seeded.scoreId,
        triggerType: 'schedule',
      })
      await db.insert(chat).values({
        id: generateId(),
        workflowId: seeded.workflowId,
        userId: ownerId,
        identifier: `source-live-${generateId()}`,
        title: 'Live chat',
        outputConfigs: [{ blockId: seeded.scoreId, path: 'result' }],
      })
      const source = await getSource(seeded.workflowId)

      const result = await apply(source, deleteScore(source), { allowDelete: true })

      expect(result.applied).toBe(true)
      expect(result.diff.blocks.removed.map((block) => block.id)).toEqual([seeded.scoreId])
      const warning = result.diagnostics.find((d) => d.code === 'W_APPLY_TRIGGER_REMOVED')
      expect(warning).toMatchObject({ severity: 'warning', blockId: seeded.scoreId })
      expect(warning?.message).toContain('webhook, schedule, chat output')
      expect(warning?.message).toContain('only the draft')
    }
  )

  check('the same delete with no active deployment carries no live-trigger warning', async () => {
    const seeded = await seedWorkflow()
    await db.insert(webhook).values({
      id: generateId(),
      workflowId: seeded.workflowId,
      blockId: seeded.scoreId,
      path: `source-draft-${generateId()}`,
    })
    const source = await getSource(seeded.workflowId)

    const result = await apply(source, deleteScore(source), { allowDelete: true })

    expect(result.applied).toBe(true)
    expect(result.diagnostics.map((d) => d.code)).not.toContain('W_APPLY_TRIGGER_REMOVED')
  })

  check('a stale apply by a personal key is recorded as a refused apply', async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    await db
      .update(workflowBlocks)
      .set({ updatedAt: new Date(), locked: true })
      .where(eq(workflowBlocks.id, seeded.startId))

    await expect(
      withPermissionGroupScope(() =>
        applyWorkflowSource.execute({
          principal: createPersonalApiKeyPrincipal({ userId: ownerId, keyId: generateId() }),
          input: {
            workflowId: seeded.workflowId,
            files: edit(source.files, SCORE_CODE, 'return 23'),
            lock: source.lock,
            base: source.base,
            provenance: { client: 'cli' },
          },
        })
      )
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(posthogServerMockFns.mockCaptureServerEvent).toHaveBeenCalledWith(
      ownerId,
      'workflow_source_applied',
      expect.objectContaining({
        workflow_id: seeded.workflowId,
        source: 'cli',
        ok: false,
        error_kind: 'stale',
      }),
      { groups: { workspace: workspaceId } }
    )
  })
  check(
    'a plan (a workspace plan or dry run) of a locked workflow records nothing; its commit records the refusal',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      await db.update(workflow).set({ locked: true }).where(eq(workflow.id, seeded.workflowId))
      const run = (extra: Partial<ApplyWorkflowSourceInput>) =>
        withPermissionGroupScope(() =>
          applyWorkflowSource.execute({
            principal: createPersonalApiKeyPrincipal({ userId: ownerId, keyId: generateId() }),
            input: {
              workflowId: seeded.workflowId,
              files: edit(source.files, SCORE_CODE, 'return 24'),
              lock: source.lock,
              base: source.base,
              provenance: { client: 'cli' },
              ...extra,
            },
          })
        )
      const recorded = () =>
        posthogServerMockFns.mockCaptureServerEvent.mock.calls.filter(
          ([, , properties]) =>
            isRecordLike(properties) && properties.workflow_id === seeded.workflowId
        )

      await expect(
        withPermissionGroupScope(() =>
          workflowSourceUpdate.plan.execute({
            principal: createPersonalApiKeyPrincipal({ userId: ownerId, keyId: generateId() }),
            input: {
              workflowId: seeded.workflowId,
              files: edit(source.files, SCORE_CODE, 'return 24'),
              lock: source.lock,
              base: source.base,
              allowDelete: false,
              pendingResources: [],
              loads: {},
            },
          })
        )
      ).rejects.toMatchObject({ code: 'locked' })
      expect(recorded()).toEqual([])

      await expect(run({})).rejects.toMatchObject({ code: 'locked' })
      expect(recorded().map(([, event, properties]) => [event, properties])).toEqual([
        ['workflow_source_applied', expect.objectContaining({ ok: false, error_kind: 'locked' })],
      ])
    }
  )
})

describe('iteration references outside their container', () => {
  const LOOP_SOURCE = `// @sim-sdk 1
import { fn, js, loop, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Each item', {}, () => {
  const start = trigger.start('Start', { inputFormat: { items: 'array' } })
  const each = loop.forEach('Each Item', { collection: start.items }, (item) => {
    const echo = fn('Echo', { code: js\`return \${item.index}\` })
    item.to(echo)
  })
  const after = fn('After', { code: 'return 1' })
  start.to(each)
  each.to(after)
})
`

  function create(source: string) {
    return withPermissionGroupScope(() =>
      createWorkflowFromSource.execute({
        principal,
        input: {
          workspaceId,
          name: `Source scope ${generateId()}`,
          files: { 'workflow.ts': source },
        },
      })
    )
  }

  check('a new block reading a loop index from after the loop is refused', async () => {
    const source = LOOP_SOURCE.replace(
      "fn('After', { code: 'return 1' })",
      `fn('After', { code: js\`return \${each.index}\` })`
    )
    await expectRejected(create(source), 'E_APPLY_REF_OUT_OF_SCOPE')
  })

  check('moving a block that reads <loop.index> out of its loop is refused', async () => {
    const created = await create(LOOP_SOURCE)
    expect(created.applied).toBe(true)
    const moved = LOOP_SOURCE.replace(
      `    const echo = fn('Echo', { code: js\`return \${item.index}\` })\n    item.to(echo)\n`,
      ''
    ).replace(
      '  start.to(each)\n',
      "  const echo = fn('Echo', { code: 'return <loop.index>' })\n  after.to(echo)\n  start.to(each)\n"
    )
    expect(moved).not.toContain('item.to(echo)')

    const dryRun = await apply(created, { 'workflow.ts': moved }, { dryRun: true })

    expect(
      dryRun.diagnostics
        .filter((d) => d.severity === 'error')
        .map((d) => ({ code: d.code, blockKey: d.blockKey }))
    ).toEqual([{ code: 'E_APPLY_REF_OUT_OF_SCOPE', blockKey: 'echo' }])
  })

  check(
    'a stored block that already reads <loop.index> outside a loop stays a warning',
    async () => {
      const workflowId = generateId()
      const now = new Date()
      await db.insert(workflow).values({
        id: workflowId,
        userId: ownerId,
        workspaceId,
        name: `Source scope ${workflowId}`,
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      })
      const block = (name: string, type: string, code?: string): BlockState => ({
        id: generateId(),
        type,
        name,
        position: { x: 0, y: 0 },
        subBlocks: code === undefined ? {} : { code: { id: 'code', type: 'code', value: code } },
        outputs: {},
        enabled: true,
      })
      const start = block('Start', 'start_trigger')
      const stray = block('Stray', 'function', 'return <loop.index>')
      const tail = block('Tail', 'function', 'return 1')
      const saved = await saveWorkflowToNormalizedTables(workflowId, {
        blocks: { [start.id]: start, [stray.id]: stray, [tail.id]: tail },
        edges: [
          { id: generateId(), source: start.id, target: stray.id },
          { id: generateId(), source: stray.id, target: tail.id },
        ],
        loops: {},
        parallels: {},
      })
      if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
      const source = await getSource(workflowId)

      const result = await apply(source, edit(source.files, "fn('Tail'", "fn('Last'"))

      expect(result.applied).toBe(true)
      expect(
        result.diagnostics
          .filter((d) => d.code.includes('OUT_OF_SCOPE') || d.code.endsWith('_LINT'))
          .map((d) => ({ code: d.code, severity: d.severity, blockKey: d.blockKey }))
      ).toEqual([{ code: 'W_REF_OUT_OF_SCOPE', severity: 'warning', blockKey: 'stray' }])
    }
  )
})

describe('workflow variables in source', () => {
  /** `workflow.ts` with its `variables` option replaced by `variables` (source text). */
  function withVariables(files: Record<string, string>, variables: string): Record<string, string> {
    const entry = files['workflow.ts']
    const edited = entry.replace(/variables: \{[^}]*\{[^}]*\}[^}]*\}/, `variables: ${variables}`)
    expect(edited, 'the source declares its variables').not.toBe(entry)
    return { ...files, 'workflow.ts': edited }
  }

  check('a variable renamed to a key of the same type keeps its id', async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)

    const result = await apply(
      source,
      withVariables(source.files, "{ limit: { type: 'number', value: 3 } }")
    )

    expect(result.applied).toBe(true)
    expect(result.diff.variables).toMatchObject({
      added: [],
      removed: [],
      renamed: [{ from: 'threshold', to: 'limit' }],
    })
    const [row] = await db
      .select({ variables: workflow.variables })
      .from(workflow)
      .where(eq(workflow.id, seeded.workflowId))
    expect(Object.keys(row.variables as Record<string, unknown>)).toEqual([seeded.variableId])
    const [audit] = await settledAuditRows(seeded.workflowId, 1)
    expect(audit?.metadata).toMatchObject({ variablesChanged: 1 })
  })

  check(
    'an unrelated variable of the same type replacing one is a delete, refused without allowDelete',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const files = withVariables(source.files, "{ retries: { type: 'number', value: 5 } }")

      const error = await expectRejected(apply(source, files), 'E_APPLY_VARIABLE_DELETE')
      expect(error.diagnostics.find((d) => d.code === 'E_APPLY_VARIABLE_DELETE')?.hint).toMatch(
        /If retries renames threshold, .* second apply, .* --allow-delete/
      )
      const allowed = await apply(source, files, { allowDelete: true, dryRun: true })
      expect(allowed.diff.variables).toMatchObject({
        added: ['retries'],
        removed: ['threshold'],
        renamed: [],
      })
    }
  )

  check(
    'two variables renamed in one apply are refused with a hint to rename them one apply at a time',
    async () => {
      const seeded = await seedWorkflow()
      const first = await getSource(seeded.workflowId)
      const added = await apply(
        first,
        withVariables(
          first.files,
          "{ threshold: { type: 'number', value: 3 }, limit: { type: 'string', value: 'x' } }"
        )
      )
      expect(added.applied).toBe(true)
      const source = await getSource(seeded.workflowId)
      const entry = source.files['workflow.ts']
      const renamed = entry.replace('threshold:', 'ceiling:').replace('limit:', 'cap:')
      expect(renamed, 'the source declares both variables').not.toBe(entry)

      const error = await expectRejected(
        apply(source, { ...source.files, 'workflow.ts': renamed }),
        'E_APPLY_VARIABLE_DELETE'
      )
      expect(error.diagnostics.find((d) => d.code === 'E_APPLY_VARIABLE_DELETE')?.hint).toMatch(
        /rename them one apply at a time/
      )
    }
  )

  check('deleting a variable is refused without allowDelete, like deleting a block', async () => {
    const seeded = await seedWorkflow()
    const source = await getSource(seeded.workflowId)
    const files = withVariables(source.files, '{}')
    const before = await snapshot(seeded.workflowId)

    const error = await expectRejected(apply(source, files), 'E_APPLY_VARIABLE_DELETE')

    expect(error.diagnostics.find((d) => d.code === 'E_APPLY_VARIABLE_DELETE')?.message).toContain(
      'threshold'
    )
    expect(await snapshot(seeded.workflowId)).toEqual(before)
    const allowed = await apply(source, files, { allowDelete: true })
    expect(allowed.applied).toBe(true)
    expect(allowed.diff.variables.removed).toEqual(['threshold'])
  })
})

describe('stored edges every save drops', () => {
  /**
   * Seeds the fixture workflow plus a stored edge from Score into the Start trigger, which every
   * save drops (`validateEdges`), with Start locked so a gate that judged the edge's absence as a
   * removal would refuse.
   */
  async function seedEdgeIntoLockedTrigger() {
    const seeded = await seedWorkflow()
    const droppedId = generateId()
    await db.insert(workflowEdges).values({
      id: droppedId,
      workflowId: seeded.workflowId,
      sourceBlockId: seeded.scoreId,
      targetBlockId: seeded.startId,
      sourceHandle: 'source',
      targetHandle: 'target',
    })
    await db
      .update(workflowBlocks)
      .set({ updatedAt: new Date(), locked: true })
      .where(eq(workflowBlocks.id, seeded.startId))
    return { ...seeded, droppedId }
  }

  async function storedEdgeIds(workflowId: string): Promise<string[]> {
    const rows = await db
      .select({ id: workflowEdges.id })
      .from(workflowEdges)
      .where(eq(workflowEdges.workflowId, workflowId))
    return rows.map((row) => row.id).sort(compareStrings)
  }

  check(
    'get leaves an edge into a trigger out with a warning, and applying it unchanged is a no-op',
    async () => {
      const seeded = await seedEdgeIntoLockedTrigger()
      const source = await getSource(seeded.workflowId)
      expect(source.diagnostics.map((d) => d.code)).toContain('W_CANON_EDGE_DROPPED')
      const before = await snapshot(seeded.workflowId)

      const result = await apply(source, source.files)

      expect(result.applied).toBe(false)
      expect(result.diff.noop).toBe(true)
      expect(await snapshot(seeded.workflowId)).toEqual(before)
      expect(await storedEdgeIds(seeded.workflowId)).toContain(seeded.droppedId)
    }
  )

  check(
    'moving a block out of a loop does not bring back its dropped edge into a locked block',
    async () => {
      const workflowId = generateId()
      const ids = {
        start: generateId(),
        loop: generateId(),
        child: generateId(),
        target: generateId(),
        dropped: generateId(),
      }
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
      const block = (id: string, type: string, name: string, extra: Partial<BlockState> = {}) =>
        ({
          id,
          type,
          name,
          position: { x: 0, y: 0 },
          subBlocks: {},
          outputs: {},
          enabled: true,
          ...extra,
        }) as BlockState
      const saved = await saveWorkflowToNormalizedTables(workflowId, {
        blocks: {
          [ids.start]: block(ids.start, 'start_trigger', 'Start'),
          [ids.loop]: block(ids.loop, 'loop', 'Repeat', { data: { loopType: 'for', count: 2 } }),
          [ids.child]: block(ids.child, 'function', 'Child', {
            subBlocks: { code: { id: 'code', type: 'code', value: 'return 1' } },
            data: { parentId: ids.loop, extent: 'parent' },
          }),
          [ids.target]: block(ids.target, 'function', 'Target', {
            subBlocks: { code: { id: 'code', type: 'code', value: 'return 2' } },
            locked: true,
          }),
        },
        edges: [
          { id: generateId(), source: ids.start, target: ids.loop },
          {
            id: generateId(),
            source: ids.loop,
            target: ids.child,
            sourceHandle: 'loop-start-source',
          },
          { id: ids.dropped, source: ids.child, target: ids.target },
        ],
        loops: {},
        parallels: {},
      })
      if (!saved.success) throw new Error(`Seeding the workflow failed: ${saved.error}`)
      const source = await getSource(workflowId)
      expect(source.diagnostics.map((d) => d.code)).toContain('W_CANON_EDGE_DROPPED')
      const entry = source.files['workflow.ts']
      const child = entry.match(/^ +const (\w+) = fn\('Child'.*\n/m)
      if (!child) throw new Error(`The source declares no Child block:\n${entry}`)
      const moved = entry
        .replace(child[0], '')
        .replace(new RegExp(`^ +\\w+\\.to\\(${child[1]}\\)\\n`, 'm'), '')
        .replace(/^}\)\s*$/m, `${child[0].trim()}\n})\n`)

      const result = await apply(source, { ...source.files, 'workflow.ts': moved })

      expect(result.applied).toBe(true)
      expect(await storedEdgeIds(workflowId)).not.toContain(ids.dropped)
    }
  )

  check('an apply that writes removes such an edge and counts it as removed', async () => {
    const seeded = await seedEdgeIntoLockedTrigger()
    const source = await getSource(seeded.workflowId)

    const result = await apply(source, edit(source.files, SCORE_CODE, 'return 7'))

    expect(result.applied).toBe(true)
    expect(result.diff.edges).toEqual({ added: 0, removed: 1 })
    expect(result.diagnostics.map((d) => d.code)).toContain('W_CANON_EDGE_DROPPED')
    expect(await storedEdgeIds(seeded.workflowId)).toEqual([seeded.edgeId])
  })
})
