/**
 * Enrollment links against real Postgres: issuing a link never invalidates another, an emailed
 * link's expiry binds only an unbound enrollment while self and connect links always expire, and
 * disconnect or revocation (by this app or the released one) kills every link. A token is resolved
 * through indexes, never a scan of every enrollment. Only the email
 * transport and the provider code exchange are faked; the emailed link is read from what would
 * have been sent.
 */
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
  member,
  organization,
  user,
} from '@sim/db/schema'
import { explainCaptured } from '@sim/db/testing/explain'
import { sha256Hex } from '@sim/security/hash'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { disconnectPersonalOrganizationAccount } from '@/lib/credential-groups/application/personal-organization-accounts'
import { issueCredentialGroupConnectLink } from '@/lib/credential-groups/connect-subject'
import {
  authenticatePublicCredentialGroupEnrollment,
  bindCredentialGroupEnrollmentUser,
  completeAuthorizedCredentialGroupEnrollment,
  getCredentialGroupOAuthContextForEnrollment,
  inviteCredentialGroupEnrollment,
  lockCredentialGroupEnrollmentLifecycle,
  resendCredentialGroupEnrollment,
  revokeCredentialGroupEnrollment,
} from '@/lib/credential-groups/enrollments'
import { completeCredentialGroupOAuth } from '@/lib/credential-groups/oauth'
import type { CredentialGroupOAuthAttempt } from '@/lib/credential-groups/oauth-state'
import type { CredentialGroupProvider } from '@/lib/credential-groups/providers'
import { createViewerCredentialGroupEnrollment } from '@/lib/credential-groups/self-enrollment'
import { ensureWorkspaceAccountsGroup } from '@/lib/credential-groups/service'

const POLICY = { authorizationAppId: 'fixture-app', requiredScopes: ['read'], scopeVersion: 1 }

/** The last invitation link each recipient was emailed. */
const emailedLinks = new Map<string, string>()

type SendResult = { success: boolean; message: string }

/** Per-recipient delivery outcomes, consumed in order; a recipient with none is delivered to. */
const pendingDeliveries = new Map<string, Array<Promise<SendResult>>>()

vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

vi.mock('@/components/emails/credential-groups/render', () => ({
  renderCredentialGroupInvitationEmail: async (input: { invitationLink: string }) =>
    input.invitationLink,
}))

vi.mock('@/lib/messaging/email/mailer', () => ({
  sendEmail: async (input: { to: string; html: string }) => {
    emailedLinks.set(input.to, input.html)
    const outcome = pendingDeliveries.get(input.to)?.shift()
    return outcome ?? { success: true, message: 'sent' }
  },
}))

vi.mock('@/lib/credential-groups/provider-registry', async (importOriginal) => {
  const { getCredentialGroupProviderId } = await import('@/lib/credential-groups/providers')
  return {
    ...(await importOriginal<typeof import('@/lib/credential-groups/provider-registry')>()),
    getCredentialGroupProviderAdapter: (provider: CredentialGroupProvider) => {
      const policy = { ...POLICY, provider, providerId: getCredentialGroupProviderId(provider) }
      return {
        provider,
        requiresRefreshToken: false,
        getPolicy: async () => policy,
        exchangeAndVerify: async ({ code }: { code: string }) => ({
          providerId: policy.providerId,
          providerSubjectId: code,
          providerTenantId: null,
          displayName: code,
          metadata: { email: code },
          accessToken: `token-for-${code}`,
          grantedScopes: POLICY.requiredScopes,
          accessTokenExpiresAt: null,
          refreshTokenExpiresAt: null,
        }),
      }
    },
  }
})

const organizationId = generateId()
const adminId = generateId()
const scope = { kind: 'organization' as const, organizationId }
const DRIVE = {
  id: 'option-google-drive',
  provider: 'google-drive' as const,
  label: 'Google Drive',
  authorizationAppId: POLICY.authorizationAppId,
  requiredScopes: POLICY.requiredScopes,
  scopeVersion: POLICY.scopeVersion,
  required: false,
  status: 'active' as const,
}
let groupId = ''
const userIds: string[] = [adminId]

