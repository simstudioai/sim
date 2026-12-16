/**
 * Removing someone from a workspace that sits in another person's personal organization, against
 * real PostgreSQL. A fork stays in its source's personal organization while billed to whoever made
 * it, so that organization's owner can be an ordinary collaborator there. Failure modes: the owner
 * refused removal (or refused leaving) as if they were a team admin who inherits workspace admin,
 * and a removal that tries to take them out of their own personal organization afterwards.
 */
import { db } from '@sim/db'
import { member, organization, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { removeWorkspaceMemberRecord } from '@/lib/workspaces/permissions/member-removal-store'

describe('Workspace member removal in a personal organization in PostgreSQL', () => {
  const personalOwnerId = generateId()
  const forkOwnerId = generateId()
  const personalOrganizationId = `org_${generateId()}`
  const userIds = [personalOwnerId, forkOwnerId]
  const workspaceIds: string[] = []

  async function seedFork(): Promise<string> {
    const workspaceId = generateId()
    workspaceIds.push(workspaceId)
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Fork beside its source',
      ownerId: forkOwnerId,
      billedAccountUserId: forkOwnerId,
      organizationId: personalOrganizationId,
      workspaceMode: 'personal',
    })
    await db.insert(permissions).values([
      {
        id: generateId(),
        userId: forkOwnerId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: 'admin',
      },
      {
        id: generateId(),
        userId: personalOwnerId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: 'write',
      },
    ])
    return workspaceId
  }

  async function grantOf(workspaceId: string) {
    const [row] = await db
      .select({ id: permissions.id })
      .from(permissions)
      .where(
        and(
          eq(permissions.entityType, 'workspace'),
          eq(permissions.entityId, workspaceId),
          eq(permissions.userId, personalOwnerId)
        )
      )
    return row ?? null
  }

  async function personalMembership() {
    const [row] = await db
      .select({ role: member.role })
      .from(member)
      .where(
        and(eq(member.userId, personalOwnerId), eq(member.organizationId, personalOrganizationId))
      )
    return row ?? null
  }

  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      userIds.map((id) => ({
        id,
        name: 'Removal fixture',
        email: `${id}@member-removal.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values({
      id: personalOrganizationId,
      name: 'Personal',
      slug: `personal-${personalOwnerId}`,
      kind: 'personal',
      createdAt: now,
    })
    await db.insert(member).values({
      id: generateId(),
      userId: personalOwnerId,
      organizationId: personalOrganizationId,
      role: 'owner',
      createdAt: now,
    })
  })

  afterAll(async () => {
    if (workspaceIds.length) await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
    await db.delete(member).where(inArray(member.userId, userIds))
    await db.delete(organization).where(eq(organization.id, personalOrganizationId))
    await db.delete(user).where(inArray(user.id, userIds))
  })

  it('removes the personal organization owner like any collaborator', async () => {
    const workspaceId = await seedFork()

    const result = await removeWorkspaceMemberRecord(workspaceId, personalOwnerId, {
      kind: 'user',
      userId: forkOwnerId,
    })

    expect(result).toMatchObject({ organizationRemoval: false, reconciliationPending: false })
    expect(await grantOf(workspaceId)).toBeNull()
    expect(await personalMembership()).toEqual({ role: 'owner' })
  })

  it('lets the personal organization owner leave', async () => {
    const workspaceId = await seedFork()

    const result = await removeWorkspaceMemberRecord(workspaceId, personalOwnerId, {
      kind: 'user',
      userId: personalOwnerId,
    })

    expect(result).toMatchObject({ selfRemoval: true, reconciliationPending: false })
    expect(await grantOf(workspaceId)).toBeNull()
    expect(await personalMembership()).toEqual({ role: 'owner' })
  })
})
