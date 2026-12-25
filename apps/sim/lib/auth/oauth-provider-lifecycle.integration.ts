import { readTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createDeferred } from '@sim/testing'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
}))

const databaseUrl = readTestDatabaseUrl()

/** Where Sim receives the code when a workspace connects an MCP server Sim hosts. */
const SIM_MCP_CALLBACK = `${process.env.NEXT_PUBLIC_APP_URL}/api/mcp/oauth/callback`

async function loadRuntime() {
  const [
    { db },
    schema,
    { eq, inArray, sql: statement },
    { oauthProvider },
    { createSimAuthAdapter },
    { withOAuthProviderIssuanceCompensation },
    { rotateOAuthRefreshToken, revokeOAuthToken },
    { listAuthorizedAppsUseCase, revokeAuthorizedAppUseCase },
    { reconcileOAuthProviderLifecycle },
    { default: postgres },
    { hashOAuthToken },
    { runCleanupOAuthTokens, OAUTH_TOKEN_RETENTION_DAYS },
    { isCapabilityWithheldForUser, isOAuthClientWithheldForUser },
    { acquirePermissionGroupOrgLock },
    { acquireOrganizationMutationLock },
    { requireOrganizationSubjectMembership },
  ] = await Promise.all([
    import('@sim/db'),
    import('@sim/db/schema'),
    import('drizzle-orm'),
    import('@better-auth/oauth-provider'),
    import('@/lib/auth/sim-auth-adapter'),
    import('@/lib/auth/oauth-provider-adapter-guard'),
    import('@/lib/auth/oauth-token-family'),
    import('@/lib/users/application/authorized-apps'),
    import('@sim/db/oauth-provider-lifecycle'),
    import('postgres'),
    import('@/lib/auth/oauth-access-token'),
    import('@/background/cleanup-oauth-tokens'),
    import('@/lib/permission-groups/user-scope.server'),
    import('@/lib/permission-groups/locks'),
    import('@/lib/billing/organizations/membership'),
    import('@/lib/core/application/organization-authorization'),
  ])
  const adapter = createSimAuthAdapter({
    plugins: [
      oauthProvider({
        loginPage: '/oauth/sign-in',
        consentPage: '/oauth/consent',
        disableJwtPlugin: true,
        scopes: ['offline_access', 'api:read', 'api:write'],
      }),
    ],
  })
  const sql = postgres(databaseUrl, { max: 1 })
  return {
    db,
    schema,
    eq,
    inArray,
    statement,
    adapter,
    sql,
    reconcileOAuthProviderLifecycle,
    withOAuthProviderIssuanceCompensation,
    rotateOAuthRefreshToken,
    revokeOAuthToken,
    revokeAuthorizedAppUseCase,
    listAuthorizedAppsUseCase,
    hashOAuthToken,
    runCleanupOAuthTokens,
    OAUTH_TOKEN_RETENTION_DAYS,
    isCapabilityWithheldForUser,
    isOAuthClientWithheldForUser,
    acquirePermissionGroupOrgLock,
    acquireOrganizationMutationLock,
    requireOrganizationSubjectMembership,
  }
}