async function createPerson(): Promise<{ userId: string; email: string }> {
  const userId = generateId()
  const email = `${userId}@links.test`
  await db.insert(user).values({
    id: userId,
    name: 'Link fixture',
    email,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  userIds.push(userId)
  return { userId, email }
}

function tokenOf(link: string | undefined): string {
  const token = link ? new URL(link).pathname.split('/').at(-1) : undefined
  if (!token) throw new Error('Invitation link has no token')
  return token
}

async function adminInvite(email: string): Promise<{ enrollmentId: string; token: string }> {
  const enrollment = await inviteCredentialGroupEnrollment(scope, groupId, adminId, 'Admin', email)
  return { enrollmentId: enrollment.id, token: tokenOf(emailedLinks.get(email)) }
}

async function selfEnroll(userId: string): Promise<{ enrollmentId: string; token: string }> {
  const { enrollment, invitationLink } = await createViewerCredentialGroupEnrollment({
    organizationId,
    credentialGroupId: groupId,
    userId,
  })
  return { enrollmentId: enrollment.id, token: tokenOf(invitationLink) }
}

async function resend(enrollmentId: string, email: string): Promise<string> {
  await resendCredentialGroupEnrollment(scope, groupId, enrollmentId, adminId, 'Admin')
  return tokenOf(emailedLinks.get(email))
}

async function resolves(token: string): Promise<boolean> {
  return (await authenticatePublicCredentialGroupEnrollment(token)) !== null
}

async function identityOf(token: string) {
  const identity = await authenticatePublicCredentialGroupEnrollment(token)
  if (!identity) throw new Error('Link did not resolve')
  return identity
}

async function enrollmentRow(enrollmentId: string) {
  const [row] = await db
    .select()
    .from(credentialGroupEnrollment)
    .where(eq(credentialGroupEnrollment.id, enrollmentId))
  if (!row) throw new Error('Enrollment is missing')
  return row
}

/** Resolves once a backend in this database waits on the transaction holding `blockerPid`. */
async function waitForBlockedBy(blockerPid: number) {
  for (let attempt = 0; attempt < 200; attempt++) {
    const waiting = await db.execute(
      sql`SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))`
    )
    if (waiting.length) return
    await sleep(25)
  }
  throw new Error('The request never waited on the held transaction')
}

/** Ages every link of an enrollment, and the legacy column, past its expiry. */
async function expire(enrollmentId: string) {
  const past = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000)
  await db
    .update(credentialGroupEnrollmentLink)
    .set({ expiresAt: past })
    .where(eq(credentialGroupEnrollmentLink.enrollmentId, enrollmentId))
  await db
    .update(credentialGroupEnrollment)
    .set({ invitationExpiresAt: past })
    .where(eq(credentialGroupEnrollment.id, enrollmentId))
}

/** Starts an OAuth attempt with `token`, the way the enroll route records it. */
function attemptFor(
  person: { userId: string; email: string },
  enrollmentId: string,
  token: string
): CredentialGroupOAuthAttempt {
  return {
    userId: person.userId,
    state: generateId(),
    provider: DRIVE.provider,
    nonceHash: 'nonce',
    organizationId,
    email: person.email,
    enrollmentId,
    credentialGroupId: groupId,
    optionId: DRIVE.id,
    authorizationAppId: POLICY.authorizationAppId,
    scopeVersion: POLICY.scopeVersion,
    requiredScopes: POLICY.requiredScopes,
    redirectUri: 'https://sim.test/callback',
    invitationToken: token,
    createdAt: Date.now(),
  }
}

async function finishAttempt(
  person: { userId: string; email: string },
  attempt: CredentialGroupOAuthAttempt
) {
  const context = await getCredentialGroupOAuthContextForEnrollment(
    {
      organizationId,
      credentialGroupId: groupId,
      enrollmentId: attempt.enrollmentId,
      email: person.email,
      userId: person.userId,
    },
    DRIVE.id
  )
  if (!context) throw new Error('Enrollment is not live')
  return completeCredentialGroupOAuth(context, attempt, `${person.userId}@drive.test`)
}

beforeAll(async () => {
  await db.insert(user).values({
    id: adminId,
    name: 'Admin',
    email: `${adminId}@links.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values({ id: organizationId, name: 'Links', slug: organizationId })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: adminId, role: 'owner' })
  const group = await ensureWorkspaceAccountsGroup(scope, adminId)
  groupId = group.id
  await db
    .update(credentialGroup)
    .set({ options: [DRIVE] })
    .where(eq(credentialGroup.id, groupId))
})

afterAll(async () => {
  await db.delete(credential).where(eq(credential.organizationId, organizationId))
  await db.delete(organization).where(eq(organization.id, organizationId))
  for (const id of userIds) await db.delete(user).where(eq(user.id, id))
})

describe('credential group enrollment links', () => {
  it.each([
    ['a link row', false],
    ['an invitation in the legacy column', true],
  ])(
    'finds the enrollment %s names by an index lookup, never by scanning enrollments',
    async (_label, legacy) => {
      const person = await createPerson()
      const emailed = await adminInvite(person.email)
      if (legacy)
        await db
          .delete(credentialGroupEnrollmentLink)
          .where(eq(credentialGroupEnrollmentLink.enrollmentId, emailed.enrollmentId))

      const plan = await explainCaptured(
        db,
        async () => expect(await resolves(emailed.token)).toBe(true),
        { gucs: { enable_seqscan: 'off' } }
      )

      const enrollmentScans = plan.filter(
        (node) => node['Relation Name'] === 'credential_group_enrollment'
      )
      expect(enrollmentScans.length).toBeGreaterThan(0)
      for (const scan of enrollmentScans) expect(scan['Index Cond']).toBeDefined()
    }
  )

  it('keeps an emailed link working after the person connects themselves', async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)
    const [before] = await db
      .select()
      .from(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.id, emailed.enrollmentId))

    const self = await selfEnroll(person.userId)

    expect(self.enrollmentId).toBe(emailed.enrollmentId)
    expect(await resolves(emailed.token)).toBe(true)
    expect(await resolves(self.token)).toBe(true)
    const [after] = await db
      .select()
      .from(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.id, emailed.enrollmentId))
    expect(after).toMatchObject({
      createdBy: adminId,
      invitedAt: before?.invitedAt,
      sentAt: before?.sentAt,
    })
  })

  it('completes an OAuth attempt started before the admin resent the invitation', async () => {
    const person = await createPerson()
    const self = await selfEnroll(person.userId)
    const attempt = attemptFor(person, self.enrollmentId, self.token)

    const resent = await resend(self.enrollmentId, person.email)

    await expect(finishAttempt(person, attempt)).resolves.toMatchObject({ created: true })
    expect(await resolves(self.token)).toBe(true)
    expect(await resolves(resent)).toBe(true)
  })

  it('lets a bound, completed person reuse an expired emailed link', async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)
    const identity = await authenticatePublicCredentialGroupEnrollment(emailed.token)
    if (!identity) throw new Error('Fresh link did not resolve')
    await bindCredentialGroupEnrollmentUser(identity, person.userId)
    await expect(completeAuthorizedCredentialGroupEnrollment(identity)).resolves.toMatchObject({
      completed: true,
    })

    await expire(emailed.enrollmentId)

    const later = await authenticatePublicCredentialGroupEnrollment(emailed.token)
    expect(later).toMatchObject({ enrollmentId: emailed.enrollmentId, userId: person.userId })
    if (!later) throw new Error('Expired link of a bound person did not resolve')
    await expect(bindCredentialGroupEnrollmentUser(later, person.userId)).resolves.toBeUndefined()
  })

  it('expires self and connect links even once the enrollment is bound', async () => {
    const person = await createPerson()
    const self = await selfEnroll(person.userId)
    const connect = await issueCredentialGroupConnectLink({
      credentialGroupId: groupId,
      userId: person.userId,
      optionId: DRIVE.id,
      target: { kind: 'enrollment', enrollmentId: self.enrollmentId },
    })
    if (!connect.issued) throw new Error('Connect link was not minted')
    const connectToken = connect.token
    expect(await resolves(self.token)).toBe(true)
    expect(await resolves(connectToken)).toBe(true)

    await expire(self.enrollmentId)

    expect(await resolves(self.token)).toBe(false)
    expect(await resolves(connectToken)).toBe(false)
  })

  it('rejects an expired link while the enrollment is unbound', async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)
    expect(await resolves(emailed.token)).toBe(true)

    await expire(emailed.enrollmentId)

    expect(await resolves(emailed.token)).toBe(false)
  })

  it('kills every link when the person disconnects an account', async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)
    const self = await selfEnroll(person.userId)
    const { credentialId } = await finishAttempt(
      person,
      attemptFor(person, self.enrollmentId, self.token)
    )

    await disconnectPersonalOrganizationAccount.execute({
      principal: createSessionPrincipal({ userId: person.userId }),
      input: { credentialId },
    })

    expect(await resolves(emailed.token)).toBe(false)
    expect(await resolves(self.token)).toBe(false)
  })

  it('kills every link on revocation, and a later reinvitation does not revive them', async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)
    const self = await selfEnroll(person.userId)

    await revokeCredentialGroupEnrollment(scope, groupId, emailed.enrollmentId)
    expect(await resolves(emailed.token)).toBe(false)
    expect(await resolves(self.token)).toBe(false)

    const reinvited = await adminInvite(person.email)
    expect(reinvited.enrollmentId).toBe(emailed.enrollmentId)
    expect(await resolves(reinvited.token)).toBe(true)
    expect(await resolves(emailed.token)).toBe(false)
    expect(await resolves(self.token)).toBe(false)
  })

  it('kills links into an enrollment the pre-link app revoked when it is reinvited', async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)
    const self = await selfEnroll(person.userId)
    /** The released app revokes the enrollment row only; its links stay unrevoked. */
    await db
      .update(credentialGroupEnrollment)
      .set({ status: 'revoked', revokedAt: new Date() })
      .where(eq(credentialGroupEnrollment.id, emailed.enrollmentId))

    const reinvited = await adminInvite(person.email)

    expect(reinvited.enrollmentId).toBe(emailed.enrollmentId)
    expect(await resolves(reinvited.token)).toBe(true)
    expect(await resolves(emailed.token)).toBe(false)
    expect(await resolves(self.token)).toBe(false)
  })

  it('refuses every link into an enrollment the pre-link app revoked, even to bind or complete', async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)
    const identity = await identityOf(emailed.token)
    /** The released app revokes the enrollment row only; its links stay unrevoked. */
    await db
      .update(credentialGroupEnrollment)
      .set({ status: 'revoked' })
      .where(eq(credentialGroupEnrollment.id, emailed.enrollmentId))

    expect(await resolves(emailed.token)).toBe(false)
    await expect(bindCredentialGroupEnrollmentUser(identity, person.userId)).rejects.toThrow(
      'Invitation is invalid or expired'
    )
    await expect(completeAuthorizedCredentialGroupEnrollment(identity)).resolves.toBeNull()
    expect((await enrollmentRow(emailed.enrollmentId)).userId).toBeNull()
  })

  it("ends a bound person's emailed link when the pre-link app's disconnect rewrites the legacy column", async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)
    await bindCredentialGroupEnrollmentUser(await identityOf(emailed.token), person.userId)
    await expire(emailed.enrollmentId)
    expect(await resolves(emailed.token)).toBe(true)

    /** The released app's disconnect writes a fresh hash to the column and leaves links alone. */
    await db
      .update(credentialGroupEnrollment)
      .set({ invitationTokenHash: sha256Hex(generateId()) })
      .where(eq(credentialGroupEnrollment.id, emailed.enrollmentId))

    expect(await resolves(emailed.token)).toBe(false)
  })

  it('keeps an invitation the pre-link app emailed during a deploy working after a resend', async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)
    const legacyToken = generateId()
    await db
      .update(credentialGroupEnrollment)
      .set({
        invitationTokenHash: sha256Hex(legacyToken),
        invitationExpiresAt: new Date(Date.now() + 60_000),
      })
      .where(eq(credentialGroupEnrollment.id, emailed.enrollmentId))

    const resent = await resend(emailed.enrollmentId, person.email)

    expect(await resolves(legacyToken)).toBe(true)
    expect(await resolves(resent)).toBe(true)
    expect(await resolves(emailed.token)).toBe(true)
  })

  it('never lets a slower, older send record its failure over a newer send', async () => {
    const person = await createPerson()
    const { enrollmentId } = await adminInvite(person.email)
    let failOlderSend: (result: SendResult) => void = () => {}
    pendingDeliveries.set(person.email, [
      new Promise<SendResult>((resolve) => {
        failOlderSend = resolve
      }),
    ])

    const olderSend = resendCredentialGroupEnrollment(
      scope,
      groupId,
      enrollmentId,
      adminId,
      'Admin'
    )
    await vi.waitFor(() => expect(pendingDeliveries.get(person.email)).toHaveLength(0))
    await resendCredentialGroupEnrollment(scope, groupId, enrollmentId, adminId, 'Admin')
    failOlderSend({ success: false, message: 'mailbox unavailable' })

    await expect(olderSend).rejects.toMatchObject({ status: 409 })
    const [row] = await db
      .select()
      .from(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.id, enrollmentId))
    expect(row).toMatchObject({ status: 'invited', lastDeliveryError: null })
    expect(row?.sentAt).not.toBeNull()
  })

  it('resolves an invitation the pre-link app wrote during a deploy', async () => {
    const person = await createPerson()
    const token = generateId()
    const enrollmentId = generateId()
    await db.insert(credentialGroupEnrollment).values({
      id: enrollmentId,
      credentialGroupId: groupId,
      email: person.email,
      status: 'invited',
      invitationTokenHash: sha256Hex(token),
      invitationExpiresAt: new Date(Date.now() + 60_000),
      invitedAt: new Date(),
      createdBy: adminId,
    })

    expect(await resolves(token)).toBe(true)
    await expire(enrollmentId)
    expect(await resolves(token)).toBe(false)
  })

  it('keeps both links when a resend races the person connecting themselves', async () => {
    const person = await createPerson()
    const emailed = await adminInvite(person.email)

    const [resent, self] = await Promise.all([
      resend(emailed.enrollmentId, person.email),
      selfEnroll(person.userId),
    ])

    expect(await resolves(emailed.token)).toBe(true)
    expect(await resolves(resent)).toBe(true)
    expect(await resolves(self.token)).toBe(true)
  })

  it('binds a person whose emailed invitation bounced, but never a revoked one', async () => {
    const bounced = await createPerson()
    const bouncedInvite = await adminInvite(bounced.email)
    await db
      .update(credentialGroupEnrollment)
      .set({ status: 'delivery_failed', lastDeliveryError: 'mailbox unavailable' })
      .where(eq(credentialGroupEnrollment.id, bouncedInvite.enrollmentId))

    await bindCredentialGroupEnrollmentUser(await identityOf(bouncedInvite.token), bounced.userId)
    expect((await enrollmentRow(bouncedInvite.enrollmentId)).userId).toBe(bounced.userId)

    const revoked = await createPerson()
    const revokedInvite = await adminInvite(revoked.email)
    const identity = await identityOf(revokedInvite.token)
    /** Revoked by status alone, as the released app does, so its link is still unrevoked. */
    await db
      .update(credentialGroupEnrollment)
      .set({ status: 'revoked' })
      .where(eq(credentialGroupEnrollment.id, revokedInvite.enrollmentId))

    expect(await resolves(revokedInvite.token)).toBe(false)
    await expect(bindCredentialGroupEnrollmentUser(identity, revoked.userId)).rejects.toMatchObject(
      { status: 404 }
    )
    expect((await enrollmentRow(revokedInvite.enrollmentId)).userId).toBeNull()
  })

  it('refuses to complete an enrollment revoked while the completion waits for its lock', async () => {
    const person = await createPerson()
    const self = await selfEnroll(person.userId)
    const identity = await identityOf(self.token)

    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    let markLocked = (_pid: number) => {}
    const locked = new Promise<number>((resolve) => {
      markLocked = resolve
    })
    const revocation = db.transaction(async (tx) => {
      await lockCredentialGroupEnrollmentLifecycle(tx, self.enrollmentId)
      await tx
        .update(credentialGroupEnrollment)
        .set({ status: 'revoked', revokedAt: new Date() })
        .where(eq(credentialGroupEnrollment.id, self.enrollmentId))
      const [holder] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      markLocked(holder?.pid ?? -1)
      await held
    })
    const holderPid = await locked
    const completion = completeAuthorizedCredentialGroupEnrollment(identity)
    await waitForBlockedBy(holderPid)
    release()
    await revocation

    await expect(completion).resolves.toBeNull()
    expect(await enrollmentRow(self.enrollmentId)).toMatchObject({
      status: 'revoked',
      completedAt: null,
    })
  })
})
