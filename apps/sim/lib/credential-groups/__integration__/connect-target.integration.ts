/**
 * The secret-free connect URL against real Postgres, through its two operations: opening it (the
 * page, which reads only) and starting it (the Connect POST, which enrolls or binds and mints the
 * focused link in one transaction). Failure modes: an invited person (minted link scoped to the
 * option, one hour, enrollment fields untouched but the binding), a page load that would write, an
 * enrollment bound to someone else, an unverified session (and a deployment that cannot verify
 * email), a link made for another address, a revoked enrollment, an expired request (and a bound
 * one, which never expires, and a member's own expired request, renewed by the start), a stranger,
 * an organization member with no enrollment (enrolled only by the start), a member the
 * Integrations permission group or an unfinished setup keeps from self-enrolling, a revocation
 * landing while a member self-enrolls, a group disabled after the page decided (the refused
 * self-enrollment leaving no row), a member removed from the organization between the page's
 * checks and the start's transaction, a disabled group or unknown provider (indistinguishable from
 * an unknown public ID, verified email or not), a provider with two options, a focused link used for another option, an
 * MCP server or Submit, the saved connection completing the enrollment exactly when the request is
 * done (a workflow's only once the integration it asked for is connected), and a link opened again after connecting running the provider's consent again (unless the
 * account needs reconnecting). Only email delivery, the provider code exchange, the workflow
 * trigger fan-out, and the Enterprise entitlement that turns permission groups on are faked.
 */
import type { CredentialGroupEnrollmentPrincipal } from '@sim/auth/principal'
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
  member,
  organization,
  permissionGroup,
  resourcePolicy,
  user,
} from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { resourceScopeFields, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import {
  openCredentialGroupConnect,
  startCredentialGroupConnect,
} from '@/lib/credential-groups/application/connect-target'
import {
  completePublicCredentialGroupEnrollment,
  completePublicCredentialGroupMcpOAuth,
  completePublicCredentialGroupOAuth,
  readPublicCredentialGroupEnrollment,
  startPublicCredentialGroupMcpOAuth,
  startPublicCredentialGroupOAuth,
} from '@/lib/credential-groups/application/public-enrollment'
import { connectRequestHandle } from '@/lib/credential-groups/connect-request-handle'
import { issueCredentialGroupConnectLink } from '@/lib/credential-groups/connect-subject'
import {
  authenticatePublicCredentialGroupEnrollment,
  inviteCredentialGroupEnrollment,
  listCredentialGroupEnrollments,
  lockCredentialGroupInvitationTarget,
  revokeCredentialGroupEnrollment,
} from '@/lib/credential-groups/enrollments'
import { CredentialGroupLinkFocusError } from '@/lib/credential-groups/links'
import type { CredentialGroupOAuthAttempt } from '@/lib/credential-groups/oauth-state'
import type { CredentialGroupProvider } from '@/lib/credential-groups/providers'
import { ensureWorkspaceAccountsGroup } from '@/lib/credential-groups/service'

const POLICY = { authorizationAppId: 'fixture-app', requiredScopes: ['read'], scopeVersion: 1 }

const triggerEvents: Array<{ event: string; enrollmentId: string }> = []
const emailVerification = vi.hoisted(() => ({ enforced: true }))

vi.mock('@/lib/messaging/email/verification', () => ({
  isEmailVerificationEffectivelyEnabled: () => emailVerification.enforced,
}))

vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

/** Permission groups govern only Enterprise organizations under Access Control. */
vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))
vi.mock('@/lib/billing/core/subscription', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/billing/core/subscription')>()),
  isOrganizationGovernanceActive: async () => true,
}))

vi.mock('@/components/emails/credential-groups/render', () => ({
  renderCredentialGroupInvitationEmail: async (input: { invitationLink: string }) =>
    input.invitationLink,
}))

vi.mock('@/lib/messaging/email/mailer', () => ({
  sendEmail: async () => ({ success: true, message: 'sent' }),
}))

