import { createDeferred } from '@sim/testing/helpers/deferred'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isScimEnabled: true,
  isBillingEnabled: true,
}))

/** Admission and billing entitlement use PostgreSQL; post-commit integrations are outside this regression. */
vi.mock('@/lib/auth/session-policy', () => ({ applySessionPolicyToNewMember: vi.fn() }))
vi.mock('@/lib/billing/core/usage', () => ({ syncUsageLimitsFromSubscription: vi.fn() }))
vi.mock('@/lib/billing/organizations/seats', () => ({ reconcileOrganizationSeats: vi.fn() }))
vi.mock('@/lib/posthog/server', () => ({ captureServerEvent: vi.fn() }))

async function loadRuntime() {
  const [
    { db },
    schema,
    { eq, inArray, sql },
    { admitSsoUser },
    { acquireOrganizationMutationLock },
    { createPersonalOrganization },
    { acquireInvitationMutationLocks },
    { tryAcquireAdvisoryXactLock },
    { createDefaultPersonalWorkspaceInTransaction },
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/ee/sso/lib/application/admit-sso-user'),
    import('@/lib/billing/organizations/identity-lock'),
    import('@/lib/organizations/provision-personal'),
    import('@/lib/invitations/locks'),
    import('@/lib/db/advisory-locks'),
    import('@/lib/workspaces/create'),
  ])
  return {
    db,
    schema,
    eq,
    inArray,
    sql,
    admitSsoUser,
    acquireOrganizationMutationLock,
    createPersonalOrganization,
    acquireInvitationMutationLocks,
    tryAcquireAdvisoryXactLock,
    createDefaultPersonalWorkspaceInTransaction,
  }
}

