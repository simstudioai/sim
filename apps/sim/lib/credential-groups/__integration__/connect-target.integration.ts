/**
 * The secret-free connect URL against real Postgres: who it opens for, what it mints (resolving
 * alone mints and binds nothing), and how the focused link it mints is held to its one account
 * option. Failure modes: an invited person
 * (minted link scoped to the option, one hour, enrollment fields untouched), an enrollment bound
 * to someone else, an unverified session, a revoked enrollment, a stranger, an organization member
 * with no enrollment (enrolled only on the confirmation, never on the page load), a member the
 * Integrations permission group or an unfinished setup keeps from self-enrolling, a revocation
 * landing while a member self-enrolls, a disabled group or unknown provider (indistinguishable
 * from an unknown public ID), a provider with two options, a workflow-requested enrollment with no
 * live link, a focused link used for another option, an MCP server or Submit, and the saved
 * connection completing the enrollment exactly once. Only email delivery, the provider code
 * exchange, the workflow trigger fan-out, and the Enterprise entitlement that turns permission
 * groups on are faked.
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
  resolveCredentialGroupConnectTarget,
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
import {
  authenticatePublicCredentialGroupEnrollment,
  inviteCredentialGroupEnrollment,
  lockCredentialGroupInvitationTarget,
  revokeCredentialGroupEnrollment,
} from '@/lib/credential-groups/enrollments'
import { CredentialGroupLinkFocusError } from '@/lib/credential-groups/links'
import type { CredentialGroupOAuthAttempt } from '@/lib/credential-groups/oauth-state'
import type { CredentialGroupProvider } from '@/lib/credential-groups/providers'
import { ensureWorkspaceAccountsGroup } from '@/lib/credential-groups/service'

const POLICY = { authorizationAppId: 'fixture-app', requiredScopes: ['read'], scopeVersion: 1 }

const triggerEvents: Array<{ event: string; enrollmentId: string }> = []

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

function resolveTarget(
  userId: string,
  input: {
    publicId: string
    provider?: string
    optionId?: string
    returnUrl?: string
    confirmSelfEnrollment?: boolean
  }
) {
  return startCredentialGroupConnect.execute({
    principal: createSessionPrincipal({ userId }),
    input: { provider: DRIVE_PROVIDER_ID, ...input },
  })
}

async function readyToken(
  userId: string,
  input: { publicId: string; optionId?: string }
): Promise<string> {
  const target = await resolveTarget(userId, input)
  if (target.kind !== 'ready') throw new Error(`Expected ready, got ${target.kind}`)
  return target.invitationToken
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
    .where(eq(credentialGroupEnrollment.credentialGroupId, groupId))
  if (!row || row.email !== email) throw new Error('Enrollment not found')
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

describe('startCredentialGroupConnect', () => {
  it('mints a one-hour connect link scoped to the option and binds the invited person', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )
    const before = await enrollmentOf(fixture.groupId, person.email)

    const target = await resolveTarget(person.userId, {
      publicId: fixture.publicId,
      returnUrl: 'slack',
    })

    expect(target).toMatchObject({ kind: 'ready', optionId: DRIVE.id, returnUrl: 'slack://open' })
    if (target.kind !== 'ready') return
    const [link] = await db
      .select()
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.tokenHash, sha256Hex(target.invitationToken)))
    expect(link).toMatchObject({ purpose: 'connect', optionId: DRIVE.id, revokedAt: null })
    const ttl = (link?.expiresAt.getTime() ?? 0) - Date.now()
    expect(ttl).toBeGreaterThan(HOUR_MS - 60_000)
    expect(ttl).toBeLessThanOrEqual(HOUR_MS)
    const after = await enrollmentOf(fixture.groupId, person.email)
    expect(after).toMatchObject({
      userId: person.userId,
      status: before.status,
      createdBy: before.createdBy,
      invitedAt: before.invitedAt,
      invitationTokenHash: before.invitationTokenHash,
    })
  })

  it('ignores a return URL in the connect link, even an allowlisted Slack one', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )

    for (const returnUrl of ['slack://open', 'https://slack.com/app_redirect?app=A123']) {
      const target = await resolveTarget(person.userId, { publicId: fixture.publicId, returnUrl })
      expect(target.kind).toBe('ready')
      expect(target).not.toHaveProperty('returnUrl')
    }
  })

  it('resolves without binding the person or minting a link', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    const enrollment = await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )

    await expect(
      resolveCredentialGroupConnectTarget.execute({
        principal: createSessionPrincipal({ userId: person.userId }),
        input: { publicId: fixture.publicId, provider: DRIVE_PROVIDER_ID },
      })
    ).resolves.toEqual({
      kind: 'connect',
      organizationName: 'Acme',
      provider: 'google-drive',
      optionId: DRIVE.id,
    })
    expect((await enrollmentOf(fixture.groupId, person.email)).userId).toBeNull()
    const links = await db
      .select()
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.enrollmentId, enrollment.id))
    expect(links.every((link) => link.purpose !== 'connect')).toBe(true)
  })

  it('refuses an enrollment bound to another user as the wrong account', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    const other = await createPerson()
    await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )
    await db
      .update(credentialGroupEnrollment)
      .set({ userId: other.userId })
      .where(eq(credentialGroupEnrollment.credentialGroupId, fixture.groupId))

    await expect(resolveTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'wrong_account',
      organizationName: 'Acme',
      maskedEmail: `${person.email[0]}***@connect.test`,
    })
  })

  it('refuses an unverified session', async () => {
    const fixture = await createOrganization()
    const person = await createPerson(false)
    await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )

    await expect(
      resolveTarget(person.userId, { publicId: fixture.publicId })
    ).rejects.toMatchObject({ code: 'forbidden' })
    const enrollment = await enrollmentOf(fixture.groupId, person.email)
    expect(enrollment.userId).toBeNull()
  })

  it('tells a revoked person the connection is no longer needed and mints nothing', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    const enrollment = await inviteCredentialGroupEnrollment(
      fixture.scope,
      fixture.groupId,
      fixture.adminId,
      'Admin',
      person.email
    )
    await revokeCredentialGroupEnrollment(fixture.scope, fixture.groupId, enrollment.id)

    await expect(resolveTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'revoked',
      organizationName: 'Acme',
      provider: 'google-drive',
    })
    const links = await db
      .select()
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.enrollmentId, enrollment.id))
    expect(links.every((link) => link.purpose !== 'connect')).toBe(true)
  })

  it('tells someone with no enrollment outside the organization they were not asked', async () => {
    const fixture = await createOrganization()
    const stranger = await createPerson()

    await expect(resolveTarget(stranger.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'not_invited',
      organizationName: 'Acme',
      provider: 'google-drive',
    })
    const enrollments = await db
      .select()
      .from(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.credentialGroupId, fixture.groupId))
    expect(enrollments).toHaveLength(0)
  })

  it('asks a member with no enrollment to confirm, enrolling them only on the confirmation', async () => {
    const fixture = await createOrganization()
    const teammate = await createPerson()
    await addMember(fixture, teammate.userId)

    await expect(resolveTarget(teammate.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'confirm_self_enrollment',
      organizationName: 'Acme',
      provider: 'google-drive',
      optionId: DRIVE.id,
    })
    expect(await enrollmentsIn(fixture.groupId)).toHaveLength(0)

    const target = await resolveTarget(teammate.userId, {
      publicId: fixture.publicId,
      confirmSelfEnrollment: true,
    })

    expect(target).toMatchObject({ kind: 'ready', optionId: DRIVE.id })
    const enrollment = await enrollmentOf(fixture.groupId, teammate.email)
    expect(enrollment.userId).toBe(teammate.userId)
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

    for (const confirmSelfEnrollment of [false, true])
      await expect(
        resolveTarget(teammate.userId, { publicId: fixture.publicId, confirmSelfEnrollment })
      ).resolves.toEqual({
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

    await expect(
      resolveTarget(teammate.userId, { publicId: fixture.publicId, confirmSelfEnrollment: true })
    ).resolves.toEqual({ kind: 'not_invited', organizationName: 'Acme', provider: 'google-drive' })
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
        invitationTokenHash: sha256Hex(generateId()),
        invitationExpiresAt: new Date(Date.now() + HOUR_MS),
        invitedAt: new Date(),
      })
      const [holder] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      if (!holder) throw new Error('No backend pid')
      const pending = runOutsideTransactionContext(() =>
        resolveTarget(teammate.userId, { publicId: fixture.publicId, confirmSelfEnrollment: true })
      )
      await runOutsideTransactionContext(() => waitForBlockedBy(holder.pid))
      return { pending }
    })

    await expect(pending).resolves.toEqual({
      kind: 'revoked',
      organizationName: 'Acme',
      provider: 'google-drive',
    })
  })

  it('answers a disabled group, an unoffered provider and an unknown ID identically', async () => {
    const fixture = await createOrganization()
    const disabled = await createOrganization()
    const person = await createPerson()
    await inviteCredentialGroupEnrollment(
      disabled.scope,
      disabled.groupId,
      disabled.adminId,
      'Admin',
      person.email
    )
    await db
      .update(credentialGroup)
      .set({ status: 'disabled' })
      .where(eq(credentialGroup.id, disabled.groupId))

    const unknown = await resolveTarget(person.userId, { publicId: generateId() })
    expect(unknown).toEqual({ kind: 'unavailable' })
    await expect(resolveTarget(person.userId, { publicId: disabled.publicId })).resolves.toEqual(
      unknown
    )
    const disabledEnrollment = await enrollmentOf(disabled.groupId, person.email)
    const mintedForDisabled = await db
      .select()
      .from(credentialGroupEnrollmentLink)
      .where(eq(credentialGroupEnrollmentLink.enrollmentId, disabledEnrollment.id))
    expect(mintedForDisabled.every((link) => link.purpose !== 'connect')).toBe(true)
    await expect(
      resolveTarget(person.userId, { publicId: fixture.publicId, provider: 'slack' })
    ).resolves.toEqual(unknown)
    await expect(
      resolveTarget(person.userId, { publicId: fixture.publicId, provider: 'not-a-provider' })
    ).resolves.toEqual(unknown)
  })

  it('asks which account to connect when the provider has two options', async () => {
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

    await expect(resolveTarget(person.userId, { publicId: fixture.publicId })).resolves.toEqual({
      kind: 'choose_option',
      organizationName: 'Acme',
      provider: 'google-drive',
      options: [
        { id: 'drive-work', label: 'Work Drive' },
        { id: 'drive-shared', label: 'Shared Drive' },
      ],
    })
    await expect(
      resolveTarget(person.userId, { publicId: fixture.publicId, optionId: 'drive-shared' })
    ).resolves.toMatchObject({ kind: 'ready', optionId: 'drive-shared' })
  })

  it('opens a workflow-requested enrollment whose only invitation is long expired', async () => {
    const fixture = await createOrganization()
    const person = await createPerson()
    await db.insert(credentialGroupEnrollment).values({
      id: generateId(),
      credentialGroupId: fixture.groupId,
      email: person.email,
      status: 'invited',
      invitationTokenHash: sha256Hex(generateId()),
      invitationExpiresAt: new Date(Date.now() - 30 * 24 * HOUR_MS),
      invitedAt: new Date(),
    })

    const token = await readyToken(person.userId, { publicId: fixture.publicId })

    await expect(authenticatePublicCredentialGroupEnrollment(token)).resolves.toMatchObject({
      userId: person.userId,
    })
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
    expect(after.status).not.toBe('completed')
    expect(
      triggerEvents.some(
        (event) => event.enrollmentId === enrollment.id && event.event === 'form_submitted'
      )
    ).toBe(false)
  })
})
