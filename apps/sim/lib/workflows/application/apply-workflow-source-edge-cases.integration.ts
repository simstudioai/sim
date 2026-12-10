/** `applyWorkflowSource` against real PostgreSQL: the first half of the source apply edge cases. */
import type { Principal } from '@sim/auth/principal'
import { db, runOutsideTransactionContext } from '@sim/db'
import { workflow, workflowBlocks } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { compareStrings } from '@sim/utils/string'
import { eq, sql } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import { createTableUseCase } from '@/lib/table/application/tables'
import { createWorkflowFromSource } from '@/lib/workflows/application/apply-workflow-source'
import type { ReadWorkflowSourceResult } from '@/lib/workflows/application/apply-workflow-source.test-helpers'
import {
  apply,
  check,
  edit,
  expectRejected,
  getInlineSource,
  getSource,
  notifiedFor,
  ownerId,
  positionOf,
  principal,
  registerSourceApplyFixture,
  SCORE_CODE,
  seedBlock,
  seedGraph,
  seedWorkflow,
  settledAuditRows,
  snapshot,
  storedName,
  waitForBlocked,
  workspaceId,
} from '@/lib/workflows/application/apply-workflow-source.test-helpers'
import { WorkflowSourceRejectedError } from '@/lib/workflows/application/source-error'
import {
  type PendingResource,
  PlanBindingError,
  type PlannedSource,
  workflowSourceUpdate,
} from '@/lib/workflows/application/source-pipeline'
import { updateWorkflow } from '@/lib/workflows/application/update-workflow'
import { claimResourceKey } from '@/lib/workspaces/resource-keys'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

registerSourceApplyFixture(
  'WORKFLOW_SOURCE_APPLY_EDGE_CASES_REPORT_PATH',
  'workflow-source-apply-edge-cases.json'
)

/**
 * Edge cases the apply handles. Each case names the bug it catches; the shared helpers live in
 * `apply-workflow-source.test-helpers.ts`.
 */
