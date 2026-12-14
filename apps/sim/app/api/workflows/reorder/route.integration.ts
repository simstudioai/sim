/**
 * Workflow reorder against real PostgreSQL: lock checks resolve from one read of the workspace's
 * folder tree, so the statement count does not grow with the batch or the folder depth.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const { sessionUser } = vi.hoisted(() => ({ sessionUser: { id: '' } }))
vi.mock('@/lib/auth/hybrid', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/hybrid')>()),
  checkSessionOrInternalAuth: async () => ({
    success: true,
    userId: sessionUser.id,
    authType: 'session',
  }),
}))

import { db } from '@sim/db'
import { folder, permissions, user, workflow, workspace } from '@sim/db/schema'
import { captureStatements } from '@sim/db/testing/statements'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { PUT } from '@/app/api/workflows/reorder/route'

const userId = generateId()
const workspaceId = generateId()
const otherWorkspaceId = generateId()
const lockedFolderId = generateId()
const lockedChildId = generateId()
const deepFolderIds = [generateId(), generateId(), generateId()]
const foreignFolderId = generateId()

function reorder(updates: Array<{ id: string; sortOrder: number; folderId?: string | null }>) {
  return PUT(createMockRequest('PUT', { workspaceId, updates }), undefined)
}

async function seedWorkflows(count: number, folderId: string) {
  const now = new Date()
  const ids = Array.from({ length: count }, () => generateId())
  await db.insert(workflow).values(
    ids.map((id) => ({
      id,
      userId,
      workspaceId,
      folderId,
      name: `Workflow reorder fixture ${id}`,
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    }))
  )
  return ids
}

describe('PUT /api/workflows/reorder in PostgreSQL', () => {
  beforeAll(async () => {
    sessionUser.id = userId
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Workflow reorder fixture',
      email: `${userId}@fixture.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    for (const id of [workspaceId, otherWorkspaceId]) {
      await insertWorkspaceFixture(db, {
        id,
        name: 'Workflow reorder fixture',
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
    const base = { resourceType: 'workflow' as const, userId, workspaceId }
    await db.insert(folder).values([
      { ...base, id: lockedFolderId, name: 'Locked', locked: true },
      { ...base, id: deepFolderIds[0], name: 'Deep 0' },
      { ...base, id: foreignFolderId, workspaceId: otherWorkspaceId, name: 'Foreign' },
    ])
    await db.insert(folder).values([
      { ...base, id: lockedChildId, name: 'Locked child', parentId: lockedFolderId },
      { ...base, id: deepFolderIds[1], name: 'Deep 1', parentId: deepFolderIds[0] },
    ])
    await db
      .insert(folder)
      .values({ ...base, id: deepFolderIds[2], name: 'Deep 2', parentId: deepFolderIds[1] })
    vi.stubGlobal('fetch', async () => new Response(null, { status: 200 }))
  })

  afterAll(async () => {
    vi.unstubAllGlobals()
    await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, otherWorkspaceId]))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('reorders 20 nested workflows with the same statements as 2', async () => {
    async function reorderStatementCount(count: number) {
      const ids = await seedWorkflows(count, deepFolderIds[2])
      let status = 0
      const statements = await captureStatements(db, async () => {
        const response = await reorder(
          ids.map((id, index) => ({ id, sortOrder: count - index, folderId: deepFolderIds[2] }))
        )
        status = response.status
      })
      expect(status).toBe(200)
      const rows = await db
        .select({ id: workflow.id, sortOrder: workflow.sortOrder })
        .from(workflow)
        .where(inArray(workflow.id, ids))
      expect(new Map(rows.map((row) => [row.id, row.sortOrder]))).toEqual(
        new Map(ids.map((id, index) => [id, count - index]))
      )
      return statements.length
    }

    expect(await reorderStatementCount(20)).toBe(await reorderStatementCount(2))
  })

  it('refuses locked workflows and destinations and keeps foreign folders out', async () => {
    const [inLockedChild] = await seedWorkflows(1, lockedChildId)
    const [open] = await seedWorkflows(1, deepFolderIds[0])

    const fromLocked = await reorder([{ id: inLockedChild, sortOrder: 5 }])
    expect(fromLocked.status).toBe(423)
    expect(await fromLocked.json()).toEqual({
      error: 'Workflow is locked by its containing folder',
    })

    const intoLocked = await reorder([{ id: open, sortOrder: 0, folderId: lockedChildId }])
    expect(intoLocked.status).toBe(423)
    expect(await intoLocked.json()).toEqual({ error: 'Folder is locked by an ancestor folder' })

    const intoForeign = await reorder([{ id: open, sortOrder: 0, folderId: foreignFolderId }])
    expect(intoForeign.status).toBe(400)

    const [row] = await db
      .select({ folderId: workflow.folderId })
      .from(workflow)
      .where(eq(workflow.id, open))
    expect(row.folderId).toBe(deepFolderIds[0])

    const toRoot = await reorder([{ id: open, sortOrder: 0, folderId: null }])
    expect(toRoot.status).toBe(200)
    const [moved] = await db
      .select({ folderId: workflow.folderId })
      .from(workflow)
      .where(eq(workflow.id, open))
    expect(moved.folderId).toBeNull()
  })

  it('answers a real name collision with 409 and lets a same-named handover through', async () => {
    const now = new Date()
    const name = `Workflow reorder name fixture ${generateId()}`
    const [inFolder, atRoot] = [generateId(), generateId()]
    // The arriving workflow is stored first, so the single UPDATE meets it before the one
    // leaving: only the request-order replay lets the handover through.
    for (const row of [
      { id: atRoot, folderId: null },
      { id: inFolder, folderId: deepFolderIds[0] },
    ]) {
      await db.insert(workflow).values({
        ...row,
        userId,
        workspaceId,
        name,
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      })
    }

    const collision = await reorder([{ id: atRoot, sortOrder: 0, folderId: deepFolderIds[0] }])
    expect(collision.status).toBe(409)

    const handover = await reorder([
      { id: inFolder, sortOrder: 0, folderId: deepFolderIds[1] },
      { id: atRoot, sortOrder: 1, folderId: deepFolderIds[0] },
    ])
    expect(handover.status).toBe(200)
    const rows = await db
      .select({ id: workflow.id, folderId: workflow.folderId })
      .from(workflow)
      .where(inArray(workflow.id, [inFolder, atRoot]))
    expect(new Map(rows.map((row) => [row.id, row.folderId]))).toEqual(
      new Map([
        [inFolder, deepFolderIds[1]],
        [atRoot, deepFolderIds[0]],
      ])
    )
  })
})
