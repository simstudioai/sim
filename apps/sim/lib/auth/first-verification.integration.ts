import { db } from '@sim/db'
import {
  apiKey,
  auditLog,
  oauthTokenFamily,
  permissions,
  session,
  twoFactor,
  user,
  verification,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sha256Base64Url } from '@sim/security/hash'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId, generateShortId } from '@sim/utils/id'
import { and, eq, inArray, like, or } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { TWO_FACTOR_ISSUER } from '@/lib/auth/constants'
import {
  firstVerificationHarness,
  holdTable,
  OTHER_PASSWORD,
  PASSWORD,
  waitForLockWaits,
} from '@/lib/auth/first-verification.test-helpers'
import { mintEnrollment } from '@/lib/auth/two-factor/codes'

const { requestHeaders, chatKeys } = vi.hoisted(() => {
  Object.assign(process.env, {
    EMAIL_VERIFICATION_ENABLED: 'true',
    GOOGLE_CLIENT_ID: 'google-client',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    MICROSOFT_CLIENT_ID: 'microsoft-client',
    MICROSOFT_CLIENT_SECRET: 'microsoft-secret',
    SSO_ENABLED: 'true',
    TRUSTED_ORIGINS: 'https://idp.first-verification.test',
  })
  return {
    requestHeaders: { current: new Headers() },
    /** Chat API keys live with the agent service, which this suite does not run. */
    chatKeys: { list: vi.fn(), generate: vi.fn(), remove: vi.fn() },
  }
})

