import { db } from '@sim/db'
import {
  account,
  auditLog,
  member,
  oauthAccessToken,
  oauthClient,
  oauthConsent,
  oauthTokenFamily,
  organization,
  session,
  ssoProvider,
  user,
  verification,
} from '@sim/db/schema'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { APIError } from 'better-auth/api'
import { hashPassword } from 'better-auth/crypto'
import { count, eq, inArray, or } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { recordAuthenticationAudit } from '@/lib/auth/lifecycle-audit'

/** Set before any import: the environment is read once, when its module first loads. */
vi.hoisted(() => {
  vi.stubEnv('GITHUB_CLIENT_ID', 'github-client')
  vi.stubEnv('GITHUB_CLIENT_SECRET', 'github-client-secret')
})

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

describe('authentication audit history in PostgreSQL', () => {
  let auth: typeof import('@/lib/auth/auth').auth
  let resetPassword: typeof import('@/app/api/auth/forget-password/route').POST
  let userId: string
  let organizationId: string
  let email: string
  let passwordHash: string
  let additionalUserIds: string[]
  const fixturePassword = 'Audit-fixture-password-only-36!'

  beforeAll(async () => {
    ;({ auth } = await import('@/lib/auth/auth'))
    ;({ POST: resetPassword } = await import('@/app/api/auth/forget-password/route'))
    passwordHash = await hashPassword(fixturePassword)
  }, 90_000)

  afterAll(() => {
    vi.unstubAllEnvs()
  })

  beforeEach(async () => {
    userId = generateId()
    organizationId = generateId()
    email = `${userId}@authentication-audit.test`
    additionalUserIds = []
    const now = new Date()
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true })
    await db.insert(user).values({
      id: userId,
      name: 'Authentication audit fixture',
      email,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(organization).values({
      id: organizationId,
      name: 'Authentication audit fixture',
      slug: organizationId,
      createdAt: now,
    })
    await db.insert(member).values({ id: generateId(), userId, organizationId, role: 'member' })
    await db.insert(account).values({
      id: generateId(),
      accountId: userId,
      userId,
      providerId: 'credential',
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    })
  })

  afterEach(async () => {
    await db.delete(auditLog).where(inArray(auditLog.resourceId, [userId, ...additionalUserIds]))
    await db
      .delete(verification)
      .where(
        or(eq(verification.value, userId), eq(verification.identifier, `sign-in-otp-${email}`))
      )
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, [userId, ...additionalUserIds]))
  })

  function request(path: string, body: object, cookie?: string) {
    return new Request(`http://localhost:3000/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        'user-agent': 'Authentication audit fixture',
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    })
  }

  async function history() {
    return db.select().from(auditLog).where(eq(auditLog.resourceId, userId))
  }

  async function expectEvent(action: string, actorId: string | null) {
    await expect
      .poll(async () => (await history()).filter((entry) => entry.action === action).length)
      .toBe(1)
    const entry = (await history()).find((row) => row.action === action)
    expect(entry).toMatchObject({
      actorId,
      resourceId: userId,
      metadata: { organizationId },
      userAgent: 'Authentication audit fixture',
    })
    expect(JSON.stringify(entry)).not.toContain(fixturePassword)
    expect(JSON.stringify(entry)).not.toContain(passwordHash)
    return entry
  }

  function cookieHeader(response: Response, previous = '') {
    const cookies = new Map<string, string>()
    for (const value of [...previous.split('; '), ...response.headers.getSetCookie()]) {
      const pair = value.split(';')[0]
      const separator = pair.indexOf('=')
      if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1))
    }
    return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  async function login(loginEmail = email) {
    const response = await auth.handler(
      request('/sign-in/email', { email: loginEmail, password: fixturePassword })
    )
    expect(response.status).toBe(200)
    const payload = (await response.json()) as { token: string }
    return { cookie: cookieHeader(response), token: payload.token }
  }

  async function createAdministrator() {
    const id = generateId()
    additionalUserIds.push(id)
    const administratorEmail = `${id}@authentication-audit.test`
    const now = new Date()
    await db.insert(user).values({
      id,
      name: 'Authentication audit administrator',
      email: administratorEmail,
      emailVerified: true,
      role: 'admin',
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(account).values({
      id: generateId(),
      accountId: id,
      userId: id,
      providerId: 'credential',
      password: passwordHash,
      createdAt: now,
      updatedAt: now,
    })
    return { id, ...(await login(administratorEmail)) }
  }

  async function sessionCount() {
    const [row] = await db
      .select({ total: count() })
      .from(session)
      .where(eq(session.userId, userId))
    return row.total
  }

  it('records accepted login and logout without storing a session bearer token', async () => {
    const login = await auth.handler(
      request('/sign-in/email', { email, password: fixturePassword })
    )
    expect(login.status).toBe(200)
    const payload = (await login.json()) as { token: string }
    await expectEvent('auth.login_succeeded', userId)
    const cookie = login.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    const logout = await auth.handler(request('/sign-out', {}, cookie))
    expect(logout.status).toBe(200)
    await expectEvent('auth.logout', userId)
    expect(JSON.stringify(await history())).not.toContain(payload.token)
  })

  it('records an invalid password as an unauthenticated attempt against the account', async () => {
    const response = await auth.handler(request('/sign-in/email', { email, password: 'incorrect' }))
    expect(response.status).toBe(401)
    await expectEvent('auth.login_failed', null)
    expect((await history()).some((entry) => entry.action === 'auth.login_succeeded')).toBe(false)
  })

  it('answers a non-string email with a validation error instead of crashing the sign-in hook', async () => {
    const agent = `Malformed sign-in fixture ${generateId()}`
    const attempt = request('/sign-in/email', { email: { $ne: null }, password: fixturePassword })
    attempt.headers.set('user-agent', agent)
    try {
      const response = await auth.handler(attempt)
      expect(response.status).toBe(400)
      // The rejection is audited anonymously (no resourceId), which the user-scoped cleanup misses.
      await expect
        .poll(
          async () => (await db.select().from(auditLog).where(eq(auditLog.userAgent, agent))).length
        )
        .toBe(1)
    } finally {
      await db.delete(auditLog).where(eq(auditLog.userAgent, agent))
    }
  })

  it('records suspended-account denial without claiming a successful login', async () => {
    await db.update(user).set({ suspendedAt: new Date() }).where(eq(user.id, userId))
    const response = await auth.handler(
      request('/sign-in/email', { email, password: fixturePassword })
    )
    expect(response.status).toBe(403)
    await expectEvent('auth.login_failed', null)
    expect((await history()).some((entry) => entry.action === 'auth.login_succeeded')).toBe(false)
  })

  it('records an accepted email OTP login without retaining the OTP or session token', async () => {
    const otp = await auth.api.createVerificationOTP({ body: { email, type: 'sign-in' } })
    const response = await auth.handler(request('/sign-in/email-otp', { email, otp }))
    expect(response.status).toBe(200)
    const payload = (await response.json()) as { token: string }
    const entry = await expectEvent('auth.login_succeeded', userId)
    expect(entry?.metadata).toMatchObject({ authenticationMethod: 'email_otp' })
    expect(JSON.stringify(entry)).not.toContain(otp)
    expect(JSON.stringify(entry)).not.toContain(payload.token)
  })

  it('records a rejected email OTP as an anonymous attempt against the account', async () => {
    await auth.api.createVerificationOTP({ body: { email, type: 'sign-in' } })
    const response = await auth.handler(request('/sign-in/email-otp', { email, otp: 'incorrect' }))
    expect(response.status).toBe(400)
    const entry = await expectEvent('auth.login_failed', null)
    expect(entry?.metadata).toMatchObject({ authenticationMethod: 'email_otp' })
    expect((await history()).some((event) => event.action === 'auth.login_succeeded')).toBe(false)
  })

  it.each([
    { path: '/sign-in/email', action: 'auth.login_failed' },
    { path: '/request-password-reset', action: 'password.reset_requested' },
  ])('omits ambiguous legacy email provenance for $action', async ({ path, action }) => {
    const collisionId = generateId()
    additionalUserIds.push(collisionId)
    await db.insert(user).values({
      id: collisionId,
      name: 'Legacy authentication fixture',
      email: email.toUpperCase(),
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    await db
      .insert(member)
      .values({ id: generateId(), userId: collisionId, organizationId, role: 'member' })
    const agent = `Authentication collision fixture ${generateId()}`
    const attempt = request(path, {
      email,
      password: 'incorrect-fixture-password',
      redirectTo: 'http://localhost:3000/reset-password',
    })
    attempt.headers.set('user-agent', agent)
    try {
      const response = await auth.handler(attempt)
      expect(response.status).toBe(path === '/sign-in/email' ? 401 : 200)
      const events = () => db.select().from(auditLog).where(eq(auditLog.userAgent, agent))
      await expect
        .poll(async () => (await events()).filter((event) => event.action === action).length)
        .toBe(1)
      const event = (await events()).find((event) => event.action === action)
      if (!event) throw new Error('Authentication audit event missing')
      expect(event.actorId).toBeNull()
      expect(event.resourceId).toBeNull()
      expect(event.metadata).not.toHaveProperty('targetUserId')
      expect(event.metadata).not.toHaveProperty('organizationId')
    } finally {
      await db.delete(auditLog).where(eq(auditLog.userAgent, agent))
    }
  })

  it('attributes a password-reset request to its unauthenticated requester and the target organization', async () => {
    const response = await resetPassword(
      createMockRequest({
        method: 'POST',
        url: 'http://localhost:3000/api/auth/forget-password',
        body: { email, redirectTo: 'http://localhost:3000/reset-password' },
        headers: { 'user-agent': 'Authentication audit fixture' },
      }),
      {}
    )
    expect(response.status).toBe(200)
    await expectEvent('password.reset_requested', null)
  })

  it('records a reset delegated directly to the auth handler with the same anonymous actor and organization', async () => {
    const response = await auth.handler(
      request('/request-password-reset', {
        email,
        redirectTo: 'http://localhost:3000/reset-password',
      })
    )
    expect(response.status).toBe(200)
    await expectEvent('password.reset_requested', null)
  })

  it('does not report a rejected direct reset request as a successful reset request', async () => {
    const response = await auth.handler(
      request('/request-password-reset', {
        email,
        redirectTo: 123,
      })
    )
    expect(response.status).toBe(400)
    const login = await auth.handler(
      request('/sign-in/email', { email, password: fixturePassword })
    )
    expect(login.status).toBe(200)
    await expectEvent('auth.login_succeeded', userId)
    expect(
      (await history()).filter((entry) => entry.action === 'password.reset_requested')
    ).toHaveLength(0)
  })

  it('ends every pre-reset session and OAuth token when a password reset completes', async () => {
    await login()
    const [current] = await db
      .select({ id: session.id })
      .from(session)
      .where(eq(session.userId, userId))
    const clientId = generateId()
    const familyId = generateId()
    const now = new Date()
    const expiresAt = new Date(now.getTime() + 86_400_000)
    await db.insert(oauthClient).values({
      id: clientId,
      clientId,
      name: 'Password reset OAuth fixture',
      public: true,
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: ['http://127.0.0.1/callback'],
    })
    try {
      await db.insert(oauthConsent).values({
        id: generateId(),
        clientId,
        userId,
        scopes: ['api:read'],
        createdAt: now,
        updatedAt: now,
      })
      await db.insert(oauthTokenFamily).values({
        id: familyId,
        clientId,
        userId,
        sessionId: current.id,
        createdAt: now,
        expiresAt,
      })
      await db.insert(oauthAccessToken).values({
        id: generateId(),
        token: generateId(),
        clientId,
        userId,
        scopes: ['api:read'],
        createdAt: now,
        expiresAt,
      })

      const requested = await auth.handler(
        request('/request-password-reset', {
          email,
          redirectTo: 'http://localhost:3000/reset-password',
        })
      )
      expect(requested.status).toBe(200)
      const [resetToken] = await db
        .select({ identifier: verification.identifier })
        .from(verification)
        .where(eq(verification.value, userId))
      const completed = await auth.handler(
        request('/reset-password', {
          token: resetToken.identifier.replace('reset-password:', ''),
          newPassword: 'Audit-fixture-new-password-37!',
        })
      )
      expect(completed.status).toBe(200)

      expect(await sessionCount()).toBe(0)
      expect(
        await db.select().from(oauthTokenFamily).where(eq(oauthTokenFamily.clientId, clientId))
      ).toHaveLength(0)
      expect(
        await db.select().from(oauthAccessToken).where(eq(oauthAccessToken.clientId, clientId))
      ).toHaveLength(0)
      await expectEvent('password.reset', userId)
    } finally {
      await db.delete(oauthClient).where(eq(oauthClient.clientId, clientId))
    }
  })

  it.each([
    { revokeOtherSessions: true, validPassword: true, revoked: true },
    { revokeOtherSessions: false, validPassword: true, revoked: false },
    { revokeOtherSessions: true, validPassword: false, revoked: false },
  ])(
    'password change revocation=$revokeOtherSessions with validPassword=$validPassword preserves connector credentials',
    async ({ revokeOtherSessions, validPassword, revoked }) => {
      const current = await login()
      await login()
      const other = await createAdministrator()
      const clientId = generateId()
      const connectorId = generateId()
      const now = new Date()
      const expiresAt = new Date(now.getTime() + 86_400_000)
      await db.insert(oauthClient).values({
        id: clientId,
        clientId,
        name: 'Password change OAuth fixture',
        public: true,
        tokenEndpointAuthMethod: 'none',
        grantTypes: ['authorization_code', 'refresh_token'],
        redirectUris: ['http://127.0.0.1/callback'],
      })
      try {
        for (const owner of [userId, other.id]) {
          await db.insert(oauthConsent).values({
            id: generateId(),
            clientId,
            userId: owner,
            scopes: ['api:read'],
            createdAt: now,
            updatedAt: now,
          })
          await db.insert(oauthTokenFamily).values({
            id: generateId(),
            clientId,
            userId: owner,
            createdAt: now,
            expiresAt,
          })
          await db.insert(oauthAccessToken).values({
            id: generateId(),
            token: generateId(),
            clientId,
            userId: owner,
            scopes: ['api:read'],
            createdAt: now,
            expiresAt,
          })
        }
        await db.insert(account).values({
          id: connectorId,
          accountId: generateId(),
          userId,
          providerId: 'google-meet',
          accessToken: 'connector-access-fixture',
          refreshToken: 'connector-refresh-fixture',
          createdAt: now,
          updatedAt: now,
        })

        const response = await auth.handler(
          request(
            '/change-password',
            {
              currentPassword: validPassword ? fixturePassword : 'incorrect',
              newPassword: 'Password-change-fixture-new-38!',
              revokeOtherSessions,
            },
            current.cookie
          )
        )
        expect(response.status).toBe(validPassword ? 200 : 400)
        expect(await sessionCount()).toBe(revoked ? 1 : 2)

        const families = await db
          .select()
          .from(oauthTokenFamily)
          .where(eq(oauthTokenFamily.clientId, clientId))
        const accessTokens = await db
          .select()
          .from(oauthAccessToken)
          .where(eq(oauthAccessToken.clientId, clientId))
        for (const rows of [families, accessTokens]) {
          expect(rows.filter((row) => row.userId === userId)).toHaveLength(revoked ? 0 : 1)
          expect(rows.filter((row) => row.userId === other.id)).toHaveLength(1)
        }
        expect(
          await db.select().from(oauthConsent).where(eq(oauthConsent.clientId, clientId))
        ).toHaveLength(2)
        const [connector] = await db.select().from(account).where(eq(account.id, connectorId))
        expect(connector).toMatchObject({
          accessToken: 'connector-access-fixture',
          refreshToken: 'connector-refresh-fixture',
        })
      } finally {
        await db.delete(oauthClient).where(eq(oauthClient.clientId, clientId))
      }
    }
  )

  it('records an OAuth app only when approving it returns a code', async () => {
    const clientId = generateId()
    const redirectUri = 'http://127.0.0.1/callback'
    await db.insert(oauthClient).values({
      id: clientId,
      clientId,
      name: 'Consent audit fixture',
      public: true,
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: [redirectUri],
    })
    const { cookie } = await login()
    const answerConsent = async ({ accept, scope }: { accept: boolean; scope: string }) => {
      const authorize = new URL('http://localhost:3000/api/auth/oauth2/authorize')
      authorize.search = new URLSearchParams({
        client_id: clientId,
        redirect_uri: redirectUri,
        response_type: 'code',
        scope,
        state: 'consent-audit-state',
        code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
        code_challenge_method: 'S256',
      }).toString()
      const page = await auth.handler(
        new Request(authorize, { headers: { cookie, accept: 'text/html' } })
      )
      const consentUrl = new URL(page.headers.get('location') ?? '', 'http://localhost:3000')
      expect(consentUrl.pathname).toBe('/oauth/consent')
      const answered = await auth.handler(
        request('/oauth2/consent', { accept, oauth_query: consentUrl.search.slice(1) }, cookie)
      )
      expect(answered.status).toBe(200)
      const { url } = (await answered.json()) as { url: string }
      return new URL(url).searchParams
    }
    const grants = () => db.select().from(auditLog).where(eq(auditLog.resourceId, clientId))
    try {
      expect((await answerConsent({ accept: false, scope: 'search:read' })).has('code')).toBe(false)
      const code = (await answerConsent({ accept: true, scope: 'api:read' })).get('code')
      expect(code).toBeTruthy()

      await expect.poll(async () => (await grants()).length).toBe(1)
      const [entry] = await grants()
      expect(entry).toMatchObject({
        action: 'oauth_app.authorized',
        actorId: userId,
        metadata: { organizationId, clientId, scopes: ['api:read'] },
      })
      expect(JSON.stringify(entry)).not.toContain(code)
    } finally {
      await db.delete(auditLog).where(eq(auditLog.resourceId, clientId))
      await db.delete(oauthClient).where(eq(oauthClient.clientId, clientId))
    }
  })

  it('names the organization of a member whose social sign-in Sim refused', async () => {
    const githubId = generateId()
    const now = new Date()
    await db.insert(account).values({
      id: generateId(),
      accountId: githubId,
      providerId: 'github',
      userId,
      createdAt: now,
      updatedAt: now,
    })
    await db.update(user).set({ suspendedAt: now }).where(eq(user.id, userId))
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === 'https://github.com/login/oauth/access_token') {
        return Response.json({ access_token: 'github-token', token_type: 'bearer' })
      }
      if (url === 'https://api.github.com/user') {
        return Response.json({ id: githubId, login: 'octocat', email })
      }
      if (url === 'https://api.github.com/user/emails') {
        return Response.json([{ email, primary: true, verified: true }])
      }
      return realFetch(input, init)
    })
    try {
      const started = await auth.handler(
        request('/sign-in/social', { provider: 'github', callbackURL: '/workspace' })
      )
      const { url } = (await started.json()) as { url: string }
      const callback = new URL('http://localhost:3000/api/auth/callback/github')
      callback.searchParams.set('code', 'authorization-code')
      callback.searchParams.set('state', new URL(url).searchParams.get('state') ?? '')
      await auth.handler(
        new Request(callback, {
          headers: {
            cookie: cookieHeader(started),
            'user-agent': 'Authentication audit fixture',
          },
        })
      )

      expect(await sessionCount()).toBe(0)
      const entry = await expectEvent('auth.login_failed', null)
      expect(entry?.metadata).toMatchObject({
        authenticationMethod: 'social',
        targetUserId: userId,
      })
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('scopes an SSO admission refusal to the configured provider organization when the account belongs elsewhere', async () => {
    const providerOrganizationId = generateId()
    const providerId = generateId()
    await db.insert(organization).values({
      id: providerOrganizationId,
      name: 'SSO authentication audit fixture',
      slug: providerOrganizationId,
      createdAt: new Date(),
    })
    await db.insert(ssoProvider).values({
      id: generateId(),
      issuer: 'https://sso.authentication-audit.test',
      domain: 'authentication-audit.test',
      userId,
      providerId,
      organizationId: providerOrganizationId,
    })
    try {
      await recordAuthenticationAudit({
        path: '/sso/callback/:providerId',
        userId,
        providerId,
        failureReason: 'sso_admission_denied',
        returned: new APIError('FORBIDDEN', { message: fixturePassword }),
        request: request('/sso/callback', {}),
      })
      await expect.poll(async () => (await history()).length).toBe(1)
      const [entry] = await history()
      expect(entry).toMatchObject({
        action: 'auth.login_failed',
        actorId: null,
        resourceId: userId,
        metadata: {
          organizationId: providerOrganizationId,
          providerId,
          failureReason: 'sso_admission_denied',
        },
      })
      expect(JSON.stringify(entry)).not.toContain(fixturePassword)
    } finally {
      await db.delete(organization).where(eq(organization.id, providerOrganizationId))
    }
  })
  it.each(['started', 'ended'] as const)(
    'records impersonation %s against the target organization with the administrator as actor',
    async (outcome) => {
      const administrator = await createAdministrator()
      const started = await auth.handler(
        request('/admin/impersonate-user', { userId }, administrator.cookie)
      )
      expect(started.status).toBe(200)
      const payload = (await started.json()) as { session: { token: string } }
      const ended = await auth.handler(
        request('/admin/stop-impersonating', {}, cookieHeader(started, administrator.cookie))
      )
      expect(ended.status).toBe(200)
      await expectEvent(`auth.impersonation_${outcome}`, administrator.id)
      const entries = JSON.stringify(await history())
      expect(entries).not.toContain(administrator.token)
      expect(entries).not.toContain(payload.session.token)
    }
  )

  it.each([
    { path: '/revoke-session', mode: 'single', matched: 1, remaining: 1 },
    { path: '/revoke-sessions', mode: 'all', matched: 2, remaining: 0 },
    { path: '/revoke-other-sessions', mode: 'other', matched: 1, remaining: 1 },
  ] as const)(
    'records $mode self session revocation without retaining the session bearer tokens',
    async ({ path, mode, matched, remaining }) => {
      const previous = await login()
      const current = await login()
      const response = await auth.handler(
        request(path, mode === 'single' ? { token: previous.token } : {}, current.cookie)
      )
      expect(response.status).toBe(200)
      expect(await sessionCount()).toBe(remaining)
      const entry = await expectEvent('auth.sessions_revoked', userId)
      expect(entry?.metadata).toMatchObject({
        revocationMode: mode,
        sessionsMatchedBefore: matched,
      })
      const entries = JSON.stringify(await history())
      expect(entries).not.toContain(previous.token)
      expect(entries).not.toContain(current.token)
    }
  )

  it.each([
    { path: '/admin/revoke-user-session', mode: 'single', matched: 1, remaining: 1 },
    { path: '/admin/revoke-user-sessions', mode: 'all', matched: 2, remaining: 0 },
  ] as const)(
    'records $mode administrative session revocation in the target organization with the real operator',
    async ({ path, mode, matched, remaining }) => {
      const previous = await login()
      const current = await login()
      const administrator = await createAdministrator()
      const response = await auth.handler(
        request(
          path,
          mode === 'single' ? { sessionToken: previous.token } : { userId },
          administrator.cookie
        )
      )
      expect(response.status).toBe(200)
      expect(await sessionCount()).toBe(remaining)
      const entry = await expectEvent('auth.sessions_revoked', administrator.id)
      expect(entry?.metadata).toMatchObject({
        revocationMode: mode,
        sessionsMatchedBefore: matched,
      })
      const entries = JSON.stringify(await history())
      expect(entries).not.toContain(previous.token)
      expect(entries).not.toContain(current.token)
      expect(entries).not.toContain(administrator.token)
    }
  )

  it('records each platform administration change against the target organization', async () => {
    const administrator = await createAdministrator()
    for (const [path, body] of [
      ['/admin/set-role', { userId, role: 'admin' }],
      ['/admin/ban-user', { userId, banReason: 'Internal reason fixture' }],
      ['/admin/unban-user', { userId }],
    ] as const) {
      const response = await auth.handler(request(path, body, administrator.cookie))
      expect(response.status).toBe(200)
    }
    const roleChange = await expectEvent('user.platform_role_changed', administrator.id)
    expect(roleChange?.metadata).toMatchObject({ changes: [{ field: 'role', to: 'admin' }] })
    await expectEvent('user.banned', administrator.id)
    await expectEvent('user.unbanned', administrator.id)
    expect(JSON.stringify(await history())).not.toContain('Internal reason fixture')
  })
})