vi.mock('@/lib/credential-groups/trigger', () => ({
  fireCredentialGroupTrigger: async (input: { event: string; enrollmentId: string }) => {
    triggerEvents.push({ event: input.event, enrollmentId: input.enrollmentId })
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

function driveOption(id: string, label = 'Google Drive') {
  return {
    id,
    provider: 'google-drive' as const,
    label,
    authorizationAppId: POLICY.authorizationAppId,
    requiredScopes: POLICY.requiredScopes,
    scopeVersion: POLICY.scopeVersion,
    required: false,
    status: 'active' as const,
  }
}

const DRIVE = driveOption('option-google-drive')
const DRIVE_PROVIDER_ID = 'google-drive'
const HOUR_MS = 60 * 60 * 1000

const userIds: string[] = []
const organizationIds: string[] = []

interface Fixture {
  adminId: string
  organizationId: string
  groupId: string
  publicId: string
  scope: { kind: 'organization'; organizationId: string }
}

async function createOrganization(
  options: ReturnType<typeof driveOption>[] = [DRIVE]
): Promise<Fixture> {
  const { userId: adminId } = await createPerson()
  const organizationId = generateId()
  organizationIds.push(organizationId)
  await db.insert(organization).values({ id: organizationId, name: 'Acme', slug: organizationId })
  await db
    .insert(member)
    .values({ id: generateId(), organizationId, userId: adminId, role: 'owner' })
  const scope = { kind: 'organization' as const, organizationId }
  const group = await ensureWorkspaceAccountsGroup(scope, adminId)
  const [updated] = await db
    .update(credentialGroup)
    .set({ options })
    .where(eq(credentialGroup.id, group.id))
    .returning({ publicId: credentialGroup.publicId })
  if (!updated) throw new Error('Group fixture missing')
  return { adminId, organizationId, groupId: group.id, publicId: updated.publicId, scope }
}

async function createPerson(emailVerified = true): Promise<{ userId: string; email: string }> {
  const userId = generateId()
  const email = `${userId}@connect.test`
  await db.insert(user).values({
    id: userId,
    name: 'Connect fixture',
    email,
    emailVerified,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  userIds.push(userId)
  return { userId, email }
}

async function addMember(fixture: Fixture, userId: string) {
  await db
    .insert(member)
    .values({ id: generateId(), organizationId: fixture.organizationId, userId, role: 'member' })
}

async function enrollmentsIn(groupId: string) {
  return db
    .select()
    .from(credentialGroupEnrollment)
    .where(eq(credentialGroupEnrollment.credentialGroupId, groupId))
}

type ConnectInput = {
  publicId: string
  provider?: string
  optionId?: string
  requestHandle?: string
}

function openTarget(userId: string, input: ConnectInput) {
  return openCredentialGroupConnect.execute({
    principal: createSessionPrincipal({ userId }),
    input: { provider: DRIVE_PROVIDER_ID, ...input },
  })
}

function startTarget(userId: string, input: ConnectInput) {
  return startCredentialGroupConnect.execute({
    principal: createSessionPrincipal({ userId }),
    input: { provider: DRIVE_PROVIDER_ID, ...input },
  })
}

async function readyToken(userId: string, input: ConnectInput): Promise<string> {
  const target = await startTarget(userId, input)
  if (target.kind !== 'started') throw new Error(`Expected started, got ${target.kind}`)
  return target.invitationToken
}

async function connectLinksIn(groupId: string) {
  return db
    .select({ id: credentialGroupEnrollmentLink.id })
    .from(credentialGroupEnrollmentLink)
    .innerJoin(
      credentialGroupEnrollment,
      eq(credentialGroupEnrollment.id, credentialGroupEnrollmentLink.enrollmentId)
    )
    .where(
      and(
        eq(credentialGroupEnrollment.credentialGroupId, groupId),
        eq(credentialGroupEnrollmentLink.purpose, 'connect')
      )
    )
}

async function principalFor(
  token: string,
  userId: string
): Promise<CredentialGroupEnrollmentPrincipal> {
  const identity = await authenticatePublicCredentialGroupEnrollment(token)
  if (!identity) throw new Error('Link did not resolve')
  return {
    kind: 'credential_group_enrollment',
    userId,
    ...resourceScopeFields(resourceScopeFromOwner(identity)),
    credentialGroupId: identity.credentialGroupId,
    enrollmentId: identity.enrollmentId,
    email: identity.email,
    invitationTokenHash: identity.invitationTokenHash,
  }
}

function attemptFor(
  fixture: Fixture,
  principal: CredentialGroupEnrollmentPrincipal,
  token: string,
  optionId: string
): CredentialGroupOAuthAttempt {
  return {
    userId: principal.userId,
    state: generateId(),
    provider: 'google-drive',
    nonceHash: 'nonce',
    organizationId: fixture.organizationId,
    email: principal.email,
    enrollmentId: principal.enrollmentId,
    credentialGroupId: fixture.groupId,
    optionId,
    authorizationAppId: POLICY.authorizationAppId,
    scopeVersion: POLICY.scopeVersion,
    requiredScopes: POLICY.requiredScopes,
    redirectUri: 'https://sim.test/callback',
    invitationToken: token,
    createdAt: Date.now(),
  }
}

async function enrollmentOf(groupId: string, email: string) {
  const [row] = await db
    .select()
    .from(credentialGroupEnrollment)
    .where(
      and(
        eq(credentialGroupEnrollment.credentialGroupId, groupId),
        eq(credentialGroupEnrollment.email, email)
      )
    )
  if (!row) throw new Error('Enrollment not found')
  return row
}

/**
 * Resolves once a backend in this database waits on the transaction holding `blockerPid`, so a
 * test can commit the holder mid-request. Scoped to that holder, so another suite's lock waits
 * on a shared server never satisfy it.
 */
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

afterAll(async () => {
  await db.delete(credential).where(inArray(credential.organizationId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db.delete(user).where(inArray(user.id, userIds))
})

async function invite(fixture: Fixture, email: string) {
  return inviteCredentialGroupEnrollment(
    fixture.scope,
    fixture.groupId,
    fixture.adminId,
    'Admin',
    email
  )
}

describe('the connect URL', () => {
  it('opens without writing anything, then starts by binding and minting a one-hour focused link', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    const teammate = await createPerson()
    await addMember(fixture, teammate.userId)
    await invite(fixture, person.email)
    const before = await enrollmentOf(fixture.groupId, person.email)

    await expect(openTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'ready_to_connect',
      organizationName: 'Acme',
      provider: 'google-drive',
      optionId: DRIVE.id,
    })
    await expect(openTarget(teammate.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'confirm_self_enrollment',
      organizationName: 'Acme',
      provider: 'google-drive',
      optionId: DRIVE.id,
    })
    expect(await enrollmentsIn(fixture.groupId)).toEqual([before])
    expect(await connectLinksIn(fixture.groupId)).toHaveLength(0)

    const started = await startTarget(person.userId, { publicId: fixture.publicId })

    expect(started).toEqual({
      kind: 'started',
      invitationToken: expect.any(String),
      optionId: DRIVE.id,
    })
    if (started.kind !== 'started') return
    const [link] = await db
      .select()
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.tokenHash, sha256Hex(started.invitationToken)))
    expect(link).toMatchObject({ purpose: 'connect', optionId: DRIVE.id, revokedAt: null })
    const ttl = (link?.expiresAt.getTime() ?? 0) - Date.now()
    expect(ttl).toBeGreaterThan(HOUR_MS - 60_000)
    expect(ttl).toBeLessThanOrEqual(HOUR_MS)
    expect(await enrollmentOf(fixture.groupId, person.email)).toMatchObject({
      userId: person.userId,
      status: before.status,
      createdBy: before.createdBy,
      invitedAt: before.invitedAt,
      invitationTokenHash: before.invitationTokenHash,
    })
  })

  it('refuses an enrollment bound to another user as the wrong account', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    const other = await createPerson()
    await invite(fixture, person.email)
    await db
      .update(credentialGroupEnrollment)
      .set({ userId: other.userId })
      .where(eq(credentialGroupEnrollment.credentialGroupId, fixture.groupId))

    const expected = {
      kind: 'wrong_account',
      organizationName: 'Acme',
      maskedEmail: `${person.email[0]}***@connect.test`,
    }
    await expect(openTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual(
      expected
    )
    await expect(startTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual(
      expected
    )
  })

  it('asks an unverified person to verify, unless the deployment cannot verify email', async () => {
    const fixture = await createOrganization()
    const person = await createPerson(false)
    await invite(fixture, person.email)

    await expect(openTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'verify_email',
    })
    await expect(startTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'verify_email',
    })
    expect((await enrollmentOf(fixture.groupId, person.email)).userId).toBeNull()

    emailVerification.enforced = false
    try {
      await expect(readyToken(person.userId, { publicId: fixture.publicId })).resolves.toEqual(
        expect.any(String)
      )
    } finally {
      emailVerification.enforced = true
    }
    expect((await enrollmentOf(fixture.groupId, person.email)).userId).toBe(person.userId)
  })

  it('tells someone holding a link made for another address only that, and never enrolls them', async () => {
    const fixture = await createOrganization()
    const teammate = await createPerson()
    await addMember(fixture, teammate.userId)
    const otherHandle = connectRequestHandle(fixture.groupId, 'someone-else@connect.test')
    const ownHandle = connectRequestHandle(fixture.groupId, teammate.email)

    for (const connect of [openTarget, startTarget])
      await expect(
        connect(teammate.userId, { publicId: fixture.publicId, requestHandle: otherHandle })
      ).resolves.toEqual({ kind: 'different_email' })
    expect(await enrollmentsIn(fixture.groupId)).toHaveLength(0)

    await expect(
      openTarget(teammate.userId, { publicId: fixture.publicId, requestHandle: ownHandle })
    ).resolves.toMatchObject({ kind: 'confirm_self_enrollment' })
  })

  it('tells a revoked person the connection is no longer needed and mints nothing', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    const enrollment = await invite(fixture, person.email)
    await revokeCredentialGroupEnrollment(fixture.scope, fixture.groupId, enrollment.id)

    await expect(startTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'revoked',
      organizationName: 'Acme',
      provider: 'google-drive',
    })
    expect(await connectLinksIn(fixture.groupId)).toHaveLength(0)
  })

  it('refuses a request nobody answered in time, but never a bound enrollment', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    const bound = await createPerson()
    await invite(fixture, person.email)
    await invite(fixture, bound.email)
    await readyToken(bound.userId, { publicId: fixture.publicId })
    await db
      .update(credentialGroupEnrollment)
      .set({ invitationExpiresAt: new Date(Date.now() - HOUR_MS) })
      .where(eq(credentialGroupEnrollment.credentialGroupId, fixture.groupId))

    const expired = { kind: 'expired', organizationName: 'Acme', provider: 'google-drive' }
    await expect(openTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual(
      expired
    )
    await expect(startTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual(
      expired
    )
    expect((await enrollmentOf(fixture.groupId, person.email)).userId).toBeNull()
    await expect(readyToken(bound.userId, { publicId: fixture.publicId })).resolves.toEqual(
      expect.any(String)
    )
    const { enrollments } = await listCredentialGroupEnrollments(fixture.scope, fixture.groupId, 10)
    expect(
      Object.fromEntries(
        enrollments.map(({ email, expired, bound }) => [email, { expired, bound }])
      )
    ).toEqual({
      [person.email]: { expired: true, bound: false },
      [bound.email]: { expired: false, bound: true },
    })
  })

  it('offers a member their expired request as self-enrollment and renews it when they start', async () => {
    const fixture = await createOrganization()
    const teammate = await createPerson()
    await addMember(fixture, teammate.userId)
    await invite(fixture, teammate.email)
    await db
      .update(credentialGroupEnrollment)
      .set({ invitationExpiresAt: new Date(Date.now() - HOUR_MS) })
      .where(eq(credentialGroupEnrollment.credentialGroupId, fixture.groupId))
    const before = await enrollmentOf(fixture.groupId, teammate.email)

    await expect(openTarget(teammate.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'confirm_self_enrollment',
      organizationName: 'Acme',
      provider: 'google-drive',
      optionId: DRIVE.id,
    })
    expect(await enrollmentsIn(fixture.groupId)).toEqual([before])

    await expect(
      startTarget(teammate.userId, { publicId: fixture.publicId })
    ).resolves.toMatchObject({ kind: 'started', optionId: DRIVE.id })
    const enrollments = await enrollmentsIn(fixture.groupId)
    expect(enrollments).toHaveLength(1)
    expect(enrollments[0]).toMatchObject({ id: before.id, userId: teammate.userId })
    expect(enrollments[0]?.invitationExpiresAt.getTime()).toBeGreaterThan(Date.now())
    expect(await connectLinksIn(fixture.groupId)).toHaveLength(1)
  })

  it('tells someone with no enrollment outside the organization they were not asked', async () => {
    const fixture = await createOrganization()
    const stranger = await createPerson()

    await expect(startTarget(stranger.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'not_invited',
      organizationName: 'Acme',
      provider: 'google-drive',
    })
    expect(await enrollmentsIn(fixture.groupId)).toHaveLength(0)
  })

  it('enrolls a member with no enrollment only when they start', async () => {
    const fixture = await createOrganization()
    const teammate = await createPerson()
    await addMember(fixture, teammate.userId)

    await openTarget(teammate.userId, { publicId: fixture.publicId })
    expect(await enrollmentsIn(fixture.groupId)).toHaveLength(0)

    await expect(
      startTarget(teammate.userId, { publicId: fixture.publicId })
    ).resolves.toMatchObject({ kind: 'started', optionId: DRIVE.id })
    expect((await enrollmentOf(fixture.groupId, teammate.email)).userId).toBe(teammate.userId)
  })

  it('refuses self-enrollment to a member the Integrations permission group restricts', async () => {
    const fixture = await createOrganization()
    const teammate = await createPerson()
    await addMember(fixture, teammate.userId)
    await db.insert(permissionGroup).values({
      id: generateId(),
      organizationId: fixture.organizationId,
      name: 'No integrations',
      createdBy: fixture.adminId,
      config: { hideIntegrationsTab: true },
      isDefault: true,
    })

    for (const connect of [openTarget, startTarget])
      await expect(connect(teammate.userId, { publicId: fixture.publicId })).resolves.toEqual({
        kind: 'not_invited',
        organizationName: 'Acme',
        provider: 'google-drive',
      })
    expect(await enrollmentsIn(fixture.groupId)).toHaveLength(0)
  })

  it('refuses self-enrollment while the organization has not finished setting up', async () => {
    const fixture = await createOrganization()
    const teammate = await createPerson()
    await addMember(fixture, teammate.userId)
    await db
      .delete(resourcePolicy)
      .where(
        and(
          eq(resourcePolicy.resourceType, 'credential_group'),
          eq(resourcePolicy.resourceId, fixture.groupId)
        )
      )

    await expect(startTarget(teammate.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'not_invited',
      organizationName: 'Acme',
      provider: 'google-drive',
    })
    expect(await enrollmentsIn(fixture.groupId)).toHaveLength(0)
  })

  it('tells a member revoked while they self-enroll that the connection is no longer needed', async () => {
    const fixture = await createOrganization()
    const teammate = await createPerson()
    await addMember(fixture, teammate.userId)

    const { pending } = await db.transaction(async (tx) => {
      await lockCredentialGroupInvitationTarget(tx, fixture.groupId, teammate.email)
      await tx.insert(credentialGroupEnrollment).values({
        id: generateId(),
        credentialGroupId: fixture.groupId,
        email: teammate.email,
        status: 'revoked',
        revokedAt: new Date(),
        invitationExpiresAt: new Date(Date.now() + HOUR_MS),
        invitedAt: new Date(),
      })
      const [holder] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      if (!holder) throw new Error('No backend pid')
      const pending = runOutsideTransactionContext(() =>
        startTarget(teammate.userId, { publicId: fixture.publicId })
      )
      await runOutsideTransactionContext(() => waitForBlockedBy(holder.pid))
      return { pending }
    })

    await expect(pending).resolves.toEqual({
      kind: 'revoked',
      organizationName: 'Acme',
      provider: 'google-drive',
    })
    expect(await connectLinksIn(fixture.groupId)).toHaveLength(0)
  })

  it('refuses to enroll or renew for a member removed from the organization while they start', async () => {
    const fixture = await createOrganization()
    const joiner = await createPerson()
    const renewer = await createPerson()
    await addMember(fixture, joiner.userId)
    await addMember(fixture, renewer.userId)
    await invite(fixture, renewer.email)
    await db
      .update(credentialGroupEnrollment)
      .set({ invitationExpiresAt: new Date(Date.now() - HOUR_MS) })
      .where(eq(credentialGroupEnrollment.email, renewer.email))
    const expired = await enrollmentOf(fixture.groupId, renewer.email)

    for (const person of [joiner, renewer]) {
      const { pending } = await db.transaction(async (tx) => {
        await tx
          .delete(member)
          .where(
            and(eq(member.organizationId, fixture.organizationId), eq(member.userId, person.userId))
          )
        const [holder] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        if (!holder) throw new Error('No backend pid')
        const pending = runOutsideTransactionContext(() =>
          startTarget(person.userId, { publicId: fixture.publicId })
        )
        await runOutsideTransactionContext(() => waitForBlockedBy(holder.pid))
        return { pending }
      })
      await expect(pending).resolves.toEqual({ kind: 'unavailable' })
    }

    expect(await enrollmentsIn(fixture.groupId)).toEqual([expired])
    expect(await connectLinksIn(fixture.groupId)).toHaveLength(0)
  })

  it('leaves no enrollment behind when the group is disabled before a member self-enrolls', async () => {
    const fixture = await createOrganization()
    const teammate = await createPerson()
    await addMember(fixture, teammate.userId)
    await db
      .update(credentialGroup)
      .set({ status: 'disabled' })
      .where(eq(credentialGroup.id, fixture.groupId))

    await expect(
      issueCredentialGroupConnectLink({
        credentialGroupId: fixture.groupId,
        userId: teammate.userId,
        optionId: DRIVE.id,
        target: { kind: 'self_enrollment', mayEnroll: async () => true },
      })
    ).resolves.toEqual({ issued: false, reason: 'unavailable' })
    expect(await enrollmentsIn(fixture.groupId)).toHaveLength(0)
  })

  it('answers a disabled group, an unoffered provider and an unknown ID identically, verified or not', async () => {
    const fixture = await createOrganization()
    const disabled = await createOrganization()
    const verified = await createPerson()
    const unverified = await createPerson(false)
    await invite(disabled, verified.email)
    await invite(disabled, unverified.email)
    await db
      .update(credentialGroup)
      .set({ status: 'disabled' })
      .where(eq(credentialGroup.id, disabled.groupId))

    for (const person of [verified, unverified]) {
      for (const input of [
        { publicId: generateId() },
        { publicId: disabled.publicId },
        { publicId: fixture.publicId, provider: 'slack' },
        { publicId: fixture.publicId, provider: 'not-a-provider' },
      ]) {
        await expect(openTarget(person.userId, input)).resolves.toEqual({ kind: 'unavailable' })
        await expect(startTarget(person.userId, input)).resolves.toEqual({ kind: 'unavailable' })
      }
    }
    expect(await connectLinksIn(disabled.groupId)).toHaveLength(0)
  })

  it('asks which account to connect when the provider has two options', async () => {
    const fixture = await createOrganization([
      driveOption('drive-work', 'Work Drive'),
      driveOption('drive-shared', 'Shared Drive'),
    ])
    const person = await createPerson()
    await invite(fixture, person.email)

    await expect(openTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'choose_option',
      organizationName: 'Acme',
      provider: 'google-drive',
      options: [
        { id: 'drive-work', label: 'Work Drive' },
        { id: 'drive-shared', label: 'Shared Drive' },
      ],
    })
    await expect(
      startTarget(person.userId, { publicId: fixture.publicId, optionId: 'drive-shared' })
    ).resolves.toMatchObject({ kind: 'started', optionId: 'drive-shared' })
  })
})

describe('a focused connect link', () => {
  it('refuses to start or complete OAuth for another option, or start or complete an MCP grant', async () => {
    const fixture = await createOrganization([
      driveOption('drive-work', 'Work Drive'),
      driveOption('drive-shared', 'Shared Drive'),
    ])
    const person = await createPerson()
    await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )
    const token = await readyToken(person.userId, {
      publicId: fixture.publicId,
      optionId: 'drive-work',
    })
    const principal = await principalFor(token, person.userId)

    await expect(
      startPublicCredentialGroupOAuth.execute({
        principal,
        input: { invitationToken: token, optionId: 'drive-shared' },
      })
    ).rejects.toBeInstanceOf(CredentialGroupLinkFocusError)
    await expect(
      startPublicCredentialGroupMcpOAuth.execute({
        principal,
        input: { invitationToken: token, mcpServerId: generateId() },
      })
    ).rejects.toBeInstanceOf(CredentialGroupLinkFocusError)
    await expect(
      completePublicCredentialGroupOAuth.execute({
        principal,
        input: {
          attempt: attemptFor(fixture, principal, token, 'drive-shared'),
          code: `${person.userId}@drive.test`,
        },
      })
    ).rejects.toBeInstanceOf(CredentialGroupLinkFocusError)
    await expect(
      completePublicCredentialGroupMcpOAuth.execute({
        principal,
        input: {
          attempt: {
            userId: person.userId,
            state: generateId(),
            organizationId: fixture.organizationId,
            email: principal.email,
            enrollmentId: principal.enrollmentId,
            credentialGroupId: fixture.groupId,
            mcpServerId: generateId(),
            oauthConfigVersion: 1,
            codeVerifier: 'verifier',
            invitationToken: token,
            createdAt: Date.now(),
          },
          code: 'code',
        },
      })
    ).rejects.toBeInstanceOf(CredentialGroupLinkFocusError)
    expect((await enrollmentOf(fixture.groupId, person.email)).status).toBe('invited')
  })

  it('shows only its one option, whichever option the page asks for', async () => {
    const fixture = await createOrganization([
      driveOption('drive-work', 'Work Drive'),
      driveOption('drive-shared', 'Shared Drive'),
    ])
    const person = await createPerson()
    await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )
    const token = await readyToken(person.userId, {
      publicId: fixture.publicId,
      optionId: 'drive-work',
    })
    const principal = await principalFor(token, person.userId)

    for (const optionId of [undefined, 'drive-shared']) {
      const read = await readPublicCredentialGroupEnrollment.execute({
        principal,
        input: optionId ? { optionId } : {},
      })
      expect(read.focusOptionId).toBe('drive-work')
      expect(read.enrollment.options.map((option) => option.id)).toEqual(['drive-work'])
    }
  })

  it('refuses Submit, which a focused link never shows, leaving the enrollment open', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )
    const token = await readyToken(person.userId, { publicId: fixture.publicId })
    const principal = await principalFor(token, person.userId)

    await expect(
      completePublicCredentialGroupEnrollment.execute({ principal, input: {} })
    ).rejects.toBeInstanceOf(CredentialGroupLinkFocusError)
    expect((await enrollmentOf(fixture.groupId, person.email)).status).toBe('invited')
  })

  it('completes the enrollment when its connection is saved, firing form_submitted once even when saves race', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )
    const token = await readyToken(person.userId, { publicId: fixture.publicId })
    const principal = await principalFor(token, person.userId)

    await Promise.allSettled(
      ['same@drive.test', 'same@drive.test', 'same@drive.test'].map((code) =>
        completePublicCredentialGroupOAuth.execute({
          principal,
          input: { attempt: attemptFor(fixture, principal, token, DRIVE.id), code },
        })
      )
    )

    const enrollment = await enrollmentOf(fixture.groupId, person.email)
    expect(enrollment.status).toBe('completed')
    expect(
      triggerEvents.filter(
        (event) => event.enrollmentId === enrollment.id && event.event === 'form_submitted'
      )
    ).toHaveLength(1)
  })

  it('tells a connected person so on a second open, but offers a reconnect once the account needs one', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    await invite(fixture, person.email)
    const token = await readyToken(person.userId, { publicId: fixture.publicId })
    const principal = await principalFor(token, person.userId)
    await completePublicCredentialGroupOAuth.execute({
      principal,
      input: { attempt: attemptFor(fixture, principal, token, DRIVE.id), code: 'live@drive.test' },
    })
    const linksBefore = await connectLinksIn(fixture.groupId)

    await expect(openTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'already_connected',
      organizationName: 'Acme',
      provider: 'google-drive',
    })
    expect(await connectLinksIn(fixture.groupId)).toEqual(linksBefore)

    await db
      .update(credential)
      .set({ managedOauthStatus: 'needs_reauth' })
      .where(eq(credential.organizationId, fixture.organizationId))
    await expect(openTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'ready_to_connect',
      organizationName: 'Acme',
      provider: 'google-drive',
      optionId: DRIVE.id,
    })
  })

  it("keeps an admin's request open while other options lack a connection, but finishes a workflow's", async () => {
    const fixture = await createOrganization([
      driveOption('drive-work', 'Work Drive'),
      driveOption('drive-shared', 'Shared Drive'),
    ])
    const invited = await createPerson()
    const requested = await createPerson()
    await invite(fixture, invited.email)
    await invite(fixture, requested.email)
    await db
      .update(credentialGroupEnrollment)
      .set({ requestedByWorkflowId: 'workflow-1', requestedProviderId: DRIVE_PROVIDER_ID })
      .where(eq(credentialGroupEnrollment.email, requested.email))

    for (const person of [invited, requested]) {
      const token = await readyToken(person.userId, {
        publicId: fixture.publicId,
        optionId: 'drive-work',
      })
      const principal = await principalFor(token, person.userId)
      await completePublicCredentialGroupOAuth.execute({
        principal,
        input: {
          attempt: attemptFor(fixture, principal, token, 'drive-work'),
          code: `${person.userId}@drive.test`,
        },
      })
    }

    expect((await enrollmentOf(fixture.groupId, invited.email)).status).toBe('in_progress')
    expect((await enrollmentOf(fixture.groupId, requested.email)).status).toBe('completed')
  })

  it("keeps a workflow's request open when the focused connection is for another integration", async () => {
    const fixture = await createOrganization([
      driveOption('drive-work', 'Work Drive'),
      driveOption('drive-shared', 'Shared Drive'),
    ])
    const person = await createPerson()
    await invite(fixture, person.email)
    await db
      .update(credentialGroupEnrollment)
      .set({ requestedByWorkflowId: 'workflow-1', requestedProviderId: 'google-calendar' })
      .where(eq(credentialGroupEnrollment.email, person.email))
    const token = await readyToken(person.userId, {
      publicId: fixture.publicId,
      optionId: 'drive-work',
    })
    const principal = await principalFor(token, person.userId)

    await completePublicCredentialGroupOAuth.execute({
      principal,
      input: {
        attempt: attemptFor(fixture, principal, token, 'drive-work'),
        code: `${person.userId}@drive.test`,
      },
    })

    const enrollment = await enrollmentOf(fixture.groupId, person.email)
    expect(enrollment.status).toBe('in_progress')
    expect(
      triggerEvents.some(
        (event) => event.enrollmentId === enrollment.id && event.event === 'form_submitted'
      )
    ).toBe(false)
  })

  it('leaves an enrollment connected through an unfocused link for Submit', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )
    await readyToken(person.userId, { publicId: fixture.publicId })
    const enrollment = await enrollmentOf(fixture.groupId, person.email)
    const token = generateId()
    await db.insert(credentialGroupEnrollmentLink).values({
      id: generateId(),
      enrollmentId: enrollment.id,
      tokenHash: sha256Hex(token),
      purpose: 'email',
      expiresAt: new Date(Date.now() + HOUR_MS),
    })
    const principal = await principalFor(token, person.userId)

    await completePublicCredentialGroupOAuth.execute({
      principal,
      input: {
        attempt: attemptFor(fixture, principal, token, DRIVE.id),
        code: `${person.userId}@drive.test`,
      },
    })

    const after = await enrollmentOf(fixture.groupId, person.email)
    expect(after.status).toBe('in_progress')
    expect(
      triggerEvents.some(
        (event) => event.enrollmentId === enrollment.id && event.event === 'form_submitted'
      )
    ).toBe(false)
  })
})
