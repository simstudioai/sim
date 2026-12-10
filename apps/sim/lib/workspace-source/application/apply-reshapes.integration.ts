import { db } from '@sim/db'
import { auditLog, userTableDefinitions, userTableRows } from '@sim/db/schema'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import * as columnUseCases from '@/lib/table/application/columns'
import * as tableReshape from '@/lib/table/application/reshape'
import * as tableUseCases from '@/lib/table/application/tables'
import * as columnService from '@/lib/table/columns/service'
import {
  apply,
  applySuite,
  get,
  insertRow,
  LEADS,
  newWorkspace,
  optionId,
  owner,
  setUp,
  storedTable,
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
  'WORKSPACE_SOURCE_APPLY_RESHAPES_REPORT_PATH',
  'workspace-source-apply-reshapes.json'
)

const PAIRS = `// @sim-sdk 1
import { column, defineTable } from '@sim/workflow-sdk/workspace'

export default defineTable({
  name: 'pairs',
  columns: {
    a: column.string(),
    b: column.string(),
  },
})
`

describe('workspace source apply', () => {
  check(
    'renames an option’s letter case on a delete-locked table, since it keeps the option',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await taggedLeads(workspaceId)
      const a = await optionId(workspaceId, 'tags', 'a')
      await insertRow(workspaceId, { email: 'a@b.c', tags: [a] })
      const { id } = await storedTable(workspaceId)
      await db
        .update(userTableDefinitions)
        .set({ deleteLocked: true })
        .where(eq(userTableDefinitions.id, id))
      const files = {
        'tables/leads.ts': read.files['tables/leads.ts'].replace("'a', 'b'", "'A', 'b'"),
      }

      const renamed = await apply(workspaceId, files, { base: read.base, only: ['table'] })

      expect(renamed.failed).toBeUndefined()
      expect(codes(renamed.diagnostics, 'error')).toEqual([])
      expect(await optionId(workspaceId, 'tags', 'A')).toBe(a)
    }
  )

  check(
    'refuses as stale a change to a table whose column the server replaced with a same-named one',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await taggedLeads(workspaceId)
      const { id: tableId } = await storedTable(workspaceId)
      await columnUseCases.deleteTableColumnUseCase.execute({
        principal: owner,
        input: { tableId, workspaceId, columnName: 'rank' },
      })
      await columnUseCases.addTableColumnUseCase.execute({
        principal: owner,
        input: {
          tableId,
          workspaceId,
          column: {
            name: 'rank',
            type: 'select',
            options: [
              { id: generateId(), name: '1' },
              { id: generateId(), name: '2' },
            ],
          },
        },
      })
      await insertRow(workspaceId, {
        email: 'a@b.c',
        rank: await optionId(workspaceId, 'rank', '1'),
      })
      const files = {
        'tables/leads.ts': read.files['tables/leads.ts'].replace(
          "name: 'leads',",
          "name: 'leads',\n  description: 'Inbound leads',"
        ),
      }
      const before = await tableSnapshot(workspaceId)

      const refused = await refusal(
        apply(workspaceId, files, { base: read.base, only: ['table'], allowDelete: true })
      )

      expect(codes(refused.diagnostics)).toEqual(['E_APPLY_STALE'])
      expect(await tableSnapshot(workspaceId)).toEqual(before)
    }
  )

  check(
    'refuses at plan time a switch to single-select while a row keeps several options, and allows it once a removal leaves one',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await taggedLeads(workspaceId)
      const [a, b] = [
        await optionId(workspaceId, 'tags', 'a'),
        await optionId(workspaceId, 'tags', 'b'),
      ]
      await insertRow(workspaceId, { email: 'a@b.c', tags: [a, b] })
      const single = (options: string) => ({
        'tables/leads.ts': read.files['tables/leads.ts'].replace(
          "options: ['a', 'b'], multiple: true",
          `options: [${options}]`
        ),
      })
      const before = await tableSnapshot(workspaceId)

      const refused = await refusal(
        apply(workspaceId, single("'a', 'b'"), { base: read.base, only: ['table'] })
      )

      expect(codes(refused.diagnostics)).toEqual(['E_APPLY_REFUSED'])
      expect(refused.diagnostics[0].message).toContain('1 row(s) keep several options')
      expect(await tableSnapshot(workspaceId)).toEqual(before)

      const narrowed = await apply(workspaceId, single("'a'"), {
        base: read.base,
        only: ['table'],
        allowDelete: true,
      })

      expect(narrowed.failed).toBeUndefined()
      const tags = (await storedTable(workspaceId)).schema.columns.find(
        (column) => column.name === 'tags'
      )
      expect(tags?.multiple).toBeFalsy()
    }
  )

  check('converts a select column to numbers by its option names', async () => {
    const workspaceId = await newWorkspace()
    const read = await taggedLeads(workspaceId)
    await insertRow(workspaceId, {
      email: 'a@b.c',
      rank: await optionId(workspaceId, 'rank', '2'),
    })
    const files = {
      'tables/leads.ts': read.files['tables/leads.ts'].replace(
        "rank: column.select({ options: ['1', '2'] })",
        'rank: column.number()'
      ),
    }
    expect(files['tables/leads.ts']).toContain('rank: column.number()')

    const result = await apply(workspaceId, files, { base: read.base, only: ['table'] })

    expect(result.failed).toBeUndefined()
    const [row] = await db
      .select({ data: userTableRows.data })
      .from(userTableRows)
      .where(eq(userTableRows.workspaceId, workspaceId))
    const rank = (await storedTable(workspaceId)).schema.columns.find(
      (column) => column.name === 'rank'
    )
    expect(rank?.type).toBe('number')
    expect((row.data as Record<string, unknown>)[rank?.id ?? '']).toBe(2)
  })

  check(
    'a renamed workflow folder updates its workflow and plans no delete, even with --allow-delete',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const [ingest] = await workflows(workspaceId)
      const files = Object.fromEntries(
        Object.entries(read.files).map(([path, text]) => [
          path.replace('workflows/ingest/', 'workflows/intake/'),
          path === 'workflows/ingest/workflow.ts'
            ? text.replace("'Save Lead'", "'Store Lead'")
            : text,
        ])
      )

      const result = await apply(workspaceId, files, { base: read.base, allowDelete: true })

      expect(result.failed).toBeUndefined()
      expect(
        result.plan
          .filter((change) => change.action !== 'noop')
          .map(({ kind, key, action }) => `${action} ${kind}:${key}`)
      ).toEqual(['update workflow:intake'])
      expect((await workflows(workspaceId)).map((stored) => stored.id)).toEqual([ingest.id])
      expect(result.base.resources['workflow:intake']?.id).toBe(ingest.id)
    }
  )

  check('refuses deleting a table changed on the server since the directory was read', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    const [leads] = await tables(workspaceId)
    await tableUseCases.updateTableUseCase.execute({
      principal: owner,
      input: { tableId: leads.id, workspaceId, description: 'Edited in the UI' },
    })
    const files = Object.fromEntries(
      Object.entries(read.files).filter(([path]) => path.startsWith('workflows/'))
    )

    const stale = await refusal(
      apply(workspaceId, files, { base: read.base, allowDelete: true, only: ['table'] })
    )

    expect(codes(stale.diagnostics)).toEqual(['E_APPLY_STALE'])
    expect(await tables(workspaceId)).toHaveLength(1)
  })

  check('a table delete re-checks the table before writing, and stops if it moved', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    const [leads] = await tables(workspaceId)
    const authorize = tableUseCases.deleteTableUseCase.authorize
    const racing = vi
      .spyOn(tableUseCases.deleteTableUseCase, 'authorize')
      .mockImplementation(async (args) => {
        await tableUseCases.updateTableUseCase.execute({
          principal: owner,
          input: { tableId: leads.id, workspaceId, description: 'Edited while planning' },
        })
        return authorize(args)
      })
    const files = Object.fromEntries(
      Object.entries(read.files).filter(([path]) => path.startsWith('workflows/'))
    )

    const result = await apply(workspaceId, files, {
      base: read.base,
      allowDelete: true,
      only: ['table'],
    }).finally(() => racing.mockRestore())

    expect(result.failed).toMatchObject({ kind: 'table', key: 'leads', code: 'E_APPLY_STALE' })
    expect(await tables(workspaceId)).toHaveLength(1)
  })

  check(
    'a table update that fails mid-reshape commits nothing, and a re-run applies it whole',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      await insertRow(workspaceId, {
        email: 'a@b.c',
        status: await optionId(workspaceId, 'status', 'won'),
      })
      const files = {
        ...read.files,
        'tables/leads.ts': read.files['tables/leads.ts']
          .replace("name: 'leads',", "name: 'leads',\n  description: 'Inbound leads',")
          .replace(/\n {4}status: .*\n/, '\n')
          .replace(
            'email: column.string({ required: true })',
            "email: column.string({ name: 'contact', required: true })"
          )
          .replace('columns: {', 'columns: {\n    score: column.number(),'),
      }
      const before = await tableSnapshot(workspaceId)
      const rows = await db
        .select()
        .from(userTableRows)
        .where(eq(userTableRows.workspaceId, workspaceId))
      const failing = vi
        .spyOn(columnService, 'addTableColumn')
        .mockRejectedValue(new Error('connection reset'))

      let adds = 0
      const failed = await apply(workspaceId, files, {
        base: read.base,
        allowDelete: true,
      }).finally(() => {
        adds = failing.mock.calls.length
        failing.mockRestore()
      })

      expect(failed.failed).toMatchObject({ kind: 'table', key: 'leads', code: 'E_APPLY_FAILED' })
      expect(adds).toBe(1)
      expect(await tableSnapshot(workspaceId)).toEqual(before)
      expect(
        await db.select().from(userTableRows).where(eq(userTableRows.workspaceId, workspaceId))
      ).toEqual(rows)
      expect(failed.base.resources['table:leads']).toEqual(read.base.resources['table:leads'])

      const rerun = await apply(workspaceId, files, { base: failed.base, allowDelete: true })

      expect(rerun.failed).toBeUndefined()
      expect(rerun.plan.find((change) => change.key === 'leads')?.fields).toEqual(
        expect.arrayContaining(['description', 'columns.status (drop)', 'columns.score (add)'])
      )
      const table = await storedTable(workspaceId)
      expect(table.description).toBe('Inbound leads')
      expect(table.schema.columns.map((column) => column.name)).toEqual(['contact', 'score'])
    }
  )

  check('a table reshape commits its fields and every column change together', async () => {
    const workspaceId = await newWorkspace()
    const read = await setUp(workspaceId)
    await insertRow(workspaceId, { email: 'a@b.c' })
    const { id: tableId } = await storedTable(workspaceId)
    const emailId = (await storedTable(workspaceId)).schema.columns.find(
      (column) => column.name === 'email'
    )?.id
    const files = {
      ...read.files,
      'tables/leads.ts': read.files['tables/leads.ts']
        .replace("name: 'leads',", "name: 'leads',\n  description: 'Inbound leads',")
        .replace(/\n {4}status: .*\n/, '\n')
        .replace(
          'email: column.string({ required: true })',
          "email: column.string({ name: 'contact', required: true })"
        )
        .replace('columns: {', 'columns: {\n    score: column.number(),'),
    }
    const reshape = vi.spyOn(tableReshape.reshapeTableUseCase, 'execute')

    let reshapes = 0
    const result = await apply(workspaceId, files, { base: read.base, allowDelete: true }).finally(
      () => {
        reshapes = reshape.mock.calls.length
        reshape.mockRestore()
      }
    )

    expect(result.failed).toBeUndefined()
    expect(reshapes).toBe(1)
    const table = await storedTable(workspaceId)
    expect(table.id).toBe(tableId)
    expect(table.description).toBe('Inbound leads')
    expect(table.schema.columns.map(({ name, type }) => `${name}:${type}`)).toEqual([
      'contact:string',
      'score:number',
    ])
    const [row] = await db
      .select({ data: userTableRows.data })
      .from(userTableRows)
      .where(eq(userTableRows.workspaceId, workspaceId))
    expect((row.data as Record<string, unknown>)[emailId ?? '']).toBe('a@b.c')
    const again = await apply(workspaceId, { ...files, ...result.files }, { base: result.base })
    expect(again.plan.find((change) => change.key === 'leads')?.action).toBe('noop')
    // The audit names each column, as the single-column use cases do, never its id.
    await vi.waitFor(async () => {
      const descriptions = (
        await db
          .select({ description: auditLog.description })
          .from(auditLog)
          .where(eq(auditLog.workspaceId, workspaceId))
      ).map((entry) => entry.description)
      expect(descriptions).toContain('Deleted column "status" from table "leads"')
      expect(descriptions).toContain('Updated column "email" in table "leads"')
    })
  })

  check(
    'renames columns into names other renames free, a chain and a swap, keeping their cells',
    async () => {
      const workspaceId = await newWorkspace()
      const created = await apply(
        workspaceId,
        { 'tables/pairs.ts': PAIRS },
        { kinds: ['table'], only: ['table'] }
      )
      expect(created.failed).toBeUndefined()
      const read = await get(workspaceId)
      await insertRow(workspaceId, { a: 'first', b: 'second' })
      const cellsByName = async () => {
        const table = await storedTable(workspaceId)
        const [row] = await db
          .select({ data: userTableRows.data })
          .from(userTableRows)
          .where(eq(userTableRows.workspaceId, workspaceId))
        const data = row.data as Record<string, unknown>
        return Object.fromEntries(
          table.schema.columns.map((column) => [column.name, data[column.id ?? column.name]])
        )
      }
      const declare = (a: string, b: string) => ({
        'tables/pairs.ts': PAIRS.replace(
          'a: column.string(),\n    b: column.string(),',
          `a: column.string({ name: '${a}' }),\n    b: column.string({ name: '${b}' }),`
        ),
      })

      const chained = await apply(workspaceId, declare('b', 'c'), {
        base: read.base,
        only: ['table'],
      })

      expect(chained.failed).toBeUndefined()
      expect(await cellsByName()).toEqual({ b: 'first', c: 'second' })

      const swapped = await apply(workspaceId, declare('c', 'b'), {
        base: chained.base,
        only: ['table'],
      })

      expect(swapped.failed).toBeUndefined()
      expect(await cellsByName()).toEqual({ c: 'first', b: 'second' })
    }
  )

  check('a reshape swapping two columns addressed by name keeps their cells', async () => {
    const workspaceId = await newWorkspace()
    const created = await apply(
      workspaceId,
      { 'tables/pairs.ts': PAIRS },
      { kinds: ['table'], only: ['table'] }
    )
    expect(created.failed).toBeUndefined()
    await insertRow(workspaceId, { a: 'first', b: 'second' })
    const { id: tableId } = await storedTable(workspaceId)

    await tableReshape.reshapeTableUseCase.execute({
      principal: owner,
      input: {
        tableId,
        workspaceId,
        update: [
          { columnName: 'a', updates: { name: 'b' } },
          { columnName: 'b', updates: { name: 'a' } },
        ],
      },
    })

    const table = await storedTable(workspaceId)
    const [row] = await db
      .select({ data: userTableRows.data })
      .from(userTableRows)
      .where(eq(userTableRows.workspaceId, workspaceId))
    const data = row.data as Record<string, unknown>
    expect(
      Object.fromEntries(
        table.schema.columns.map((column) => [column.name, data[column.id ?? column.name]])
      )
    ).toEqual({ b: 'first', a: 'second' })
  })

  check('moves a one-per-table column type from one column to another in one apply', async () => {
    const workspaceId = await newWorkspace()
    const declare = (ttl: 'a' | 'b') => ({
      'tables/pairs.ts': PAIRS.replace(
        'a: column.string(),\n    b: column.string(),',
        ttl === 'a'
          ? 'a: column.ttl(),\n    b: column.string(),'
          : 'a: column.string(),\n    b: column.ttl(),'
      ),
    })
    const types = async () =>
      (await storedTable(workspaceId)).schema.columns.map((column) => [column.name, column.type])
    const created = await apply(workspaceId, declare('b'), { kinds: ['table'], only: ['table'] })
    expect(created.failed).toBeUndefined()

    const moved = await apply(workspaceId, declare('a'), { base: created.base, only: ['table'] })
    const back = await apply(workspaceId, declare('b'), { base: moved.base, only: ['table'] })

    expect([moved.failed, back.failed]).toEqual([undefined, undefined])
    expect(await types()).toEqual([
      ['a', 'string'],
      ['b', 'ttl'],
    ])
  })

  check(
    'an adopt whose changes fail leaves the table unbound and unchanged, and a re-run adopts it',
    async () => {
      const workspaceId = await newWorkspace()
      await tableUseCases.createTableUseCase.execute({
        principal: owner,
        input: {
          workspaceId,
          name: 'leads',
          schema: { columns: [{ name: 'email', type: 'string', required: true }] },
        },
      })
      const files = { 'tables/leads.ts': LEADS }
      const before = await tableSnapshot(workspaceId)
      const failing = vi
        .spyOn(columnService, 'addTableColumn')
        .mockRejectedValue(new Error('connection reset'))

      const failed = await apply(workspaceId, files, {
        kinds: ['table'],
        only: ['table'],
      }).finally(() => failing.mockRestore())

      expect(failed.failed).toMatchObject({ kind: 'table', key: 'leads' })
      expect(failed.base.resources['table:leads']).toBeUndefined()
      expect(await tableSnapshot(workspaceId)).toEqual(before)

      const rerun = await apply(workspaceId, files, {
        base: failed.base,
        kinds: ['table'],
        only: ['table'],
      })

      expect(rerun.failed).toBeUndefined()
      expect(rerun.applied).toMatchObject([{ action: 'adopt', key: 'leads' }])
      expect((await storedTable(workspaceId)).schema.columns.map((column) => column.name)).toEqual([
        'email',
        'status',
      ])
    }
  )
})
