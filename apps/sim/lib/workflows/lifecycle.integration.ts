/**
 * Bulk workflow archive (the folder-delete cascade) against real PostgreSQL: its statement count
 * must not grow with the number of workflows it archives.
 */
import { authMock } from '@sim/testing/mocks/auth.mock'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth', () => authMock)

import { db } from '@sim/db'
import { user, workflow, workspace } from '@sim/db/schema'
import { captureStatements } from '@sim/db/testing/statements'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, isNotNull } from 'drizzle-orm'
import { archiveWorkflowsByIdsInWorkspace } from '@/lib/workflows/lifecycle'

const userId = generateId()
const workspaceIds: string[] = []

async function seedWorkspaceWithWorkflows(count: number) {
  const workspaceId = generateId()
  workspaceIds.push(workspaceId)
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Workflow archive fixture',
    ownerId: userId,
    billedAccountUserId: userId,
  })
  const now = new Date()
  const workflowIds = Array.from({ length: count }, () => generateId())
  await db.insert(workflow).values(
    workflowIds.map((id) => ({
      id,
      userId,
      workspaceId,
      name: `Workflow archive fixture ${id}`,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  return { workspaceId, workflowIds }
}

describe('bulk workflow archive in PostgreSQL', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Workflow archive fixture',
      email: `${userId}@workflow-archive.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    vi.stubGlobal('fetch', async () => new Response(null, { status: 200 }))
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('archives 20 workflows with the same statements as 2', async () => {
    async function archiveStatementCount(count: number) {
      const { workspaceId, workflowIds } = await seedWorkspaceWithWorkflows(count)
      let archivedCount = 0
      const statements = await captureStatements(db, async () => {
        archivedCount = await archiveWorkflowsByIdsInWorkspace(workspaceId, workflowIds, {
          requestId: generateId(),
        })
      })
      expect(archivedCount).toBe(count)
      const archived = await db
        .select({ id: workflow.id })
        .from(workflow)
        .where(and(eq(workflow.workspaceId, workspaceId), isNotNull(workflow.archivedAt)))
      expect(archived).toHaveLength(count)
      return statements.length
    }

    expect(await archiveStatementCount(20)).toBe(await archiveStatementCount(2))
  })
})
