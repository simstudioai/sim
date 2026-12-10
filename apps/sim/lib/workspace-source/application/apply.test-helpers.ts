import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { user, userTableDefinitions, userTableRows, workflow } from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, expect } from 'vitest'
import { getTableById } from '@/lib/table/service'
import type { ApplyWorkspaceSourceInput } from '@/lib/workspace-source/application/apply-workspace-source'
import {
  sourceChecks,
  sourceRunner,
  sourceWorkspaces,
} from '@/lib/workspace-source/application/workspace-source.test-helpers'

/** Fixture user who owns every workspace the suite creates. */
export const ownerId = generateId()

/** Fixture user with read-only access to every workspace the suite creates. */
export const readerId = generateId()

/** Session principal for the owner. */
export const owner = createSessionPrincipal({ userId: ownerId, sessionId: generateId() })

const workspaces = sourceWorkspaces()

/** Source of a `leads` table with a required email and a `new`/`won` status select. */
export const LEADS = `// @sim-sdk 1
import { column, defineTable } from '@sim/workflow-sdk/workspace'

export default defineTable({
  name: 'leads',
  columns: {
    email: column.string({ required: true }),
    status: column.select({ options: ['new', 'won'] }),
  },
})
`

/** Source of an `Ingest` workflow whose Start trigger inserts the email into `leads`. */
export const INGEST = `// @sim-sdk 1
import { table, trigger, workflow } from '@sim/workflow-sdk'

export default workflow('Ingest', {}, () => {
  const start = trigger.start('Start', { inputFormat: { email: 'string' } })
  const save = table.insertRow('Save Lead', {
    tableId: table('leads'),
    data: { email: start.email },
  })

  start.to(save)
})
`

/** The directory a check starts from: a table and a workflow that writes to it. */
export const STARTER: Record<string, string> = {
  'tables/leads.ts': LEADS,
  'workflows/ingest/workflow.ts': INGEST,
}

/** Creates a workspace the owner owns and the reader can read; cleaned up on teardown. */
export async function newWorkspace(): Promise<string> {
  return workspaces.create({
    name: 'Workspace source',
    ownerId,
    members: [{ userId: readerId, permission: 'read' }],
  })
}

type ApplyOptions = Partial<Omit<ApplyWorkspaceSourceInput, 'workspaceId' | 'files'>> & {
  principal?: Principal
}

const runner = sourceRunner(['table', 'workflow'], owner)

/**
 * Applies `files` as the owner (or `options.principal`) for the table and workflow kinds, staging
 * any blobs first.
 */
export function apply(
  workspaceId: string,
  files: Record<string, string>,
  options: ApplyOptions = {}
) {
  return runner.apply(workspaceId, { files, ...options })
}

/** Reads the workspace's table and workflow source as the owner. */
export function get(workspaceId: string) {
  return runner.get(workspaceId)
}

/** The workspace's unarchived table definitions, ordered by id. */
export async function tables(workspaceId: string) {
  return db
    .select()
    .from(userTableDefinitions)
    .where(
      and(
        eq(userTableDefinitions.workspaceId, workspaceId),
        isNull(userTableDefinitions.archivedAt)
      )
    )
    .orderBy(userTableDefinitions.id)
}

/** The workspace's unarchived workflows with their name and update time. */
export async function workflows(workspaceId: string) {
  return db
    .select({ id: workflow.id, name: workflow.name, updatedAt: workflow.updatedAt })
    .from(workflow)
    .where(and(eq(workflow.workspaceId, workspaceId), isNull(workflow.archivedAt)))
}

/** The workspace's one stored table, as the table service reads it. */
export async function storedTable(workspaceId: string) {
  const [row] = await tables(workspaceId)
  const table = row ? await getTableById(row.id) : null
  if (!table) throw new Error('The workspace has no table')
  return table
}

/** Every stored table's schema and update time: what "nothing was written" compares. */
export async function tableSnapshot(workspaceId: string) {
  return (await tables(workspaceId)).map(({ id, name, schema, updatedAt }) => ({
    id,
    name,
    schema,
    updatedAt: updatedAt.getTime(),
  }))
}

/** Inserts one row into the workspace's stored table, by column name. */
export async function insertRow(workspaceId: string, cells: Record<string, unknown>) {
  const table = await storedTable(workspaceId)
  const data = Object.fromEntries(
    Object.entries(cells).map(([name, value]) => [
      table.schema.columns.find((column) => column.name === name)?.id ?? name,
      value,
    ])
  )
  await db.insert(userTableRows).values({
    id: generateId(),
    tableId: table.id,
    workspaceId,
    data,
    position: 0,
  })
}

/** The id of a select option of the workspace's stored table. */
export async function optionId(workspaceId: string, columnName: string, optionName: string) {
  const table = await storedTable(workspaceId)
  const column = table.schema.columns.find((candidate) => candidate.name === columnName)
  return column?.options?.find((option) => option.name === optionName)?.id ?? ''
}

const TAGGED_LEADS = `// @sim-sdk 1
import { column, defineTable } from '@sim/workflow-sdk/workspace'

export default defineTable({
  name: 'leads',
  columns: {
    email: column.string({ required: true }),
    tags: column.select({ options: ['a', 'b'], multiple: true }),
    rank: column.select({ options: ['1', '2'] }),
  },
})
`

/** A workspace holding only a leads table with a multi-select and a numeric-named select column. */
export async function taggedLeads(workspaceId: string) {
  const created = await apply(
    workspaceId,
    { 'tables/leads.ts': TAGGED_LEADS },
    { kinds: ['table'], only: ['table'] }
  )
  expect(created.failed).toBeUndefined()
  return get(workspaceId)
}

/** Applies `STARTER`, asserts nothing failed, and returns the resulting source. */
export async function setUp(workspaceId: string) {
  const created = await apply(workspaceId, STARTER)
  expect(created.failed).toBeUndefined()
  return get(workspaceId)
}

/**
 * Registers the fixture users every apply piece runs as and the cleanup of its workspaces, and
 * returns its named checks, reported to `reportEnv` or `test-results/<defaultFile>`.
 */
export function applySuite(reportEnv: string, defaultFile: string) {
  const { check, writeReport } = sourceChecks(reportEnv, defaultFile)
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      [ownerId, readerId].map((id) => ({
        id,
        name: 'Workspace source fixture',
        email: `${id}@workspace-source.invalid`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
  })
  afterAll(async () => {
    await writeReport()
    await workspaces.cleanup()
    await db.delete(user).where(inArray(user.id, [ownerId, readerId]))
  })
  return check
}
