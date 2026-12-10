/**
 * The agent block's custom-tool read against real PostgreSQL: one principal, one authorization
 * and a fixed number of statements however many tools a run attaches, resolving each id exactly
 * as the single read does.
 */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)

import { db } from '@sim/db'
import { customTools, permissions, user, workflow, workspace } from '@sim/db/schema'
import { captureStatements } from '@sim/db/testing/statements'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import {
  readAvailableCustomToolByIdOrTitleAsExecutor,
  readAvailableCustomToolsByIdsAsExecutor,
} from '@/lib/internal/custom-tools/read-available-by-id-or-title'
import type { ExecutionContext } from '@/executor/types'

const userId = generateId()
const workspaceId = generateId()
const otherWorkspaceId = generateId()
const workflowId = generateId()

/** A manual run of the fixture workflow, delegated the way the executor delegates it. */
const run = {
  workflowId,
  workspaceId,
  userId,
  executorDelegationOrigin: { subjectUserId: userId, workflowId },
} as ExecutionContext

const schema = { type: 'function', function: { name: 'fixture', parameters: {} } }

async function seedTools(count: number, toolWorkspaceId: string | null = workspaceId) {
  const ids = Array.from({ length: count }, () => generateId())
  await db.insert(customTools).values(
    ids.map((id) => ({
      id,
      workspaceId: toolWorkspaceId,
      userId,
      title: `Fixture ${id}`,
      schema,
      code: 'return 1',
    }))
  )
  return ids
}

describe('custom tool reads for an agent run in PostgreSQL', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Custom tool fixture',
      email: `${userId}@custom-tools.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    for (const id of [workspaceId, otherWorkspaceId]) {
      await insertWorkspaceFixture(db, {
        id,
        name: 'Custom tool fixture',
        ownerId: userId,
        billedAccountUserId: userId,
      })
    }
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    })
    await db.insert(workflow).values({
      id: workflowId,
      userId,
      workspaceId,
      name: 'Custom tool fixture',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
  })

  afterAll(async () => {
    await db.delete(customTools).where(eq(customTools.userId, userId))
    await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, otherWorkspaceId]))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('reads 10 tools with the same statements as 2', async () => {
    async function readStatementCount(count: number) {
      const toolIds = await seedTools(count)
      let read = 0
      const statements = await captureStatements(db, async () => {
        read = (await readAvailableCustomToolsByIdsAsExecutor({ context: run, toolIds })).length
      })
      expect(read).toBe(count)
      return statements.length
    }

    expect(await readStatementCount(10)).toBe(await readStatementCount(2))
  })

  it('resolves each id to the tool the single read resolves it to', async () => {
    const [workspaceTool] = await seedTools(1)
    const [legacyTool] = await seedTools(1, null)
    const [otherWorkspaceTool] = await seedTools(1, otherWorkspaceId)
    const toolIds = [workspaceTool, legacyTool, otherWorkspaceTool, generateId()]

    const batched = await readAvailableCustomToolsByIdsAsExecutor({ context: run, toolIds })

    expect(batched.map((tool) => tool.id).sort()).toEqual([workspaceTool, legacyTool].sort())
    for (const identifier of toolIds) {
      const single = await readAvailableCustomToolByIdOrTitleAsExecutor({
        context: run,
        identifier,
        lookup: 'id',
      })
      expect(batched.find((tool) => tool.id === identifier) ?? null).toEqual(single)
    }
  })
})
