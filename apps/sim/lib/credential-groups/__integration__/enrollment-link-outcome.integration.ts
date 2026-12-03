/**
 * What a signed-in person is told when an invitation link does not open, against real Postgres so
 * the token lookup, the joins that name the organization and inviter, and the identity check run
 * on stored rows. Failure modes: an unknown token, a viewer whose email is unverified claiming the
 * enrollment at that address, a forwarded link opened by someone else (who
 * must learn nothing but a masked address, whatever state the enrollment is in), a revoked
 * enrollment, a disabled group, a failed delivery (which no longer stops a live link, so is never
 * the explanation), an expired link, an expired connect-page link (sent back to start again), and
 * a link revoked (by a disconnect) while its enrollment stays live.
 */
import { db } from '@sim/db'
import {
  credentialGroup,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
  organization,
  user,
} from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { generateId } from '@sim/utils/id'
import { inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { explainCredentialGroupEnrollmentLink } from '@/lib/credential-groups/application/enrollment-link-outcome'

vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

vi.mock('@/lib/messaging/email/verification', () => ({
  isEmailVerificationEffectivelyEnabled: () => true,
}))

const inviterId = generateId()
const inviteeId = generateId()
const strangerId = generateId()
const shouterId = generateId()
const unverifiedId = generateId()
const inviteeEmail = `invitee-${inviteeId}@example.test`
const strangerEmail = `stranger-${strangerId}@example.test`
const shouterEmail = `SHOUTER-${shouterId}@EXAMPLE.TEST`
const unverifiedEmail = `unverified-${unverifiedId}@example.test`
const invitee = { id: inviteeId }
const stranger = { id: strangerId }
const DAY_MS = 24 * 60 * 60 * 1000

const DRIVE_OPTION = {
  id: 'option-google-drive',
  provider: 'google-drive',
  label: 'Google Drive',
  authorizationAppId: 'fixture-app',
  requiredScopes: ['read'],
  scopeVersion: 1,
  required: false,
  status: 'active' as const,
}

/** Explains `invitationToken` to the signed-in `user`. */
function explain(invitationToken: string, user: { id: string }) {
  return explainCredentialGroupEnrollmentLink.execute({
    principal: createSessionPrincipal({ userId: user.id }),
    input: { invitationToken },
  })
}

const organizationIds: string[] = []
const enrollmentIdByToken = new Map<string, string>()

/**
 * Seeds an enrollment with one emailed link, as an invitation writes it (a revocation revokes the
 * link too), and returns that link's token. Each enrollment gets its own organization and group:
 * an organization holds one group, and a group one enrollment per email and user.
 */
async function seedEnrollment(
  values: Partial<typeof credentialGroupEnrollment.$inferInsert> & { email: string },
  groupStatus: 'active' | 'disabled' = 'active',
  group: { publicId?: string; options?: (typeof credentialGroup.$inferInsert)['options'] } = {}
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
    publicId: group.publicId ?? generateId(),
    name: 'Accounts',
    options: group.options ?? [],
    status: groupStatus,
  })
  const [enrollment] = await db
    .insert(credentialGroupEnrollment)
    .values({
      id: generateId(),
      credentialGroupId: groupId,
      status: 'invited',
      invitationExpiresAt: new Date(Date.now() + DAY_MS),
      invitedAt: new Date(),
      createdBy: inviterId,
      ...values,
    })
    .returning({
      id: credentialGroupEnrollment.id,
      expiresAt: credentialGroupEnrollment.invitationExpiresAt,
      revokedAt: credentialGroupEnrollment.revokedAt,
    })
  if (!enrollment) throw new Error('Seeded enrollment not written')
  await db.insert(credentialGroupEnrollmentLink).values({
    id: generateId(),
    enrollmentId: enrollment.id,
    tokenHash: sha256Hex(token),
    purpose: 'email',
    expiresAt: enrollment.expiresAt,
    revokedAt: enrollment.revokedAt,
  })
  enrollmentIdByToken.set(token, enrollment.id)
  return token
}

/** Adds a link row to the enrollment `enrollmentToken` names and returns the link's own token. */
async function seedLink(
  enrollmentToken: string,
  values: Partial<typeof credentialGroupEnrollmentLink.$inferInsert> = {}
): Promise<string> {
  const enrollmentId = enrollmentIdByToken.get(enrollmentToken)
  if (!enrollmentId) throw new Error('Seeded enrollment not found')
  const token = generateId()
  await db.insert(credentialGroupEnrollmentLink).values({
    id: generateId(),
    enrollmentId,
    tokenHash: sha256Hex(token),
    purpose: 'email',
    expiresAt: new Date(Date.now() + DAY_MS),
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
      { id: shouterId, name: 'Shouter', email: shouterEmail },
    ].map((row) => ({ ...row, emailVerified: true, createdAt: now, updatedAt: now }))
  )
  await db.insert(user).values({
    id: unverifiedId,
    name: 'Unverified',
    email: unverifiedEmail,
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
  })
})