describe('OAuth lifecycle on the provisioned PostgreSQL schema', () => {
  let runtime: Awaited<ReturnType<typeof loadRuntime>>
  let userId: string
  let clientId: string
  let createdClientIds: string[]
  let createdUserIds: string[]
  let organizationId: string | undefined
  const scopes = ['offline_access', 'api:read', 'api:write']

  beforeAll(async () => {
    runtime = await loadRuntime()
  }, 30_000)

  beforeEach(async () => {
    userId = generateId()
    clientId = generateId()
    createdClientIds = [clientId]
    createdUserIds = [userId]
    organizationId = undefined
    const now = new Date()
    await runtime.db.insert(runtime.schema.user).values({
      id: userId,
      name: 'OAuth lifecycle test',
      email: `${userId}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await runtime.db.insert(runtime.schema.oauthClient).values({
      id: clientId,
      clientId,
      name: 'OAuth lifecycle client',
      public: true,
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: ['http://127.0.0.1/callback'],
      scopes,
    })
  })

  afterEach(async () => {
    const { db, schema, inArray } = runtime
    await db
      .delete(schema.oauthClient)
      .where(inArray(schema.oauthClient.clientId, createdClientIds))
    await db.delete(schema.user).where(inArray(schema.user.id, createdUserIds))
    if (organizationId) {
      await db
        .delete(schema.subscription)
        .where(runtime.eq(schema.subscription.referenceId, organizationId))
      await db.delete(schema.organization).where(runtime.eq(schema.organization.id, organizationId))
    }
  })

  afterAll(async () => {
    await runtime?.sql.end()
  })

  const consentData = (grantedScopes = scopes) => ({
    clientId,
    userId,
    referenceId: null,
    scopes: grantedScopes,
    createdAt: new Date(),
    updatedAt: new Date(),
  })

  async function grantConsent(grantedScopes = scopes) {
    return runtime.adapter.create<{ id: string }>({
      model: 'oauthConsent',
      data: consentData(grantedScopes),
    })
  }

  async function issueFamily(issuedAt = new Date()) {
    const token = generateId()
    const { id } = await runtime.adapter.create<{ id: string }>({
      model: 'oauthRefreshToken',
      data: {
        token: runtime.hashOAuthToken(token),
        clientId,
        userId,
        scopes,
        createdAt: issuedAt,
        expiresAt: new Date(issuedAt.getTime() + 86_400_000),
      },
    })
    await runtime.db.insert(runtime.schema.oauthAccessToken).values({
      id: generateId(),
      token: generateId(),
      clientId,
      userId,
      refreshId: id,
      scopes,
      createdAt: issuedAt,
      expiresAt: new Date(issuedAt.getTime() + 3_600_000),
    })
    return { id, refreshToken: `sim_ort_${token}` }
  }

  async function expectNoTokens() {
    const { db, schema, eq } = runtime
    expect(
      await db
        .select()
        .from(schema.oauthTokenFamily)
        .where(eq(schema.oauthTokenFamily.clientId, clientId))
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(schema.oauthRefreshToken)
        .where(eq(schema.oauthRefreshToken.clientId, clientId))
    ).toHaveLength(0)
    expect(
      await db
        .select()
        .from(schema.oauthAccessToken)
        .where(eq(schema.oauthAccessToken.clientId, clientId))
    ).toHaveLength(0)
  }

  async function createDefaultGroup() {
    const { db, schema } = runtime
    organizationId = generateId()
    const groupId = generateId()
    await db.insert(schema.organization).values({
      id: organizationId,
      name: 'OAuth permission fixture',
      slug: organizationId,
      createdAt: new Date(),
    })
    await db
      .insert(schema.member)
      .values({ id: generateId(), userId, organizationId, role: 'owner' })
    await db.insert(schema.userStats).values({ id: generateId(), userId, billingBlocked: false })
    await db.insert(schema.subscription).values({
      id: generateId(),
      plan: 'enterprise',
      referenceId: organizationId,
      status: 'active',
      seats: 5,
      periodStart: new Date(),
      periodEnd: new Date(Date.now() + 86_400_000),
      metadata: { plan: 'enterprise', referenceId: organizationId, seats: 5, monthlyPrice: 100 },
    })
    await db.insert(schema.permissionGroup).values({
      id: groupId,
      organizationId,
      createdBy: userId,
      name: 'Default',
      isDefault: true,
      config: {},
    })
    return groupId
  }

  it.each([false, true])(
    'withholds issuance and refresh while retaining revocation for skipConsent=%s',
    async (skipConsent) => {
      const { db, schema, eq } = runtime
      const groupId = await createDefaultGroup()
      if (skipConsent)
        await db
          .update(schema.oauthClient)
          .set({ skipConsent: true })
          .where(eq(schema.oauthClient.clientId, clientId))
      else await grantConsent()
      expect(
        await runtime.isCapabilityWithheldForUser(authenticatedPerson(userId), 'oauth_apps.use')
      ).toBe(false)
      const family = await issueFamily()

      await db
        .update(schema.permissionGroup)
        .set({ config: { disableOAuthAppAccess: true } })
        .where(eq(schema.permissionGroup.id, groupId))
      expect(
        await runtime.isCapabilityWithheldForUser(authenticatedPerson(userId), 'oauth_apps.use')
      ).toBe(true)
      await expect(issueFamily()).rejects.toMatchObject({ body: { error: 'invalid_grant' } })
      await expect(
        runtime.rotateOAuthRefreshToken({
          credentials: { clientId, method: 'none' },
          refreshToken: family.refreshToken,
        })
      ).resolves.toMatchObject({ success: false, error: 'invalid_grant' })
      const families = await db
        .select({
          id: schema.oauthTokenFamily.id,
          generation: schema.oauthTokenFamily.currentGeneration,
        })
        .from(schema.oauthTokenFamily)
        .where(eq(schema.oauthTokenFamily.clientId, clientId))
      expect(families).toEqual([{ id: family.id, generation: 0 }])

      const principal = { kind: 'session' as const, userId, sessionId: generateId() }
      const history = await runtime.listAuthorizedAppsUseCase.execute({ principal, input: {} })
      if (skipConsent) {
        expect(history.apps).toHaveLength(0)
        await expect(
          runtime.revokeOAuthToken({
            credentials: { clientId, method: 'none' },
            token: family.refreshToken,
          })
        ).resolves.toMatchObject({ success: true })
      } else {
        expect(history.apps.map((app) => app.clientId)).toContain(clientId)
        await runtime.revokeAuthorizedAppUseCase.execute({ principal, input: { clientId } })
      }
      await expectNoTokens()
      const after = await runtime.listAuthorizedAppsUseCase.execute({ principal, input: {} })
      expect(after.apps).toHaveLength(0)
    }
  )

  /** Signs in, issues a token, and makes an organization request as `clientId`. */
  async function attemptAsClient(): Promise<{
    authorize: boolean
    issue: boolean
    request: boolean
  }> {
    if (!organizationId) throw new Error('The organization fixture was not created')
    const authorize = !(await runtime.isOAuthClientWithheldForUser(
      authenticatedPerson(userId),
      clientId
    ))
    const issue = await issueFamily().then(
      () => true,
      (error: unknown) => {
        expect(error).toMatchObject({ body: { error: 'invalid_grant' } })
        return false
      }
    )
    const request = await runtime
      .requireOrganizationSubjectMembership(
        authenticatedPerson(userId),
        organizationId,
        'member',
        'none',
        {
          kind: 'oauth_access_token',
          userId,
          clientId,
          tokenId: generateId(),
          scopes,
          expiresAt: new Date(Date.now() + 3_600_000),
        }
      )
      .then(
        () => true,
        (error: unknown) => {
          expect(error).toMatchObject({ capability: 'oauth_apps.client' })
          return false
        }
      )
    return { authorize, issue, request }
  }

  it.each([
    ['no restriction', ['https://claude.ai/api/mcp/auth_callback'], {}, true],
    [
      'Claude listed',
      ['https://claude.ai/api/mcp/auth_callback'],
      { allowedOAuthApps: ['claude'] },
      true,
    ],
    [
      'an unlisted origin',
      ['https://evil.example/callback'],
      { allowedOAuthApps: ['claude'] },
      false,
    ],
    ['an empty list', ['https://claude.ai/api/mcp/auth_callback'], { allowedOAuthApps: [] }, false],
    [
      'a command-line callback with command-line apps listed',
      ['http://127.0.0.1:33418/callback'],
      { allowedOAuthApps: ['command-line'] },
      true,
    ],
    [
      "Cursor's app link with only command-line apps listed",
      ['cursor://anysphere.cursor-mcp/oauth/callback'],
      { allowedOAuthApps: ['command-line'] },
      false,
    ],
    [
      'Claude beside a loopback callback with only Claude listed',
      ['https://claude.ai/api/mcp/auth_callback', 'http://127.0.0.1/callback'],
      { allowedOAuthApps: ['claude'] },
      false,
    ],
    ['no callbacks', [], { allowedOAuthApps: ['claude'] }, false],
    [
      "Cursor's cloud and loopback callbacks with only command-line apps listed",
      ['https://www.cursor.com/agents/mcp/oauth/callback', 'http://localhost:8787/callback'],
      { allowedOAuthApps: ['command-line'] },
      false,
    ],
    [
      "Cursor's cloud and loopback callbacks with both listed",
      ['https://www.cursor.com/agents/mcp/oauth/callback', 'http://localhost:8787/callback'],
      { allowedOAuthApps: ['cursor', 'command-line'] },
      true,
    ],
    [
      'a listed custom origin',
      ['https://partner.example/oauth/callback'],
      { allowedOAuthApps: ['https://partner.example'] },
      true,
    ],
    [
      "Sim's own MCP callback with only Claude listed",
      [SIM_MCP_CALLBACK],
      { allowedOAuthApps: ['claude'] },
      true,
    ],
    [
      "Sim's own MCP callback with an empty list",
      [SIM_MCP_CALLBACK],
      { allowedOAuthApps: [] },
      false,
    ],
    [
      "a callback that only resembles Sim's own MCP callback",
      [`${SIM_MCP_CALLBACK}/`],
      { allowedOAuthApps: ['claude'] },
      false,
    ],
    [
      "Sim's own MCP callback beside an unlisted origin",
      [SIM_MCP_CALLBACK, 'https://evil.example/callback'],
      { allowedOAuthApps: ['claude'] },
      false,
    ],
  ] as const)('judges an app with %s', async (_, redirectUris, config, allowed) => {
    const { db, schema, eq } = runtime
    const groupId = await createDefaultGroup()
    await grantConsent()
    await db
      .update(schema.oauthClient)
      .set({ redirectUris: [...redirectUris] })
      .where(eq(schema.oauthClient.clientId, clientId))
    await db
      .update(schema.permissionGroup)
      .set({ config })
      .where(eq(schema.permissionGroup.id, groupId))

    expect(await attemptAsClient()).toEqual({
      authorize: allowed,
      issue: allowed,
      request: allowed,
    })
  })

  it.each([
    ['kiro', ['claude-code'], false],
    ['Claude Code (sim)', ['claude-code'], true],
    ['kiro', ['command-line'], true],
    ['kiro', ['command-line-other'], false],
    ['cline', ['command-line-other'], true],
  ] as const)(
    'judges a command-line app registered as %s against %j by its name',
    async (name, allowedOAuthApps, allowed) => {
      const { db, schema, eq } = runtime
      const groupId = await createDefaultGroup()
      await grantConsent()
      await db
        .update(schema.oauthClient)
        .set({ name, redirectUris: ['http://localhost/callback'] })
        .where(eq(schema.oauthClient.clientId, clientId))
      await db
        .update(schema.permissionGroup)
        .set({ config: { allowedOAuthApps: [...allowedOAuthApps] } })
        .where(eq(schema.permissionGroup.id, groupId))

      expect(await attemptAsClient()).toEqual({
        authorize: allowed,
        issue: allowed,
        request: allowed,
      })
    }
  )

  it.each([
    ['Cursor', true],
    ['kiro', false],
  ] as const)(
    "judges Cursor's loopback callback beside its cloud callback by its registered name (%s), with only Cursor listed",
    async (name, allowed) => {
      const { db, schema, eq } = runtime
      const groupId = await createDefaultGroup()
      await grantConsent()
      await db
        .update(schema.oauthClient)
        .set({
          name,
          redirectUris: [
            'https://www.cursor.com/agents/mcp/oauth/callback',
            'http://localhost:8787/callback',
          ],
        })
        .where(eq(schema.oauthClient.clientId, clientId))
      await db
        .update(schema.permissionGroup)
        .set({ config: { allowedOAuthApps: ['cursor'] } })
        .where(eq(schema.permissionGroup.id, groupId))

      expect(await attemptAsClient()).toEqual({
        authorize: allowed,
        issue: allowed,
        request: allowed,
      })
    }
  )

  it.each([
    ['kiro', false],
    ['Claude Code (sim)', true],
  ] as const)(
    'refreshes a command-line app registered as %s only while its name stays allowed',
    async (name, refreshes) => {
      const { db, schema, eq } = runtime
      const groupId = await createDefaultGroup()
      await grantConsent()
      await db
        .update(schema.oauthClient)
        .set({ name, redirectUris: ['http://localhost/callback'] })
        .where(eq(schema.oauthClient.clientId, clientId))
      await db
        .update(schema.permissionGroup)
        .set({ config: { allowedOAuthApps: ['command-line'] } })
        .where(eq(schema.permissionGroup.id, groupId))
      const family = await issueFamily()

      await db
        .update(schema.permissionGroup)
        .set({ config: { allowedOAuthApps: ['claude-code'] } })
        .where(eq(schema.permissionGroup.id, groupId))

      await expect(
        runtime.rotateOAuthRefreshToken({
          credentials: { clientId, method: 'none' },
          refreshToken: family.refreshToken,
        })
      ).resolves.toMatchObject(
        refreshes ? { success: true } : { success: false, error: 'invalid_grant' }
      )
    }
  )

  it('ends an existing grant on its next refresh and request once its app is removed', async () => {
    const { db, schema, eq } = runtime
    const groupId = await createDefaultGroup()
    await grantConsent()
    await db
      .update(schema.oauthClient)
      .set({ redirectUris: ['https://claude.ai/api/mcp/auth_callback'] })
      .where(eq(schema.oauthClient.clientId, clientId))
    await db
      .update(schema.permissionGroup)
      .set({ config: { allowedOAuthApps: ['claude'] } })
      .where(eq(schema.permissionGroup.id, groupId))
    const family = await issueFamily()

    await db
      .update(schema.permissionGroup)
      .set({ config: { allowedOAuthApps: ['devin'] } })
      .where(eq(schema.permissionGroup.id, groupId))

    await expect(
      runtime.rotateOAuthRefreshToken({
        credentials: { clientId, method: 'none' },
        refreshToken: family.refreshToken,
      })
    ).resolves.toMatchObject({ success: false, error: 'invalid_grant' })
    expect(await attemptAsClient()).toEqual({ authorize: false, issue: false, request: false })
  })

  it('governs personal API keys apart from OAuth apps', async () => {
    const { db, schema, eq } = runtime
    const groupId = await createDefaultGroup()
    await grantConsent()
    await db
      .update(schema.permissionGroup)
      .set({ config: { disablePersonalApiKeys: true } })
      .where(eq(schema.permissionGroup.id, groupId))

    expect(await attemptAsClient()).toEqual({ authorize: true, issue: true, request: true })
    if (!organizationId) throw new Error('The organization fixture was not created')
    await expect(
      runtime.requireOrganizationSubjectMembership(
        authenticatedPerson(userId),
        organizationId,
        'member',
        'none',
        {
          kind: 'personal_api_key',
          userId,
          keyId: generateId(),
          access: 'read',
        }
      )
    ).rejects.toMatchObject({ capability: 'personal_api_key.use' })
  })

  it('treats the Sim CLI as a command-line app', async () => {
    const { db, schema, eq } = runtime
    clientId = 'sim-cli'
    const existing = await db
      .select({ id: schema.oauthClient.id })
      .from(schema.oauthClient)
      .where(eq(schema.oauthClient.clientId, clientId))
    if (existing.length === 0) {
      createdClientIds.push(clientId)
      await db.insert(schema.oauthClient).values({
        id: generateId(),
        clientId,
        name: 'Sim CLI',
        public: true,
        tokenEndpointAuthMethod: 'none',
        grantTypes: ['authorization_code', 'refresh_token'],
        redirectUris: ['http://127.0.0.1/callback'],
        scopes,
      })
    }
    const groupId = await createDefaultGroup()
    await db
      .update(schema.permissionGroup)
      .set({ config: { allowedOAuthApps: [] } })
      .where(eq(schema.permissionGroup.id, groupId))

    expect(await runtime.isOAuthClientWithheldForUser(authenticatedPerson(userId), clientId)).toBe(
      true
    )
    await db
      .update(schema.permissionGroup)
      .set({ config: { allowedOAuthApps: ['command-line'] } })
      .where(eq(schema.permissionGroup.id, groupId))
    expect(await runtime.isOAuthClientWithheldForUser(authenticatedPerson(userId), clientId)).toBe(
      false
    )
  })

  it('allows the Sim CLI by its seeded client, never a client that only takes its name', async () => {
    const { db, schema, eq } = runtime
    const groupId = await createDefaultGroup()
    await db
      .update(schema.permissionGroup)
      .set({ config: { allowedOAuthApps: ['sim-cli'] } })
      .where(eq(schema.permissionGroup.id, groupId))
    await db
      .update(schema.oauthClient)
      .set({ name: 'Sim CLI', redirectUris: ['http://127.0.0.1/callback'] })
      .where(eq(schema.oauthClient.clientId, clientId))
    expect(await runtime.isOAuthClientWithheldForUser(authenticatedPerson(userId), clientId)).toBe(
      true
    )

    const [simCli] = await db
      .select({ id: schema.oauthClient.id })
      .from(schema.oauthClient)
      .where(eq(schema.oauthClient.clientId, 'sim-cli'))
    if (!simCli) {
      createdClientIds.push('sim-cli')
      await db.insert(schema.oauthClient).values({
        id: generateId(),
        clientId: 'sim-cli',
        name: 'Sim CLI',
        public: true,
        tokenEndpointAuthMethod: 'none',
        grantTypes: ['authorization_code', 'refresh_token'],
        redirectUris: ['http://127.0.0.1/callback'],
        scopes,
      })
    }
    expect(await runtime.isOAuthClientWithheldForUser(authenticatedPerson(userId), 'sim-cli')).toBe(
      false
    )
  })

  it.each(['policy restriction', 'enterprise activation'] as const)(
    'serializes refresh against a pending %s without consuming the token',
    async (change) => {
      const {
        db,
        schema,
        eq,
        sql,
        statement,
        acquirePermissionGroupOrgLock,
        acquireOrganizationMutationLock,
      } = runtime
      const groupId = await createDefaultGroup()
      await grantConsent()
      const family = await issueFamily()
      if (change === 'enterprise activation') {
        await db
          .update(schema.subscription)
          .set({
            plan: 'team',
            metadata: { plan: 'team', referenceId: organizationId!, seats: 5, monthlyPrice: 100 },
          })
          .where(eq(schema.subscription.referenceId, organizationId!))
        await db
          .update(schema.permissionGroup)
          .set({ config: { disableOAuthAppAccess: true } })
          .where(eq(schema.permissionGroup.id, groupId))
      }
      expect(
        await runtime.isCapabilityWithheldForUser(authenticatedPerson(userId), 'oauth_apps.use')
      ).toBe(false)
      const credentials = { clientId, method: 'none' as const }
      const writerReady = createDeferred<number>()
      const releaseWriter = createDeferred<void>()
      const writer = db.transaction(async (tx) => {
        if (change === 'enterprise activation') {
          await acquireOrganizationMutationLock(tx, organizationId!)
          await tx
            .update(schema.subscription)
            .set({
              plan: 'enterprise',
              metadata: {
                plan: 'enterprise',
                referenceId: organizationId!,
                seats: 5,
                monthlyPrice: 100,
              },
            })
            .where(eq(schema.subscription.referenceId, organizationId!))
        } else {
          await acquirePermissionGroupOrgLock(tx, organizationId!)
          await tx
            .update(schema.permissionGroup)
            .set({ config: { disableOAuthAppAccess: true } })
            .where(eq(schema.permissionGroup.id, groupId))
        }
        const [connection] = await tx.execute<{ pid: number }>(
          statement`select pg_backend_pid() as pid`
        )
        writerReady.resolve(connection.pid)
        await releaseWriter.promise
      })
      let refresh: ReturnType<typeof runtime.rotateOAuthRefreshToken> | undefined

      try {
        const writerPid = await Promise.race([
          writerReady.promise,
          writer.then(() => {
            throw new Error('Policy writer finished before the concurrency check')
          }),
        ])
        let refreshSettled = false
        refresh = runtime.rotateOAuthRefreshToken({
          credentials,
          refreshToken: family.refreshToken,
        })
        void refresh.then(
          () => {
            refreshSettled = true
          },
          () => {
            refreshSettled = true
          }
        )

        let waitingForPolicy = false
        const deadline = Date.now() + 2_000
        while (!refreshSettled && Date.now() < deadline) {
          const [waiter] = await sql<{ waiting: boolean }[]>`
          SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity
            WHERE ${writerPid} = ANY(pg_blocking_pids(pid))
              AND wait_event_type = 'Lock'
              AND wait_event = 'advisory'
          ) AS waiting
        `
          if (waiter.waiting) {
            waitingForPolicy = true
            break
          }
          await sleep(1)
        }
        expect(waitingForPolicy, 'Refresh must wait for the organization policy writer').toBe(true)
        expect(refreshSettled).toBe(false)
        releaseWriter.resolve()
        await writer
        expect(
          await runtime.isCapabilityWithheldForUser(authenticatedPerson(userId), 'oauth_apps.use')
        ).toBe(true)
        await expect(refresh).resolves.toMatchObject({ success: false, error: 'invalid_grant' })
        expect(
          await db
            .select({ generation: schema.oauthTokenFamily.currentGeneration })
            .from(schema.oauthTokenFamily)
            .where(eq(schema.oauthTokenFamily.id, family.id))
        ).toEqual([{ generation: 0 }])
        expect(
          await db
            .select({
              generation: schema.oauthRefreshToken.generation,
              revoked: schema.oauthRefreshToken.revoked,
            })
            .from(schema.oauthRefreshToken)
            .where(eq(schema.oauthRefreshToken.familyId, family.id))
        ).toEqual([{ generation: 0, revoked: null }])
        expect(
          await db
            .select({ id: schema.oauthAccessToken.id })
            .from(schema.oauthAccessToken)
            .where(eq(schema.oauthAccessToken.clientId, clientId))
        ).toHaveLength(1)

        await db.transaction(async (tx) => {
          await acquirePermissionGroupOrgLock(tx, organizationId!)
          await tx
            .update(schema.permissionGroup)
            .set({ config: {} })
            .where(eq(schema.permissionGroup.id, groupId))
        })
        await expect(
          runtime.rotateOAuthRefreshToken({ credentials, refreshToken: family.refreshToken })
        ).resolves.toMatchObject({ success: true })
        expect(
          await db
            .select({ generation: schema.oauthTokenFamily.currentGeneration })
            .from(schema.oauthTokenFamily)
            .where(eq(schema.oauthTokenFamily.id, family.id))
        ).toEqual([{ generation: 1 }])
      } finally {
        releaseWriter.resolve()
        await Promise.allSettled([writer, ...(refresh ? [refresh] : [])])
      }
    },
    10_000
  )

  it('atomically converges concurrent consent submissions on one grant', async () => {
    const grants = await Promise.all([grantConsent(), grantConsent()])
    expect(grants[0].id).toBe(grants[1].id)
    const { db, schema, eq } = runtime
    expect(
      await db.select().from(schema.oauthConsent).where(eq(schema.oauthConsent.clientId, clientId))
    ).toHaveLength(1)
  })

  it('pages tied microsecond timestamps completely and searches beyond page one without leaking other users', async () => {
    const { db, schema, sql } = runtime
    const clientIds = Array.from({ length: 53 }, () => generateId()).sort()
    const foreignClientId = generateId()
    const foreignUserId = generateId()
    createdClientIds.push(...clientIds, foreignClientId)
    createdUserIds.push(foreignUserId)
    const now = new Date()
    await db.insert(schema.user).values({
      id: foreignUserId,
      name: 'Another account',
      email: `${foreignUserId}@example.com`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    const literalName = 'Literal 100%_\\ Archive'
    await db.insert(schema.oauthClient).values(
      [...clientIds, foreignClientId].map((id, index) => ({
        id,
        clientId: id,
        name: index === 0 || id === foreignClientId ? literalName : `Paged app ${index}`,
        redirectUris: ['http://127.0.0.1/callback'],
      }))
    )
    await db.insert(schema.oauthConsent).values(
      [...clientIds, foreignClientId].map((id) => ({
        id: generateId(),
        clientId: id,
        userId: id === foreignClientId ? foreignUserId : userId,
        scopes: ['api:read'],
        createdAt: now,
        updatedAt: now,
      }))
    )
    for (const [index, id] of clientIds.entries()) {
      await sql`
        UPDATE oauth_consent
        SET created_at = timestamp '2026-01-01 00:00:00' + ${index % 5} * interval '1 microsecond'
        WHERE client_id = ${id}
      `
    }

    const principal = { kind: 'session' as const, userId, sessionId: generateId() }
    const firstPage = await runtime.listAuthorizedAppsUseCase.execute({ principal, input: {} })
    expect(firstPage.apps).toHaveLength(25)
    expect(firstPage.nextCursor).not.toBeNull()
    expect(firstPage.apps.some((app) => app.clientId === clientIds[0])).toBe(false)
    const seen = firstPage.apps.map((app) => app.clientId)
    let cursor = firstPage.nextCursor
    for (let page = 0; cursor && page < 5; page += 1) {
      const result = await runtime.listAuthorizedAppsUseCase.execute({
        principal,
        input: { cursor },
      })
      expect(result.apps.length).toBeLessThanOrEqual(25)
      seen.push(...result.apps.map((app) => app.clientId))
      cursor = result.nextCursor
    }
    expect(cursor).toBeNull()
    expect(new Set(seen).size).toBe(53)
    expect(seen.sort()).toEqual(clientIds)

    for (const search of ['Archive', '%_\\', clientIds[0]]) {
      const result = await runtime.listAuthorizedAppsUseCase.execute({
        principal,
        input: { search },
      })
      expect(result.apps.map((app) => app.clientId)).toEqual([clientIds[0]])
      expect(result.nextCursor).toBeNull()
    }
  })

  it('rolls transactional consent changes and their token cascades back together', async () => {
    const consent = await grantConsent()
    const family = await issueFamily()
    await expect(
      runtime.adapter.transaction(async (tx) => {
        await tx.create({ model: 'oauthConsent', data: consentData(['api:read']) })
        throw new Error('Abort the surrounding provider transaction')
      })
    ).rejects.toThrow('Abort the surrounding provider transaction')

    const { db, schema, eq } = runtime
    const [grant] = await db
      .select()
      .from(schema.oauthConsent)
      .where(eq(schema.oauthConsent.id, consent.id))
    expect(grant.scopes).toEqual(scopes)
    expect(
      await db
        .select()
        .from(schema.oauthTokenFamily)
        .where(eq(schema.oauthTokenFamily.id, family.id))
    ).toHaveLength(1)
  })

  it('refuses issuance without consent and never leaves a provisional family behind', async () => {
    await expect(issueFamily()).rejects.toThrow()
    await expectNoTokens()
    await grantConsent(['api:read'])
    await expect(issueFamily()).rejects.toThrow()
    await expectNoTokens()
  })

  it('serializes consent narrowing against refresh so no broader descendants survive', async () => {
    const grant = await grantConsent()
    const family = await issueFamily()
    const { db, schema, eq } = runtime
    await Promise.all([
      runtime.rotateOAuthRefreshToken({
        credentials: { clientId, method: 'none' },
        refreshToken: family.refreshToken,
      }),
      db
        .update(schema.oauthConsent)
        .set({ scopes: ['api:read'] })
        .where(eq(schema.oauthConsent.id, grant.id)),
    ])
    await expectNoTokens()
  })

  it('revokes actual authorized-app grants and every independent login during refresh', async () => {
    await grantConsent()
    const first = await issueFamily()
    await issueFamily()
    const results = await Promise.all([
      runtime.rotateOAuthRefreshToken({
        credentials: { clientId, method: 'none' },
        refreshToken: first.refreshToken,
      }),
      runtime.revokeAuthorizedAppUseCase.execute({
        principal: { kind: 'session', userId, sessionId: generateId() },
        input: { clientId },
      }),
    ])
    expect(results[1]).toMatchObject({ clientId })
    await expectNoTokens()
    const { db, schema, eq } = runtime
    expect(
      await db.select().from(schema.oauthConsent).where(eq(schema.oauthConsent.clientId, clientId))
    ).toHaveLength(0)
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({ actorId: userId, resourceId: clientId })
    )
  })

  it('compensates failed nontransactional issuance without revoking an independent login', async () => {
    await grantConsent()
    const independent = await issueFamily()
    const response = await runtime.withOAuthProviderIssuanceCompensation(async () => {
      await issueFamily()
      return new Response(null, { status: 500 })
    })
    expect(response.status).toBe(500)
    await expect(
      runtime.withOAuthProviderIssuanceCompensation(async () => {
        await issueFamily()
        throw new Error('Provider response failed')
      })
    ).rejects.toThrow('Provider response failed')
    const { db, schema, eq } = runtime
    const families = await db
      .select()
      .from(schema.oauthTokenFamily)
      .where(eq(schema.oauthTokenFamily.clientId, clientId))
    expect(families.map((family) => family.id)).toEqual([independent.id])
    const tokens = await db
      .select()
      .from(schema.oauthAccessToken)
      .where(eq(schema.oauthAccessToken.clientId, clientId))
    expect(tokens).toHaveLength(1)
  })

  it('cleans expired families and every descendant while retaining active grants and the retention tail', async () => {
    await grantConsent()
    const { db, schema, eq, inArray } = runtime
    const stale = await issueFamily()
    await expect(
      runtime.rotateOAuthRefreshToken({
        credentials: { clientId, method: 'none' },
        refreshToken: stale.refreshToken,
      })
    ).resolves.toMatchObject({ success: true })
    const descendants = await db
      .select({ id: schema.oauthRefreshToken.id })
      .from(schema.oauthRefreshToken)
      .where(eq(schema.oauthRefreshToken.familyId, stale.id))
    expect(descendants).toHaveLength(2)
    const descendantIds = descendants.map(({ id }) => id)
    const expiredAt = new Date(Date.now() - (runtime.OAUTH_TOKEN_RETENTION_DAYS + 1) * 86_400_000)
    const oldTimestamps = {
      createdAt: new Date(expiredAt.getTime() - 86_400_000),
      expiresAt: expiredAt,
    }
    await db
      .update(schema.oauthTokenFamily)
      .set(oldTimestamps)
      .where(eq(schema.oauthTokenFamily.id, stale.id))
    await db
      .update(schema.oauthRefreshToken)
      .set(oldTimestamps)
      .where(inArray(schema.oauthRefreshToken.id, descendantIds))
    await db
      .update(schema.oauthAccessToken)
      .set(oldTimestamps)
      .where(inArray(schema.oauthAccessToken.refreshId, descendantIds))

    const active = await issueFamily()
    const recentlyExpired = await issueFamily(new Date(Date.now() - 2 * 86_400_000))
    const activeUnlinkedId = generateId()
    const staleUnlinkedId = generateId()
    const staleLinkedId = generateId()
    await db.insert(schema.oauthAccessToken).values(
      [activeUnlinkedId, staleUnlinkedId, staleLinkedId].map((id) => ({
        id,
        token: generateId(),
        clientId,
        userId,
        refreshId: id === staleLinkedId ? active.id : null,
        scopes,
        createdAt: oldTimestamps.createdAt,
        expiresAt: id === activeUnlinkedId ? new Date(Date.now() + 3_600_000) : expiredAt,
      }))
    )

    await expect(runtime.runCleanupOAuthTokens()).resolves.toMatchObject({
      tokenFamilies: 1,
      accessTokens: 2,
    })
    const remainingFamilies = await db
      .select({ id: schema.oauthTokenFamily.id })
      .from(schema.oauthTokenFamily)
      .where(eq(schema.oauthTokenFamily.clientId, clientId))
    expect(remainingFamilies.map(({ id }) => id).sort()).toEqual(
      [active.id, recentlyExpired.id].sort()
    )
    expect(
      await db
        .select({ id: schema.oauthRefreshToken.id })
        .from(schema.oauthRefreshToken)
        .where(inArray(schema.oauthRefreshToken.id, descendantIds))
    ).toHaveLength(0)
    const remainingAccess = await db
      .select({ id: schema.oauthAccessToken.id, refreshId: schema.oauthAccessToken.refreshId })
      .from(schema.oauthAccessToken)
      .where(eq(schema.oauthAccessToken.clientId, clientId))
    expect(remainingAccess).toHaveLength(3)
    expect(remainingAccess).toEqual(
      expect.arrayContaining([
        { id: activeUnlinkedId, refreshId: null },
        expect.objectContaining({ refreshId: active.id }),
        expect.objectContaining({ refreshId: recentlyExpired.id }),
      ])
    )
  })

  it('reconciles repeatedly without changing the existing CLI registration or grants', async () => {
    await grantConsent()
    const family = await issueFamily()
    const { db, schema, eq } = runtime
    const [original] = await db
      .select()
      .from(schema.oauthClient)
      .where(eq(schema.oauthClient.clientId, 'sim-cli'))
    expect(original).toBeDefined()
    const customization = {
      name: 'Locally customized Sim CLI',
      metadata: { operatorLabel: generateId() },
      updatedAt: new Date('2025-01-02T03:04:05.000Z'),
    }
    try {
      await db
        .update(schema.oauthClient)
        .set(customization)
        .where(eq(schema.oauthClient.clientId, 'sim-cli'))
      await runtime.reconcileOAuthProviderLifecycle(runtime.sql)
      await runtime.reconcileOAuthProviderLifecycle(runtime.sql)
      const [after] = await db
        .select()
        .from(schema.oauthClient)
        .where(eq(schema.oauthClient.clientId, 'sim-cli'))
      expect(after).toEqual({ ...original, ...customization })
      expect(
        await db
          .select()
          .from(schema.oauthTokenFamily)
          .where(eq(schema.oauthTokenFamily.id, family.id))
      ).toHaveLength(1)
      await expect(
        runtime.rotateOAuthRefreshToken({
          credentials: { clientId, method: 'none' },
          refreshToken: family.refreshToken,
        })
      ).resolves.toMatchObject({ success: true })
    } finally {
      await db
        .update(schema.oauthClient)
        .set({ name: original.name, metadata: original.metadata, updatedAt: original.updatedAt })
        .where(eq(schema.oauthClient.clientId, 'sim-cli'))
    }
  })
})
