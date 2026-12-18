/**
 * An organization admin's view of the apps members connected to Sim Search, and revoking one,
 * against real PostgreSQL: only admins reach either, only the organization's own members are
 * counted or signed out, and a revoked member's app can no longer refresh.
 */
import { createDeferred } from '@sim/testing/helpers/deferred'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isHosted: true }))

async function loadRuntime() {
  const [
    { db },
    schema,
    { eq, inArray, like, sql },
    { oauthProvider },
    { createSimAuthAdapter },
    { hashOAuthToken },
    { rotateOAuthRefreshToken },
    { listOrganizationSearchApps, revokeOrganizationSearchApp },
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@better-auth/oauth-provider'),
    import('@/lib/auth/sim-auth-adapter'),
    import('@/lib/auth/oauth-access-token'),
    import('@/lib/auth/oauth-token-family'),
    import('@/lib/organizations/application/search-apps'),
  ])
  const adapter = createSimAuthAdapter({
    plugins: [
      oauthProvider({
        loginPage: '/oauth/sign-in',
        consentPage: '/oauth/consent',
        disableJwtPlugin: true,
        scopes: ['offline_access', 'api:read', 'api:write', 'search:read'],
      }),
    ],
  })
  return {
    db,
    schema,
    eq,
    inArray,
    like,
    sql,
    adapter,
    hashOAuthToken,
    rotateOAuthRefreshToken,
    listOrganizationSearchApps,
    revokeOrganizationSearchApp,
  }
}

const SCOPES = ['offline_access', 'api:read']
/** More installs than one PostgreSQL statement can bind as parameters (65,535). */
const INSTALLS_PAST_BIND_LIMIT = 70_000