vi.mock('next/headers', () => ({
  headers: async () => requestHeaders.current,
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)
vi.mock('@/lib/mothership/server/api-keys', () => ({
  CopilotApiKeyError: class extends Error {},
  listCopilotApiKeys: chatKeys.list,
  generateCopilotApiKey: chatKeys.generate,
  deleteCopilotApiKey: chatKeys.remove,
}))

/**
 * The first verification of an account's email, on a deployment that verifies email. `earlier` is a
 * browser that used the account before, `owner` the one that proves the address.
 */
describe('the first verification of an account email', () => {
  const h = firstVerificationHarness()
  const { browser, newEmail, accessOf, authorizeAccess, passwordWorks, userIdOf, vouched } = h
  const sso = h.ssoProviderId

  let auth: typeof import('@/lib/auth/auth').auth
  let performCreatePersonalApiKey: typeof import('@/lib/api-key/orchestration').performCreatePersonalApiKey
  let approveTerminalLogin: typeof import('@/app/api/cli/auth/approve/route').POST
  let createKey: typeof import('@/app/api/users/me/api-keys/route').POST
  let createWorkspaceKey: typeof import('@/app/api/workspaces/[id]/api-keys/route').POST
  let generateChatKey: typeof import('@/app/api/copilot/api-keys/generate/route').POST
  let pollTerminalLogin: typeof import('@/app/api/cli/auth/poll/route').POST

  /** Loaded once the mail provider answers: whether email is verified is decided at load. */
  beforeAll(async () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    ;({ auth } = await import('@/lib/auth/auth'))
    ;({ performCreatePersonalApiKey } = await import('@/lib/api-key/orchestration'))
    ;({ POST: approveTerminalLogin } = await import('@/app/api/cli/auth/approve/route'))
    ;({ POST: pollTerminalLogin } = await import('@/app/api/cli/auth/poll/route'))
    ;({ POST: createKey } = await import('@/app/api/users/me/api-keys/route'))
    ;({ POST: createWorkspaceKey } = await import('@/app/api/workspaces/[id]/api-keys/route'))
    ;({ POST: generateChatKey } = await import('@/app/api/copilot/api-keys/generate/route'))
    await h.setUp(auth)
  }, 90_000)
  beforeEach(() => {
    h.resetMail()
    chatKeys.list.mockReset().mockResolvedValue([{ id: 'chat-key-from-before' }])
    chatKeys.generate.mockReset().mockResolvedValue({ id: 'chat-key-new', apiKey: 'chat-key' })
    chatKeys.remove.mockReset().mockResolvedValue(undefined)
  })
  const workspaceIds: string[] = []
  afterEach(async () => {
    if (workspaceIds.length) {
      await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds.splice(0)))
    }
    await h.removeAccounts()
  })
  afterAll(h.tearDown)

  /** Turns on a second factor for the account, as its holder could, and returns the backup codes. */
  async function enrollTwoFactor(userId: string, email: string) {
    const enrollment = await mintEnrollment({
      key: (await auth.$context).secretConfig,
      issuer: TWO_FACTOR_ISSUER,
      accountName: email,
    })
    await db
      .insert(twoFactor)
      .values({ id: generateId(), userId, verified: true, ...enrollment.stored })
    await db.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, userId))
    return enrollment.backupCodes
  }

  it.each([
    ['Google', 'google'],
    ['Microsoft', 'microsoft'],
    ['single sign-on', sso],
  ])(
    'ends what another browser opened when a %s sign-in proves the address',
    async (_, provider) => {
      const email = newEmail()
      const earlier = browser()
      const unconfirmed = { sub: generateId(), email }
      await earlier.signInWith('microsoft', unconfirmed)
      const { id } = await earlier.session()
      await authorizeAccess(id)
      const impersonating = generateId()
      await db.insert(session).values({
        id: impersonating,
        token: impersonating,
        userId: id,
        impersonatedBy: generateId(),
        expiresAt: new Date(Date.now() + 3_600_000),
        createdAt: new Date(),
        updatedAt: new Date(),
      })

      const owner = browser()
      const confirmed = { sub: generateId(), email, ...vouched[provider] }
      await owner.signInWith(provider, confirmed)

      expect(await owner.session()).toMatchObject({ id, emailVerified: true })
      expect(await earlier.session()).toBeNull()
      expect(await db.$count(session, eq(session.userId, id))).toBe(1)
      expect(await accessOf(id)).toEqual({ methods: [provider], apiKeys: 0, grants: 0 })
      expect(chatKeys.remove).toHaveBeenCalledWith(id, 'chat-key-from-before')
      await earlier.signInWith('microsoft', unconfirmed)
      expect(await earlier.session()).toBeNull()
      await owner.send('/sign-out', {})
      await owner.signInWith(provider, confirmed)
      expect(await owner.session()).toMatchObject({ id })
    }
  )

  it.each([
    ['Google', 'google'],
    ['single sign-on', sso],
  ])(
    'keeps what a browser signed out of when its own %s sign-in proves the address',
    async (_, provider) => {
      const email = newEmail()
      const owner = browser()
      await owner.signInWith('microsoft', { sub: generateId(), email })
      const { id } = await owner.session()
      await authorizeAccess(id)
      await owner.send('/sign-out', {})

      await owner.signInWith(provider, { sub: generateId(), email, ...vouched[provider] })

      expect(await owner.session()).toMatchObject({ id, emailVerified: true })
      expect(await accessOf(id)).toEqual({
        methods: ['microsoft', provider].sort(),
        apiKeys: 1,
        grants: 1,
      })
    }
  )

  it('keeps API keys where the deployment does not verify email', async () => {
    const email = newEmail()
    await browser().signUp(email, PASSWORD)
    const id = await userIdOf(email)
    await authorizeAccess(id)
    emailMailerMockFns.mockHasEmailService.mockReturnValue(false)

    await browser().signInWith('google', { sub: generateId(), email, ...vouched.google })

    expect(await accessOf(id)).toEqual({ methods: ['google'], apiKeys: 1, grants: 0 })
  })

  it('changes nothing for an account whose email was already verified', async () => {
    const email = newEmail()
    const owner = browser()
    await owner.signUp(email, PASSWORD)
    await owner.enterCode(email)
    const { id } = await owner.session()
    await authorizeAccess(id)

    const elsewhere = browser()
    await elsewhere.signInWith('google', { sub: generateId(), email, ...vouched.google })
    expect((await browser().enterCode(email)).status).toBe(200)

    expect(await elsewhere.session()).toMatchObject({ id })
    expect(await owner.session()).toMatchObject({ id })
    expect(await accessOf(id)).toEqual({
      methods: ['credential', 'google'],
      apiKeys: 1,
      grants: 1,
    })
    expect(await passwordWorks(email, PASSWORD)).toBe(true)
    const before = elsewhere.cookieNames()
    await elsewhere.send('/sign-out', {})
    expect(elsewhere.cookieNames().filter((name) => !before.includes(name))).toEqual([])
  })

  it('keeps the password of the sign-up that enters its code, also after signing up again', async () => {
    const email = newEmail()
    const owner = browser()
    await owner.signUp(email, PASSWORD)
    await owner.signUp(email, OTHER_PASSWORD)

    const entered = await owner.enterCode(email)
    expect(entered.status).toBe(200)
    expect(await entered.json()).not.toHaveProperty('newPasswordNeeded')
    expect(await owner.session()).toMatchObject({ email, emailVerified: true })
    expect(await passwordWorks(email, PASSWORD)).toBe(true)
  })

  it('keeps the password of a sign-up whose browser then had provider sign-ins go wrong', async () => {
    const email = newEmail()
    const owner = browser()
    await owner.signUp(email, PASSWORD)
    for (let attempt = 0; attempt < 12; attempt++) {
      await owner.send(`/callback/microsoft?error=access_denied&state=${generateId()}`)
      await owner.signInWith('microsoft', { sub: generateId(), email })
    }
    expect(await owner.session()).toBeNull()

    const entered = await owner.enterCode(email)
    expect(entered.status).toBe(200)
    expect(await entered.json()).not.toHaveProperty('newPasswordNeeded')
    expect(await passwordWorks(email, PASSWORD)).toBe(true)
  })

  it('keeps the password of someone who signs in on a second device and enters the code there', async () => {
    const email = newEmail()
    await browser().signUp(email, PASSWORD)
    const secondDevice = browser()
    expect((await secondDevice.signIn(email, PASSWORD)).status).toBe(403)

    expect((await secondDevice.enterCode(email)).status).toBe(200)
    expect(await secondDevice.session()).toMatchObject({ email, emailVerified: true })
    expect(await passwordWorks(email, PASSWORD)).toBe(true)
  })

  it('removes a password set in another browser, whose sign-up looks the same, and says so', async () => {
    const email = newEmail()
    const earlier = browser()
    const owner = browser()
    await earlier.signUp(email, PASSWORD)
    await owner.signUp(email, OTHER_PASSWORD)
    expect(owner.cookieNames()).toEqual(earlier.cookieNames())

    const entered = await owner.enterCode(email)
    expect(entered.status).toBe(200)
    expect(await entered.json()).toMatchObject({ newPasswordNeeded: true })
    expect(await owner.session()).toMatchObject({ email, emailVerified: true })
    expect(await passwordWorks(email, PASSWORD)).toBe(false)
  })

  it('does not hold a password the browser got wrong', async () => {
    const email = newEmail()
    await browser().signUp(email, PASSWORD)
    const owner = browser()
    expect((await owner.signIn(email, OTHER_PASSWORD)).status).toBe(401)

    expect((await owner.enterCode(email)).status).toBe(200)
    expect(await passwordWorks(email, PASSWORD)).toBe(false)
  })

  it('does not hold a password the browser last used over a day ago, whatever it signed in to since', async () => {
    const hour = 60 * 60 * 1000
    const now = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: now - 26 * hour })
    try {
      const email = newEmail()
      const owner = browser()
      await owner.signUp(email, PASSWORD)
      vi.setSystemTime(now - 13 * hour)
      const recentEmail = newEmail()
      await owner.signUp(recentEmail, PASSWORD)
      vi.setSystemTime(now)

      expect(await (await owner.enterCode(email)).json()).toMatchObject({ newPasswordNeeded: true })
      await owner.send('/sign-out', {})
      expect(await (await owner.enterCode(recentEmail)).json()).not.toHaveProperty(
        'newPasswordNeeded'
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    ['is open', false],
    ['was just signed out of', true],
  ])('does not count an impersonation that %s as holding the account', async (_, signedOut) => {
    const email = newEmail()
    const administrator = browser()
    await administrator.signInWith('microsoft', { sub: generateId(), email })
    const { id } = await administrator.session()
    const [impersonation] = await db
      .update(session)
      .set({ impersonatedBy: generateId() })
      .where(eq(session.userId, id))
      .returning({ id: session.id })
    if (signedOut) await administrator.send('/sign-out', {})

    expect((await administrator.enterCode(email)).status).toBe(200)

    expect(await db.$count(session, eq(session.id, impersonation.id))).toBe(0)
    expect((await accessOf(id)).methods).toEqual([])
  })

  it.each([
    ['is signed in to another account', 'other'],
    ['has a session on the account that has expired', 'expired'],
  ])('does not count a browser that %s as holding the account', async (_, kind) => {
    const email = newEmail()
    const earlier = browser()
    await earlier.signInWith('microsoft', { sub: generateId(), email })
    const { id } = await earlier.session()
    const owner = kind === 'expired' ? earlier : browser()
    if (kind === 'expired') {
      await db
        .update(session)
        .set({ expiresAt: new Date(Date.now() - 60_000) })
        .where(eq(session.userId, id))
    } else {
      const otherEmail = newEmail()
      await owner.signUp(otherEmail, PASSWORD)
      await owner.enterCode(otherEmail)
    }

    expect((await owner.enterCode(email)).status).toBe(200)
    expect((await accessOf(id)).methods).toEqual([])
  })

  it('keeps a password set from the mailbox and removes the provider sign-in from before', async () => {
    const email = newEmail()
    const earlier = browser()
    await earlier.signInWith('microsoft', { sub: generateId(), email })
    const { id } = await earlier.session()
    await auth.api.requestPasswordReset({ body: { email } })
    const token = /reset-password\/([\w-]+)/.exec(h.lastEmailTo(email))?.[1]
    await auth.api.resetPassword({ body: { token, newPassword: PASSWORD } })

    const owner = browser()
    await owner.signIn(email, PASSWORD)
    const entered = await owner.enterCode(email)
    expect(entered.status).toBe(200)
    expect(await entered.json()).not.toHaveProperty('newPasswordNeeded')

    expect((await accessOf(id)).methods).toEqual(['credential'])
    expect(await passwordWorks(email, PASSWORD)).toBe(true)
  })

  it('ends the other sessions, and nothing else, when a signed-in browser enters a code', async () => {
    const email = newEmail()
    const identity = { sub: generateId(), email }
    const elsewhere = browser()
    const owner = browser()
    await elsewhere.signInWith('microsoft', identity)
    await owner.signInWith('microsoft', identity)
    const { id } = await owner.session()
    await authorizeAccess(id)

    expect((await owner.enterCode(email)).status).toBe(200)

    expect(await owner.session()).toMatchObject({ id, emailVerified: true })
    expect(await elsewhere.session()).toBeNull()
    expect(await accessOf(id)).toEqual({ methods: ['microsoft'], apiKeys: 1, grants: 1 })
  })

  describe('a provider sign-in that gets no session until a code is entered', () => {
    /** Creates the account, then has one more sign-in refused, as any sign-in rule may. */
    async function refusedSignIn() {
      const email = newEmail()
      const identity = { sub: generateId(), email }
      await browser().signInWith('microsoft', identity)
      const suspend = (suspendedAt: Date | null) =>
        db.update(user).set({ suspendedAt }).where(eq(user.email, email))
      const refused = browser()
      await suspend(new Date())
      await refused.signInWith('microsoft', identity)
      expect(await refused.session()).toBeNull()
      await suspend(null)
      return { email, identity, refused }
    }

    it('stays when the browser it was refused in enters the code', async () => {
      const { email, identity, refused } = await refusedSignIn()

      expect((await refused.enterCode(email)).status).toBe(200)

      const later = browser()
      await later.signInWith('microsoft', identity)
      expect(await later.session()).toMatchObject({ email, emailVerified: true })
    })

    it('goes when another browser enters the code, which is told to set a password', async () => {
      const { email, identity } = await refusedSignIn()

      const entered = await browser().enterCode(email)
      expect(entered.status).toBe(200)
      expect(await entered.json()).toMatchObject({ newPasswordNeeded: true })

      const later = browser()
      await later.signInWith('microsoft', identity)
      expect(await later.session()).toBeNull()
    })

    it('stays when the browser it was refused in cancels ten sign-ins, then enters the code', async () => {
      const { email, identity, refused } = await refusedSignIn()
      for (let cancelled = 0; cancelled < 10; cancelled++) {
        await refused.send(`/callback/microsoft?error=access_denied&state=${generateId()}`)
      }

      expect((await refused.enterCode(email)).status).toBe(200)

      const later = browser()
      await later.signInWith('microsoft', identity)
      expect(await later.session()).toMatchObject({ email, emailVerified: true })
    })

    it('gets the same cookies as one that matched no account', async () => {
      const { email, refused } = await refusedSignIn()
      const unmatched = browser()
      await unmatched.signInWith('microsoft', { sub: generateId(), email })
      expect(await unmatched.session()).toBeNull()
      expect(unmatched.cookieNames()).toEqual(refused.cookieNames())
    })
  })

  describe('a second factor set up before the address was verified', () => {
    it('is removed with the sign-in it came with, so the owner gets in without its codes', async () => {
      const email = newEmail()
      const identity = { sub: generateId(), email }
      const earlier = browser()
      await earlier.signInWith('microsoft', identity)
      const { id } = await earlier.session()
      await enrollTwoFactor(id, email)
      await db.insert(verification).values({
        id: generateId(),
        identifier: `trust-device-${generateId()}`,
        value: id,
        expiresAt: new Date(Date.now() + 86_400_000),
      })
      expect(await earlier.signInWith('microsoft', identity)).toContain('/two-factor')

      const owner = browser()
      const landed = await owner.signInWith('google', {
        sub: generateId(),
        email,
        ...vouched.google,
      })

      expect(landed).not.toContain('/two-factor')
      expect(await owner.session()).toMatchObject({ id, emailVerified: true })
      expect(await db.$count(twoFactor, eq(twoFactor.userId, id))).toBe(0)
      expect(
        await db.$count(
          verification,
          and(eq(verification.value, id), like(verification.identifier, 'trust-device-%'))
        )
      ).toBe(0)
      await vi.waitFor(async () => {
        const removals = await db.$count(
          auditLog,
          and(eq(auditLog.resourceId, id), eq(auditLog.action, 'auth.two_factor_removed'))
        )
        expect(removals).toBe(1)
      })
      expect((await earlier.send('/two-factor/setup', {})).status).toBe(401)
    })

    it('stays when the browser that proves the address held the account', async () => {
      const email = newEmail()
      const owner = browser()
      await owner.signInWith('microsoft', { sub: generateId(), email })
      const { id } = await owner.session()
      await enrollTwoFactor(id, email)
      await owner.send('/sign-out', {})

      const landed = await owner.signInWith('google', {
        sub: generateId(),
        email,
        ...vouched.google,
      })

      expect(landed).toContain('/two-factor')
      expect(await db.$count(twoFactor, eq(twoFactor.userId, id))).toBe(1)
    })
  })

  describe('API keys asked for by a session', () => {
    it('are not created for a session that has ended', async () => {
      const email = newEmail()
      const earlier = browser()
      await earlier.signInWith('microsoft', { sub: generateId(), email })
      const { id } = await earlier.session()
      const [ended] = await db.select().from(session).where(eq(session.userId, id))
      await db.delete(session).where(eq(session.id, ended.id))

      const result = await performCreatePersonalApiKey({
        userId: id,
        sessionId: ended.id,
        name: 'First verification fixture',
      })

      expect(result).toMatchObject({ success: false, errorCode: 'session_ended' })
      expect(await db.$count(apiKey, eq(apiKey.userId, id))).toBe(0)
    })

    /** A workspace the account administers, which a workspace key needs. */
    async function adminWorkspaceOf(userId: string) {
      const workspaceId = generateId()
      workspaceIds.push(workspaceId)
      await insertWorkspaceFixture(db, {
        id: workspaceId,
        name: 'First verification fixture',
        ownerId: userId,
        billedAccountUserId: userId,
      })
      await db.insert(permissions).values({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: 'admin',
      })
      return workspaceId
    }

    const keysOf = (userId: string, workspaceId: string | null) =>
      db.$count(
        apiKey,
        or(eq(apiKey.userId, userId), workspaceId ? eq(apiKey.workspaceId, workspaceId) : undefined)
      )

    it.each([
      ['personal', false],
      ['workspace', true],
    ])(
      'are not created from %s settings by a session the verification ends meanwhile',
      async (_, inWorkspace) => {
        const email = newEmail()
        const earlier = browser()
        await earlier.signInWith('microsoft', { sub: generateId(), email })
        const { id } = await earlier.session()
        const workspaceId = inWorkspace ? await adminWorkspaceOf(id) : null

        const held = await holdTable(oauthTokenFamily)
        const proving = browser().signInWith('google', {
          sub: generateId(),
          email,
          ...vouched.google,
        })
        let creating: Promise<Response> | undefined
        try {
          await waitForLockWaits(1)
          requestHeaders.current = new Headers({ cookie: earlier.cookieHeader() })
          const path = workspaceId
            ? `/api/workspaces/${workspaceId}/api-keys`
            : '/api/users/me/api-keys'
          const request = new NextRequest(`http://localhost:3000${path}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', cookie: earlier.cookieHeader() },
            body: JSON.stringify({ name: 'First verification fixture' }),
          })
          creating = Promise.resolve(
            workspaceId
              ? createWorkspaceKey(request, { params: Promise.resolve({ id: workspaceId }) })
              : createKey(request, { params: Promise.resolve({}) })
          )
          await waitForLockWaits(2)
        } finally {
          await held.release()
          await proving
        }

        expect((await creating)?.status).toBe(401)
        expect(await keysOf(id, workspaceId)).toBe(0)
      }
    )

    it('are deleted when a Chat API key from settings is made after its session ended', async () => {
      const email = newEmail()
      const earlier = browser()
      await earlier.signInWith('microsoft', { sub: generateId(), email })
      const { id } = await earlier.session()

      const made = createDeferred<void>()
      const answer = createDeferred<void>()
      chatKeys.generate.mockImplementationOnce(async () => {
        made.resolve()
        await answer.promise
        return { id: 'chat-key-new', apiKey: 'chat-key' }
      })
      requestHeaders.current = new Headers({ cookie: earlier.cookieHeader() })
      const creating = generateChatKey(
        new NextRequest('http://localhost:3000/api/copilot/api-keys/generate', {
          method: 'POST',
          headers: { 'content-type': 'application/json', cookie: earlier.cookieHeader() },
          body: JSON.stringify({ name: 'First verification fixture' }),
        }),
        { params: Promise.resolve({}) }
      )
      try {
        await made.promise
        await browser().signInWith('google', { sub: generateId(), email, ...vouched.google })
        expect(chatKeys.remove).toHaveBeenCalledWith(id, 'chat-key-from-before')
      } finally {
        answer.resolve()
      }

      expect((await creating).status).toBe(401)
      expect(chatKeys.remove).toHaveBeenCalledWith(id, 'chat-key-new')
    })

    it.each([
      ['personal key', {}],
      ['workspace key', { bindKeyToWorkspace: true }],
      ['Chat API key', { scope: 'copilot' }],
    ])(
      'mints no %s from a terminal login approved by a session that has since ended',
      async (_, asked) => {
        const email = newEmail()
        const earlier = browser()
        await earlier.signInWith('microsoft', { sub: generateId(), email })
        const { id } = await earlier.session()
        const workspaceId = await adminWorkspaceOf(id)
        const requestId = generateShortId(43)
        const verifier = generateShortId(43)
        const post = (path: string, body: object) =>
          new NextRequest(`http://localhost:3000${path}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              cookie: earlier.cookieHeader(),
              'x-forwarded-for': '203.0.113.10',
            },
            body: JSON.stringify(body),
          })
        requestHeaders.current = new Headers({ cookie: earlier.cookieHeader() })
        const copilot = 'scope' in asked
        const approved = await approveTerminalLogin(
          post('/api/cli/auth/approve', {
            request: requestId,
            challenge: sha256Base64Url(verifier),
            scope: 'platform',
            ...(copilot ? {} : { workspaceId }),
            ...asked,
          }),
          { params: Promise.resolve({}) }
        )
        expect(approved.status).toBe(200)

        await browser().signInWith('google', { sub: generateId(), email, ...vouched.google })
        const polled = await pollTerminalLogin(
          post('/api/cli/auth/poll', { request: requestId, verifier }),
          { params: Promise.resolve({}) }
        )

        expect(polled.status).toBe(401)
        expect(await keysOf(id, workspaceId)).toBe(0)
        if (copilot) expect(chatKeys.remove).toHaveBeenCalledWith(id, 'chat-key-new')
      }
    )
  })

  it('ends nothing when another verification of the same account finished first', async () => {
    const email = newEmail()
    await browser().signUp(email, PASSWORD)
    const id = await userIdOf(email)
    const firstSessionId = generateId()
    const now = new Date()

    const flipped = createDeferred<void>()
    const finish = createDeferred<void>()
    const first = db.transaction(async (tx) => {
      await tx.update(user).set({ emailVerified: true }).where(eq(user.id, id))
      await tx.insert(session).values({
        id: firstSessionId,
        token: generateId(),
        userId: id,
        expiresAt: new Date(now.getTime() + 86_400_000),
        createdAt: now,
        updatedAt: now,
      })
      flipped.resolve()
      await finish.promise
    })
    await flipped.promise
    const second = browser().enterCode(email)
    try {
      await waitForLockWaits(1)
    } finally {
      finish.resolve()
      await Promise.allSettled([first, second])
    }

    expect((await second).status).toBe(200)
    expect(await db.$count(session, eq(session.id, firstSessionId))).toBe(1)
    expect(await passwordWorks(email, PASSWORD)).toBe(true)
  })
})