describe('SSO admission with a hosted SCIM directory in PostgreSQL', () => {
  let runtime: Awaited<ReturnType<typeof loadRuntime>>
  let organizationId: string
  let ownerId: string
  let userId: string
  let providerId: string
  let connectionId: string

  beforeAll(async () => {
    runtime = await loadRuntime()
  }, 30_000)

  beforeEach(async () => {
    vi.stubEnv('DB_TX_TRIPWIRE', 'throw')
    organizationId = generateId()
    ownerId = generateId()
    userId = generateId()
    providerId = generateId()
    connectionId = generateId()
    const { db, schema } = runtime
    const now = new Date()
    await db.insert(schema.organization).values({
      id: organizationId,
      name: 'SCIM SSO admission test',
      slug: organizationId,
      createdAt: now,
    })
    await db.insert(schema.user).values(
      [ownerId, userId].map((id) => ({
        id,
        name: 'SCIM SSO admission test',
        email: `${id}@scim-sso.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(schema.member).values({
      id: generateId(),
      userId: ownerId,
      organizationId,
      role: 'owner',
    })
    await db.insert(schema.userStats).values({
      id: generateId(),
      userId: ownerId,
      billingBlocked: false,
    })
    await db.insert(schema.subscription).values({
      id: generateId(),
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 50,
      metadata: { plan: 'enterprise', referenceId: organizationId, seats: 50, monthlyPrice: 100 },
      periodStart: now,
      periodEnd: new Date(now.getTime() + 86_400_000),
    })
    await db.insert(schema.ssoProvider).values({
      id: generateId(),
      providerId,
      organizationId,
      userId: ownerId,
      issuer: 'https://idp.scim-sso.test',
      domain: 'scim-sso.test',
      domainVerified: true,
      jitProvisioningEnabled: true,
    })
    await db.insert(schema.account).values({
      id: generateId(),
      accountId: userId,
      providerId,
      userId,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(schema.scimConnection).values({
      id: connectionId,
      organizationId,
      status: 'active',
      settings: { disableJit: true },
    })
  })

  afterEach(async () => {
    const { db, schema, eq, inArray } = runtime
    await db.delete(schema.subscription).where(eq(schema.subscription.referenceId, organizationId))
    await db.delete(schema.organization).where(eq(schema.organization.id, organizationId))
    await db.delete(schema.user).where(inArray(schema.user.id, [ownerId, userId]))
  })

  async function admit() {
    return runtime.admitSsoUser.execute({
      principal: { kind: 'session', userId, sessionId: generateId() },
      input: { providerId },
    })
  }

  async function membership() {
    const { db, schema, eq } = runtime
    return db
      .select({ id: schema.member.id, role: schema.member.role })
      .from(schema.member)
      .where(eq(schema.member.userId, userId))
  }

  it('allows a provider edit to commit while sign-in admission waits for organization mutation', async () => {
    const { db, schema, eq, sql } = runtime
    await db
      .update(schema.scimConnection)
      .set({ settings: { disableJit: false } })
      .where(eq(schema.scimConnection.id, connectionId))
    const held = createDeferred<number>()
    const release = createDeferred<void>()
    const pending: Promise<unknown>[] = []
    try {
      const mutation = db.transaction(async (tx) => {
        await runtime.acquireOrganizationMutationLock(tx, organizationId)
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        held.resolve(connection.pid)
        await release.promise
        await tx
          .select({ id: schema.ssoProvider.id })
          .from(schema.ssoProvider)
          .where(eq(schema.ssoProvider.providerId, providerId))
          .for('update', { noWait: true })
        await tx
          .update(schema.ssoProvider)
          .set({ jitProvisioningEnabled: false })
          .where(eq(schema.ssoProvider.providerId, providerId))
      })
      pending.push(mutation)
      void mutation.catch((error: unknown) => held.reject(error))
      const blockerPid = await held.promise
      const admission = admit()
      pending.push(admission)
      void admission.catch(() => undefined)
      await vi.waitFor(
        async () => {
          const [waiting] = await db.execute<{ pid: number }>(sql`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event = 'advisory'
              AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))
          `)
          expect(waiting).toBeDefined()
        },
        { timeout: 5_000, interval: 25 }
      )
      release.resolve()
      await mutation
      await expect(admission).resolves.toEqual({ kind: 'provisioning-disabled', organizationId })
      expect(await membership()).toEqual([])
    } finally {
      release.resolve()
      await Promise.allSettled(pending)
    }
  })

  it('honors disableJit without a global billing read creating fresh membership', async () => {
    await expect(admit()).resolves.toEqual({ kind: 'provisioning-disabled', organizationId })
    expect(await membership()).toEqual([])
  })

  it('allows an existing member without changing their role or membership', async () => {
    const { db, schema } = runtime
    const memberId = generateId()
    await db.insert(schema.member).values({ id: memberId, userId, organizationId, role: 'admin' })

    await expect(admit()).resolves.toEqual({ kind: 'already-member', organizationId, memberId })
    expect(await membership()).toEqual([{ id: memberId, role: 'admin' }])
  })

  async function emailVerified() {
    const { db, schema, eq } = runtime
    const [row] = await db
      .select({ emailVerified: schema.user.emailVerified })
      .from(schema.user)
      .where(eq(schema.user.id, userId))
    return row?.emailVerified
  }

  it('verifies a directory-provisioned member who signs in through the verified-domain provider', async () => {
    const { db, schema, eq } = runtime
    const memberId = generateId()
    await db.insert(schema.member).values({ id: memberId, userId, organizationId, role: 'member' })
    await db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, userId))

    await expect(admit()).resolves.toEqual({ kind: 'already-member', organizationId, memberId })
    expect(await emailVerified()).toBe(true)
  })

  it('leaves an address outside the provider domain unverified', async () => {
    const { db, schema, eq } = runtime
    await db
      .update(schema.user)
      .set({ emailVerified: false, email: `${userId}@elsewhere.test` })
      .where(eq(schema.user.id, userId))

    await expect(admit()).resolves.toEqual({ kind: 'denied', reason: 'domain-mismatch' })
    expect(await emailVerified()).toBe(false)
  })

  it('leaves the address unverified when the provider domain is not proven', async () => {
    const { db, schema, eq } = runtime
    await db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, userId))
    await db
      .update(schema.ssoProvider)
      .set({ domainVerified: false })
      .where(eq(schema.ssoProvider.providerId, providerId))

    await expect(admit()).resolves.toEqual({ kind: 'denied', reason: 'provider-not-trusted' })
    expect(await emailVerified()).toBe(false)
  })

  it('denies admission its personal organization refuses instead of failing the sign-in', async () => {
    const { db, schema, eq, sql } = runtime
    await db
      .update(schema.scimConnection)
      .set({ settings: { disableJit: false } })
      .where(eq(schema.scimConnection.id, connectionId))
    const personalOrganizationId = await runtime.createPersonalOrganization(userId)
    if (!personalOrganizationId) throw new Error('expected a personal organization')
    try {
      // A team-only row written around the guards makes retiring the personal organization refuse.
      await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL session_replication_role = replica`)
        await tx.insert(schema.organizationBYOKKeys).values({
          id: generateId(),
          organizationId: personalOrganizationId,
          providerId: 'openai',
          encryptedApiKey: 'ciphertext',
        })
      })

      await expect(admit()).resolves.toEqual({ kind: 'denied', reason: 'organization-conflict' })
      const memberships = await db
        .select({ organizationId: schema.member.organizationId })
        .from(schema.member)
        .where(eq(schema.member.userId, userId))
      expect(memberships).toEqual([{ organizationId: personalOrganizationId }])
    } finally {
      await db.delete(schema.organization).where(eq(schema.organization.id, personalOrganizationId))
    }
  })

  it('takes the personal organization workspace locks before the organization lock', async () => {
    const { db, schema, eq, sql } = runtime
    await db
      .update(schema.scimConnection)
      .set({ settings: { disableJit: false } })
      .where(eq(schema.scimConnection.id, connectionId))
    const personalOrganizationId = await runtime.createPersonalOrganization(userId)
    if (!personalOrganizationId) throw new Error('expected a personal organization')
    const personalWorkspace = await db.transaction((tx) =>
      runtime.createDefaultPersonalWorkspaceInTransaction(tx, {
        userId,
        userName: null,
        personalOrganizationId,
      })
    )
    const held = createDeferred<number>()
    const release = createDeferred<void>()
    const pending: Promise<unknown>[] = []
    try {
      // An in-flight invitation acceptance on the personal workspace holds its advisory lock.
      const acceptance = db.transaction(async (tx) => {
        await runtime.acquireInvitationMutationLocks(tx, {
          invitationIds: [],
          workspaceIds: [personalWorkspace.id],
        })
        const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
        held.resolve(connection.pid)
        await release.promise
      })
      pending.push(acceptance)
      void acceptance.catch((error: unknown) => held.reject(error))
      const blockerPid = await held.promise
      const admission = admit()
      pending.push(admission)
      void admission.catch(() => undefined)
      await vi.waitFor(
        async () => {
          const [waiting] = await db.execute<{ pid: number }>(sql`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND wait_event = 'advisory'
              AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))
          `)
          expect(waiting).toBeDefined()
        },
        { timeout: 5_000, interval: 25 }
      )

      // While the admission queues on the workspace, it must not already hold the organization.
      const organizationFree = await db.transaction((tx) =>
        runtime.tryAcquireAdvisoryXactLock(
          tx,
          'organization_mutation',
          `organization-mutation:${organizationId}`
        )
      )
      expect(organizationFree).toBe(true)

      release.resolve()
      await acceptance
      await expect(admission).resolves.toMatchObject({ kind: 'provisioned', organizationId })
    } finally {
      release.resolve()
      await Promise.allSettled(pending)
      const [created] = await db
        .select({ projectId: schema.workspace.projectId })
        .from(schema.workspace)
        .where(eq(schema.workspace.id, personalWorkspace.id))
      await db.delete(schema.workspace).where(eq(schema.workspace.id, personalWorkspace.id))
      if (created?.projectId) {
        await db.delete(schema.project).where(eq(schema.project.id, created.projectId))
      }
      await db.delete(schema.organization).where(eq(schema.organization.id, personalOrganizationId))
    }
  })

  it('resumes normal JIT admission when the directory permits automatic membership', async () => {
    const { db, schema, eq } = runtime
    await db
      .update(schema.scimConnection)
      .set({ settings: { disableJit: false } })
      .where(eq(schema.scimConnection.id, connectionId))

    const result = await admit()
    expect(result).toMatchObject({ kind: 'provisioned', organizationId })
    expect(await membership()).toEqual([{ id: expect.any(String), role: 'member' }])
  })
})
