import { db } from '@sim/db'
import { userTableRows } from '@sim/db/schema'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { describe, expect, vi } from 'vitest'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { withPermissionGroupScope } from '@/lib/permission-groups/request-scope.server'
import * as columnUseCases from '@/lib/table/application/columns'
import * as tableUseCases from '@/lib/table/application/tables'
import * as columnService from '@/lib/table/columns/service'
import { applyWorkflowSource } from '@/lib/workflows/application/apply-workflow-source'
import { listWorkflows } from '@/lib/workflows/application/list-workflows'
import { readWorkflowSource } from '@/lib/workflows/application/read-workflow-source'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'
import {
  apply,
  applySuite,
  get,
  LEADS,
  newWorkspace,
  owner,
  STARTER,
  setUp,
  storedTable,
  tables,
  workflows,
} from '@/lib/workspace-source/application/apply.test-helpers'
import { codes, refusal } from '@/lib/workspace-source/application/workspace-source.test-helpers'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const check = applySuite(
  'WORKSPACE_SOURCE_APPLY_REFERENCES_REPORT_PATH',
  'workspace-source-apply-references.json'
)

describe('workspace source apply', () => {
  check(
    'a workflow source apply warns on a row write naming a column its table no longer has',
    async () => {
      const workspaceId = await newWorkspace()
      await setUp(workspaceId)
      const [leads] = await tables(workspaceId)
      await columnUseCases.updateTableColumnUseCase.execute({
        principal: owner,
        input: {
          tableId: leads.id,
          workspaceId,
          columnName: 'email',
          updates: { name: 'contact' },
        },
      })
      const [ingest] = await workflows(workspaceId)
      const source = await withPermissionGroupScope(() =>
        readWorkflowSource.execute({ principal: owner, input: { workflowId: ingest.id } })
      )
      const applySource = (files: Record<string, string>, dryRun: boolean) =>
        withPermissionGroupScope(() =>
          applyWorkflowSource.execute({
            principal: owner,
            input: {
              workflowId: ingest.id,
              files,
              lock: source.lock,
              base: source.base,
              dryRun,
            },
          })
        )
      const unknownColumns = <D extends { code: string }>(diagnostics: readonly D[]) =>
        diagnostics.filter((finding) => finding.code === 'W_TABLE_UNKNOWN_COLUMN')
      const stale = {
        ...source.files,
        'workflow.ts': source.files['workflow.ts'].replace(
          'data: { email: start.email }',
          "data: { email: start.email, status: 'new' }"
        ),
      }

      const dryRun = await applySource(stale, true)

      expect(unknownColumns(dryRun.diagnostics)).toEqual([
        expect.objectContaining({
          severity: 'warning',
          message: 'data writes email, which is not a column of table "leads"; the run drops it.',
          hint: "The table's columns are contact, status.",
          file: 'workflow.ts',
        }),
      ])
      const fixed = await applySource(
        {
          ...source.files,
          'workflow.ts': source.files['workflow.ts'].replace(
            'data: { email: start.email }',
            'data: { contct: start.email }'
          ),
        },
        true
      )
      expect(unknownColumns(fixed.diagnostics).map((finding) => finding.hint)).toEqual([
        'Did you mean contact?',
      ])
      const correct = await applySource(
        {
          ...source.files,
          'workflow.ts': source.files['workflow.ts'].replace(
            'data: { email: start.email }',
            'data: { contact: start.email }'
          ),
        },
        true
      )
      expect(unknownColumns(correct.diagnostics)).toEqual([])

      // Applied, the write keeps the warning: it names the key the run drops.
      const applied = await applySource(stale, false)
      expect(applied.applied).toBe(true)
      expect(unknownColumns(applied.diagnostics).map((finding) => finding.message)).toEqual([
        'data writes email, which is not a column of table "leads"; the run drops it.',
      ])
    }
  )

  check(
    'a workspace source dry run checks row writes against the columns the directory declares',
    async () => {
      const workspaceId = await newWorkspace()
      const unknownColumns = (
        diagnostics: ReadonlyArray<{ code: string; key?: string; message: string }>
      ) =>
        diagnostics
          .filter((finding) => finding.code === 'W_TABLE_UNKNOWN_COLUMN')
          .map((finding) => `${finding.key}: ${finding.message}`)
      const renamedLeads = (files: Record<string, string>) =>
        files['tables/leads.ts'].replace(
          'email: column.string({ required: true })',
          "email: column.string({ name: 'contact', required: true })"
        )

      // A table the same apply creates: its declared columns stand in for a schema not yet stored.
      const created = await apply(
        workspaceId,
        { ...STARTER, 'tables/leads.ts': renamedLeads(STARTER) },
        { dryRun: true }
      )
      expect(unknownColumns(created.diagnostics)).toEqual([
        'ingest: data writes email, which is not a column of table "leads"; the run drops it.',
      ])

      // A column the same apply renames: the workflow is checked against the renamed column, not
      // the stored one it is about to replace.
      const read = await setUp(workspaceId)
      const ingest = 'workflows/ingest/workflow.ts'
      const stale = await apply(
        workspaceId,
        {
          ...read.files,
          'tables/leads.ts': renamedLeads(read.files),
          [ingest]: read.files[ingest].replace(
            'data: { email: start.email }',
            "data: { email: start.email, status: 'new' }"
          ),
        },
        { base: read.base, dryRun: true }
      )
      expect(unknownColumns(stale.diagnostics)).toEqual([
        'ingest: data writes email, which is not a column of table "leads"; the run drops it.',
      ])
      const followed = await apply(
        workspaceId,
        {
          ...read.files,
          'tables/leads.ts': renamedLeads(read.files),
          [ingest]: read.files[ingest].replace(
            'data: { email: start.email }',
            'data: { contact: start.email }'
          ),
        },
        { base: read.base, dryRun: true }
      )
      expect(codes(followed.diagnostics)).toEqual([])
      expect(unknownColumns(followed.diagnostics)).toEqual([])
    }
  )

  check(
    'refuses a workflow naming by id a table or child workflow of another workspace, and accepts its own',
    async () => {
      const other = await newWorkspace()
      const theirs = await apply(other, STARTER)
      expect(theirs.failed).toBeUndefined()
      const workspaceId = await newWorkspace()
      const ours = await apply(workspaceId, STARTER)
      expect(ours.failed).toBeUndefined()
      const probe = (tableId: string, workflowId: string) => ({
        'workflows/probe/workflow.ts': `// @sim-sdk 1
import { runWorkflow, table, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Probe', {}, () => {
  const start = trigger.start('Start', { inputFormat: { email: 'string' } })
  const save = table.insertRow('Save Lead', {
    tableId: '${tableId}',
    data: { email: start.email },
  })
  const child = runWorkflow('Child', { workflowId: '${workflowId}' })

  start.to(save)
  save.to(child)
})
`,
      })
      const idOf = (result: typeof ours, address: keyof typeof ours.base.resources) =>
        result.base.resources[address]?.id ?? ''

      const refused = await refusal(
        apply(workspaceId, probe(idOf(theirs, 'table:leads'), idOf(theirs, 'workflow:ingest')), {
          base: ours.base,
        })
      )

      const foreign = refused.diagnostics.filter(
        (finding) => finding.code === 'E_MAT_UNKNOWN_RESOURCE'
      )
      expect(foreign.map((finding) => finding.message).sort()).toEqual([
        expect.stringContaining(`No table "${idOf(theirs, 'table:leads')}" in this workspace`),
        expect.stringContaining(
          `No workflow "${idOf(theirs, 'workflow:ingest')}" in this workspace`
        ),
      ])
      expect(foreign.map((finding) => finding.file)).toEqual([
        'workflows/probe/workflow.ts',
        'workflows/probe/workflow.ts',
      ])

      const own = await apply(
        workspaceId,
        probe(idOf(ours, 'table:leads'), idOf(ours, 'workflow:ingest')),
        { kinds: ['workflow'], only: ['workflow'], dryRun: true }
      )
      expect(codes(own.diagnostics)).toEqual([])
    }
  )

  check('a workflow may use a table the same apply adopts', async () => {
    const workspaceId = await newWorkspace()
    const { table: unbound } = await tableUseCases.createTableUseCase.execute({
      principal: owner,
      input: {
        workspaceId,
        name: 'leads',
        schema: { columns: [{ name: 'email', type: 'string', required: true }] },
      },
    })

    const result = await apply(workspaceId, STARTER)

    expect(result.failed).toBeUndefined()
    expect(result.applied.map(({ action, kind, key }) => `${action} ${kind}:${key}`)).toEqual([
      'adopt table:leads',
      'create workflow:ingest',
    ])
    const [ingest] = await workflows(workspaceId)
    const state = await loadWorkflowFromNormalizedTables(ingest.id)
    const tableIds = Object.values(state?.blocks ?? {}).map(
      (block) => block.subBlocks?.tableSelector?.value
    )
    expect(tableIds).toContain(unbound.id)
  })

  check(
    'a currency column declared without a code matches the stored USD: a server rename beside it is no conflict, and an edit carries no currency change',
    async () => {
      const workspaceId = await newWorkspace()
      const options = { kinds: ['table' as const], only: ['table' as const] }
      const declare = (description?: string) => ({
        'tables/deals.ts': LEADS.replace(
          "name: 'leads',",
          `name: 'deals',${description ? ` description: '${description}',` : ''}`
        ).replace('columns: {', 'columns: {\n    amount: column.currency(),'),
      })
      const created = await apply(
        workspaceId,
        { 'tables/deals.ts': LEADS.replace("name: 'leads'", "name: 'deals'") },
        options
      )
      const added = await apply(workspaceId, declare(), { ...options, base: created.base })
      expect(added.applied).toMatchObject([{ action: 'update', key: 'deals' }])
      const [deals] = await tables(workspaceId)
      // A server change makes an unmatched currency column read as a local edit, so as stale.
      await tableUseCases.updateTableUseCase.execute({
        principal: owner,
        input: { tableId: deals.id, workspaceId, name: 'deals_renamed' },
      })

      const untouched = await apply(workspaceId, declare(), { ...options, base: added.base })

      expect(untouched.plan.map(({ action, key }) => `${action} ${key}`)).toEqual(['noop deals'])

      const read = await get(workspaceId)
      const edited = await apply(workspaceId, declare('Won deals'), { ...options, base: read.base })

      expect(edited.plan.map(({ fields }) => fields)).toEqual([['name', 'description']])
    }
  )

  check(
    'a currency column stored in EUR and declared without a code moves to the default',
    async () => {
      const workspaceId = await newWorkspace()
      const options = { kinds: ['table' as const], only: ['table' as const] }
      const declare = (amount: string) => ({
        'tables/deals.ts': LEADS.replace("name: 'leads'", "name: 'deals'").replace(
          'columns: {',
          `columns: {\n    amount: ${amount},`
        ),
      })
      const created = await apply(
        workspaceId,
        declare("column.currency({ currencyCode: 'EUR' })"),
        options
      )
      expect(created.failed).toBeUndefined()

      const moved = await apply(workspaceId, declare('column.currency()'), {
        ...options,
        base: created.base,
      })

      expect(moved.failed).toBeUndefined()
      expect(moved.applied).toMatchObject([
        { action: 'update', key: 'deals', fields: ['columns.amount.currencyCode'] },
      ])
      const amount = (await storedTable(workspaceId)).schema.columns.find(
        (column) => column.name === 'amount'
      )
      expect(amount?.currencyCode ?? 'USD').toBe('USD')
      const again = await apply(workspaceId, declare('column.currency()'), {
        ...options,
        base: moved.base,
      })
      expect(again.plan.map(({ action }) => action)).toEqual(['noop'])
    }
  )

  check('an empty declared description is no description', async () => {
    const workspaceId = await newWorkspace()
    const options = { kinds: ['table' as const], only: ['table' as const] }
    const created = await apply(workspaceId, { 'tables/leads.ts': LEADS }, options)

    const renamed = await apply(
      workspaceId,
      { 'tables/leads.ts': LEADS.replace("name: 'leads',", "name: 'prospects', description: '',") },
      { ...options, base: created.base }
    )

    expect(renamed.applied).toMatchObject([{ action: 'update', fields: ['name'] }])
    expect((await storedTable(workspaceId)).description ?? null).toBeNull()
  })

  check(
    'dropping an empty column needs --allow-delete and shows in the destructive line',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const files = {
        ...read.files,
        'tables/leads.ts': read.files['tables/leads.ts'].replace(/\n\s*status: [^\n]*/, ''),
      }

      const refused = await refusal(apply(workspaceId, files, { base: read.base }))
      const planned = await apply(workspaceId, files, {
        base: read.base,
        allowDelete: true,
        dryRun: true,
      })

      expect(refused.diagnostics.find((finding) => finding.severity === 'error')?.message).toBe(
        'This drops 1 column(s) of "leads".'
      )
      expect(planned.plan).toMatchObject([
        { key: 'leads', destructive: { counts: { columns: 1, cells: 0 } } },
        { key: 'ingest' },
      ])
    }
  )

  check('warns that a base read from another workspace creates everything anew', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    const otherId = await newWorkspace()

    const dryRun = await apply(otherId, read.files, { base: read.base, dryRun: true })

    expect(codes(dryRun.diagnostics, 'warning')).toEqual(['W_BASE_OTHER_WORKSPACE'])
    expect(dryRun.plan.map(({ action }) => action)).toEqual(['create', 'create'])
  })

  check('counts a type change’s unconvertible cells across every scan page', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    const leads = await storedTable(workspaceId)
    const emailId = leads.schema.columns.find((column) => column.name === 'email')?.id ?? ''
    const pageSize = columnService.getColumnRetypeScanBatchSize()
    const values = Array.from({ length: pageSize * 2 + 1 }, (_, index) =>
      index % pageSize === 0 ? `bad-${index}` : String(index)
    )
    const idPrefix = generateId()
    await db.insert(userTableRows).values(
      values.map((value, position) => ({
        id: `${idPrefix}-${String(position).padStart(6, '0')}`,
        tableId: leads.id,
        workspaceId,
        data: { [emailId]: value },
        position,
      }))
    )
    const files = {
      ...read.files,
      'tables/leads.ts': read.files['tables/leads.ts'].replace(
        'column.string({ required: true })',
        'column.number({ required: true })'
      ),
    }

    const refused = await refusal(apply(workspaceId, files, { base: read.base }))

    expect(codes(refused.diagnostics)).toEqual(['E_TABLE_TYPE_CONVERSION'])
    expect(refused.diagnostics[0].message).toContain('3 cell(s)')
  })

  check('a directory that already holds the server’s change advances its base', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    const [leads] = await tables(workspaceId)
    await tableUseCases.updateTableUseCase.execute({
      principal: owner,
      input: { tableId: leads.id, workspaceId, description: 'Shared' },
    })
    const same = {
      ...read.files,
      'tables/leads.ts': read.files['tables/leads.ts'].replace(
        "name: 'leads',",
        "name: 'leads',\n  description: 'Shared',"
      ),
    }

    const settled = await apply(workspaceId, same, { base: read.base })

    expect(settled.applied).toEqual([])
    const edited = {
      ...same,
      'tables/leads.ts': same['tables/leads.ts'].replace("'Shared'", "'Edited'"),
    }
    const next = await apply(workspaceId, edited, { base: settled.base })

    expect(next.applied).toMatchObject([{ action: 'update', key: 'leads' }])
  })

  check('a get leaves out of its kinds a kind the caller may not read', async () => {
    const workspaceId = await newWorkspace()
    await setUp(workspaceId)
    const refusing = vi
      .spyOn(listWorkflows, 'execute')
      .mockRejectedValue(new OrchestrationError('forbidden', 'Workflows are not readable.'))

    const read = await get(workspaceId).finally(() => refusing.mockRestore())

    expect(read.kinds).toEqual(['table'])
    expect(codes(read.diagnostics)).toEqual(['E_APPLY_FORBIDDEN'])
    expect(Object.keys(read.files)).toEqual(['tables/leads.ts'])
  })
})