describe('organization Sim Search apps in PostgreSQL', () => {
  let rt: Awaited<ReturnType<typeof loadRuntime>>
  const userIds: string[] = []
  const organizationIds: string[] = []
  const clientIds: string[] = []

  let organizationId: string
  let otherOrganizationId: string
  let adminId: string
  let memberId: string
  let outsiderId: string
  let sharedClientId: string
  let outsiderOnlyClientId: string

  beforeAll(async () => {
    rt = await loadRuntime()
  }, 30_000)

  const bulkClientPrefix = `bulk-${generateId()}-`

  afterAll(async () => {
    const { db, schema, inArray, like } = rt
    await db.delete(schema.oauthClient).where(inArray(schema.oauthClient.clientId, clientIds))
    await db
      .delete(schema.oauthClient)
      .where(like(schema.oauthClient.clientId, `${bulkClientPrefix}%`))
    await db
      .delete(schema.organizationSearchMcpInvocation)
      .where(inArray(schema.organizationSearchMcpInvocation.organizationId, organizationIds))
    await db.delete(schema.member).where(inArray(schema.member.organizationId, organizationIds))
    await db.delete(schema.organization).where(inArray(schema.organization.id, organizationIds))
    await db.delete(schema.user).where(inArray(schema.user.id, userIds))
  })

  async function seedUser(name: string) {
    const id = generateId()
    userIds.push(id)
    await rt.db.insert(rt.schema.user).values({
      id,
      name,
      email: `${id}@search-apps.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    return id
  }

  async function seedOrganization(members: Array<[string, 'admin' | 'member']>) {
    const id = generateId()
    organizationIds.push(id)
    await rt.db.insert(rt.schema.organization).values({ id, name: 'Search apps', slug: id })
    await rt.db
      .insert(rt.schema.member)
      .values(
        members.map(([userId, role]) => ({ id: generateId(), organizationId: id, userId, role }))
      )
    return id
  }

  /** `skipConsent` marks a client an operator trusts, whose tokens need no consent. */
  async function seedClient(name: string, redirectUris: string[], { skipConsent = false } = {}) {
    const id = generateId()
    clientIds.push(id)
    await rt.db.insert(rt.schema.oauthClient).values({
      id,
      clientId: id,
      name,
      skipConsent,
      public: true,
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris,
      scopes: [...SCOPES, 'search:read'],
    })
    return id
  }

  async function useWithSearch(
    orgId: string,
    userId: string,
    clientId: string,
    clientName: string
  ) {
    await rt.db.insert(rt.schema.organizationSearchMcpInvocation).values({
      id: generateId(),
      organizationId: orgId,
      userId,
      authKind: 'oauth_access_token',
      oauthClientId: clientId,
      clientName,
      toolName: 'search',
      outcome: 'success',
      durationMs: 10,
    })
  }

  /** Consents `userId` to `clientId` and issues a refresh family, returning its refresh token. */
  async function connect(userId: string, clientId: string, scopes = SCOPES) {
    const tokenScopes = scopes.filter((scope) => scope !== 'search:read')
    await rt.adapter.create({
      model: 'oauthConsent',
      data: {
        clientId,
        userId,
        referenceId: null,
        scopes,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    })
    const token = generateId()
    const family = await rt.adapter.create<{ id: string }>({
      model: 'oauthRefreshToken',
      data: {
        token: rt.hashOAuthToken(token),
        clientId,
        userId,
        scopes: tokenScopes,
        createdAt: new Date(),
        expiresAt: new Date(Date.now() + 86_400_000),
      },
    })
    await rt.db.insert(rt.schema.oauthAccessToken).values({
      id: generateId(),
      token: generateId(),
      clientId,
      userId,
      refreshId: family.id,
      scopes: tokenScopes,
      createdAt: new Date(),
      expiresAt: new Date(Date.now() + 3_600_000),
    })
    return `sim_ort_${token}`
  }

  /**
   * An access token that expired, with no consent or refresh family beside it,
   * which only a client that skips consent can hold.
   */
  async function issueExpiredToken(userId: string, clientId: string) {
    await rt.db.insert(rt.schema.oauthAccessToken).values({
      id: generateId(),
      token: generateId(),
      clientId,
      userId,
      scopes: SCOPES,
      createdAt: new Date(Date.now() - 7_200_000),
      expiresAt: new Date(Date.now() - 3_600_000),
    })
  }

  /** Holds `clientId`'s consent rows until released, so a revoke's delete waits on them. */
  async function holdConsents(clientId: string) {
    const { db, schema, eq } = rt
    const holding = createDeferred<void>()
    const released = createDeferred<void>()
    const holder = db.transaction(async (tx) => {
      await tx
        .select({ id: schema.oauthConsent.id })
        .from(schema.oauthConsent)
        .where(eq(schema.oauthConsent.clientId, clientId))
        .for('update')
      holding.resolve()
      await released.promise
    })
    await holding.promise
    return {
      release: async () => {
        released.resolve()
        await holder
      },
    }
  }

  /**
   * Waits until `count` backends in this test database wait on a lock. The
   * first revoke waits on the gate; the second queues behind the first.
   */
  async function waitForLockWaiters(count: number) {
    await vi.waitFor(
      async () => {
        const waiting = await rt.db.execute<{ pid: number }>(rt.sql`
          select pid from pg_stat_activity
          where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0
        `)
        if (waiting.length < count) throw new Error(`${waiting.length} of ${count} waiting`)
      },
      { timeout: 10_000, interval: 25 }
    )
  }

  function refresh(clientId: string, refreshToken: string) {
    return rt.rotateOAuthRefreshToken({ credentials: { clientId, method: 'none' }, refreshToken })
  }

  function session(userId: string) {
    return { kind: 'session' as const, userId, sessionId: generateId() }
  }

  beforeEach(async () => {
    adminId = await seedUser('Admin')
    memberId = await seedUser('Member')
    outsiderId = await seedUser('Outsider')
    organizationId = await seedOrganization([
      [adminId, 'admin'],
      [memberId, 'member'],
    ])
    otherOrganizationId = await seedOrganization([[outsiderId, 'member']])
    sharedClientId = await seedClient('Claude Code (sim-search)', ['http://localhost/callback'])
    outsiderOnlyClientId = await seedClient('kiro', ['http://localhost/callback'])
    auditMockFns.mockRecordAudit.mockClear()
  })

  it('refuses a non-admin member or an outsider, and leaves every grant in place', async () => {
    const refreshToken = await connect(memberId, sharedClientId)
    await useWithSearch(organizationId, memberId, sharedClientId, 'Claude Code (sim-search)')

    await expect(
      rt.listOrganizationSearchApps.execute({
        principal: session(memberId),
        input: { organizationId },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    for (const userId of [memberId, outsiderId]) {
      await expect(
        rt.revokeOrganizationSearchApp.execute({
          principal: session(userId),
          input: { organizationId, key: 'claude-code' },
        })
      ).rejects.toMatchObject({ code: 'forbidden' })
    }

    await expect(refresh(sharedClientId, refreshToken)).resolves.toMatchObject({ success: true })
  })

  it("lists one row per app, counting only the organization's members", async () => {
    const memberKiro = await seedClient('Kiro', ['http://127.0.0.1/oauth/callback'])
    const adminKiro = await seedClient('kiro', ['http://localhost/oauth/callback'])
    await connect(memberId, memberKiro)
    await connect(adminId, adminKiro)
    await useWithSearch(organizationId, memberId, memberKiro, 'Kiro')
    await useWithSearch(organizationId, adminId, adminKiro, 'kiro')
    await connect(memberId, sharedClientId)
    await connect(outsiderId, sharedClientId)
    await useWithSearch(organizationId, memberId, sharedClientId, 'Claude Code (sim-search)')
    await useWithSearch(otherOrganizationId, outsiderId, sharedClientId, 'Claude Code (sim-search)')
    await useWithSearch(otherOrganizationId, outsiderId, outsiderOnlyClientId, 'kiro')
    const grantedOnlyClientId = await seedClient('Granted only', [
      'https://partner.example/oauth/callback',
    ])
    await connect(adminId, grantedOnlyClientId, [...SCOPES, 'search:read'])

    const { apps, truncated } = await rt.listOrganizationSearchApps.execute({
      principal: session(adminId),
      input: { organizationId },
    })

    expect(truncated).toBe(false)
    expect(apps.map(({ lastUsedAt, ...app }) => app)).toEqual(
      expect.arrayContaining([
        {
          key: 'kiro-cli',
          label: 'Kiro CLI',
          names: ['Kiro', 'kiro'],
          activeMembers: 2,
          connectedMembers: 2,
        },
        {
          key: 'claude-code',
          label: 'Claude Code',
          names: ['Claude Code (sim-search)'],
          activeMembers: 1,
          connectedMembers: 1,
        },
        {
          key: 'https://partner.example',
          label: 'partner.example',
          names: ['Granted only'],
          activeMembers: 0,
          connectedMembers: 1,
        },
      ])
    )
    expect(apps).toHaveLength(3)
    expect(apps.at(-1)).toMatchObject({ key: 'https://partner.example', lastUsedAt: null })
  })

  it('signs every member out of every install of an app, and no other app or organization', async () => {
    const memberKiro = await seedClient('Kiro', ['http://127.0.0.1/oauth/callback'])
    const adminKiro = await seedClient('kiro', ['http://localhost/oauth/callback'])
    const memberToken = await connect(memberId, memberKiro)
    const adminToken = await connect(adminId, adminKiro)
    await useWithSearch(organizationId, memberId, memberKiro, 'Kiro')
    await useWithSearch(organizationId, adminId, adminKiro, 'kiro')
    const claudeCodeToken = await connect(memberId, sharedClientId)
    await useWithSearch(organizationId, memberId, sharedClientId, 'Claude Code (sim-search)')
    const outsiderKiroToken = await connect(outsiderId, outsiderOnlyClientId)
    await useWithSearch(otherOrganizationId, outsiderId, outsiderOnlyClientId, 'kiro')
    const outsiderSharedToken = await connect(outsiderId, memberKiro)

    await expect(
      rt.revokeOrganizationSearchApp.execute({
        principal: session(adminId),
        input: { organizationId, key: 'kiro-cli' },
      })
    ).resolves.toEqual({
      key: 'kiro-cli',
      label: 'Kiro CLI',
      revokedMembers: 2,
      revokedClients: 2,
    })

    for (const [clientId, token] of [
      [memberKiro, memberToken],
      [adminKiro, adminToken],
    ]) {
      await expect(refresh(clientId, token)).resolves.toMatchObject({
        success: false,
        error: 'invalid_grant',
      })
    }
    await expect(refresh(sharedClientId, claudeCodeToken)).resolves.toMatchObject({
      success: true,
    })
    await expect(refresh(outsiderOnlyClientId, outsiderKiroToken)).resolves.toMatchObject({
      success: true,
    })
    await expect(refresh(memberKiro, outsiderSharedToken)).resolves.toMatchObject({
      success: true,
    })
    const { db, schema, eq } = rt
    for (const table of [schema.oauthConsent, schema.oauthAccessToken]) {
      const holders = await db
        .select({ userId: table.userId })
        .from(table)
        .where(eq(table.clientId, memberKiro))
      expect(holders.map(({ userId }) => userId)).not.toContain(memberId)
      expect(holders.map(({ userId }) => userId)).toContain(outsiderId)
    }
    expect(
      await db
        .select({ id: schema.oauthClient.id })
        .from(schema.oauthClient)
        .where(eq(schema.oauthClient.clientId, memberKiro))
    ).toHaveLength(1)
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledTimes(1)
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'oauth_app.revoked',
        resourceId: 'kiro-cli',
        actorId: adminId,
        metadata: expect.objectContaining({
          organizationId,
          appKey: 'kiro-cli',
          revokedClients: 2,
          revokedMembers: 2,
        }),
      })
    )

    await expect(
      rt.revokeOrganizationSearchApp.execute({
        principal: session(adminId),
        input: { organizationId, key: 'kiro-cli' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })

  it('counts a member as connected and revoked only while they hold a live grant', async () => {
    const kiro = await seedClient('kiro', ['http://localhost/oauth/callback'], {
      skipConsent: true,
    })
    const memberToken = await connect(memberId, kiro)
    await issueExpiredToken(adminId, kiro)
    await useWithSearch(organizationId, memberId, kiro, 'kiro')

    const { apps } = await rt.listOrganizationSearchApps.execute({
      principal: session(adminId),
      input: { organizationId },
    })
    expect(apps).toEqual([expect.objectContaining({ key: 'kiro-cli', connectedMembers: 1 })])
    await expect(
      rt.revokeOrganizationSearchApp.execute({
        principal: session(adminId),
        input: { organizationId, key: 'kiro-cli' },
      })
    ).resolves.toMatchObject({ revokedMembers: 1, revokedClients: 1 })
    await expect(refresh(kiro, memberToken)).resolves.toMatchObject({ success: false })
    const { db, schema, eq } = rt
    expect(
      await db
        .select({ id: schema.oauthAccessToken.id })
        .from(schema.oauthAccessToken)
        .where(eq(schema.oauthAccessToken.clientId, kiro))
    ).toEqual([])
  })

  it('refuses to revoke an app whose members hold only expired access tokens', async () => {
    const kiro = await seedClient('kiro', ['http://localhost/oauth/callback'], {
      skipConsent: true,
    })
    await issueExpiredToken(memberId, kiro)
    await useWithSearch(organizationId, memberId, kiro, 'kiro')

    const { apps } = await rt.listOrganizationSearchApps.execute({
      principal: session(adminId),
      input: { organizationId },
    })
    expect(apps).toEqual([expect.objectContaining({ key: 'kiro-cli', connectedMembers: 0 })])
    await expect(
      rt.revokeOrganizationSearchApp.execute({
        principal: session(adminId),
        input: { organizationId, key: 'kiro-cli' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
  })

  it('revokes an app installed more times than one statement can bind', async () => {
    const { db, sql } = rt
    await db.execute(sql`
      INSERT INTO oauth_client (id, client_id, name, public, redirect_uris, scopes)
      SELECT ${bulkClientPrefix} || i, ${bulkClientPrefix} || i, 'kiro', true,
        ARRAY['http://localhost/callback'], ARRAY['offline_access', 'api:read']
      FROM generate_series(1, ${INSTALLS_PAST_BIND_LIMIT}) AS i
    `)
    await db.execute(sql`
      INSERT INTO oauth_consent (id, client_id, user_id, scopes, created_at, updated_at)
      SELECT ${bulkClientPrefix} || i, ${bulkClientPrefix} || i, ${memberId},
        ARRAY['offline_access', 'api:read'], now(), now()
      FROM generate_series(1, ${INSTALLS_PAST_BIND_LIMIT}) AS i
    `)
    await db.execute(sql`
      INSERT INTO oauth_access_token (id, token, client_id, user_id, scopes, created_at, expires_at)
      SELECT ${bulkClientPrefix} || i, ${bulkClientPrefix} || i, ${bulkClientPrefix} || i,
        ${memberId}, ARRAY['api:read'], now(), now() + interval '1 hour'
      FROM generate_series(1, ${INSTALLS_PAST_BIND_LIMIT}) AS i
    `)

    await expect(
      rt.revokeOrganizationSearchApp.execute({
        principal: session(adminId),
        input: { organizationId, key: 'kiro-cli' },
      })
    ).resolves.toMatchObject({ revokedMembers: 1, revokedClients: INSTALLS_PAST_BIND_LIMIT })
    for (const table of ['oauth_consent', 'oauth_access_token']) {
      const [{ remaining }] = await db.execute<{ remaining: number }>(sql`
        SELECT count(*)::int AS remaining FROM ${sql.identifier(table)}
        WHERE client_id LIKE ${`${bulkClientPrefix}%`}
      `)
      expect({ table, remaining }).toEqual({ table, remaining: 0 })
    }
  }, 120_000)

  it('reports a revoke that raced another admin’s as already done, and audits only one', async () => {
    const kiro = await seedClient('kiro', ['http://localhost/oauth/callback'])
    await connect(memberId, kiro)
    await connect(adminId, kiro)
    const revoke = () =>
      rt.revokeOrganizationSearchApp.execute({
        principal: session(adminId),
        input: { organizationId, key: 'kiro-cli' },
      })

    const gate = await holdConsents(kiro)
    let revokes: Array<ReturnType<typeof revoke>> = []
    try {
      revokes = [revoke(), revoke()]
      await waitForLockWaiters(2)
    } finally {
      await gate.release()
    }
    const results = await Promise.allSettled(revokes)

    expect(results.filter(({ status }) => status === 'fulfilled')).toEqual([
      {
        status: 'fulfilled',
        value: { key: 'kiro-cli', label: 'Kiro CLI', revokedMembers: 2, revokedClients: 1 },
      },
    ])
    expect(results.filter(({ status }) => status === 'rejected')).toEqual([
      { status: 'rejected', reason: expect.objectContaining({ code: 'not_found' }) },
    ])
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledTimes(1)
  })

  it('lists and revokes an app whose API grant authorizes Sim Search, though never used', async () => {
    const partner = await seedClient('Partner', ['https://partner.example/oauth/callback'])
    const memberToken = await connect(memberId, partner, ['offline_access', 'api:write'])

    const { apps } = await rt.listOrganizationSearchApps.execute({
      principal: session(adminId),
      input: { organizationId },
    })
    expect(apps).toEqual([
      expect.objectContaining({
        key: 'https://partner.example',
        activeMembers: 0,
        connectedMembers: 1,
      }),
    ])
    await expect(
      rt.revokeOrganizationSearchApp.execute({
        principal: session(adminId),
        input: { organizationId, key: 'https://partner.example' },
      })
    ).resolves.toMatchObject({ revokedMembers: 1, revokedClients: 1 })
    await expect(refresh(partner, memberToken)).resolves.toMatchObject({ success: false })
  })

  it.each([
    ['an app members hold without access to Sim Search', 'claude-code'],
    ['a key that names no app the organization uses', "codex' OR 1=1 --"],
  ])('refuses to revoke %s', async (_case, key) => {
    const memberToken = await connect(memberId, sharedClientId, ['offline_access'])

    await expect(
      rt.revokeOrganizationSearchApp.execute({
        principal: session(adminId),
        input: { organizationId, key },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(refresh(sharedClientId, memberToken)).resolves.toMatchObject({ success: true })
  })

  it('refuses to revoke an app only another organization’s members use', async () => {
    const outsiderToken = await connect(outsiderId, outsiderOnlyClientId)
    await useWithSearch(otherOrganizationId, outsiderId, outsiderOnlyClientId, 'kiro')

    await expect(
      rt.revokeOrganizationSearchApp.execute({
        principal: session(adminId),
        input: { organizationId, key: 'kiro-cli' },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
    await expect(refresh(outsiderOnlyClientId, outsiderToken)).resolves.toMatchObject({
      success: true,
    })
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
  })
})
