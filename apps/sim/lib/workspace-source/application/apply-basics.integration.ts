import { db } from '@sim/db'
import { auditLog, userTableDefinitions, userTableRows, workspaceResourceKey } from '@sim/db/schema'
import {
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { realtimeNotifyMock } from '@sim/testing/mocks/realtime-notify.mock'
import { generateId } from '@sim/utils/id'
import { isRecordLike } from '@sim/utils/object'
import { and, eq } from 'drizzle-orm'
import { describe, expect, vi } from 'vitest'
import * as tableUseCases from '@/lib/table/application/tables'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'
import {
  apply,
  applySuite,
  get,
  INGEST,
  LEADS,
  newWorkspace,
  owner,
  readerId,
  STARTER,
  setUp,
  storedTable,
  tableSnapshot,
  tables,
  workflows,
} from '@/lib/workspace-source/application/apply.test-helpers'
import { codes, refusal } from '@/lib/workspace-source/application/workspace-source.test-helpers'

vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/realtime/notify', () => realtimeNotifyMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const check = applySuite(
  'WORKSPACE_SOURCE_APPLY_BASICS_REPORT_PATH',
  'workspace-source-apply-basics.json'
)

const reader = createSessionPrincipal({ userId: readerId, sessionId: generateId() })

describe('workspace source apply', () => {
  check(
    'a real apply reports each finding of a written workflow once, as its dry run does',
    async () => {
      const workspaceId = await newWorkspace()
      const files = {
        ...STARTER,
        'workflows/ingest/workflow.ts': INGEST.replace(
          'data: { email: start.email },',
          'data: { email: start.email, note: env.QA_NOT_SET },'
        ).replace('import { table,', 'import { env, table,'),
      }
      const once = (diagnostics: ReadonlyArray<{ code: string; severity: string }>) =>
        codes(diagnostics, 'warning').filter((code) => code === 'W_ENV_UNKNOWN')

      const planned = await apply(workspaceId, files, { dryRun: true })
      expect(once(planned.diagnostics)).toEqual(['W_ENV_UNKNOWN'])
      const written = await apply(workspaceId, files)
      expect(written.failed).toBeUndefined()
      expect(once(written.diagnostics)).toEqual(['W_ENV_UNKNOWN'])
    }
  )

  check(
    'a workflow edited on both sides is refused as stale with the hint every other kind gives',
    async () => {
      const workspaceId = await newWorkspace()
      await apply(workspaceId, STARTER)
      const read = await get(workspaceId)
      const entry = 'workflows/ingest/workflow.ts'
      const renamedTo = (name: string) => ({
        ...read.files,
        [entry]: read.files[entry].replace("'Save Lead'", `'${name}'`),
      })
      await apply(workspaceId, renamedTo('Store Lead'), { base: read.base })

      const stale = await refusal(apply(workspaceId, renamedTo('Keep Lead'), { base: read.base }))

      expect(stale.diagnostics).toEqual([
        expect.objectContaining({
          code: 'E_APPLY_STALE',
          kind: 'workflow',
          key: 'ingest',
          hint: expect.stringContaining('sim workspaces source get'),
        }),
      ])
    }
  )

  check(
    'every audit entry an apply writes carries its apply id, and the next apply has another',
    async () => {
      const workspaceId = await newWorkspace()

      const first = await apply(workspaceId, STARTER)
      const second = await apply(
        workspaceId,
        { 'tables/leads.ts': LEADS.replace("'won'", "'won', 'lost'") },
        { base: first.base, kinds: ['table'] }
      )

      expect(first.applyId).toEqual(expect.any(String))
      expect(second.applyId).toEqual(expect.any(String))
      expect(second.applyId).not.toBe(first.applyId)
      await vi.waitFor(async () => {
        const rows = await db
          .select({ action: auditLog.action, metadata: auditLog.metadata })
          .from(auditLog)
          .where(eq(auditLog.workspaceId, workspaceId))
        expect(
          rows.filter(
            (row) =>
              !isRecordLike(row.metadata) ||
              (row.metadata.correlationId !== first.applyId &&
                row.metadata.correlationId !== second.applyId)
          )
        ).toEqual([])
        const grouped = (applyId: string | undefined) =>
          rows
            .filter((row) => isRecordLike(row.metadata) && row.metadata.correlationId === applyId)
            .map((row) => row.action)
            .sort()
        expect(grouped(first.applyId)).toEqual([
          'table.created',
          'workflow.created',
          'workspace.updated',
        ])
        expect(grouped(second.applyId)).toEqual(
          expect.arrayContaining(['table.updated', 'workspace.updated'])
        )
      })
    }
  )

  check(
    'the commit and repository an apply names are in its audit entries, the workflow writes included',
    async () => {
      const workspaceId = await newWorkspace()
      const provenance = {
        client: 'cli' as const,
        gitSha: '0123abcd',
        repo: 'git@github.com:acme/flows.git',
      }

      const created = await apply(workspaceId, STARTER, { provenance })
      const read = await get(workspaceId)
      const updated = await apply(
        workspaceId,
        {
          ...read.files,
          'workflows/ingest/workflow.ts': read.files['workflows/ingest/workflow.ts'].replace(
            "'Save Lead'",
            "'Store Lead'"
          ),
        },
        { base: read.base, provenance }
      )
      expect(updated.applied.map(({ key, action }) => `${action} ${key}`)).toEqual([
        'update ingest',
      ])

      const recorded = async (applyId: string | undefined, workflowAction: string) => {
        const rows = await db
          .select({ action: auditLog.action, metadata: auditLog.metadata })
          .from(auditLog)
          .where(eq(auditLog.workspaceId, workspaceId))
        return rows
          .filter(
            (row) =>
              isRecordLike(row.metadata) &&
              row.metadata.correlationId === applyId &&
              (row.action === 'workspace.updated' || row.action === workflowAction)
          )
          .map((row) => row.metadata)
      }
      await vi.waitFor(async () => {
        for (const entries of [
          await recorded(created.applyId, 'workflow.created'),
          await recorded(updated.applyId, 'workflow.updated'),
        ]) {
          expect(entries).toHaveLength(2)
          for (const metadata of entries) {
            expect(metadata).toMatchObject({
              client: 'cli',
              gitSha: '0123abcd',
              repo: provenance.repo,
            })
          }
        }
      })
    }
  )

  check('creates a table and a workflow that writes to it in one apply', async () => {
    const workspaceId = await newWorkspace()

    const dryRun = await apply(workspaceId, STARTER, { dryRun: true })
    expect(codes(dryRun.diagnostics)).toEqual([])
    expect(dryRun.plan.map(({ kind, key, action }) => `${action} ${kind}:${key}`)).toEqual([
      'create table:leads',
      'create workflow:ingest',
    ])
    expect(await tables(workspaceId)).toEqual([])

    const result = await apply(workspaceId, STARTER)

    expect(result.failed).toBeUndefined()
    const [leads] = await tables(workspaceId)
    expect(leads?.name).toBe('leads')
    const [ingest] = await workflows(workspaceId)
    const state = await loadWorkflowFromNormalizedTables(ingest.id)
    const tableIds = Object.values(state?.blocks ?? {}).map(
      (block) => block.subBlocks?.tableSelector?.value
    )
    expect(tableIds).toContain(leads.id)
    expect(result.base.resources['table:leads']?.id).toBe(leads.id)
    expect(result.base.resources['workflow:ingest']?.id).toBe(ingest.id)
    expect(Object.keys(result.files).sort()).toEqual([
      'tables/leads.ts',
      'workflows/ingest/.sim/base.json',
      'workflows/ingest/.sim/lock.json',
      'workflows/ingest/workflow.ts',
    ])
  })

  check(
    're-applying a fresh get changes nothing, and a get reproduces the apply byte for byte',
    async () => {
      const workspaceId = await newWorkspace()
      const created = await apply(workspaceId, STARTER)
      const read = await get(workspaceId)
      expect(read.files).toEqual(created.files)
      expect(read.base).toEqual(created.base)
      const before = await tableSnapshot(workspaceId)
      const workflowsBefore = await workflows(workspaceId)

      const again = await apply(workspaceId, read.files, { base: read.base })

      expect(again.plan.every((change) => change.action === 'noop')).toBe(true)
      expect(again.applied).toEqual([])
      expect(await tableSnapshot(workspaceId)).toEqual(before)
      expect(await workflows(workspaceId)).toEqual(workflowsBefore)
    }
  )

  check(
    'refuses to drop a column holding data without --allow-delete, and drops it with it',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const leads = await storedTable(workspaceId)
      const statusId = leads.schema.columns.find((column) => column.name === 'status')?.id ?? ''
      await db.insert(userTableRows).values({
        id: generateId(),
        tableId: leads.id,
        workspaceId,
        data: { [leads.schema.columns[0].id ?? '']: 'a@b.c', [statusId]: 'x' },
        position: 0,
      })
      const files = {
        ...read.files,
        'tables/leads.ts': read.files['tables/leads.ts'].replace(/\n {4}status: .*\n/, '\n'),
      }
      const before = await tableSnapshot(workspaceId)

      const refused = await refusal(apply(workspaceId, files, { base: read.base }))

      expect(codes(refused.diagnostics)).toEqual(['E_APPLY_DELETE_NOT_ALLOWED'])
      expect(refused.diagnostics[0].message).toContain('1 cell(s)')
      expect(await tableSnapshot(workspaceId)).toEqual(before)

      const dropped = await apply(workspaceId, files, { base: read.base, allowDelete: true })

      expect(dropped.failed).toBeUndefined()
      const after = await storedTable(workspaceId)
      expect(after.schema.columns.map((column) => column.name)).toEqual(['email'])
    }
  )

  check(
    'refuses an edit to a table changed on the server, and only notes a change it leaves alone',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const [leads] = await tables(workspaceId)
      await tableUseCases.updateTableUseCase.execute({
        principal: owner,
        input: { tableId: leads.id, workspaceId, description: 'Edited in the UI' },
      })
      const before = await tableSnapshot(workspaceId)
      const edited = {
        ...read.files,
        'tables/leads.ts': read.files['tables/leads.ts'].replace(
          "name: 'leads',",
          "name: 'leads2',"
        ),
      }

      const stale = await refusal(apply(workspaceId, edited, { base: read.base }))

      expect(stale.code).toBe('conflict')
      expect(stale.stale).toBe(true)
      expect(codes(stale.diagnostics)).toEqual(['E_APPLY_STALE'])
      expect(await tableSnapshot(workspaceId)).toEqual(before)

      const untouched = await apply(workspaceId, read.files, { base: read.base })
      expect(untouched.applied).toEqual([])
      expect(codes(untouched.diagnostics, 'warning')).toContain('W_SERVER_CHANGED')
      expect(await tableSnapshot(workspaceId)).toEqual(before)
    }
  )

  check('refuses a change to a schema-locked table before writing anything', async () => {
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
        'columns: {',
        'columns: {\n    score: column.number(),'
      ),
      'tables/accounts.ts': LEADS.replace("name: 'leads'", "name: 'accounts'"),
    }

    const locked = await refusal(apply(workspaceId, files, { base: read.base }))

    expect(locked.code).toBe('locked')
    expect(codes(locked.diagnostics)).toEqual(['E_APPLY_LOCKED'])
    expect((await tables(workspaceId)).map((table) => table.name)).toEqual(['leads'])
  })

  check(
    'a write that fails mid-apply keeps what was written, stops, and a re-run converges',
    async () => {
      const workspaceId = await newWorkspace()
      const files = {
        ...STARTER,
        'tables/accounts.ts': LEADS.replace("name: 'leads'", "name: 'accounts'"),
      }
      const createTable = tableUseCases.createTableUseCase.execute
      const failing = vi
        .spyOn(tableUseCases.createTableUseCase, 'execute')
        .mockImplementation(async (args) => {
          if (args.input.name === 'accounts') throw new Error('connection reset')
          return createTable(args)
        })

      const partial = await apply(workspaceId, files).finally(() => failing.mockRestore())

      expect(partial.applied.map(({ kind, key }) => `${kind}:${key}`)).toEqual(['table:leads'])
      expect(partial.failed).toMatchObject({
        kind: 'table',
        key: 'accounts',
        code: 'E_APPLY_FAILED',
      })
      expect(Object.keys(partial.base.resources)).toEqual(['table:leads'])
      expect(await workflows(workspaceId)).toEqual([])

      const rerun = await apply(workspaceId, files, { base: partial.base })

      expect(rerun.failed).toBeUndefined()
      expect(rerun.plan.map(({ kind, key, action }) => `${action} ${kind}:${key}`)).toEqual([
        'noop table:leads',
        'create table:accounts',
        'create workflow:ingest',
      ])
      expect((await tables(workspaceId)).map((table) => table.name).sort()).toEqual([
        'accounts',
        'leads',
      ])
    }
  )

  check(
    'a workspace API key is refused workflows at plan time and may apply tables alone',
    async () => {
      const workspaceId = await newWorkspace()
      const key = createWorkspaceApiKeyPrincipal({ workspaceId, keyId: generateId() })

      const refused = await refusal(apply(workspaceId, STARTER, { principal: key }))

      expect(codes(refused.diagnostics)).toEqual(['E_APPLY_FORBIDDEN'])
      expect(refused.diagnostics.find((finding) => finding.severity === 'error')).toMatchObject({
        kind: 'workflow',
        key: 'ingest',
      })
      expect(await tables(workspaceId)).toEqual([])

      const tablesOnly = await apply(workspaceId, STARTER, { principal: key, only: ['table'] })

      expect(tablesOnly.applied.map(({ kind, key: resource }) => `${kind}:${resource}`)).toEqual([
        'table:leads',
      ])
    }
  )

  check('refuses a read-only member before planning anything', async () => {
    const workspaceId = await newWorkspace()

    const error = await apply(workspaceId, STARTER, { principal: reader }).then(
      () => null,
      (caught: unknown) => caught
    )

    expect(error).toMatchObject({ code: 'forbidden' })
    expect(await tables(workspaceId)).toEqual([])
  })

  check(
    'keeps a deleted table deleted, re-claims its key without a base entry, adopts an unbound table by name, and refuses a taken name',
    async () => {
      const workspaceId = await newWorkspace()
      const read = await setUp(workspaceId)
      const [first] = await tables(workspaceId)
      await tableUseCases.deleteTableUseCase.execute({
        principal: owner,
        input: { tableId: first.id, workspaceId },
      })

      const untouched = await apply(workspaceId, read.files, { base: read.base, only: ['table'] })
      expect(untouched.applied).toEqual([])
      expect(codes(untouched.diagnostics, 'warning')).toContain('W_SERVER_DELETED')
      expect(await tables(workspaceId)).toEqual([])

      const { 'table:leads': _deleted, ...resources } = read.base.resources
      const recreated = await apply(workspaceId, read.files, {
        base: { ...read.base, resources },
        only: ['table'],
      })

      expect(recreated.applied.map(({ action, key }) => `${action} ${key}`)).toContain(
        'create leads'
      )
      expect(codes(recreated.diagnostics, 'info')).toContain('I_KEY_REBOUND')
      const [second] = await tables(workspaceId)
      expect(second.id).not.toBe(first.id)
      const [binding] = await db
        .select({ resourceId: workspaceResourceKey.resourceId })
        .from(workspaceResourceKey)
        .where(
          and(
            eq(workspaceResourceKey.workspaceId, workspaceId),
            eq(workspaceResourceKey.kind, 'table'),
            eq(workspaceResourceKey.key, 'leads')
          )
        )
      expect(binding?.resourceId).toBe(second.id)

      const { table: unbound } = await tableUseCases.createTableUseCase.execute({
        principal: owner,
        input: {
          workspaceId,
          name: 'contacts',
          schema: { columns: [{ name: 'email', type: 'string', required: true }] },
        },
      })
      const adopted = await apply(
        workspaceId,
        { 'tables/people.ts': LEADS.replace("name: 'leads'", "name: 'contacts'") },
        { kinds: ['table'], only: ['table'] }
      )
      expect(adopted.applied).toMatchObject([{ action: 'adopt', key: 'people', id: unbound.id }])

      const taken = await refusal(
        apply(workspaceId, { 'tables/other.ts': LEADS }, { kinds: ['table'], only: ['table'] })
      )
      expect(taken.diagnostics).toContainEqual(
        expect.objectContaining({
          code: 'E_NAME_TAKEN',
          file: 'tables/other.ts',
          message:
            'tables/other declares the table name "leads", which belongs to the table under key "leads".',
        })
      )
    }
  )

  check(
    'a missing nested table folder hints one create per missing level, parent first',
    async () => {
      const workspaceId = await newWorkspace()
      const nested = LEADS.replace("name: 'leads',", "name: 'leads',\n  folder: '/qa/sub',")

      const refused = await refusal(
        apply(workspaceId, { 'tables/leads.ts': nested }, { kinds: ['table'], only: ['table'] })
      )

      expect(refused.diagnostics).toEqual([
        expect.objectContaining({
          code: 'E_TABLE_FOLDER',
          file: 'tables/leads.ts',
          hint: expect.stringContaining(
            'Create it first (`sim tables folders create "qa"`, then `sim tables folders create "qa/sub"`)'
          ),
        }),
      ])
    }
  )
})
