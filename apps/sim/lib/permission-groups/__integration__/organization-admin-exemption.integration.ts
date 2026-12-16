/** Organization owners and admins acting under a permission group that restricts their members. */

import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  invitation,
  invitationWorkspaceGrant,
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  project,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))

import { withWorkspaceInvocationScope } from '@/lib/core/application/workspace-invocation-scope'
import { resendWorkspaceInvitation } from '@/lib/invitations/application/manage-invitation'
import { sendInvitationBatch } from '@/lib/invitations/application/send-invitation-batch'
import { createScopedCliTransport } from '@/lib/mothership/agent-cli/scoped-transport'
import { createWorkspace } from '@/lib/workspaces/create'
import {
  getWorkspaceCreationPolicy,
  WorkspaceCreationCapabilityWithheldError,
} from '@/lib/workspaces/policy'
import '@/app/api/v2/workspaces/[workspaceId]/invitations/route'

const ORIGIN = 'http://localhost:3000'
const organizationId = generateId()
const otherOrganizationId = generateId()
const workspaceId = generateId()
const ownerId = generateId()
const adminId = generateId()
/** Administers the workspace, but is only a member of its organization. */
const workspaceAdminId = generateId()
/** Administers the workspace, and is an admin of a different organization. */
const foreignAdminId = generateId()
const userIds = [ownerId, adminId, workspaceAdminId, foreignAdminId]
const fixtureDomain = `${generateId()}.exemption.test`

const session = (userId: string): SessionPrincipal => ({
  kind: 'session',
  userId,
  sessionId: generateId(),
})
const invitee = () => `${generateId()}@${fixtureDomain}`

