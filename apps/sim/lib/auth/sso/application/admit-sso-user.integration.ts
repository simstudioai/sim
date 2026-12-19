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
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@/lib/auth/sso/application/admit-sso-user'),
    import('@/lib/billing/organizations/membership'),
  ])
  return { db, schema, eq, inArray, sql, admitSsoUser, acquireOrganizationMutationLock }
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

  async function admit(sessionId = generateId()) {
    return runtime.admitSsoUser.execute({
      principal: { kind: 'session', userId, sessionId },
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

  /** An unverified account with a password, open in another browser when this sign-in arrives. */
  async function signInToUsedAccount() {
    const { db, schema, eq } = runtime
    const now = new Date()
    const sessionId = generateId()
    await db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, userId))
    await db.insert(schema.account).values({
      id: generateId(),
      accountId: userId,
      providerId: 'credential',
      userId,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(schema.session).values(
      [sessionId, generateId()].map((id) => ({
        id,
        token: id,
        userId,
        expiresAt: new Date(now.getTime() + 86_400_000),
        createdAt: now,
        updatedAt: now,
      }))
    )
    await admit(sessionId)
    const [sessions, methods] = await Promise.all([
      db
        .select({ id: schema.session.id })
        .from(schema.session)
        .where(eq(schema.session.userId, userId)),
      db
        .select({ providerId: schema.account.providerId })
        .from(schema.account)
        .where(eq(schema.account.userId, userId)),
    ])
    expect(await emailVerified()).toBe(true)
    return {
      keptOnlyThisSession: sessions.length === 1 && sessions[0].id === sessionId,
      hasPassword: methods.some((method) => method.providerId === 'credential'),
      keptProvider: methods.some((method) => method.providerId === providerId),
    }
  }

  it('ends what came before the first sign-in through the provider, except that sign-in', async () => {
    expect(await signInToUsedAccount()).toEqual({
      keptOnlyThisSession: true,
      hasPassword: false,
      keptProvider: true,
    })
  })

  it('keeps the password of someone the provider signed in before their address changed', async () => {
    const { db, schema, eq } = runtime
    await db
      .update(schema.account)
      .set({ createdAt: new Date(Date.now() - 86_400_000) })
      .where(eq(schema.account.userId, userId))

    expect(await signInToUsedAccount()).toEqual({
      keptOnlyThisSession: true,
      hasPassword: true,
      keptProvider: true,
    })
  })

  it('leaves the address unverified when it changes while the sign-in is admitted', async () => {
    const { db, schema, eq, sql } = runtime
    await db.update(schema.user).set({ emailVerified: false }).where(eq(schema.user.id, userId))
    const renamed = `${generateId()}@scim-sso.test`
    const changing = createDeferred<number>()
    const commit = createDeferred<void>()
    const rename = db.transaction(async (tx) => {
      await tx
        .update(schema.user)
        .set({ email: renamed, normalizedEmail: renamed })
        .where(eq(schema.user.id, userId))
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      changing.resolve(connection.pid)
      await commit.promise
    })
    const renamingPid = await changing.promise
    const admission = admit()
    try {
      await vi.waitFor(
        async () => {
          const [waiting] = await db.execute<{ pid: number }>(sql`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database()
              AND ${renamingPid}::int = ANY(pg_blocking_pids(pid))
          `)
          expect(waiting).toBeDefined()
        },
        { timeout: 5_000, interval: 25 }
      )
    } finally {
      commit.resolve()
      await rename
    }

    await admission
    expect(await emailVerified()).toBe(false)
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

  it('admits first sign-ins as Search-only when the provider says so, even with every seat taken', async () => {
    const { db, schema, eq } = runtime
    await db
      .update(schema.scimConnection)
      .set({ settings: { disableJit: false } })
      .where(eq(schema.scimConnection.id, connectionId))
    await db
      .update(schema.ssoProvider)
      .set({ jitSeatClass: 'search' })
      .where(eq(schema.ssoProvider.providerId, providerId))
    await db
      .update(schema.subscription)
      .set({ metadata: { plan: 'enterprise', referenceId: organizationId, seats: 1 } })
      .where(eq(schema.subscription.referenceId, organizationId))

    await expect(admit()).resolves.toMatchObject({ kind: 'provisioned', organizationId })
    const [joined] = await db
      .select({ seatClass: schema.member.seatClass })
      .from(schema.member)
      .where(eq(schema.member.userId, userId))
    expect(joined).toEqual({ seatClass: 'search' })
  })
})
