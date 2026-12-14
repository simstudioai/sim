/**
 * An invitation belongs to whoever owns its inbox. A provider that does not vouch for an address
 * still signs its user in under it, so a matching email alone must not accept or decline.
 */

import { db } from '@sim/db'
import { invitation, invitationWorkspaceGrant, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptInvitation, rejectInvitation } from '@/lib/invitations/core'

const emailVerification = vi.hoisted(() => ({ enforced: true }))

vi.mock('@/lib/messaging/email/verification', () => ({
  isEmailVerificationEffectivelyEnabled: () => emailVerification.enforced,
}))

const ownerId = generateId()
const inviteeId = generateId()
const workspaceId = generateId()
const inviteeEmail = `${inviteeId}@verified-email.test`

let invitationId: string
let token: string

async function setInvitee(values: { email?: string; emailVerified: boolean }) {
  await db.update(user).set(values).where(eq(user.id, inviteeId))
}

/** Always carries the link's token: holding the link is not proof of owning the inbox. */
function respond(action: typeof acceptInvitation | typeof rejectInvitation) {
  return action({ userId: inviteeId, userEmail: inviteeEmail, invitationId, token })
}

async function invitationStatus() {
  const [row] = await db
    .select({ status: invitation.status })
    .from(invitation)
    .where(eq(invitation.id, invitationId))
  return row?.status
}

async function grantedPermission() {
  const [row] = await db
    .select({ permission: permissions.permissionType })
    .from(permissions)
    .where(and(eq(permissions.entityId, workspaceId), eq(permissions.userId, inviteeId)))
  return row?.permission ?? null
}

describe('answering an invitation with an unverified email', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      [
        { id: ownerId, email: `${ownerId}@verified-email.test` },
        { id: inviteeId, email: inviteeEmail },
      ].map((row) => ({
        ...row,
        name: 'Verified email fixture',
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Verified email fixture',
      ownerId,
      billedAccountUserId: ownerId,
    })
  })

  beforeEach(async () => {
    emailVerification.enforced = true
    invitationId = generateId()
    token = generateId()
    await db.delete(permissions).where(eq(permissions.userId, inviteeId))
    await setInvitee({ email: inviteeEmail, emailVerified: false })
    await db.insert(invitation).values({
      id: invitationId,
      kind: 'workspace',
      email: inviteeEmail,
      inviterId: ownerId,
      membershipIntent: 'external',
      role: 'member',
      status: 'pending',
      token,
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    })
    await db
      .insert(invitationWorkspaceGrant)
      .values({ id: generateId(), invitationId, workspaceId, permission: 'admin' })
  })

  afterAll(async () => {
    await db.delete(invitation).where(eq(invitation.inviterId, ownerId))
    await db.delete(permissions).where(eq(permissions.userId, inviteeId))
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(inArray(user.id, [ownerId, inviteeId]))
  })

  it.each([
    ['accept', acceptInvitation],
    ['decline', rejectInvitation],
  ] as const)('refuses to %s and leaves the invitation pending', async (_, action) => {
    await expect(respond(action)).resolves.toEqual({
      success: false,
      kind: 'email-not-verified',
    })

    expect(await invitationStatus()).toBe('pending')
    expect(await grantedPermission()).toBeNull()
  })

  it('accepts once the invitee verifies', async () => {
    await setInvitee({ emailVerified: true })

    await expect(respond(acceptInvitation)).resolves.toMatchObject({ success: true })

    expect(await invitationStatus()).toBe('accepted')
    expect(await grantedPermission()).toBe('admin')
  })

  it('refuses a session still carrying an address the account no longer has', async () => {
    await setInvitee({ email: `moved-${inviteeEmail}`, emailVerified: true })

    await expect(respond(acceptInvitation)).resolves.toEqual({
      success: false,
      kind: 'email-not-verified',
    })

    expect(await invitationStatus()).toBe('pending')
  })

  it('accepts an unverified invitee where no verification code can be sent', async () => {
    emailVerification.enforced = false

    await expect(respond(acceptInvitation)).resolves.toMatchObject({ success: true })

    expect(await grantedPermission()).toBe('admin')
  })
})