afterAll(async () => {
  await db.delete(credentialGroup).where(inArray(credentialGroup.organizationId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db
    .delete(user)
    .where(inArray(user.id, [inviterId, inviteeId, strangerId, shouterId, unverifiedId]))
})

describe('explainCredentialGroupEnrollmentLink', () => {
  it('keeps an unknown token generic', async () => {
    await expect(explain(generateId(), invitee)).resolves.toEqual({ kind: 'unknown' })
  })

  it('tells a person whose email is unverified nothing about the enrollment at that address', async () => {
    const token = await seedEnrollment({
      email: unverifiedEmail,
      status: 'revoked',
      revokedAt: new Date(),
    })
    await expect(explain(token, { id: unverifiedId })).resolves.toEqual({ kind: 'unknown' })
  })

  it('tells the invitee an expired unbound link needs reissuing by its inviter', async () => {
    const token = await seedEnrollment({
      email: inviteeEmail,
      invitationExpiresAt: new Date(Date.now() - DAY_MS),
    })
    await expect(explain(token, invitee)).resolves.toEqual({
      kind: 'needs_new_link',
      reason: 'expired',
      organizationName: 'Acme Corp',
      inviterName: 'Ada Admin',
    })
  })

  it('matches the invited email case-insensitively for an unbound link', async () => {
    const token = await seedEnrollment({
      email: shouterEmail.toLowerCase(),
      status: 'revoked',
      revokedAt: new Date(),
    })
    await expect(explain(token, { id: shouterId })).resolves.toEqual({
      kind: 'revoked',
      organizationName: 'Acme Corp',
    })
  })

  it('tells the bound person a revoked enrollment is no longer needed', async () => {
    const token = await seedEnrollment({
      email: inviteeEmail,
      userId: inviteeId,
      status: 'revoked',
      revokedAt: new Date(),
    })
    await expect(explain(token, invitee)).resolves.toEqual({
      kind: 'revoked',
      organizationName: 'Acme Corp',
    })
  })

  it('names the paused group to its invitee', async () => {
    const token = await seedEnrollment({ email: inviteeEmail }, 'disabled')
    await expect(explain(token, invitee)).resolves.toEqual({
      kind: 'paused',
      organizationName: 'Acme Corp',
    })
  })

  it('never blames a failed delivery, which no longer stops a live link', async () => {
    const live = await seedEnrollment({ email: inviteeEmail, status: 'delivery_failed' })
    await expect(explain(live, invitee)).resolves.toEqual({ kind: 'unavailable' })

    const expired = await seedEnrollment({
      email: inviteeEmail,
      status: 'delivery_failed',
      invitationExpiresAt: new Date(Date.now() - DAY_MS),
    })
    await expect(explain(expired, invitee)).resolves.toMatchObject({
      kind: 'needs_new_link',
      reason: 'expired',
    })
  })

  it('sends an expired connect-page link back to the connect page to start again', async () => {
    const publicId = generateId()
    const enrollmentToken = await seedEnrollment(
      { email: inviteeEmail, userId: inviteeId },
      'active',
      {
        publicId,
        options: [DRIVE_OPTION],
      }
    )
    const token = await seedLink(enrollmentToken, {
      purpose: 'connect',
      optionId: DRIVE_OPTION.id,
      expiresAt: new Date(Date.now() - DAY_MS),
    })
    await expect(explain(token, invitee)).resolves.toEqual({
      kind: 'reopen',
      organizationName: 'Acme Corp',
      connect: { publicId, provider: 'google-drive', optionId: DRIVE_OPTION.id },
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
      await expect(explain(token, stranger)).resolves.toEqual({
        kind: 'wrong_account',
        maskedEmail: 'i***@example.test',
      })
    }
  )

  it('treats a link bound to another user as the wrong account even for the same email', async () => {
    const token = await seedEnrollment({
      email: strangerEmail,
      userId: inviteeId,
      status: 'in_progress',
    })
    await expect(explain(token, stranger)).resolves.toEqual({
      kind: 'wrong_account',
      maskedEmail: 's***@example.test',
    })
  })

  it('stays generic for a live link that already belongs to the person', async () => {
    const token = await seedEnrollment({ email: inviteeEmail, userId: inviteeId })
    await expect(explain(token, invitee)).resolves.toEqual({ kind: 'unavailable' })
  })

  it('tells the person a link revoked by a disconnect needs reissuing while the enrollment lives', async () => {
    const enrollmentToken = await seedEnrollment({ email: inviteeEmail, userId: inviteeId })
    const token = await seedLink(enrollmentToken, { revokedAt: new Date() })
    await expect(explain(token, invitee)).resolves.toEqual({
      kind: 'needs_new_link',
      reason: 'link_revoked',
      organizationName: 'Acme Corp',
      inviterName: 'Ada Admin',
    })
  })

  it("never calls a bound person's emailed link expired", async () => {
    const enrollmentToken = await seedEnrollment({ email: inviteeEmail, userId: inviteeId })
    const token = await seedLink(enrollmentToken, { expiresAt: new Date(Date.now() - DAY_MS) })
    await expect(explain(token, invitee)).resolves.toEqual({ kind: 'unavailable' })
  })

  it('calls an expired connect link of a bound person expired', async () => {
    const enrollmentToken = await seedEnrollment({ email: inviteeEmail, userId: inviteeId })
    const token = await seedLink(enrollmentToken, {
      purpose: 'connect',
      expiresAt: new Date(Date.now() - DAY_MS),
    })
    await expect(explain(token, invitee)).resolves.toMatchObject({
      kind: 'needs_new_link',
      reason: 'expired',
    })
  })

  it('reports an unbound link expired by its own expiry', async () => {
    const enrollmentToken = await seedEnrollment({ email: inviteeEmail })
    const token = await seedLink(enrollmentToken, { expiresAt: new Date(Date.now() - DAY_MS) })
    await expect(explain(token, invitee)).resolves.toMatchObject({
      kind: 'needs_new_link',
      reason: 'expired',
    })
  })
})
