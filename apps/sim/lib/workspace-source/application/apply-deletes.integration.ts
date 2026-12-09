import { db } from '@sim/db'
import { userTableDefinitions, workspaceResourceKey } from '@sim/db/schema'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock, posthogServerMockFns } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { WORKSPACE_SOURCE_LIMITS } from '@sim/workspace-code/limits'
import { and, eq } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import {
  apply,
  applySuite,
  get,
  INGEST,
  insertRow,
  LEADS,
  newWorkspace,
  optionId,
  STARTER,
  setUp,
  tableSnapshot,
  tables,
  taggedLeads,
  workflows,
} from '@/lib/workspace-source/application/apply.test-helpers'
import { codes, refusal } from '@/lib/workspace-source/application/workspace-source.test-helpers'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const check = applySuite(
  'WORKSPACE_SOURCE_APPLY_DELETES_REPORT_PATH',
  'workspace-source-apply-deletes.json'
)

describe('workspace source apply', () => {
  check('refuses deleting a table a declared workflow still uses', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    const files = Object.fromEntries(
      Object.entries(read.files).filter(([path]) => path !== 'tables/leads.ts')
    )

    const refused = await refusal(apply(workspaceId, files, { base: read.base, allowDelete: true }))

    expect(codes(refused.diagnostics)).toEqual(['E_PLAN_REF_DELETED'])
    expect(await tables(workspaceId)).toHaveLength(1)
  })

  check(
    'refuses deleting a table an edited workflow names in a form no text scan reads',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const files = Object.fromEntries(
        Object.entries(read.files)
          .filter(([path]) => path !== 'tables/leads.ts')
          .map(([path, text]) => [
            path,
            path === 'workflows/ingest/workflow.ts'
              ? text.replace("table('leads')", "table ( 'leads' )")
              : text,
          ])
      )
      expect(files['workflows/ingest/workflow.ts']).toContain("table ( 'leads' )")

      const refused = await refusal(
        apply(workspaceId, files, { base: read.base, allowDelete: true })
      )

      expect(codes(refused.diagnostics)).toEqual(['E_PLAN_REF_DELETED'])
      const source = files['workflows/ingest/workflow.ts'].split('\n')
      expect(refused.diagnostics[0]).toMatchObject({
        kind: 'workflow',
        key: 'ingest',
        file: 'workflows/ingest/workflow.ts',
        line: source.findIndex((line) => line.includes("'Save Lead'")) + 1,
      })
      expect(await tables(workspaceId)).toHaveLength(1)
    }
  )

  check(
    'refuses at plan time deleting the last workflow, and deletes it when the apply creates another',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const [ingest] = await workflows(workspaceId)
      const withoutIngest = Object.fromEntries(
        Object.entries(read.files).filter(([path]) => !path.startsWith('workflows/ingest/'))
      )

      const dryRun = await apply(workspaceId, withoutIngest, {
        base: read.base,
        allowDelete: true,
        dryRun: true,
      })

      expect(codes(dryRun.diagnostics)).toEqual(['E_APPLY_REFUSED'])
      expect(dryRun.diagnostics.find((finding) => finding.severity === 'error')).toMatchObject({
        kind: 'workflow',
        key: 'ingest',
        message: 'Cannot delete the only workflow in the workspace',
      })
      await refusal(apply(workspaceId, withoutIngest, { base: read.base, allowDelete: true }))
      expect((await workflows(workspaceId)).map((stored) => stored.id)).toEqual([ingest.id])

      const replaced = await apply(
        workspaceId,
        {
          ...withoutIngest,
          'workflows/intake/workflow.ts': INGEST.replace("workflow('Ingest'", "workflow('Intake'"),
        },
        { base: read.base, allowDelete: true }
      )

      expect(replaced.failed).toBeUndefined()
      expect(replaced.applied.map(({ kind, key, action }) => `${action} ${kind}:${key}`)).toEqual([
        'create workflow:intake',
        'delete workflow:ingest',
      ])
      expect((await workflows(workspaceId)).map((stored) => stored.name)).toEqual(['Intake'])
    }
  )

  check(
    'deletes a table whose id a declared workflow mentions only in its prompt text',
    async () => {
      const workspaceId = await newWorkspace()
      await apply(workspaceId, { 'tables/leads.ts': LEADS }, { kinds: ['table'], only: ['table'] })
      const [leads] = await tables(workspaceId)
      const created = await apply(
        workspaceId,
        {
          'tables/leads.ts': LEADS,
          'workflows/notes/workflow.ts': `// @sim-sdk 1
import { agent, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Notes', {}, () => {
  const start = trigger.start('Start', {})
  const writer = agent('Writer', {
    messages: [{ role: 'user', content: 'Rows once lived in table ${leads.id}, now archived.' }],
    model: 'gpt-5.5',
  })

  start.to(writer)
})
`,
        },
        { base: (await get(workspaceId)).base }
      )
      expect(created.failed).toBeUndefined()
      const read = await get(workspaceId)
      expect(read.files['workflows/notes/workflow.ts']).toContain(leads.id)
      // The CLI sends an unchanged workflow folder as its `.sim/` files alone.
      const files = Object.fromEntries(
        Object.entries(read.files).filter(
          ([path]) =>
            path !== 'tables/leads.ts' &&
            (!path.startsWith('workflows/notes/') || path.startsWith('workflows/notes/.sim/'))
        )
      )

      const deleted = await apply(workspaceId, files, { base: read.base, allowDelete: true })

      expect(codes(deleted.diagnostics, 'error')).toEqual([])
      expect(deleted.applied.map(({ kind, key, action }) => `${action} ${kind}:${key}`)).toEqual([
        'delete table:leads',
      ])
      expect(await tables(workspaceId)).toEqual([])
    }
  )

  check(
    'keeps a workflow’s comment-only edit, which changes no block, through the next get',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const path = 'workflows/ingest/workflow.ts'
      const files = {
        ...read.files,
        [path]: read.files[path].replace(
          /(\n\s*)const save = /,
          '$1// leads land here$1const save = '
        ),
      }
      expect(files[path]).toContain('// leads land here')

      const dryRun = await apply(workspaceId, files, { base: read.base, dryRun: true })
      expect(dryRun.plan.find((change) => change.key === 'ingest')?.action).toBe('update')
      const applied = await apply(workspaceId, files, { base: read.base })

      expect(applied.failed).toBeUndefined()
      expect((await get(workspaceId)).files[path]).toContain('// leads land here')
    }
  )

  check(
    'a plan comparing many folders and fingerprinting delete candidates binds no key and records no read',
    async () => {
      const workspaceId = await newWorkspace()
      const names = ['Ingest A', 'Ingest B', 'Ingest C', 'Ingest D', 'Doomed']
      const created = await apply(workspaceId, {
        ...STARTER,
        ...Object.fromEntries(
          names.map((name) => [
            `workflows/${name.toLowerCase().replace(' ', '-')}/workflow.ts`,
            INGEST.replace("workflow('Ingest'", `workflow('${name}'`),
          ])
        ),
      })
      expect(created.failed).toBeUndefined()
      const read = await get(workspaceId)
      const tableKeys = () =>
        db
          .select({ key: workspaceResourceKey.key })
          .from(workspaceResourceKey)
          .where(
            and(
              eq(workspaceResourceKey.workspaceId, workspaceId),
              eq(workspaceResourceKey.kind, 'table')
            )
          )
      expect(await tableKeys()).toEqual([{ key: 'leads' }])
      await db
        .delete(workspaceResourceKey)
        .where(
          and(
            eq(workspaceResourceKey.workspaceId, workspaceId),
            eq(workspaceResourceKey.kind, 'table')
          )
        )
      const files = Object.fromEntries(
        Object.entries(read.files).filter(([path]) => !path.startsWith('workflows/doomed/'))
      )
      posthogServerMockFns.mockCaptureServerEvent.mockClear()

      await apply(workspaceId, files, {
        base: read.base,
        kinds: ['workflow'],
        allowDelete: true,
        dryRun: true,
      }).catch(() => undefined)

      expect(await tableKeys()).toEqual([])
      expect(
        posthogServerMockFns.mockCaptureServerEvent.mock.calls.map(([, event]) => event)
      ).not.toContain('workflow_source_read')
    }
  )

  check('deletes a workflow the directory no longer declares, with --allow-delete', async () => {
    const workspaceId = await newWorkspace()
    await apply(workspaceId, {
      ...STARTER,
      'workflows/intake/workflow.ts': INGEST.replace("workflow('Ingest'", "workflow('Intake'"),
    })
    const read = await get(workspaceId)
    const files = Object.fromEntries(
      Object.entries(read.files).filter(([path]) => !path.startsWith('workflows/ingest/'))
    )

    const result = await apply(workspaceId, files, { base: read.base, allowDelete: true })

    expect(result.failed).toBeUndefined()
    expect(result.applied.map(({ kind, key, action }) => `${action} ${kind}:${key}`)).toEqual([
      'delete workflow:ingest',
    ])
    expect((await workflows(workspaceId)).map((stored) => stored.name)).toEqual(['Intake'])
    expect(result.base.resources['workflow:ingest']).toBeUndefined()
  })

  check(
    'refuses deleting a workflow edited on the server since the directory was read',
    async () => {
      const workspaceId = await newWorkspace()
      await apply(workspaceId, {
        ...STARTER,
        'workflows/intake/workflow.ts': INGEST.replace("workflow('Ingest'", "workflow('Intake'"),
      })
      const read = await get(workspaceId)
      const edited = await apply(
        workspaceId,
        {
          ...read.files,
          'workflows/ingest/workflow.ts': read.files['workflows/ingest/workflow.ts'].replace(
            "'Save Lead'",
            "'Store Lead'"
          ),
        },
        { base: read.base }
      )
      expect(edited.applied.map(({ key }) => key)).toEqual(['ingest'])
      const files = Object.fromEntries(
        Object.entries(read.files).filter(([path]) => !path.startsWith('workflows/ingest/'))
      )

      const stale = await refusal(apply(workspaceId, files, { base: read.base, allowDelete: true }))

      expect(codes(stale.diagnostics)).toEqual(['E_APPLY_STALE'])
      expect(stale.diagnostics[0]).toMatchObject({ kind: 'workflow', key: 'ingest' })
      expect((await workflows(workspaceId)).map((stored) => stored.name).sort()).toEqual([
        'Ingest',
        'Intake',
      ])
    }
  )

  check(
    'refuses removing a select option its cells use without --allow-delete, and counts them',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const won = await optionId(workspaceId, 'status', 'won')
      await insertRow(workspaceId, { email: 'a@b.c', status: won })
      const files = {
        ...read.files,
        'tables/leads.ts': read.files['tables/leads.ts'].replace("'won'", "'closed'"),
      }
      const before = await tableSnapshot(workspaceId)

      const dryRun = await apply(workspaceId, files, { base: read.base, dryRun: true })
      expect(dryRun.plan.find((change) => change.key === 'leads')?.destructive).toEqual({
        what: 'cells',
        counts: { columns: 0, options: 1, cells: 1 },
      })
      const refused = await refusal(apply(workspaceId, files, { base: read.base }))

      expect(codes(refused.diagnostics)).toEqual(['E_APPLY_DELETE_NOT_ALLOWED'])
      expect(refused.diagnostics[0].message).toContain('removes 1 select option(s)')
      expect(await tableSnapshot(workspaceId)).toEqual(before)

      const applied = await apply(workspaceId, files, { base: read.base, allowDelete: true })

      expect(applied.failed).toBeUndefined()
      expect(await optionId(workspaceId, 'status', 'closed')).not.toBe('')
    }
  )

  check(
    'counts only the workflows an apply evaluates toward its workflow limit, not unchanged folders',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const unchanged = Object.fromEntries(
        Array.from({ length: WORKSPACE_SOURCE_LIMITS.maxWorkflows + 1 }, (_, index) => [
          `workflows/copy-${index}/.sim/base.json`,
          read.files['workflows/ingest/.sim/base.json'],
        ])
      )

      const result = await apply(
        workspaceId,
        { 'tables/leads.ts': read.files['tables/leads.ts'], ...unchanged },
        { base: read.base, dryRun: true }
      )

      expect(codes(result.diagnostics)).toEqual([])
      expect(
        result.plan.filter((change) => change.kind === 'workflow' && change.action === 'noop')
      ).toHaveLength(WORKSPACE_SOURCE_LIMITS.maxWorkflows + 1)
    }
  )

  check('renames a schema-locked table, since its name is not part of its schema', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    const [leads] = await tables(workspaceId)
    await db
      .update(userTableDefinitions)
      .set({ schemaLocked: true })
      .where(eq(userTableDefinitions.id, leads.id))
    const files = {
      ...read.files,
      'tables/leads.ts': read.files['tables/leads.ts'].replace(
        "name: 'leads',",
        "name: 'prospects',"
      ),
    }

    const result = await apply(workspaceId, files, { base: read.base })

    expect(result.failed).toBeUndefined()
    expect((await tables(workspaceId)).map((table) => table.name)).toEqual(['prospects'])
  })

  check(
    'refuses at plan time a unique column whose rows share a value, writing nothing',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await taggedLeads(workspaceId)
      await insertRow(workspaceId, { email: 'a@b.c' })
      await insertRow(workspaceId, { email: 'a@b.c' })
      const files = {
        'tables/leads.ts': read.files['tables/leads.ts']
          .replace("name: 'leads',", "name: 'leads',\n  description: 'Inbound leads',")
          .replace(
            'column.string({ required: true })',
            'column.string({ required: true, unique: true })'
          ),
      }
      const before = await tableSnapshot(workspaceId)

      const refused = await refusal(apply(workspaceId, files, { base: read.base, only: ['table'] }))

      expect(codes(refused.diagnostics)).toEqual(['E_APPLY_REFUSED'])
      expect(refused.diagnostics[0].message).toContain('"email" cannot become unique')
      expect(await tableSnapshot(workspaceId)).toEqual(before)
    }
  )

  check(
    'refuses at plan time to drop a column of a delete-locked table, writing nothing',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const [leads] = await tables(workspaceId)
      await db
        .update(userTableDefinitions)
        .set({ deleteLocked: true })
        .where(eq(userTableDefinitions.id, leads.id))
      const files = {
        ...read.files,
        'tables/leads.ts': read.files['tables/leads.ts'].replace(/\n {4}status: .*\n/, '\n'),
      }
      const before = await tableSnapshot(workspaceId)

      const locked = await refusal(
        apply(workspaceId, files, { base: read.base, allowDelete: true })
      )

      expect(locked.code).toBe('locked')
      expect(codes(locked.diagnostics)).toEqual(['E_APPLY_LOCKED'])
      expect(await tableSnapshot(workspaceId)).toEqual(before)
    }
  )

  check(
    'refuses removing an option a multi-select cell keeps beside others without --allow-delete',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await taggedLeads(workspaceId)
      const [a, b] = [
        await optionId(workspaceId, 'tags', 'a'),
        await optionId(workspaceId, 'tags', 'b'),
      ]
      await insertRow(workspaceId, { email: 'a@b.c', tags: [a, b] })
      const files = { 'tables/leads.ts': read.files['tables/leads.ts'].replace("'a', 'b'", "'a'") }
      const before = await tableSnapshot(workspaceId)

      const refused = await refusal(apply(workspaceId, files, { base: read.base, only: ['table'] }))

      expect(codes(refused.diagnostics)).toEqual(['E_APPLY_DELETE_NOT_ALLOWED'])
      expect(refused.diagnostics[0].message).toContain('losing 1 cell(s)')
      expect(await tableSnapshot(workspaceId)).toEqual(before)
    }
  )
})
