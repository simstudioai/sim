/**
 * A lapsed invitation against real PostgreSQL: still marked `pending` because nothing flips it on
 * read, it must not block a fresh invitation of the same person to the same workspace, nor be
 * listed as pending to the workspace's admins.
 */
import { db } from '@sim/db'
import { invitation, invitationWorkspaceGrant, organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isHosted: true }))

import { listInvitationsForWorkspaces } from '@/lib/invitations/core'
import { createPendingInvitation, findPendingGrantWorkspaceIds } from '@/lib/invitations/send'

describe('re-inviting after an invitation lapses in PostgreSQL', () => {
  const inviterId = generateId()
  const organizationId = generateId()
  const workspaceIds = [generateId(), generateId()]
  const [orgWorkspaceId, personalWorkspaceId] = workspaceIds

  beforeAll(async () => {
    await db.insert(user).values({
      id: inviterId,
      name: 'Inviter',
      email: `${inviterId}@lapsed-invitation.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Lapsed', slug: organizationId })
    await insertWorkspaceFixture(db, [
      {
        id: orgWorkspaceId,
        name: 'Team',
        ownerId: inviterId,
        billedAccountUserId: inviterId,
        organizationId,
        workspaceMode: 'organization',
      },
      {
        id: personalWorkspaceId,
        name: 'Personal',
        ownerId: inviterId,
        billedAccountUserId: inviterId,
        organizationId: null,
        workspaceMode: 'personal',
      },
    ])
  })

  afterAll(async () => {
    await db.delete(invitation).where(eq(invitation.inviterId, inviterId))
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(eq(user.id, inviterId))
  })

  async function seedLapsedInvitation(workspaceId: string, email: string) {
    const id = generateId()
    await db.insert(invitation).values({
      id,
      kind: 'workspace',
      email,
      inviterId,
      organizationId: workspaceId === orgWorkspaceId ? organizationId : null,
      role: 'member',
      status: 'pending',
      token: generateId(),
      expiresAt: new Date(Date.now() - 60_000),
    })
    await db
      .insert(invitationWorkspaceGrant)
      .values({ id: generateId(), invitationId: id, workspaceId, permission: 'read' })
    return id
  }

  it.each([
    ['an organization workspace', () => orgWorkspaceId],
    ['a personal workspace', () => personalWorkspaceId],
  ])('lets a lapsed invitation to %s be sent again', async (_label, workspaceIdOf) => {
    const workspaceId = workspaceIdOf()
    const email = `${generateId()}@lapsed-invitation.test`
    const lapsedId = await seedLapsedInvitation(workspaceId, email)

    expect(await findPendingGrantWorkspaceIds({ workspaceIds: [workspaceId], email })).toEqual(
      new Set()
    )

    const created = await createPendingInvitation({
      kind: 'workspace',
      email,
      inviterId,
      senderHoldsGrants: true,
      organizationId: workspaceId === orgWorkspaceId ? organizationId : null,
      role: 'member',
      grants: [{ workspaceId, permission: 'read' }],
    })

    expect(created.invitationId).not.toBe(lapsedId)
    expect(created.expiresAt.getTime()).toBeGreaterThan(Date.now())
    const live = await db
      .select({ id: invitation.id })
      .from(invitationWorkspaceGrant)
      .innerJoin(invitation, eq(invitation.id, invitationWorkspaceGrant.invitationId))
      .where(
        and(
          eq(invitationWorkspaceGrant.workspaceId, workspaceId),
          eq(invitation.email, email),
          eq(invitation.status, 'pending')
        )
      )
    expect(live.map((row) => row.id)).toContain(created.invitationId)
    expect(await findPendingGrantWorkspaceIds({ workspaceIds: [workspaceId], email })).toEqual(
      new Set([workspaceId])
    )
  })

  it.each([
    ['an organization workspace', () => orgWorkspaceId],
    ['a personal workspace', () => personalWorkspaceId],
  ])('lists only live invitations to %s as pending', async (_label, workspaceIdOf) => {
    const workspaceId = workspaceIdOf()
    const lapsedId = await seedLapsedInvitation(
      workspaceId,
      `${generateId()}@lapsed-invitation.test`
    )
    const live = await createPendingInvitation({
      kind: 'workspace',
      email: `${generateId()}@lapsed-invitation.test`,
      inviterId,
      senderHoldsGrants: true,
      organizationId: workspaceId === orgWorkspaceId ? organizationId : null,
      role: 'member',
      grants: [{ workspaceId, permission: 'read' }],
    })

    const listed = (await listInvitationsForWorkspaces([workspaceId])).map((row) => row.id)
    expect(listed).toContain(live.invitationId)
    expect(listed).not.toContain(lapsedId)
  })
})
