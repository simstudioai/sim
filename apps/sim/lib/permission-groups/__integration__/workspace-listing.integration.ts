/** One permission group lists a workspace, against real PostgreSQL. */

import { db } from '@sim/db'
import { organization, permissionGroupWorkspace, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  createPermissionGroupRecord,
  updatePermissionGroupRecord,
} from '@/lib/permission-groups/group-manager'

const [organizationId, formerOrganizationId, ownerId, workspaceId] = [
  generateId(),
  generateId(),
  generateId(),
  generateId(),
]

const listings = () =>
  db
    .select({
      organizationId: permissionGroupWorkspace.organizationId,
      groupId: permissionGroupWorkspace.permissionGroupId,
    })
    .from(permissionGroupWorkspace)
    .where(eq(permissionGroupWorkspace.workspaceId, workspaceId))

beforeAll(async () => {
  await db.insert(user).values({
    id: ownerId,
    name: 'Listing owner',
    email: `${ownerId}@workspace-listing.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values([
    { id: organizationId, name: 'Current organization', slug: organizationId },
    { id: formerOrganizationId, name: 'Former organization', slug: formerOrganizationId },
  ])
  await insertWorkspaceFixture(db, [
    {
      id: workspaceId,
      name: 'Moved',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      workspaceMode: 'organization' as const,
    },
  ])
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, formerOrganizationId]))
  await db.delete(user).where(eq(user.id, ownerId))
})

describe('listing a workspace on a permission group', () => {
  it('replaces the listing the workspace kept in an organization it left', async () => {
    const former = await createPermissionGroupRecord(formerOrganizationId, ownerId, {
      name: 'Former',
      workspaceIds: [],
    })
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: former.id,
      organizationId: formerOrganizationId,
      workspaceId,
    })

    const group = await createPermissionGroupRecord(organizationId, ownerId, {
      name: 'Current',
      workspaceIds: [workspaceId],
    })
    expect(await listings()).toEqual([{ organizationId, groupId: group.id }])

    const other = await createPermissionGroupRecord(organizationId, ownerId, {
      name: 'Other',
      workspaceIds: [],
    })
    await expect(
      updatePermissionGroupRecord(organizationId, other.id, { workspaceIds: [workspaceId] })
    ).rejects.toThrow('"Moved" is already in the group "Current". Remove it from that group first.')
    expect(await listings()).toEqual([{ organizationId, groupId: group.id }])
  })
})
