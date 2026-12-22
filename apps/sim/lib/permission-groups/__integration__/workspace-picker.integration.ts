/** The permission-group workspace picker's reads against real PostgreSQL. */

import { db } from '@sim/db'
import { organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { listPermissionGroupWorkspaceRecords } from '@/lib/permission-groups/list'

const organizationId = generateId()
const otherOrganizationId = generateId()
const ownerId = generateId()
const [designId, designOpsId, engineeringId, archivedDesignId, otherOrgId] = [
  generateId(),
  generateId(),
  generateId(),
  generateId(),
  generateId(),
]
const workspaceIds = [designId, designOpsId, engineeringId, archivedDesignId, otherOrgId]

beforeAll(async () => {
  await db.insert(user).values({
    id: ownerId,
    name: 'Picker owner',
    email: `${ownerId}@workspace-picker.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values([
    { id: organizationId, name: 'Workspace picker', slug: organizationId },
    { id: otherOrganizationId, name: 'Other organization', slug: otherOrganizationId },
  ])
  const row = (
    id: string,
    name: string,
    archivedAt: Date | null = null,
    orgId = organizationId
  ) => ({
    id,
    name,
    ownerId,
    billedAccountUserId: ownerId,
    organizationId: orgId,
    workspaceMode: 'organization' as const,
    archivedAt,
  })
  await insertWorkspaceFixture(db, [
    row(designId, 'Design'),
    row(designOpsId, 'Design Ops'),
    row(engineeringId, 'Engineering'),
    row(archivedDesignId, 'Design Archive', new Date()),
    row(otherOrgId, 'Design elsewhere', null, otherOrganizationId),
  ])
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, otherOrganizationId]))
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

  it('labels only the named ids, archived ones included, none from another organization', async () => {
    const named = await listPermissionGroupWorkspaceRecords(organizationId, {
      ids: [archivedDesignId, engineeringId, otherOrgId],
    })
    expect(named).toEqual({
      data: [
        { id: archivedDesignId, name: 'Design Archive' },
        { id: engineeringId, name: 'Engineering' },
      ],
      nextCursorKeys: null,
    })
  })
})
