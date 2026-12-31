/**
 * Workflow-group mapping updates against real PostgreSQL: a column rename carried on a mapping
 * update commits with the remap or not at all.
 */
import { db } from '@sim/db'
import { user, userTableDefinitions, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { tableEventsMock } from '@sim/testing/mocks/table-events.mock'
import { tableWorkflowColumnsMock } from '@sim/testing/mocks/table-workflow-columns.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/table/events', () => tableEventsMock)
vi.mock('@/lib/table/workflow-columns', () => tableWorkflowColumnsMock)
vi.mock('@/lib/table/backfill-runner', () => ({ maybeBackfillGroupOutputs: vi.fn() }))

import { getTableById } from '@/lib/table/service'
import type { ColumnDefinition, TableSchema } from '@/lib/table/types'
import { updateWorkflowGroup } from '@/lib/table/workflow-groups/service'

const GROUP_ID = 'group-1'
const WORKFLOW_ID = 'workflow-1'

describe('updateWorkflowGroup folds a column rename into the mapping update', () => {
  const userId = generateId()
  const workspaceId = generateId()

  beforeAll(async () => {
    await db.insert(user).values({
      id: userId,
      name: 'Group rename fixture',
      email: `${userId}@group-rename.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Group rename fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  /** A table whose one workflow group outputs `output` (block-a.old) next to a plain `taken` column. */
  async function insertTable(output: ColumnDefinition): Promise<string> {
    const tableId = generateId()
    const outputId = output.id ?? output.name
    const schema: TableSchema = {
      columns: [output, { id: 'col_taken', name: 'taken', type: 'string' }],
      workflowGroups: [
        {
          id: GROUP_ID,
          workflowId: WORKFLOW_ID,
          name: 'Workflow',
          dependencies: { columns: [] },
          outputs: [{ blockId: 'block-a', path: 'old', columnName: outputId }],
        },
      ],
    }
    await db.insert(userTableDefinitions).values({
      id: tableId,
      workspaceId,
      name: tableId,
      schema,
      createdBy: userId,
    })
    return tableId
  }

  function renameAndRemap(tableId: string, columnRef: string, newName: string) {
    return updateWorkflowGroup(
      {
        tableId,
        workspaceId,
        groupId: GROUP_ID,
        capabilityGovernedUserId: userId,
        capabilityGovernedHoldsGrants: true,
        mappingUpdates: [{ columnName: columnRef, blockId: 'block-b', path: 'new', newName }],
        resolvedMappingTypes: {
          workflowId: WORKFLOW_ID,
          columns: [{ columnName: columnRef, type: 'string' }],
        },
      },
      'test-request'
    )
  }

  async function readSchema(tableId: string): Promise<TableSchema> {
    const table = await getTableById(tableId)
    if (!table) throw new Error('fixture table missing')
    return table.schema
  }

  it('commits the rename and the remap in one write', async () => {
    const tableId = await insertTable({
      id: 'col_out',
      name: 'summary',
      type: 'string',
      workflowGroupId: GROUP_ID,
    })

    await renameAndRemap(tableId, 'col_out', 'headline')

    const schema = await readSchema(tableId)
    expect(schema.columns.find((c) => c.id === 'col_out')?.name).toBe('headline')
    expect(schema.workflowGroups?.[0].outputs).toEqual([
      { blockId: 'block-b', path: 'new', columnName: 'col_out' },
    ])
  })

  it('saves neither change when the new name is taken', async () => {
    const tableId = await insertTable({
      id: 'col_out',
      name: 'summary',
      type: 'string',
      workflowGroupId: GROUP_ID,
    })

    await expect(renameAndRemap(tableId, 'col_out', 'TAKEN')).rejects.toThrow(/already exists/)

    const schema = await readSchema(tableId)
    expect(schema.columns.find((c) => c.id === 'col_out')?.name).toBe('summary')
    expect(schema.workflowGroups?.[0].outputs).toEqual([
      { blockId: 'block-a', path: 'old', columnName: 'col_out' },
    ])
  })

  it('refuses two renames in one batch that land on the same name', async () => {
    const tableId = generateId()
    await db.insert(userTableDefinitions).values({
      id: tableId,
      workspaceId,
      name: tableId,
      schema: {
        columns: [
          { id: 'col_one', name: 'one', type: 'string', workflowGroupId: GROUP_ID },
          { id: 'col_two', name: 'two', type: 'string', workflowGroupId: GROUP_ID },
        ],
        workflowGroups: [
          {
            id: GROUP_ID,
            workflowId: WORKFLOW_ID,
            name: 'Workflow',
            dependencies: { columns: [] },
            outputs: [
              { blockId: 'block-a', path: 'one', columnName: 'col_one' },
              { blockId: 'block-a', path: 'two', columnName: 'col_two' },
            ],
          },
        ],
      } satisfies TableSchema,
      createdBy: userId,
    })

    await expect(
      updateWorkflowGroup(
        {
          tableId,
          workspaceId,
          groupId: GROUP_ID,
          capabilityGovernedUserId: userId,
          capabilityGovernedHoldsGrants: true,
          mappingUpdates: [
            { columnName: 'col_one', blockId: 'block-b', path: 'one', newName: 'same' },
            { columnName: 'col_two', blockId: 'block-b', path: 'two', newName: 'Same' },
          ],
          resolvedMappingTypes: {
            workflowId: WORKFLOW_ID,
            columns: [
              { columnName: 'col_one', type: 'string' },
              { columnName: 'col_two', type: 'string' },
            ],
          },
        },
        'test-request'
      )
    ).rejects.toThrow(/already exists/)

    const schema = await readSchema(tableId)
    expect(schema.columns.map((c) => c.name)).toEqual(['one', 'two'])
  })

  it('accepts a rename chain whose final names are unique', async () => {
    const tableId = generateId()
    await db.insert(userTableDefinitions).values({
      id: tableId,
      workspaceId,
      name: tableId,
      schema: {
        columns: [
          { id: 'col_one', name: 'one', type: 'string', workflowGroupId: GROUP_ID },
          { id: 'col_two', name: 'two', type: 'string', workflowGroupId: GROUP_ID },
        ],
        workflowGroups: [
          {
            id: GROUP_ID,
            workflowId: WORKFLOW_ID,
            name: 'Workflow',
            dependencies: { columns: [] },
            outputs: [
              { blockId: 'block-a', path: 'one', columnName: 'col_one' },
              { blockId: 'block-a', path: 'two', columnName: 'col_two' },
            ],
          },
        ],
      } satisfies TableSchema,
      createdBy: userId,
    })

    await updateWorkflowGroup(
      {
        tableId,
        workspaceId,
        groupId: GROUP_ID,
        capabilityGovernedUserId: userId,
        capabilityGovernedHoldsGrants: true,
        mappingUpdates: [
          { columnName: 'col_one', blockId: 'block-b', path: 'one', newName: 'two' },
          { columnName: 'col_two', blockId: 'block-b', path: 'two', newName: 'three' },
        ],
        resolvedMappingTypes: {
          workflowId: WORKFLOW_ID,
          columns: [
            { columnName: 'col_one', type: 'string' },
            { columnName: 'col_two', type: 'string' },
          ],
        },
      },
      'test-request'
    )

    const schema = await readSchema(tableId)
    expect(schema.columns.map((c) => c.name)).toEqual(['two', 'three'])
  })

  it('stamps a legacy id-less column with its old storage key as its id on rename', async () => {
    const tableId = await insertTable({
      name: 'summary',
      type: 'string',
      workflowGroupId: GROUP_ID,
    })

    await renameAndRemap(tableId, 'summary', 'headline')

    const schema = await readSchema(tableId)
    expect(schema.columns[0]).toMatchObject({ id: 'summary', name: 'headline' })
    expect(schema.workflowGroups?.[0].outputs[0].columnName).toBe('summary')
  })
})