function inviteFromChat(userId: string, email: string) {
  const transport = createScopedCliTransport(ORIGIN, { userId, workspaceId, chatId: generateId() })
  return withWorkspaceInvocationScope({ workspaceId, organizationId }, () =>
    transport(`${ORIGIN}/api/v2/workspaces/${workspaceId}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ emails: [email], permission: 'write', membership: 'member' }),
    })
  )
}

async function insertPendingWorkspaceInvitation() {
  const id = generateId()
  const now = new Date()
  await db.insert(invitation).values({
    id,
    kind: 'workspace',
    email: invitee(),
    inviterId: ownerId,
    organizationId,
    membershipIntent: 'internal',
    role: 'member',
    status: 'pending',
    token: generateId(),
    expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(invitationWorkspaceGrant).values({
    id: generateId(),
    invitationId: id,
    workspaceId,
    permission: 'read',
    createdAt: now,
    updatedAt: now,
  })
  return id
}

describe('organization admins under a group that restricts members', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      userIds.map((id) => ({
        id,
        name: 'Exemption fixture',
        email: `${id}@${fixtureDomain}`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values(
      [organizationId, otherOrganizationId].map((id) => ({
        id,
        name: 'Exemption fixture',
        slug: id,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(member).values(
      [
        { userId: ownerId, organizationId, role: 'owner' },
        { userId: adminId, organizationId, role: 'admin' },
        { userId: workspaceAdminId, organizationId, role: 'member' },
        { userId: foreignAdminId, organizationId: otherOrganizationId, role: 'owner' },
      ].map((row) => ({ ...row, id: generateId(), createdAt: now }))
    )
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Exemption fixture',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      workspaceMode: 'organization',
    })
    await db.insert(permissions).values(
      [ownerId, workspaceAdminId, foreignAdminId].map((userId) => ({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: 'admin' as const,
      }))
    )
    const workspaceGroupId = generateId()
    await db.insert(permissionGroup).values([
      {
        id: generateId(),
        organizationId,
        name: 'Everyone',
        createdBy: ownerId,
        isDefault: true,
        config: { disableInvitations: true, disableWorkspaceCreation: true },
      },
      {
        id: workspaceGroupId,
        organizationId,
        name: 'Workspace',
        createdBy: ownerId,
        config: { disableInvitations: true },
      },
    ])
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: workspaceGroupId,
      workspaceId,
      organizationId,
    })
  })

  afterAll(async () => {
    await db.delete(invitation).where(eq(invitation.organizationId, organizationId))
    await deleteWorkspaceFixture(db, inArray(workspace.ownerId, userIds))
    await db.delete(project).where(inArray(project.ownerId, userIds))
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, userIds))
  })

  it.each([
    ['owner', ownerId],
    ['admin', adminId],
  ])('lets an organization %s invite to a workspace and to the organization', async (_, userId) => {
    const fromChat = invitee()
    const response = await inviteFromChat(userId, fromChat)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: { successful: [fromChat], failed: [] } })

    const toWorkspace = invitee()
    expect(
      await sendInvitationBatch.execute({
        principal: session(userId),
        input: { workspaceIds: [workspaceId], emails: [toWorkspace], permission: 'read' },
      })
    ).toMatchObject({ successful: [toWorkspace], failed: [] })

    const toOrganization = invitee()
    expect(
      await sendInvitationBatch.execute({
        principal: session(userId),
        input: { workspaceIds: [], organizationId, emails: [toOrganization] },
      })
    ).toMatchObject({ successful: [toOrganization], failed: [] })
  })

  it('lets an organization admin resend an invitation', async () => {
    const invitationId = await insertPendingWorkspaceInvitation()
    await expect(
      resendWorkspaceInvitation.execute({
        principal: session(adminId),
        input: { invitationId, workspaceId },
      })
    ).resolves.toEqual({ success: true })
  })

  it.each([
    ['only a member of the organization', workspaceAdminId],
    ['an admin of a different organization', foreignAdminId],
  ])('refuses a workspace admin who is %s', async (_, userId) => {
    const email = invitee()
    expect((await inviteFromChat(userId, email)).status).toBe(403)
    await expect(
      sendInvitationBatch.execute({
        principal: session(userId),
        input: { workspaceIds: [workspaceId], emails: [email], permission: 'read' },
      })
    ).rejects.toThrow()
    const invitationId = await insertPendingWorkspaceInvitation()
    await expect(
      resendWorkspaceInvitation.execute({
        principal: session(userId),
        input: { invitationId, workspaceId },
      })
    ).rejects.toThrow("Sending invitations is not available under your organization's permission")
    expect(await db.select().from(invitation).where(eq(invitation.email, email))).toEqual([])
  })

  it('creates an organization workspace for an admin and refuses a member', async () => {
    const policy = await getWorkspaceCreationPolicy({ userId: adminId })
    expect(policy).toMatchObject({ canCreate: true, organizationId })
    const created = await createWorkspace({ ...policy, userId: adminId, name: 'Admin workspace' })
    expect(created.organizationId).toBe(organizationId)

    expect(await getWorkspaceCreationPolicy({ userId: workspaceAdminId })).toMatchObject({
      canCreate: false,
      blockedReasonCode: 'permission-group-denied',
    })
    await expect(
      createWorkspace({ ...policy, userId: workspaceAdminId, name: 'Member workspace' })
    ).rejects.toBeInstanceOf(WorkspaceCreationCapabilityWithheldError)
  })

  it('creates a personal workspace for an organization admin and refuses a member', async () => {
    const policy = await getWorkspaceCreationPolicy({ userId: adminId, pinOrganization: true })
    expect(policy).toMatchObject({ canCreate: true, workspaceMode: 'personal' })
    const created = await createWorkspace({ ...policy, userId: adminId, name: 'Admin personal' })
    expect(created.organizationId).toBeNull()

    expect(
      await getWorkspaceCreationPolicy({ userId: workspaceAdminId, pinOrganization: true })
    ).toMatchObject({ canCreate: false, blockedReasonCode: 'permission-group-denied' })
    await expect(
      createWorkspace({
        ...policy,
        userId: workspaceAdminId,
        billedAccountUserId: workspaceAdminId,
        name: 'Member personal',
      })
    ).rejects.toBeInstanceOf(WorkspaceCreationCapabilityWithheldError)
    expect(
      await db.select().from(workspace).where(eq(workspace.ownerId, workspaceAdminId))
    ).toEqual([])
  })
})