describe('source apply edge cases', () => {
  check(
    'a canvas drag between get and apply leaves an unchanged source a no-op that writes nothing',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      await db
        .update(workflowBlocks)
        .set({ updatedAt: new Date(), positionX: '640', positionY: '320' })
        .where(eq(workflowBlocks.id, seeded.scoreId))
      const before = await snapshot(seeded.workflowId)

      const result = await apply(source, source.files)

      expect(result.applied).toBe(false)
      expect(result.diff.noop).toBe(true)
      expect(await snapshot(seeded.workflowId)).toEqual(before)
      expect(before.state?.blocks[seeded.scoreId]?.position).toEqual({ x: 640, y: 320 })
      expect(await settledAuditRows(seeded.workflowId, 0)).toHaveLength(0)
      expect(notifiedFor(seeded.workflowId)).toBe(0)
    }
  )

  check('an invalid value on a changed field refuses the apply and writes nothing', async () => {
    const start = seedBlock('start_trigger', 'Start')
    const score = seedBlock('function', 'Score', { code: ['code', 'return 1'] })
    const workflowId = await seedGraph([start, score])
    const source = await getInlineSource(workflowId)
    const before = await snapshot(workflowId)

    const error = await expectRejected(
      apply(source, edit(source.files, 'language: null', "language: 'cobol'")),
      'E_APPLY_INVALID_SUBBLOCK_FIELD'
    )

    const refusals = error.diagnostics.filter((d) => d.code === 'E_APPLY_INVALID_SUBBLOCK_FIELD')
    expect(refusals).toHaveLength(1)
    expect(refusals[0]).toMatchObject({ blockId: score.id, param: 'language' })
    expect(error.diagnostics.map((d) => d.code)).not.toContain('W_UNKNOWN_OPTION')
    expect(await snapshot(workflowId)).toEqual(before)
  })

  check(
    'an edited block keeps a value outside its options the stored block already holds',
    async () => {
      const start = seedBlock('start_trigger', 'Start')
      const score = seedBlock('function', 'Score', {
        code: ['code', 'return 1'],
        language: ['dropdown', 'cobol'],
      })
      const workflowId = await seedGraph([start, score])
      const source = await getInlineSource(workflowId)

      const result = await apply(source, edit(source.files, 'return 1', 'return 2'))

      expect(result.applied).toBe(true)
      const stored = (await snapshot(workflowId)).state?.blocks[score.id]
      expect(stored?.subBlocks.code?.value).toBe('return 2')
      expect(stored?.subBlocks.language?.value).toBe('cobol')
    }
  )

  check(
    "an edited block's stored out-of-options value written bare again is not refused: the edit does not set that field",
    async () => {
      const start = seedBlock('start_trigger', 'Start')
      const score = seedBlock('function', 'Score', {
        code: ['code', 'return 1'],
        language: ['dropdown', 'cobol'],
      })
      const workflowId = await seedGraph([start, score])
      const source = await getInlineSource(workflowId)

      const result = await apply(
        source,
        edit(
          edit(source.files, "language: raw('cobol')", "language: 'cobol'"),
          'return 1',
          'return 2'
        )
      )

      expect(result.applied).toBe(true)
      expect(result.diagnostics.map((d) => d.code)).not.toContain('E_APPLY_INVALID_SUBBLOCK_FIELD')
      const after = await snapshot(workflowId)
      expect(after.state?.blocks[score.id]?.subBlocks.language?.value).toBe('cobol')
    }
  )

  check(
    'a value the field normalizes is stored normalized, and untouched blocks keep their bytes',
    async () => {
      const start = seedBlock('start_trigger', 'Start')
      const writer = seedBlock('agent', 'Writer', {
        model: ['combobox', 'gpt-4o'],
        temperature: ['slider', 0.5],
        messages: ['messages-input', [{ role: 'user', content: 'hi' }]],
      })
      const score = seedBlock('function', 'Score', { code: ['code', 'return 1'] })
      const workflowId = await seedGraph([start, writer, score])
      const source = await getInlineSource(workflowId)
      const before = await snapshot(workflowId)

      const result = await apply(source, edit(source.files, 'temperature: 0.5', 'temperature: 7'))

      expect(result.applied).toBe(true)
      expect(result.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'W_APPLY_VALUE_NORMALIZED',
          blockId: writer.id,
          param: 'temperature',
        })
      )
      const after = await snapshot(workflowId)
      expect(after.state?.blocks[writer.id]?.subBlocks.temperature?.value).toBe(2)
      expect(after.state?.blocks[score.id]).toEqual(before.state?.blocks[score.id])
      expect(after.state?.blocks[start.id]).toEqual(before.state?.blocks[start.id])
    }
  )

  check(
    'a dangling reference refuses only a block the apply changed, at compile as an offline check does',
    async () => {
      const start = seedBlock('start_trigger', 'Start')
      const score = seedBlock('function', 'Score', { code: ['code', 'return 1'] })
      const other = seedBlock('function', 'Other', { code: ['code', 'return <nope.x>'] })
      const workflowId = await seedGraph([start, score, other])
      const source = await getInlineSource(workflowId)
      const before = await snapshot(workflowId)

      const error = await expectRejected(
        apply(source, edit(source.files, 'js`return 1`', "'return <ghost.value>'")),
        'E_APPLY_UNRESOLVED_REF'
      )

      const refused = error.diagnostics.filter((d) => d.severity === 'error')
      expect(refused.map((d) => [d.code, d.blockKey])).toEqual([
        ['E_APPLY_UNRESOLVED_REF', 'score'],
      ])
      expect(await snapshot(workflowId)).toEqual(before)
    }
  )

  check(
    'a workflow name and description edited in source rename the workflow, and a get reads them back unchanged',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const name = await storedName(seeded.workflowId)

      const renamed = edit(
        edit(source.files, `'${name}'`, "'Renamed in source'"),
        '{ variables:',
        "{ description: 'Scores leads', variables:"
      )
      const dryRun = await apply(source, renamed, { dryRun: true })
      expect(dryRun.diagnostics.filter((d) => d.severity === 'error')).toEqual([])
      expect(await storedName(seeded.workflowId)).toBe(name)
      const result = await apply(source, renamed)

      expect(result.workflowName).toBe('Renamed in source')
      const [row] = await db
        .select({ name: workflow.name, description: workflow.description })
        .from(workflow)
        .where(eq(workflow.id, seeded.workflowId))
      expect(row).toEqual({ name: 'Renamed in source', description: 'Scores leads' })
      const reread = await getSource(seeded.workflowId)
      expect(reread.base.fingerprint).toBe(result.base.fingerprint)
      expect(reread.files['workflow.ts']).toContain(
        "'Renamed in source',\n  { description: 'Scores leads',"
      )
      const again = await apply(reread, reread.files)
      expect(again.applied).toBe(false)
      expect(again.wroteSourceMeta).toBe(false)
    }
  )

  check(
    'a workflow renamed in source to a name its folder holds is refused at the name',
    async () => {
      const seeded = await seedWorkflow()
      const other = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const name = await storedName(seeded.workflowId)
      const taken = await storedName(other.workflowId)
      const before = await snapshot(seeded.workflowId)

      const files = edit(source.files, `'${name}'`, `'${taken}'`)
      const error = await expectRejected(apply(source, files), 'E_NAME_TAKEN')
      expect(error.diagnostics.find((d) => d.code === 'E_NAME_TAKEN')).toMatchObject({
        file: 'workflow.ts',
        ...positionOf(files['workflow.ts'], `'${taken}'`),
      })
      expect(await storedName(seeded.workflowId)).toBe(name)
      expect(await snapshot(seeded.workflowId)).toEqual(before)
    }
  )

  check(
    'a name or description the workflow API refuses is refused at the header, on an update and a create',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const name = await storedName(seeded.workflowId)
      const before = await snapshot(seeded.workflowId)

      for (const refused of ['', '   ', 'n'.repeat(256)]) {
        const error = await expectRejected(
          apply(source, edit(source.files, `'${name}'`, `'${refused}'`)),
          'E_WORKFLOW_META_INVALID'
        )
        expect(error.diagnostics.find((d) => d.code === 'E_WORKFLOW_META_INVALID')).toMatchObject({
          file: 'workflow.ts',
          line: expect.any(Number),
          hint: expect.any(String),
        })
      }
      await expectRejected(
        apply(
          source,
          edit(source.files, '{ variables:', `{ description: '${'d'.repeat(50_001)}', variables:`)
        ),
        'E_WORKFLOW_META_INVALID'
      )
      const dryRun = await apply(source, edit(source.files, `'${name}'`, "''"), { dryRun: true })
      expect(dryRun.diagnostics.map((d) => d.code)).toContain('E_WORKFLOW_META_INVALID')
      expect(await snapshot(seeded.workflowId)).toEqual(before)

      const longest = 'n'.repeat(255)
      const renamed = await apply(
        source,
        edit(
          edit(source.files, `'${name}'`, `'${longest}'`),
          '{ variables:',
          `{ description: '${'d'.repeat(50_000)}', variables:`
        )
      )
      expect(renamed.workflowName).toBe(longest)

      const created = withPermissionGroupScope(() =>
        createWorkflowFromSource.execute({
          principal,
          input: {
            workspaceId,
            files: {
              'workflow.ts': `// @sim-sdk 1
import { trigger, workflow } from '@sim/workflow-sdk'

export default workflow('', {}, () => {
  trigger.start('Start', {})
})
`,
            },
          },
        })
      )
      await expectRejected(created, 'E_WORKFLOW_META_INVALID')
    }
  )

  /** A workspace apply's plan of `files`, to commit after a concurrent write lands. */
  async function planned(
    source: ReadWorkflowSourceResult,
    files: Record<string, string>,
    planner: Principal = principal,
    pendingResources: PendingResource[] = []
  ) {
    const plan = await withPermissionGroupScope(() =>
      workflowSourceUpdate.plan.execute({
        principal: planner,
        input: {
          workflowId: source.workflowId,
          files,
          lock: source.lock,
          base: source.base,
          allowDelete: false,
          pendingResources,
          loads: {},
        },
      })
    )
    if (plan.kind === 'refused') throw new Error('The plan was refused')
    return plan
  }

  /** Commits a plan as a workspace apply does. */
  function commit(plan: PlannedSource, committer: Principal = principal) {
    return withPermissionGroupScope(() =>
      workflowSourceUpdate.commit.execute({ principal: committer, input: { planned: plan } })
    )
  }

  check(
    'a plan made in one session is refused when another session of the same user commits it',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const files = edit(source.files, SCORE_CODE, 'return 44')
      const plan = await planned(source, files)
      const before = await snapshot(seeded.workflowId)

      expect(
        await bindingRefusal(
          commit(plan, createSessionPrincipal({ userId: ownerId, sessionId: generateId() }))
        )
      ).toBe('PLAN_PRINCIPAL_MISMATCH')
      expect(await snapshot(seeded.workflowId)).toEqual(before)

      expect((await commit(plan)).applied).toBe(true)
    }
  )

  /** The binding code a commit refused with; fails the check on any other outcome. */
  async function bindingRefusal(committed: Promise<unknown>): Promise<string> {
    const error = await committed.then(
      () => null,
      (rejection: unknown) => rejection
    )
    expect(error).toBeInstanceOf(PlanBindingError)
    return (error as PlanBindingError).code
  }

  /**
   * `source` with an Insert Row block writing the table keyed `key`, and the stand-in an enclosing
   * workspace apply hands its plan for that table before creating it.
   */
  function writingStandInTable(source: ReadWorkflowSourceResult, key: string) {
    const withImport = Object.fromEntries(
      Object.entries(source.files).map(([path, text]) => [
        path,
        text.replace(
          /import \{ ([^}]*) \} from '@sim\/workflow-sdk'/,
          (_, names: string) =>
            `import { ${[...names.split(', '), 'table'].sort(compareStrings).join(', ')} } from '@sim/workflow-sdk'`
        ),
      ])
    )
    const files = edit(
      withImport,
      '  start.to(score)',
      `  const save = table.insertRow('Save Order', { tableId: table('${key}'), data: { email: 'a@example.com' } })\n  start.to(score)\n  score.to(save)`
    )
    const standIn: PendingResource = {
      kind: 'table',
      key,
      id: generateId(),
      placeholder: true,
      name: key,
      columns: ['email'],
    }
    return { files, standIn }
  }

  /** Creates the table keyed `key`, as the enclosing apply does before the workflows. */
  async function createKeyedTable(key: string) {
    const created = await createTableUseCase.execute({
      principal,
      input: {
        workspaceId,
        name: key,
        schema: { columns: [{ name: 'email', type: 'string' }] },
      },
    })
    await claimResourceKey({
      workspaceId,
      kind: 'table',
      key,
      resourceId: created.table.id,
      origin: 'adopted',
      createdBy: ownerId,
    })
  }

  check(
    'a plan that resolved a stand-in id is refused, before it is planned again, when another session commits it',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const { files, standIn } = writingStandInTable(source, 'orders')
      const plan = await planned(source, files, principal, [standIn])
      expect(plan.replan).toBeDefined()
      await createKeyedTable('orders')
      const before = await snapshot(seeded.workflowId)

      expect(
        await bindingRefusal(
          commit(plan, createSessionPrincipal({ userId: ownerId, sessionId: generateId() }))
        )
      ).toBe('PLAN_PRINCIPAL_MISMATCH')
      expect(await snapshot(seeded.workflowId)).toEqual(before)

      expect((await commit(plan)).applied).toBe(true)
    }
  )

  check(
    'a plan whose stand-in resource was never created is refused at commit, not written with the stand-in id',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const { files, standIn } = writingStandInTable(source, 'invoices')
      const plan = await planned(source, files, principal, [standIn])
      const before = await snapshot(seeded.workflowId)

      await expect(commit(plan)).rejects.toBeInstanceOf(WorkflowSourceRejectedError)
      expect(await snapshot(seeded.workflowId)).toEqual(before)
    }
  )

  check('a dry-run create under a name its folder already holds is refused at plan', async () => {
    const seeded = await seedWorkflow()
    const taken = await storedName(seeded.workflowId)

    const created = withPermissionGroupScope(() =>
      createWorkflowFromSource.execute({
        principal,
        input: {
          workspaceId,
          name: taken,
          dryRun: true,
          files: {
            'workflow.ts': `// @sim-sdk 1
import { trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Fresh', {}, () => {
  trigger.start('Start', {})
})
`,
          },
        },
      })
    )

    await expect(created).rejects.toMatchObject({ name: 'WorkflowSourceNameTakenError' })
  })

  check(
    'a source rename committed after a teammate renamed the workflow is a 409 and keeps their name',
    async () => {
      const seeded = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const files = edit(source.files, `'${await storedName(seeded.workflowId)}'`, "'From source'")
      const plan = await planned(source, files)
      const teammate = `Teammate ${generateId()}`
      await updateWorkflow.execute({
        principal,
        input: { workflowId: seeded.workflowId, name: teammate },
      })

      await expect(commit(plan)).rejects.toMatchObject({
        name: 'WorkflowSourceStaleError',
        code: 'conflict',
      })
      expect(await storedName(seeded.workflowId)).toBe(teammate)
    }
  )

  check(
    'a name taken after the plan refuses the whole apply, leaving the graph unwritten',
    async () => {
      const seeded = await seedWorkflow()
      const other = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const name = await storedName(seeded.workflowId)
      const contested = `Contested ${generateId()}`
      const files = edit(edit(source.files, `'${name}'`, `'${contested}'`), SCORE_CODE, 'return 43')
      const plan = await planned(source, files)
      const before = await snapshot(seeded.workflowId)
      await updateWorkflow.execute({
        principal,
        input: { workflowId: other.workflowId, name: contested },
      })

      await expect(commit(plan)).rejects.toMatchObject({
        name: 'WorkflowSourceNameTakenError',
        code: 'conflict',
      })
      expect(await snapshot(seeded.workflowId)).toEqual(before)
      expect(await storedName(seeded.workflowId)).toBe(name)
    }
  )

  check(
    'a rename racing another onto one name in one folder is a name-taken 409, not a fault',
    async () => {
      const seeded = await seedWorkflow()
      const other = await seedWorkflow()
      const source = await getSource(seeded.workflowId)
      const name = await storedName(seeded.workflowId)
      const contested = `Contested ${generateId()}`
      const files = edit(source.files, `'${name}'`, `'${contested}'`)
      let outcome: Promise<unknown> = Promise.resolve()
      let settled = false

      await db.transaction(async (tx) => {
        const [self] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        await tx.update(workflow).set({ name: contested }).where(eq(workflow.id, other.workflowId))
        outcome = runOutsideTransactionContext(() =>
          apply(source, files).finally(() => {
            settled = true
          })
        )
        await waitForBlocked(Number(self?.pid), () => settled)
      })

      await expect(outcome).rejects.toMatchObject({
        name: 'WorkflowSourceNameTakenError',
        code: 'conflict',
      })
      expect(await storedName(seeded.workflowId)).toBe(name)
      expect(await storedName(other.workflowId)).toBe(contested)
    }
  )

  check(
    'removing blocks refuses the apply without allowDelete, naming them, and applies with it',
    async () => {
      const start = seedBlock('start_trigger', 'Start')
      const score = seedBlock('function', 'Score', { code: ['code', 'return 1'] })
      const workflowId = await seedGraph([start, score])
      const source = await getInlineSource(workflowId)
      const before = await snapshot(workflowId)
      const entry = source.files['workflow.ts']
      const emptied = {
        ...source.files,
        'workflow.ts': entry.replace(/\(\) => \{[\s\S]*\}\)\s*$/, '() => {})\n'),
      }

      const error = await expectRejected(apply(source, emptied), 'E_APPLY_BLOCK_DELETE')
      expect(error.diagnostics.find((d) => d.code === 'E_APPLY_BLOCK_DELETE')).toMatchObject({
        message: 'This apply deletes 2 blocks the source no longer declares: Score, Start.',
        file: 'workflow.ts',
        ...positionOf(emptied['workflow.ts'], "'Source apply edge"),
      })
      expect(await snapshot(workflowId)).toEqual(before)

      const dryRun = await apply(source, emptied, { dryRun: true })
      expect(dryRun.diagnostics.map((d) => d.code)).toContain('E_APPLY_BLOCK_DELETE')

      const result = await apply(source, emptied, { allowDelete: true })
      expect(result.applied).toBe(true)
      expect(result.diff.blocks.removed.map((block) => block.key).sort()).toEqual([
        'score',
        'start',
      ])
    }
  )
})
