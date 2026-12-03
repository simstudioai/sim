/**
 * What a signed-in person is told when an invitation link does not open, against real Postgres so
 * the token lookup, the joins that name the organization and inviter, and the identity check run
 * on stored rows. Failure modes: an unknown token, a forwarded link opened by someone else (who
 * must learn nothing but a masked address, whatever state the enrollment is in), a revoked
 * enrollment, a disabled group, a failed delivery, and an expired link.
 */
import { db } from '@sim/db'
import { credentialGroup, credentialGroupEnrollment, organization, user } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { explainCredentialGroupEnrollmentLink } from '@/lib/credential-groups/application/enrollment-link-outcome'

vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

const inviterId = generateId()
const inviteeId = generateId()
const strangerId = generateId()
const inviteeEmail = `invitee-${inviteeId}@example.test`
const strangerEmail = `stranger-${strangerId}@example.test`
const invitee = { id: inviteeId, email: inviteeEmail }
const stranger = { id: strangerId, email: strangerEmail }
const DAY_MS = 24 * 60 * 60 * 1000

const organizationIds: string[] = []

/**
 * Each enrollment gets its own organization and group: an organization holds one group, and a
 * group one enrollment per email and user.
 */
async function seedEnrollment(
  values: Partial<typeof credentialGroupEnrollment.$inferInsert> & { email: string },
  groupStatus: 'active' | 'disabled' = 'active'
): Promise<string> {
  const token = generateId()
  const organizationId = generateId()
  const groupId = generateId()
  organizationIds.push(organizationId)
  await db.insert(organization).values({
    id: organizationId,
    name: 'Acme Corp',
    slug: organizationId,
    createdAt: new Date(),
  })
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId: generateId(),
    name: 'Accounts',
    options: [],
    status: groupStatus,
  })
  await db.insert(credentialGroupEnrollment).values({
    id: generateId(),
    credentialGroupId: groupId,
    status: 'invited',
    invitationTokenHash: sha256Hex(token),
    invitationExpiresAt: new Date(Date.now() + DAY_MS),
    invitedAt: new Date(),
    createdBy: inviterId,
    ...values,
  })
  return token
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [
      { id: inviterId, name: 'Ada Admin', email: `inviter-${inviterId}@example.test` },
      { id: inviteeId, name: 'Invitee', email: inviteeEmail },
      { id: strangerId, name: 'Stranger', email: strangerEmail },
    ].map((row) => ({ ...row, emailVerified: true, createdAt: now, updatedAt: now }))
  )
})

afterAll(async () => {
  await db.delete(credentialGroup).where(inArray(credentialGroup.organizationId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db.delete(user).where(inArray(user.id, [inviterId, inviteeId, strangerId]))
})

describe('explainCredentialGroupEnrollmentLink', () => {
  it('keeps an unknown token generic', async () => {
    await expect(
      explainCredentialGroupEnrollmentLink({ invitationToken: generateId(), user: invitee })
    ).resolves.toEqual({ kind: 'unknown' })
  })

  it('tells the invitee an expired unbound link needs reissuing by its inviter', async () => {
    const token = await seedEnrollment({
      email: inviteeEmail,
      invitationExpiresAt: new Date(Date.now() - DAY_MS),
    })
    await expect(
      explainCredentialGroupEnrollmentLink({ invitationToken: token, user: invitee })
    ).resolves.toEqual({
      kind: 'needs_new_link',
      reason: 'expired',
      organizationName: 'Acme Corp',
      inviterName: 'Ada Admin',
    })
  })

  it('matches the invited email case-insensitively for an unbound link', async () => {
    const token = await seedEnrollment({
      email: inviteeEmail,
      status: 'revoked',
      revokedAt: new Date(),
    })
    await expect(
      explainCredentialGroupEnrollmentLink({
        invitationToken: token,
        user: { id: inviteeId, email: inviteeEmail.toUpperCase() },
      })
    ).resolves.toEqual({ kind: 'revoked', organizationName: 'Acme Corp' })
  })

  it('tells the bound person a revoked enrollment is no longer needed', async () => {
    const token = await seedEnrollment({
      email: inviteeEmail,
      userId: inviteeId,
      status: 'completed',
      revokedAt: new Date(),
    })
    await expect(
      explainCredentialGroupEnrollmentLink({ invitationToken: token, user: invitee })
    ).resolves.toEqual({ kind: 'revoked', organizationName: 'Acme Corp' })
  })

  it('names the paused group to its invitee', async () => {
    const token = await seedEnrollment({ email: inviteeEmail }, 'disabled')
    await expect(
      explainCredentialGroupEnrollmentLink({ invitationToken: token, user: invitee })
    ).resolves.toEqual({ kind: 'paused', organizationName: 'Acme Corp' })
  })

  it('tells the matching person a link whose delivery failed needs reissuing', async () => {
    const token = await seedEnrollment({ email: inviteeEmail, status: 'delivery_failed' })
    await expect(
      explainCredentialGroupEnrollmentLink({ invitationToken: token, user: invitee })
    ).resolves.toEqual({
      kind: 'needs_new_link',
      reason: 'delivery_failed',
      organizationName: 'Acme Corp',
      inviterName: 'Ada Admin',
    })
  })

  it.each([
    ['a live link', {}, 'active'],
    ['an expired link', { invitationExpiresAt: new Date(Date.now() - DAY_MS) }, 'active'],
    ['a revoked link', { status: 'revoked' as const, revokedAt: new Date() }, 'active'],
    ['a failed delivery', { status: 'delivery_failed' as const }, 'active'],
    ['a paused group', {}, 'disabled'],
  ] as const)(
    'shows someone else holding %s only a masked address',
    async (_label, values, groupStatus) => {
      const token = await seedEnrollment({ email: inviteeEmail, ...values }, groupStatus)
      await expect(
        explainCredentialGroupEnrollmentLink({ invitationToken: token, user: stranger })
      ).resolves.toEqual({ kind: 'wrong_account', maskedEmail: 'i***@example.test' })
    }
  )

  it('treats a link bound to another user as the wrong account even for the same email', async () => {
    const token = await seedEnrollment({
      email: strangerEmail,
      userId: inviteeId,
      status: 'in_progress',
    })
    await expect(
      explainCredentialGroupEnrollmentLink({ invitationToken: token, user: stranger })
    ).resolves.toEqual({ kind: 'wrong_account', maskedEmail: 's***@example.test' })
  })

  it('stays generic for a live link that already belongs to the person', async () => {
    const token = await seedEnrollment({ email: inviteeEmail, userId: inviteeId })
    await expect(
      explainCredentialGroupEnrollmentLink({ invitationToken: token, user: invitee })
    ).resolves.toEqual({ kind: 'unavailable' })
  })
})
