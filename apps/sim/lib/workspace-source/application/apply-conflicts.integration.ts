import { db } from '@sim/db'
import { folder, userTableDefinitions, workflow, workspaceResourceKey } from '@sim/db/schema'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import * as tableUseCases from '@/lib/table/application/tables'
import { applyWorkflowSource } from '@/lib/workflows/application/apply-workflow-source'
import { deleteWorkflow } from '@/lib/workflows/application/delete-workflow'
import { readWorkflowSource } from '@/lib/workflows/application/read-workflow-source'
import {
  apply,
  applySuite,
  get,
  INGEST,
  insertRow,
  LEADS,
  newWorkspace,
  owner,
  ownerId,
  STARTER,
  setUp,
  tableSnapshot,
  tables,
  workflows,
} from '@/lib/workspace-source/application/apply.test-helpers'
import {
  codes,
  failKeyClaims,
  refusal,
} from '@/lib/workspace-source/application/workspace-source.test-helpers'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const check = applySuite(
  'WORKSPACE_SOURCE_APPLY_CONFLICTS_REPORT_PATH',
  'workspace-source-apply-conflicts.json'
)

describe('workspace source apply', () => {
  check('refuses two declarations of one table name before creating either', async () => {
    const workspaceId = await newWorkspace()

    const refused = await refusal(
      apply(
        workspaceId,
        { 'tables/a.ts': LEADS, 'tables/b.ts': LEADS.replace("name: 'leads'", "name: 'LEADS'") },
        { kinds: ['table'], only: ['table'] }
      )
    )

    expect(codes(refused.diagnostics)).toEqual(['E_NAME_TAKEN'])
    expect(await tables(workspaceId)).toEqual([])
  })

  check(
    'refuses an edited copy of a workflow folder instead of writing it over the original',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const [original] = await workflows(workspaceId)
      const copy = Object.fromEntries(
        Object.entries(read.files)
          .filter(([path]) => path.startsWith('workflows/ingest/'))
          .map(([path, text]) => [
            path.replace('workflows/ingest/', 'workflows/ingest-v2/'),
            path.endsWith('workflow.ts')
              ? text.replace("'Ingest'", "'Ingest v2'").replace("'Save Lead'", "'Store Lead'")
              : text,
          ])
      )

      const refused = await refusal(
        apply(workspaceId, { ...read.files, ...copy }, { base: read.base })
      )

      expect(codes(refused.diagnostics, 'error')).toEqual(['E_WORKFLOW_FOLDER_COPIED'])
      expect(refused.diagnostics.find((finding) => finding.severity === 'error')).toMatchObject({
        key: 'ingest-v2',
        file: 'workflows/ingest-v2/.sim/base.json',
      })
      const stored = await readWorkflowSource.execute({
        principal: owner,
        input: { workflowId: original.id },
      })
      expect(stored.files['workflow.ts']).not.toContain('Store Lead')
      expect(await workflows(workspaceId)).toHaveLength(1)
    }
  )

  check(
    'refuses two new workflow folders that compile to one name before creating either',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const nightly = INGEST.replace("'Ingest'", "'Nightly'")
      const files = {
        ...read.files,
        'workflows/nightly-a/workflow.ts': nightly,
        'workflows/nightly-b/workflow.ts': nightly,
      }

      const dry = await apply(workspaceId, files, { base: read.base, dryRun: true })

      expect(codes(dry.diagnostics, 'error')).toEqual(['E_NAME_TAKEN'])
      expect(dry.diagnostics.find((finding) => finding.severity === 'error')?.key).toBe('nightly-b')
      await refusal(apply(workspaceId, files, { base: read.base }))
      expect(await workflows(workspaceId)).toHaveLength(1)
    }
  )

  check('a get prints a column named __proto__, and applying it back changes nothing', async () => {
    const workspaceId = await newWorkspace()
    await tableUseCases.createTableUseCase.execute({
      principal: owner,
      input: {
        workspaceId,
        name: 'leads',
        schema: {
          columns: [
            { name: '__proto__', type: 'string' },
            { name: 'email', type: 'string' },
          ],
        },
      },
    })

    const read = await get(workspaceId)

    expect(read.files['tables/leads.ts']).toContain("name: '__proto__'")
    expect(Object.keys(read.base.resources['table:leads']?.columns ?? {}).sort()).toEqual([
      '__proto___2',
      'email',
    ])
    const again = await apply(workspaceId, read.files, {
      base: read.base,
      kinds: ['table'],
      only: ['table'],
    })
    expect(again.plan.map((change) => change.action)).toEqual(['noop'])
  })

  check(
    'refuses at plan time deleting a delete-locked table or a locked workflow, writing nothing',
    async () => {
      const workspaceId = await newWorkspace()
      await apply(workspaceId, {
        ...STARTER,
        'tables/stale.ts': LEADS.replace("name: 'leads'", "name: 'stale'"),
        'workflows/old/workflow.ts': INGEST.replace("workflow('Ingest'", "workflow('Old'"),
        'workflows/filed/workflow.ts': INGEST.replace("workflow('Ingest'", "workflow('Filed'"),
      })
      const read = await get(workspaceId)
      const id = (address: keyof typeof read.base.resources) =>
        read.base.resources[address]?.id ?? ''
      await db
        .update(userTableDefinitions)
        .set({ deleteLocked: true })
        .where(eq(userTableDefinitions.id, id('table:stale')))
      await db
        .update(workflow)
        .set({ locked: true })
        .where(eq(workflow.id, id('workflow:old')))
      const folderId = generateId()
      await db.insert(folder).values({
        id: folderId,
        resourceType: 'workflow',
        name: 'Locked',
        userId: ownerId,
        workspaceId,
        locked: true,
      })
      await db
        .update(workflow)
        .set({ folderId })
        .where(eq(workflow.id, id('workflow:filed')))
      const files = {
        ...Object.fromEntries(
          Object.entries(read.files).filter(
            ([path]) =>
              path !== 'tables/stale.ts' &&
              !path.startsWith('workflows/old/') &&
              !path.startsWith('workflows/filed/')
          )
        ),
        'tables/leads.ts': read.files['tables/leads.ts'].replace(
          'status:',
          'notes: column.string(),\n    status:'
        ),
      }
      const before = await tableSnapshot(workspaceId)

      const dryRun = await apply(workspaceId, files, {
        base: read.base,
        allowDelete: true,
        dryRun: true,
      })
      expect(
        dryRun.diagnostics
          .filter((finding) => finding.severity === 'error')
          .map((finding) => `${finding.code} ${finding.kind}:${finding.key}`)
          .sort()
      ).toEqual([
        'E_APPLY_LOCKED table:stale',
        'E_APPLY_LOCKED workflow:filed',
        'E_APPLY_LOCKED workflow:old',
      ])
      const locked = await refusal(
        apply(workspaceId, files, { base: read.base, allowDelete: true })
      )
      expect(locked.code).toBe('locked')
      expect(await tableSnapshot(workspaceId)).toEqual(before)
      expect((await workflows(workspaceId)).length).toBe(3)
    }
  )

  check('refuses at plan time a retype to unique whose converted values collide', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    const withCode = read.files['tables/leads.ts'].replace(
      'status:',
      'code: column.string(),\n    status:'
    )
    const added = await apply(
      workspaceId,
      { ...read.files, 'tables/leads.ts': withCode },
      { base: read.base }
    )
    expect(added.failed).toBeUndefined()
    await insertRow(workspaceId, { email: 'a@x.io', code: '1' })
    await insertRow(workspaceId, { email: 'b@x.io', code: '01' })
    const again = await get(workspaceId)
    const files = {
      ...again.files,
      'tables/leads.ts': again.files['tables/leads.ts'].replace(
        'code: column.string()',
        'code: column.number({ unique: true })'
      ),
    }
    const before = await tableSnapshot(workspaceId)

    const dryRun = await apply(workspaceId, files, { base: again.base, dryRun: true })
    const refusalFinding = dryRun.diagnostics.find((finding) => finding.severity === 'error')
    expect(refusalFinding).toMatchObject({ code: 'E_APPLY_REFUSED', kind: 'table', key: 'leads' })
    expect(refusalFinding?.message).toContain('equal once converted')
    await refusal(apply(workspaceId, files, { base: again.base }))
    expect(await tableSnapshot(workspaceId)).toEqual(before)
  })

  check('refuses adding a required column to a table that has rows', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    await insertRow(workspaceId, { email: 'a@x.io' })
    await insertRow(workspaceId, { email: 'b@x.io' })
    const files = {
      ...read.files,
      'tables/leads.ts': read.files['tables/leads.ts'].replace(
        'status:',
        'owner: column.string({ required: true }),\n    status:'
      ),
    }
    const before = await tableSnapshot(workspaceId)

    const refused = await refusal(apply(workspaceId, files, { base: read.base }))

    expect(codes(refused.diagnostics)).toEqual(['E_APPLY_REFUSED'])
    expect(refused.diagnostics[0]?.message).toContain('2 row(s)')
    expect(await tableSnapshot(workspaceId)).toEqual(before)
  })

  check('counts the blocks an edited workflow removes as a delete in its plan entry', async () => {
    const workspaceId = await newWorkspace()
    await apply(workspaceId, STARTER)
    const read = await get(workspaceId)
    const entry = 'workflows/ingest/workflow.ts'
    const files = {
      ...read.files,
      [entry]: `// @sim-sdk 1
import { trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Ingest', {}, () => {
  trigger.start('Start', { inputFormat: { email: 'string' } })
})
`,
    }

    const planned = await apply(workspaceId, files, {
      base: read.base,
      dryRun: true,
      allowDelete: true,
    })

    expect(planned.plan.find((change) => change.key === 'ingest')).toMatchObject({
      action: 'update',
      fields: expect.arrayContaining(['blocks -1']),
      destructive: { what: 'blocks', counts: { blocks: 1 } },
    })
  })

  check(
    'renames a workflow its folder renames, and refuses a name another workflow holds',
    async () => {
      const workspaceId = await newWorkspace()
      await apply(workspaceId, {
        ...STARTER,
        'workflows/intake/workflow.ts': INGEST.replace("workflow('Ingest'", "workflow('Intake'"),
      })
      const read = await get(workspaceId)
      const entry = 'workflows/ingest/workflow.ts'
      const renamedTo = (name: string) => ({
        ...read.files,
        [entry]: read.files[entry].replace("workflow('Ingest'", `workflow('${name}'`),
      })

      const taken = await refusal(apply(workspaceId, renamedTo('Intake'), { base: read.base }))
      expect(taken.diagnostics.find((finding) => finding.severity === 'error')).toMatchObject({
        code: 'E_NAME_TAKEN',
        kind: 'workflow',
        key: 'ingest',
        file: entry,
      })
      const created = 'workflows/copy/workflow.ts'
      const createTaken = await apply(
        workspaceId,
        { ...read.files, [created]: INGEST.replace("workflow('Ingest'", "workflow('Intake'") },
        { base: read.base, dryRun: true }
      )
      expect(
        createTaken.diagnostics.find((finding) => finding.code === 'E_NAME_TAKEN')
      ).toMatchObject({ kind: 'workflow', key: 'copy', file: created, hint: expect.any(String) })

      const result = await apply(workspaceId, renamedTo('Ingest v2'), { base: read.base })
      expect(result.failed).toBeUndefined()
      expect(result.applied).toMatchObject([
        { kind: 'workflow', key: 'ingest', action: 'update', fields: ['name'] },
      ])
      expect((await workflows(workspaceId)).map((stored) => stored.name).sort()).toEqual([
        'Ingest v2',
        'Intake',
      ])
      const again = await get(workspaceId)
      const noop = await apply(workspaceId, again.files, { base: again.base })
      expect(noop.applied).toEqual([])
    }
  )

  check(
    'refuses at plan time two writes that leave one name twice in a folder: a rename and a create, or two renames',
    async () => {
      const workspaceId = await newWorkspace()
      await apply(workspaceId, {
        ...STARTER,
        'workflows/intake/workflow.ts': INGEST.replace("workflow('Ingest'", "workflow('Intake'"),
      })
      const read = await get(workspaceId)
      const before = (await workflows(workspaceId)).map((stored) => stored.name).sort()
      const renamed = (key: string, from: string, to: string) => {
        const entry = `workflows/${key}/workflow.ts`
        return { [entry]: read.files[entry].replace(`workflow('${from}'`, `workflow('${to}'`) }
      }

      for (const files of [
        {
          ...read.files,
          ...renamed('ingest', 'Ingest', 'Shared'),
          'workflows/shared/workflow.ts': INGEST.replace("workflow('Ingest'", "workflow('Shared'"),
        },
        {
          ...read.files,
          ...renamed('ingest', 'Ingest', 'Shared'),
          ...renamed('intake', 'Intake', 'Shared'),
        },
      ]) {
        const dryRun = await apply(workspaceId, files, { base: read.base, dryRun: true })
        expect(codes(dryRun.diagnostics)).toEqual(['E_NAME_TAKEN'])
        const refused = await refusal(apply(workspaceId, files, { base: read.base }))
        expect(codes(refused.diagnostics)).toEqual(['E_NAME_TAKEN'])
        expect((await workflows(workspaceId)).map((stored) => stored.name).sort()).toEqual(before)
      }
    }
  )

  check(
    'a table written while another table took its key reports it applied, unbound, and stops',
    async () => {
      const workspaceId = await newWorkspace()
      const other = LEADS.replace("name: 'leads'", "name: 'other'")
      const created = await apply(workspaceId, { 'tables/other.ts': other }, { kinds: ['table'] })
      expect(created.failed).toBeUndefined()
      const otherId = created.base.resources['table:other']?.id
      if (!otherId) throw new Error('The table was not created')

      // Between the plan and the key claim, the other table comes to hold the key "leads".
      const createTable = tableUseCases.createTableUseCase.execute
      const racing = vi
        .spyOn(tableUseCases.createTableUseCase, 'execute')
        .mockImplementation(async (args) => {
          const table = await createTable(args)
          await db
            .update(workspaceResourceKey)
            .set({ key: 'leads' })
            .where(
              and(
                eq(workspaceResourceKey.workspaceId, workspaceId),
                eq(workspaceResourceKey.resourceId, otherId)
              )
            )
          return table
        })
      const result = await apply(
        workspaceId,
        { ...STARTER, 'tables/other.ts': other },
        { base: created.base }
      ).finally(() => racing.mockRestore())

      const leads = (await tables(workspaceId)).find((table) => table.name === 'leads')
      expect(result.applied).toMatchObject([
        { kind: 'table', key: 'leads', action: 'create', id: leads?.id },
      ])
      expect(result.applied).toHaveLength(1)
      expect(result.failed).toMatchObject({ kind: 'table', key: 'leads', code: 'E_NAME_TAKEN' })
      expect(codes(result.diagnostics)).toEqual(['E_NAME_TAKEN'])
      expect(result.base.resources['table:leads']).toBeUndefined()
      expect(await workflows(workspaceId)).toEqual([])
    }
  )

  check(
    'a workflow create whose key claim fails leaves no workflow behind, so applying again creates it',
    async () => {
      const workspaceId = await newWorkspace()
      const files = {
        'workflows/claim-crash/workflow.ts': `// @sim-sdk 1
import { trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Claim Crash', {}, () => {
  trigger.start('Start', { inputFormat: { email: 'string' } })
})
`,
      }
      const restore = await failKeyClaims('claim-crash')
      const crashed = await apply(workspaceId, files, { kinds: ['workflow'] }).finally(restore)

      expect(crashed.failed).toMatchObject({ kind: 'workflow', key: 'claim-crash' })
      expect(crashed.applied).toEqual([])
      expect(await workflows(workspaceId)).toEqual([])

      const again = await apply(workspaceId, files, { kinds: ['workflow'] })
      expect(again.failed).toBeUndefined()
      const [created] = await workflows(workspaceId)
      expect(created?.name).toBe('Claim Crash')
      const [binding] = await db
        .select({ resourceId: workspaceResourceKey.resourceId })
        .from(workspaceResourceKey)
        .where(
          and(
            eq(workspaceResourceKey.workspaceId, workspaceId),
            eq(workspaceResourceKey.kind, 'workflow'),
            eq(workspaceResourceKey.key, 'claim-crash')
          )
        )
      expect(binding?.resourceId).toBe(created?.id)
    }
  )

  check(
    'a workflow deleted between the plan and its write stops the apply as stale, not refused',
    async () => {
      const workspaceId = await newWorkspace()
      const created = await apply(workspaceId, {
        ...STARTER,
        'workflows/other/workflow.ts': `// @sim-sdk 1
import { trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Other', {}, () => {
  trigger.start('Start', { inputFormat: { email: 'string' } })
})
`,
      })
      expect(created.failed).toBeUndefined()
      const read = await get(workspaceId)
      const entry = 'workflows/ingest/workflow.ts'
      const ingestId = read.base.resources['workflow:ingest']?.id ?? ''
      const authorize = applyWorkflowSource.authorize
      const racing = vi.spyOn(applyWorkflowSource, 'authorize').mockImplementation(async (args) => {
        const admitted = await authorize(args)
        await deleteWorkflow.execute({ principal: owner, input: { workflowId: ingestId } })
        return admitted
      })

      const result = await apply(
        workspaceId,
        {
          ...read.files,
          [entry]: read.files[entry].replace("workflow('Ingest'", "workflow('Intake'"),
        },
        { base: read.base }
      ).finally(() => racing.mockRestore())

      expect(result.failed).toMatchObject({
        kind: 'workflow',
        key: 'ingest',
        code: 'E_APPLY_STALE',
      })
      expect(codes(result.diagnostics)).toEqual(['E_APPLY_STALE'])
    }
  )
})
