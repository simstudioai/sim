import { base32 } from '@better-auth/utils/base32'
import { createOTP } from '@better-auth/utils/otp'
import { db } from '@sim/db'
import {
  account,
  auditLog,
  member,
  oauthClient,
  oauthTokenFamily,
  organization,
  session,
  twoFactor,
  user,
  verification,
} from '@sim/db/schema'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock, emailTemplatesMockFns } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { createEmailVerificationToken } from 'better-auth/api'
import { hashPassword } from 'better-auth/crypto'
import { and, count, eq, inArray, like, or } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

/**
 * Two-factor authentication against real PostgreSQL and the real Better Auth handler. Each case is
 * one way the second factor could be skipped or removed; the guard in `guard.ts`, the session
 * creation check in `session-hooks.ts`, and the organization policy are what make each one hold.
 */
describe('two-factor authentication in PostgreSQL', () => {
  let auth: typeof import('@/lib/auth/auth').auth
  let prepareSessionForCreation: typeof import('@/lib/auth/session-hooks').prepareSessionForCreation
  let enforceTwoFactorRequirement: typeof import('@/lib/auth/auth').enforceTwoFactorRequirement
  let createDesktopHandoffToken: typeof import('@/lib/auth/desktop-handoff').createDesktopHandoffToken
  let invalidateTwoFactorPolicyCache: typeof import('@/lib/auth/two-factor/policy').invalidateTwoFactorPolicyCache
  let isTwoFactorRequiredForOrganization: typeof import('@/lib/auth/two-factor/policy').isTwoFactorRequiredForOrganization
  let readOrganizationTwoFactorPolicy: typeof import('@/lib/organizations/application/two-factor-policy').readOrganizationTwoFactorPolicy
  let setOrganizationTwoFactorPolicy: typeof import('@/lib/organizations/application/two-factor-policy').setOrganizationTwoFactorPolicy
  let passwordHash: string
  let userIds: string[]
  let organizationIds: string[]
  const password = 'Two-factor-fixture-password-only-41!'

  beforeAll(async () => {
    ;({ auth, enforceTwoFactorRequirement } = await import('@/lib/auth/auth'))
    ;({ createDesktopHandoffToken } = await import('@/lib/auth/desktop-handoff'))
    ;({ prepareSessionForCreation } = await import('@/lib/auth/session-hooks'))
    ;({ invalidateTwoFactorPolicyCache, isTwoFactorRequiredForOrganization } =
      await import('@/lib/auth/two-factor/policy'))
    ;({ readOrganizationTwoFactorPolicy, setOrganizationTwoFactorPolicy } =
      await import('@/lib/organizations/application/two-factor-policy'))
    passwordHash = await hashPassword(password)
  }, 90_000)

  beforeEach(() => {
    userIds = []
    organizationIds = []
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true })
  })

  afterEach(async () => {
    if (userIds.length) {
      const emails = userIds.map((id) => `${id}@two-factor.test`)
      await db.delete(auditLog).where(inArray(auditLog.resourceId, userIds))
      await db.delete(verification).where(
        or(
          inArray(verification.value, userIds),
          inArray(
            verification.identifier,
            emails.map((email) => `sign-in-otp-${email}`)
          )
        )
      )
    }
    if (organizationIds.length)
      await db.delete(organization).where(inArray(organization.id, organizationIds))
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
  })

  async function createUser() {
    const id = generateId()
    const now = new Date()
    userIds.push(id)
    const email = `${id}@two-factor.test`
    await db.insert(user).values({
      id,
      name: 'Two-factor fixture',
      email,
      emailVerified: true,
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
    return { id, email }
  }

  /** Writes the stored requirement the way the settings use case does, cache included. */
  async function setRequirement(organizationId: string, requireTwoFactor: boolean) {
    await db
      .update(organization)
      .set({ requireTwoFactor })
      .where(eq(organization.id, organizationId))
    invalidateTwoFactorPolicyCache(organizationId)
  }

  async function createOrganization(members: Array<{ userId: string; role: string }>) {
    const id = generateId()
    organizationIds.push(id)
    await db
      .insert(organization)
      .values({ id, name: 'Two-factor fixture', slug: id, createdAt: new Date() })
    for (const entry of members) {
      await db.insert(member).values({ id: generateId(), organizationId: id, ...entry })
    }
    return id
  }

  function request(path: string, body: object, cookie?: string) {
    return new Request(`http://localhost:3000/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        'user-agent': 'Two-factor fixture',
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    })
  }

  /** Folds a response's cookies into a request cookie header, dropping cleared ones. */
  function cookieHeader(response: Response, previous = '') {
    const cookies = new Map<string, string>()
    for (const value of [...previous.split('; '), ...response.headers.getSetCookie()]) {
      const pair = value.split(';')[0] ?? ''
      const separator = pair.indexOf('=')
      if (separator <= 0) continue
      const name = pair.slice(0, separator)
      const cookieValue = pair.slice(separator + 1)
      if (cookieValue) cookies.set(name, cookieValue)
      else cookies.delete(name)
    }
    return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }

  /** Whether any response cookie still carries a usable session token or cached session. */
  function leaksSession(response: Response) {
    return response.headers.getSetCookie().some((value) => {
      const [pair = ''] = value.split(';')
      const [name = '', cookieValue = ''] = pair.split('=')
      return /session_(token|data)$/.test(name) && cookieValue.length > 0
    })
  }

  async function trustedDeviceCount(userId: string) {
    const [row] = await db
      .select({ total: count() })
      .from(verification)
      .where(and(eq(verification.value, userId), like(verification.identifier, 'trust-device-%')))
    return row?.total ?? 0
  }

  async function auditActions(userId: string) {
    const rows = await db
      .select({ action: auditLog.action, metadata: auditLog.metadata })
      .from(auditLog)
      .where(eq(auditLog.resourceId, userId))
    return rows
  }

  async function sessionCount(userId: string) {
    const [row] = await db
      .select({ total: count() })
      .from(session)
      .where(eq(session.userId, userId))
    return row?.total ?? 0
  }

  function currentCode(totpURI: string) {
    const encoded = new URL(totpURI).searchParams.get('secret')
    if (!encoded) throw new Error('TOTP URI has no secret')
    const secret = new TextDecoder().decode(base32.decode(encoded))
    return createOTP(secret, { digits: 6, period: 30 }).totp()
  }

  async function signInWithPassword(email: string) {
    const response = await auth.handler(request('/sign-in/email', { email, password }))
    return { response, cookie: cookieHeader(response) }
  }

  /** Enrolls through the real settings flow: password sign-in, enable, prove the first code. */
  async function enroll(email: string) {
    const { cookie } = await signInWithPassword(email)
    const enabled = await auth.handler(request('/two-factor/enable', { password }, cookie))
    expect(enabled.status).toBe(200)
    const { totpURI, backupCodes } = (await enabled.json()) as {
      totpURI: string
      backupCodes: string[]
    }
    const verified = await auth.handler(
      request('/two-factor/verify-totp', { code: await currentCode(totpURI) }, cookie)
    )
    expect(verified.status).toBe(200)
    return { totpURI, backupCodes, cookie: cookieHeader(verified, cookie) }
  }

  it('challenges a password sign-in and signs in only after the authenticator code', async () => {
    const fixture = await createUser()
    const { totpURI } = await enroll(fixture.email)
    await db.delete(session).where(eq(session.userId, fixture.id))

    const { response, cookie } = await signInWithPassword(fixture.email)
    expect(leaksSession(response)).toBe(false)
    expect(await response.json()).toMatchObject({ twoFactorRedirect: true })
    expect(await sessionCount(fixture.id)).toBe(0)

    const wrong = await auth.handler(request('/two-factor/verify-totp', { code: '000000' }, cookie))
    expect(wrong.status).toBe(401)
    expect(await sessionCount(fixture.id)).toBe(0)

    const right = await auth.handler(
      request('/two-factor/verify-totp', { code: await currentCode(totpURI) }, cookie)
    )
    expect(right.status).toBe(200)
    expect(await sessionCount(fixture.id)).toBe(1)
  })

  it('challenges an email-code sign-in instead of letting it skip the second factor', async () => {
    const fixture = await createUser()
    await enroll(fixture.email)
    await db.delete(session).where(eq(session.userId, fixture.id))

    const otp = await auth.api.createVerificationOTP({
      body: { email: fixture.email, type: 'sign-in' },
    })
    const response = await auth.handler(
      request('/sign-in/email-otp', { email: fixture.email, otp })
    )

    expect(response.status).toBe(200)
    expect(leaksSession(response)).toBe(false)
    expect(await response.json()).toMatchObject({ twoFactorRedirect: true })
    expect(await sessionCount(fixture.id)).toBe(0)
    expect(cookieHeader(response)).toContain('two_factor')
  })

  it('sends a redirecting sign-in to the two-factor page instead of signing in', async () => {
    const fixture = await createUser()
    const { cookie } = await enroll(fixture.email)
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, fixture.id))
    /** Signed out in the browser that then follows the link, which keeps its second factor. */
    const signedOut = await auth.handler(request('/sign-out', {}, cookie))
    const token = await createEmailVerificationToken(
      process.env.BETTER_AUTH_SECRET ?? '',
      fixture.email
    )

    const response = await auth.handler(
      new Request(
        `http://localhost:3000/api/auth/verify-email?token=${token}&callbackURL=%2Fworkspace%3Ftab%3D1`,
        { headers: { origin: 'http://localhost:3000', cookie: cookieHeader(signedOut, cookie) } }
      )
    )

    expect(response.status).toBe(302)
    expect(leaksSession(response)).toBe(false)
    const location = new URL(response.headers.get('location') ?? '', 'http://localhost:3000')
    expect(location.pathname).toBe('/two-factor')
    expect(location.searchParams.get('callbackUrl')).toBe('/workspace?tab=1')
    expect(cookieHeader(response)).toContain('two_factor')
    expect(await sessionCount(fixture.id)).toBe(0)
  })

  it('keeps a signed-in session that email verification re-issues', async () => {
    const fixture = await createUser()
    const { cookie } = await enroll(fixture.email)
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, fixture.id))
    const before = await sessionCount(fixture.id)
    const token = await createEmailVerificationToken(
      process.env.BETTER_AUTH_SECRET ?? '',
      fixture.email
    )

    const response = await auth.handler(
      new Request(`http://localhost:3000/api/auth/verify-email?token=${token}`, {
        headers: { origin: 'http://localhost:3000', cookie },
      })
    )

    expect(response.status).toBe(200)
    expect(await sessionCount(fixture.id)).toBe(before)
    expect(cookieHeader(response)).not.toContain('two_factor')
  })

  it('refuses a session for an enrolled user from an endpoint it does not recognize', async () => {
    const fixture = await createUser()
    await enroll(fixture.email)
    const now = new Date()
    const candidate = {
      id: generateId(),
      token: generateId(),
      userId: fixture.id,
      expiresAt: new Date(now.getTime() + 60_000),
      createdAt: now,
      updatedAt: now,
    }

    await expect(
      prepareSessionForCreation(candidate, { path: '/sign-in/some-new-method' })
    ).rejects.toMatchObject({ body: { code: 'TWO_FACTOR_REQUIRED' } })
    await expect(
      prepareSessionForCreation(candidate, { path: '/two-factor/verify-totp' })
    ).resolves.toBeDefined()
  })

  it('makes a member of a requiring organization enroll before any session exists', async () => {
    const fixture = await createUser()
    const organizationId = await createOrganization([{ userId: fixture.id, role: 'member' }])
    await setRequirement(organizationId, true)

    emailTemplatesMockFns.mockRenderTwoFactorChangedEmail.mockClear()
    const { response, cookie } = await signInWithPassword(fixture.email)
    expect(await response.json()).toMatchObject({
      twoFactorRedirect: true,
      twoFactorSetupRequired: true,
    })
    expect(await sessionCount(fixture.id)).toBe(0)

    const setup = await auth.handler(request('/two-factor/setup', {}, cookie))
    expect(setup.status).toBe(200)
    const { totpURI, backupCodes } = (await setup.json()) as {
      totpURI: string
      backupCodes: string[]
    }

    const backup = await auth.handler(
      request('/two-factor/verify-backup-code', { code: backupCodes[0] }, cookie)
    )
    expect(backup.status).toBe(400)
    expect(await sessionCount(fixture.id)).toBe(0)

    const verified = await auth.handler(
      request('/two-factor/verify-totp', { code: await currentCode(totpURI) }, cookie)
    )
    expect(verified.status).toBe(200)
    expect(await sessionCount(fixture.id)).toBe(1)
    expect(
      emailTemplatesMockFns.mockRenderTwoFactorChangedEmail.mock.calls.map((call) => call[1])
    ).toEqual(['enabled'])
    const [row] = await db
      .select({ enabled: user.twoFactorEnabled })
      .from(user)
      .where(eq(user.id, fixture.id))
    expect(row?.enabled).toBe(true)
  })

  it('challenges enrollment at sign-in even while this instance caches the requirement as off', async () => {
    const fixture = await createUser()
    const organizationId = await createOrganization([{ userId: fixture.id, role: 'member' }])
    /** Another instance turned it on: this process still caches "not required" for the TTL. */
    expect(await isTwoFactorRequiredForOrganization(organizationId)).toBe(false)
    await db
      .update(organization)
      .set({ requireTwoFactor: true })
      .where(eq(organization.id, organizationId))
    expect(await isTwoFactorRequiredForOrganization(organizationId)).toBe(false)

    const { response } = await signInWithPassword(fixture.email)

    expect(await response.json()).toMatchObject({ twoFactorSetupRequired: true })
    expect(await sessionCount(fixture.id)).toBe(0)
  })

  it('never lets a first factor alone replace an existing enrollment', async () => {
    const fixture = await createUser()
    await enroll(fixture.email)
    await db.delete(session).where(eq(session.userId, fixture.id))
    const [before] = await db
      .select({ secret: twoFactor.secret })
      .from(twoFactor)
      .where(eq(twoFactor.userId, fixture.id))

    const { cookie } = await signInWithPassword(fixture.email)
    const setup = await auth.handler(request('/two-factor/setup', {}, cookie))

    expect(setup.status).toBe(400)
    const [after] = await db
      .select({ secret: twoFactor.secret })
      .from(twoFactor)
      .where(eq(twoFactor.userId, fixture.id))
    expect(after?.secret).toBe(before?.secret)
  })

  it('needs a current code to turn two-factor off, and refuses while the organization requires it', async () => {
    const fixture = await createUser()
    const { totpURI, cookie } = await enroll(fixture.email)

    const withoutCode = await auth.handler(request('/two-factor/disable', { password }, cookie))
    expect(withoutCode.status).toBe(401)

    const organizationId = await createOrganization([{ userId: fixture.id, role: 'member' }])
    await setRequirement(organizationId, true)
    const whileRequired = await auth.handler(
      request('/two-factor/disable', { password, code: await currentCode(totpURI) }, cookie)
    )
    expect(whileRequired.status).toBe(403)
    expect(await whileRequired.json()).toMatchObject({
      code: 'TWO_FACTOR_REQUIRED_BY_ORGANIZATION',
    })

    await setRequirement(organizationId, false)
    const allowed = await auth.handler(
      request('/two-factor/disable', { password, code: await currentCode(totpURI) }, cookie)
    )
    expect(allowed.status).toBe(200)
    const [row] = await db
      .select({ enabled: user.twoFactorEnabled })
      .from(user)
      .where(eq(user.id, fixture.id))
    expect(row?.enabled).toBe(false)
  })

  it('lets a signed-in session test codes only while an enrollment is being proven', async () => {
    const fixture = await createUser()
    const { totpURI, backupCodes, cookie } = await enroll(fixture.email)

    const totp = await auth.handler(
      request('/two-factor/verify-totp', { code: await currentCode(totpURI) }, cookie)
    )
    expect(totp.status).toBe(400)
    const backup = await auth.handler(
      request('/two-factor/verify-backup-code', { code: backupCodes[0] }, cookie)
    )
    expect(backup.status).toBe(400)
  })

  it('needs a recent sign-in before a passwordless account turns two-factor on', async () => {
    const fixture = await createUser()
    await db.delete(account).where(eq(account.userId, fixture.id))
    const otp = await auth.api.createVerificationOTP({
      body: { email: fixture.email, type: 'sign-in' },
    })
    const signIn = await auth.handler(request('/sign-in/email-otp', { email: fixture.email, otp }))
    expect(signIn.status).toBe(200)
    /** Without the cached-session cookie, so the session's age is read from the database. */
    const cookie = cookieHeader(signIn)
      .split('; ')
      .filter((entry) => !entry.includes('session_data'))
      .join('; ')

    await db
      .update(session)
      .set({ createdAt: new Date(Date.now() - 60 * 60 * 1000) })
      .where(eq(session.userId, fixture.id))
    const stale = await auth.handler(request('/two-factor/enable', {}, cookie))
    expect(stale.status).toBe(403)
    expect(await stale.json()).toMatchObject({ code: 'SESSION_NOT_FRESH' })

    await db.update(session).set({ createdAt: new Date() }).where(eq(session.userId, fixture.id))
    const fresh = await auth.handler(request('/two-factor/enable', {}, cookie))
    expect(fresh.status).toBe(200)
  })

  it('keeps a replacement authenticator unverified until it proves a code', async () => {
    const fixture = await createUser()
    const { totpURI, cookie } = await enroll(fixture.email)

    const replaced = await auth.handler(
      request('/two-factor/enable', { password, code: await currentCode(totpURI) }, cookie)
    )
    expect(replaced.status).toBe(200)
    const next = (await replaced.json()) as { totpURI: string }
    const [pending] = await db
      .select({ verified: twoFactor.verified })
      .from(twoFactor)
      .where(eq(twoFactor.userId, fixture.id))
    expect(pending?.verified).toBe(false)

    const confirmed = await auth.handler(
      request('/two-factor/verify-totp', { code: await currentCode(next.totpURI) }, cookie)
    )
    expect(confirmed.status).toBe(200)
    const [proven] = await db
      .select({ verified: twoFactor.verified })
      .from(twoFactor)
      .where(eq(twoFactor.userId, fixture.id))
    expect(proven?.verified).toBe(true)
  })

  it('forgets every trusted device when two-factor is turned off', async () => {
    const fixture = await createUser()
    const { totpURI } = await enroll(fixture.email)
    await db.delete(session).where(eq(session.userId, fixture.id))

    /** Two devices, so the plugin's own cleanup of the requesting device cannot pass this alone. */
    async function trustThisDevice() {
      const { cookie: pending } = await signInWithPassword(fixture.email)
      const trusted = await auth.handler(
        request(
          '/two-factor/verify-totp',
          { code: await currentCode(totpURI), trustDevice: true },
          pending
        )
      )
      expect(trusted.status).toBe(200)
      return cookieHeader(trusted, pending)
    }
    await trustThisDevice()
    const signedIn = await trustThisDevice()
    expect(await trustedDeviceCount(fixture.id)).toBe(2)

    const disabled = await auth.handler(
      request('/two-factor/disable', { password, code: await currentCode(totpURI) }, signedIn)
    )
    expect(disabled.status).toBe(200)
    expect(await trustedDeviceCount(fixture.id)).toBe(0)
  })

  it('audits a challenged sign-in only once the second factor is proven', async () => {
    const fixture = await createUser()
    const { totpURI } = await enroll(fixture.email)
    await db.delete(session).where(eq(session.userId, fixture.id))
    await db.delete(auditLog).where(eq(auditLog.resourceId, fixture.id))

    const { cookie } = await signInWithPassword(fixture.email)
    await expect
      .poll(async () => (await auditActions(fixture.id)).map((row) => row.action))
      .toContain('auth.second_factor_required')
    await auth.handler(request('/two-factor/verify-totp', { code: '000000' }, cookie))
    await expect
      .poll(async () => (await auditActions(fixture.id)).map((row) => row.action))
      .toContain('auth.login_failed')
    expect((await auditActions(fixture.id)).map((row) => row.action)).not.toContain(
      'auth.login_succeeded'
    )

    await auth.handler(
      request('/two-factor/verify-totp', { code: await currentCode(totpURI) }, cookie)
    )
    await expect
      .poll(async () =>
        (await auditActions(fixture.id))
          .filter((row) => row.action === 'auth.login_succeeded')
          .map((row) => (row.metadata as { authenticationMethod?: string }).authenticationMethod)
      )
      .toEqual(['two_factor'])
  })

  it('shows how many members lack two-factor to owners and admins only', async () => {
    const owner = await createUser()
    const teammate = await createUser()
    const organizationId = await createOrganization([
      { userId: owner.id, role: 'owner' },
      { userId: teammate.id, role: 'member' },
    ])
    async function readAs(userId: string, email: string) {
      await signInWithPassword(email)
      const [row] = await db
        .select({ id: session.id })
        .from(session)
        .where(eq(session.userId, userId))
        .limit(1)
      if (!row) throw new Error('session missing')
      return readOrganizationTwoFactorPolicy.execute({
        principal: { kind: 'session', userId, sessionId: row.id },
        input: { organizationId },
      })
    }

    expect((await readAs(teammate.id, teammate.email)).membersWithoutTwoFactor).toBeNull()
    expect((await readAs(owner.id, owner.email)).membersWithoutTwoFactor).toBe(2)
  })

  it('emails the owner when their second factor is turned on, changed, turned off or reset', async () => {
    const fixture = await createUser()
    const operator = await createUser()
    const renderChange = emailTemplatesMockFns.mockRenderTwoFactorChangedEmail
    renderChange.mockClear()
    emailMailerMockFns.mockSendEmail.mockClear()

    const { totpURI, cookie } = await enroll(fixture.email)
    const replaced = await auth.handler(
      request('/two-factor/enable', { password, code: await currentCode(totpURI) }, cookie)
    )
    const next = (await replaced.json()) as { totpURI: string }
    await auth.handler(
      request('/two-factor/verify-totp', { code: await currentCode(next.totpURI) }, cookie)
    )
    await auth.handler(
      request('/two-factor/disable', { password, code: await currentCode(next.totpURI) }, cookie)
    )
    await db.update(user).set({ role: 'admin' }).where(eq(user.id, operator.id))
    const { cookie: adminCookie } = await signInWithPassword(operator.email)
    await auth.handler(request('/admin/reset-two-factor', { userId: fixture.id }, adminCookie))

    expect(renderChange.mock.calls.map((call) => call[1])).toEqual([
      'enabled',
      'changed',
      'disabled',
      'reset',
    ])
    const recipients = emailMailerMockFns.mockSendEmail.mock.calls.map(
      (call) => (call[0] as { to: string }).to
    )
    expect(recipients).toEqual([fixture.email, fixture.email, fixture.email, fixture.email])
  })

  it('ends an unenrolled member’s sessions and OAuth grants once their organization requires it', async () => {
    const fixture = await createUser()
    const organizationId = await createOrganization([{ userId: fixture.id, role: 'member' }])
    await signInWithPassword(fixture.email)
    const { cookie } = await signInWithPassword(fixture.email)
    expect(await sessionCount(fixture.id)).toBe(2)
    const [current] = await db
      .select({ id: session.id })
      .from(session)
      .where(eq(session.userId, fixture.id))
      .limit(1)
    if (!current) throw new Error('session missing')
    const clientId = generateId()
    const now = new Date()
    await db.insert(oauthClient).values({
      id: clientId,
      clientId,
      name: 'Two-factor sweep fixture',
      public: true,
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: ['http://127.0.0.1/callback'],
    })
    try {
      await db.insert(oauthTokenFamily).values({
        id: generateId(),
        clientId,
        userId: fixture.id,
        sessionId: current.id,
        createdAt: now,
        expiresAt: new Date(now.getTime() + 86_400_000),
      })
      await setRequirement(organizationId, true)

      const swept = await enforceTwoFactorRequirement(
        await auth.api.getSession({ headers: new Headers({ cookie }) })
      )

      expect(swept).toBeNull()
      expect(await sessionCount(fixture.id)).toBe(0)
      const [grants] = await db
        .select({ total: count() })
        .from(oauthTokenFamily)
        .where(eq(oauthTokenFamily.userId, fixture.id))
      expect(grants?.total).toBe(0)
    } finally {
      await db.delete(oauthClient).where(eq(oauthClient.id, clientId))
    }
  })

  it('keeps a handed-over desktop session from counting as a fresh sign-in', async () => {
    const fixture = await createUser()
    await signInWithPassword(fixture.email)
    const [browserSession] = await db
      .select({ id: session.id })
      .from(session)
      .where(eq(session.userId, fixture.id))
    await db.delete(account).where(eq(account.userId, fixture.id))
    const signedInLongAgo = new Date(Date.now() - 60 * 60 * 1000)

    const token = await createDesktopHandoffToken({
      userId: fixture.id,
      sessionId: browserSession.id,
      createdAt: signedInLongAgo,
    })
    const redeemed = await auth.handler(request('/one-time-token/verify', { token }))
    expect(redeemed.status).toBe(200)
    await expect
      .poll(async () => await auditActions(fixture.id))
      .toMatchObject([
        {
          action: 'auth.login_succeeded',
          metadata: { authenticationMethod: 'email_password' },
        },
        {
          action: 'auth.login_succeeded',
          metadata: { authenticationMethod: 'desktop_handoff' },
        },
      ])
    const desktopCookie = cookieHeader(redeemed)
      .split('; ')
      .filter((entry) => !entry.includes('session_data'))
      .join('; ')
    const enable = await auth.handler(request('/two-factor/enable', {}, desktopCookie))

    expect(enable.status).toBe(403)
    expect(await enable.json()).toMatchObject({ code: 'SESSION_NOT_FRESH' })
  })

  it('audits the lockout when repeated wrong sign-in codes lock the account', async () => {
    const fixture = await createUser()
    await enroll(fixture.email)
    await db.delete(session).where(eq(session.userId, fixture.id))
    await db.delete(auditLog).where(eq(auditLog.resourceId, fixture.id))

    for (let challenge = 0; challenge < 2; challenge++) {
      const { cookie } = await signInWithPassword(fixture.email)
      for (let attempt = 0; attempt < 5; attempt++) {
        await auth.handler(request('/two-factor/verify-totp', { code: '000000' }, cookie))
      }
    }

    const { cookie } = await signInWithPassword(fixture.email)
    const afterLock = await auth.handler(
      request('/two-factor/verify-totp', { code: '000000' }, cookie)
    )
    expect(afterLock.status).toBe(429)
    await expect
      .poll(async () => (await auditActions(fixture.id)).map((row) => row.action))
      .toContain('auth.two_factor_locked')
    expect(
      (await auditActions(fixture.id)).filter((row) => row.action === 'auth.two_factor_locked')
    ).toHaveLength(1)
  })

  it('signs an administrator-reset member out of cached sessions as well', async () => {
    const fixture = await createUser()
    const operator = await createUser()
    await createOrganization([{ userId: fixture.id, role: 'member' }])
    const { cookie } = await enroll(fixture.email)
    expect(await auth.api.getSession({ headers: new Headers({ cookie }) })).not.toBeNull()
    await db.update(user).set({ role: 'admin' }).where(eq(user.id, operator.id))
    const { cookie: adminCookie } = await signInWithPassword(operator.email)

    const reset = await auth.handler(
      request('/admin/reset-two-factor', { userId: fixture.id }, adminCookie)
    )

    expect(reset.status).toBe(200)
    expect(await sessionCount(fixture.id)).toBe(0)
    expect(await auth.api.getSession({ headers: new Headers({ cookie }) })).toBeNull()
  })

  it('lets only a platform administrator reset someone else’s two-factor', async () => {
    const fixture = await createUser()
    const operator = await createUser()
    await enroll(fixture.email)
    const { cookie: operatorCookie } = await signInWithPassword(operator.email)

    const refused = await auth.handler(
      request('/admin/reset-two-factor', { userId: fixture.id }, operatorCookie)
    )
    expect(refused.status).toBe(403)

    await db.update(user).set({ role: 'admin' }).where(eq(user.id, operator.id))
    await db.delete(session).where(eq(session.userId, operator.id))
    const { cookie: adminCookie } = await signInWithPassword(operator.email)
    const reset = await auth.handler(
      request('/admin/reset-two-factor', { userId: fixture.id }, adminCookie)
    )

    expect(reset.status).toBe(200)
    const [row] = await db
      .select({ enabled: user.twoFactorEnabled })
      .from(user)
      .where(eq(user.id, fixture.id))
    expect(row?.enabled).toBe(false)
    expect(await sessionCount(fixture.id)).toBe(0)
    const [enrollment] = await db
      .select({ total: count() })
      .from(twoFactor)
      .where(eq(twoFactor.userId, fixture.id))
    expect(enrollment?.total).toBe(0)
  })

  it('signs out unenrolled members when required, and refuses an admin without two-factor', async () => {
    const admin = await createUser()
    const teammate = await createUser()
    const organizationId = await createOrganization([
      { userId: admin.id, role: 'owner' },
      { userId: teammate.id, role: 'member' },
    ])
    await signInWithPassword(admin.email)
    await signInWithPassword(teammate.email)
    const [adminSession] = await db
      .select({ id: session.id })
      .from(session)
      .where(eq(session.userId, admin.id))
      .limit(1)
    if (!adminSession) throw new Error('admin session missing')
    const principal = { kind: 'session' as const, userId: admin.id, sessionId: adminSession.id }

    await expect(
      setOrganizationTwoFactorPolicy.execute({
        principal,
        input: { organizationId, requireTwoFactor: true },
      })
    ).rejects.toMatchObject({ code: 'conflict' })

    await db.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, admin.id))
    const result = await setOrganizationTwoFactorPolicy.execute({
      principal,
      input: { organizationId, requireTwoFactor: true },
    })

    expect(result).toMatchObject({
      requireTwoFactor: true,
      isEnforced: true,
      membersWithoutTwoFactor: 1,
    })
    expect(await sessionCount(teammate.id)).toBe(0)
    expect(await sessionCount(admin.id)).toBeGreaterThan(0)
  })
})
