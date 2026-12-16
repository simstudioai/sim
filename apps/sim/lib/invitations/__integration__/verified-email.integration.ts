/**
 * An invitation belongs to whoever owns its inbox. A provider that does not vouch for an address
 * still signs its user in under it, so a matching email alone must not accept, decline, or read it.
 */

import { db } from '@sim/db'
import { invitation, invitationWorkspaceGrant, permissions, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createRouteContext } from '@sim/testing/helpers/http'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { acceptInvitation, rejectInvitation } from '@/lib/invitations/core'
import { GET as getInvitation } from '@/app/api/invitations/[id]/route'
import { GET as listMyInvitations } from '@/app/api/invitations/route'

const emailVerification = vi.hoisted(() => ({ enforced: true }))

vi.mock('@/lib/auth', () => authMock)
vi.mock('@/lib/messaging/email/verification', () => ({
  isEmailVerificationEffectivelyEnabled: () => emailVerification.enforced,
}))

const ownerId = generateId()
const inviteeId = generateId()
const workspaceId = generateId()
const ownerEmail = `${ownerId}@verified-email.test`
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

/** The invitee's own pending invitations, as the workspace switcher reads them. */
async function readMyInvitations() {
  const response = await listMyInvitations(createMockRequest('GET'))
  return { status: response.status, body: await response.json() }
}

/** The invitation as the emailed link opens it, token included unless `withToken` is false. */
async function readInvitation(withToken = true) {
  const response = await getInvitation(
    createMockRequest({
      url: `/api/invitations/${invitationId}`,
      searchParams: withToken ? { token } : undefined,
    }),
    createRouteContext({ id: invitationId })
  )
  return { status: response.status, body: await response.json() }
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

describe('an invitation to an account with an unverified email', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      [
        { id: ownerId, email: ownerEmail },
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
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: inviteeId, email: inviteeEmail },
      session: { id: generateId() },
    })
    await db.delete(invitation).where(eq(invitation.inviterId, ownerId))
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

  it('tells the invitee how many invitations wait, and nothing about them', async () => {
    expect(await readMyInvitations()).toEqual({
      status: 200,
      body: { invitations: [], withheldCount: 1 },
    })
  })

  it('refuses the invitation to the invitee, even with its link', async () => {
    expect(await readInvitation()).toEqual({
      status: 403,
      body: { error: 'email-not-verified' },
    })
  })

  it('opens the invitation for another account holding its link, which the page calls the wrong account', async () => {
    authMockFns.mockGetSession.mockResolvedValue({
      user: { id: generateId(), email: `other-${inviteeEmail}` },
    })

    const opened = await readInvitation()
    expect(opened.status).toBe(200)
    expect(opened.body.invitation).toMatchObject({ id: invitationId, email: inviteeEmail })
  })

  it('gives an unverified invitee who administers the workspace the admin view', async () => {
    await db.insert(permissions).values({
      id: generateId(),
      userId: inviteeId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType: 'admin',
    })

    const opened = await readInvitation(false)
    expect(opened.status).toBe(200)
    expect(opened.body).toMatchObject({ invitation: { id: invitationId }, joinPreview: null })
  })

  it('shows the invitation once the invitee verifies', async () => {
    await setInvitee({ emailVerified: true })
    const details = {
      id: invitationId,
      inviterEmail: ownerEmail,
      grants: [expect.objectContaining({ workspaceId, workspaceName: 'Verified email fixture' })],
    }

    const mine = await readMyInvitations()
    expect(mine.status).toBe(200)
    expect(mine.body.withheldCount).toBe(0)
    expect(mine.body.invitations).toEqual([expect.objectContaining(details)])

    const opened = await readInvitation()
    expect(opened.status).toBe(200)
    expect(opened.body.invitation).toMatchObject(details)
  })
})
