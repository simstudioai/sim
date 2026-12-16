/** The permission-group workspace picker's reads against real PostgreSQL. */

import { db } from '@sim/db'
import { organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listPermissionGroupWorkspaceRecords } from '@/lib/permission-groups/list'

const organizationId = generateId()
const ownerId = generateId()
const [designId, designOpsId, engineeringId, archivedDesignId] = [
  generateId(),
  generateId(),
  generateId(),
  generateId(),
]
const workspaceIds = [designId, designOpsId, engineeringId, archivedDesignId]

beforeAll(async () => {
  await db.insert(user).values({
    id: ownerId,
    name: 'Picker owner',
    email: `${ownerId}@workspace-picker.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Workspace picker', slug: organizationId })
  const row = (id: string, name: string, archivedAt: Date | null = null) => ({
    id,
    name,
    ownerId,
    billedAccountUserId: ownerId,
    organizationId,
    workspaceMode: 'organization' as const,
    archivedAt,
  })
  await insertWorkspaceFixture(db, [
    row(designId, 'Design'),
    row(designOpsId, 'Design Ops'),
    row(engineeringId, 'Engineering'),
    row(archivedDesignId, 'Design Archive', new Date()),
  ])
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, ownerId))
})

describe('permission-group workspace picker in PostgreSQL', () => {
  it('leaves out archived workspaces for the picker only', async () => {
    const live = await listPermissionGroupWorkspaceRecords(organizationId, { liveOnly: true })
    expect(live.data.map((row) => row.id).sort()).toEqual(
      [designId, designOpsId, engineeringId].sort()
    )
    const all = await listPermissionGroupWorkspaceRecords(organizationId)
    expect(all.data.map((row) => row.id)).toContain(archivedDesignId)
  })

  it('pages the workspaces whose name matches the search', async () => {
    const first = await listPermissionGroupWorkspaceRecords(organizationId, {
      search: 'design',
      limit: 1,
      liveOnly: true,
    })
    expect(first.data).toEqual([{ id: designId, name: 'Design' }])
    const second = await listPermissionGroupWorkspaceRecords(organizationId, {
      search: 'design',
      limit: 1,
      liveOnly: true,
      cursorKeys: first.nextCursorKeys ?? undefined,
    })
    expect(second).toEqual({
      data: [{ id: designOpsId, name: 'Design Ops' }],
      nextCursorKeys: null,
    })
  })
})
