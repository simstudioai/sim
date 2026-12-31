/**
 * Saved views from the grid against real PostgreSQL. The grid carries column references forward
 * through autosave rather than authoring them, so a view filtered on a since-deleted column stays
 * writable here; only `/api/v2`, whose caller authors the config, refuses it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

const { sessionUser } = vi.hoisted(() => ({ sessionUser: { id: '' } }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: sessionUser.id }, session: { id: 'session-1' } }),
}))

import { db } from '@sim/db'
import { permissions, tableViews, user, userTableDefinitions, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { tableEventsMock } from '@sim/testing/mocks/table-events.mock'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'

vi.mock('@/lib/table/events', () => tableEventsMock)

import { PATCH } from '@/app/api/table/[tableId]/views/[viewId]/route'
import { POST } from '@/app/api/table/[tableId]/views/route'

const userId = generateId()
const workspaceId = generateId()
const tableId = generateId()
const viewId = generateId()
const STALE_FILTER = { all: [{ field: 'col_gone', op: 'eq', value: 'x' }] }

describe('grid saved views in PostgreSQL', () => {
  beforeAll(async () => {
    sessionUser.id = userId
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Table views fixture',
      email: `${userId}@fixture.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Table views fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'write',
    })
    await db.insert(userTableDefinitions).values({
      id: tableId,
      workspaceId,
      name: 'Leads',
      createdBy: userId,
      schema: { columns: [{ id: 'col_name', name: 'name', type: 'string' }] },
    })
    await db.insert(tableViews).values({
      id: viewId,
      tableId,
      workspaceId,
      name: 'Stale',
      config: { filter: STALE_FILTER },
      isDefault: true,
      createdBy: userId,
    })
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('saves a new view whose filter names a deleted column', async () => {
    const response = await POST(
      createMockRequest({
        method: 'POST',
        url: `http://localhost:3000/api/table/${tableId}/views`,
        body: { workspaceId, name: 'Copied', config: { filter: STALE_FILTER } },
      }),
      { params: Promise.resolve({ tableId }) }
    )

    expect(response.status).toBe(200)
    const [stored] = await db
      .select({ config: tableViews.config })
      .from(tableViews)
      .where(and(eq(tableViews.tableId, tableId), eq(tableViews.name, 'Copied')))
    expect(stored.config).toEqual({ filter: STALE_FILTER })
  })

  it('autosaves a layout change that still names a column deleted meanwhile', async () => {
    const response = await PATCH(
      createMockRequest({
        method: 'PATCH',
        url: `http://localhost:3000/api/table/${tableId}/views/${viewId}`,
        body: { workspaceId, configPatch: { hiddenColumns: ['col_name', 'col_dropped'] } },
      }),
      { params: Promise.resolve({ tableId, viewId }) }
    )

    expect(response.status).toBe(200)
    const [stored] = await db
      .select({ config: tableViews.config })
      .from(tableViews)
      .where(eq(tableViews.id, viewId))
    expect(stored.config).toEqual({
      filter: STALE_FILTER,
      hiddenColumns: ['col_name', 'col_dropped'],
    })
  })
})
