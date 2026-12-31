/**
 * Someone can make an account under an address they do not own and stay signed in to it. When
 * the owner later proves the address, the account becomes theirs and verified, so everything it
 * held before must not carry over.
 */
import { runWithEndpointContext } from '@better-auth/core/context'
import { db } from '@sim/db'
import { account, apiKey, session, twoFactor, user } from '@sim/db/schema'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { hashPassword } from 'better-auth/crypto'
import { eq } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.EMAIL_VERIFICATION_ENABLED = 'true'
})

vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined, getAll: () => [], set: () => {} }),
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

/** Loaded once codes can be sent, since the auth config reads that as it loads. */
let auth: typeof import('@/lib/auth/auth').auth

const HOUR_MS = 60 * 60 * 1000
const PASSWORD = 'First-verification-fixture-password-41!'
let userId: string
let email: string

function authRequest(path: string, body: object, cookie = '') {
  return auth.handler(
    new Request(`http://localhost:3000/api/auth${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'http://localhost:3000', cookie },
      body: JSON.stringify(body),
    })
  )
}

/** The cookies a response sets, as the browser sends them back. */
function cookiesOf(response: Response) {
  return response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
}

/** The code last emailed to the account, for `type`. */
async function emailedCode(type: 'sign-in' | 'email-verification') {
  await authRequest('/email-otp/send-verification-otp', { email, type })
  const [message] = emailMailerMockFns.mockSendEmail.mock.calls.at(-1) ?? []
  return />\s*(\d{6})\s*</.exec(message?.html ?? '')?.[1] ?? ''
}

async function addSession(id = generateId()) {
  const now = new Date()
  await db.insert(session).values({
    id,
    token: generateId(),
    userId,
    expiresAt: new Date(now.getTime() + HOUR_MS),
    createdAt: now,
    updatedAt: now,
  })
  return id
}

async function addAccount(providerId: string, password?: string, updatedAt = new Date()) {
  const now = new Date()
  const id = generateId()
  await db.insert(account).values({
    id,
    accountId: providerId === 'credential' ? userId : generateId(),
    providerId,
    userId,
    password,
    createdAt: now,
    updatedAt,
  })
  return id
}

/** What the account still holds. */
async function held() {
  const [sessions, accounts, keys] = await Promise.all([
    db.select({ id: session.id }).from(session).where(eq(session.userId, userId)),
    db.select({ provider: account.providerId }).from(account).where(eq(account.userId, userId)),
    db.select({ id: apiKey.id }).from(apiKey).where(eq(apiKey.userId, userId)),
  ])
  return {
    sessions: sessions.map((row) => row.id).sort(),
    providers: accounts.map((row) => row.provider).sort(),
    apiKeys: keys.length,
  }
}

/** Marks the account verified the way a provider's callback does after linking `providerId`. */
async function verifyThroughCallback(providerId: string) {
  const context = await auth.$context
  return runWithEndpointContext(
    { path: '/callback/:id', params: { id: providerId } } as never,
    () => context.internalAdapter.updateUser(userId, { emailVerified: true })
  )
}

/** An account someone made under the address through Microsoft, holding a session and a key. */
async function seedUnverifiedAccount() {
  const now = new Date()
  await db.update(user).set({ emailVerified: false }).where(eq(user.id, userId))
  await addAccount('microsoft')
  const attackerSession = await addSession()
  await db.insert(apiKey).values({
    id: generateId(),
    userId,
    name: 'Made before verification',
    key: generateId(),
    type: 'personal',
    createdAt: now,
    updatedAt: now,
  })
  return attackerSession
}

beforeAll(async () => {
  emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
  emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
  ;({ auth } = await import('@/lib/auth/auth'))
}, 90_000)

beforeEach(async () => {
  emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
  userId = generateId()
  email = `${userId}@first-verification.test`
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'First verification fixture',
    email,
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
  })
})

afterEach(async () => {
  await db.delete(user).where(eq(user.id, userId))
})

describe('the first time an account is verified', () => {
  it('keeps only the provider that proved the address', async () => {
    await seedUnverifiedAccount()
    await addAccount('credential', await hashPassword(PASSWORD))
    await addAccount('google')

    await verifyThroughCallback('google')

    expect(await held()).toEqual({ sessions: [], providers: ['google'], apiKeys: 0 })
  })

  it('ends only the other sessions when the code is entered from the account itself', async () => {
    await addAccount('credential', await hashPassword(PASSWORD))
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId))
    const signedIn = await authRequest('/sign-in/email', { email, password: PASSWORD })
    expect(signedIn.status).toBe(200)
    const cookie = signedIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    const [own] = await db
      .select({ id: session.id })
      .from(session)
      .where(eq(session.userId, userId))
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, userId))
    const other = await addSession()

    const verified = await authRequest(
      '/email-otp/verify-email',
      { email, otp: await emailedCode('email-verification') },
      cookie
    )

    expect(verified.status).toBe(200)
    const after = await held()
    expect(after.sessions).toContain(own.id)
    expect(after.sessions).not.toContain(other)
    expect(after.providers).toEqual(['credential'])
  })

  it('keeps the sign-in that just linked, not an older one of the same provider', async () => {
    await seedUnverifiedAccount()
    const squatter = await addAccount('google', undefined, new Date(Date.now() - HOUR_MS))
    const owner = await addAccount('google')

    await verifyThroughCallback('google')

    const accounts = await db
      .select({ id: account.id })
      .from(account)
      .where(eq(account.userId, userId))
    expect(accounts).toEqual([{ id: owner }])
    expect(accounts).not.toContainEqual({ id: squatter })
  })

  it('keeps the password a browser proved before entering the code without a session', async () => {
    await seedUnverifiedAccount()
    await addAccount('credential', await hashPassword(PASSWORD))
    const refused = await authRequest('/sign-in/email', { email, password: PASSWORD })
    expect(refused.status).toBe(403)

    const verified = await authRequest(
      '/email-otp/verify-email',
      { email, otp: await emailedCode('email-verification') },
      cookiesOf(refused)
    )

    expect(verified.status).toBe(200)
    expect(await held()).toMatchObject({ providers: ['credential'], apiKeys: 0 })
  })

  it("removes a password the browser entering the code never proved, as the owner's would not", async () => {
    await seedUnverifiedAccount()
    await addAccount('credential', await hashPassword(PASSWORD))

    const verified = await authRequest('/email-otp/verify-email', {
      email,
      otp: await emailedCode('email-verification'),
    })

    expect(verified.status).toBe(200)
    expect(await held()).toMatchObject({ providers: [], apiKeys: 0 })
  })

  it('sets the same cookies for a sign-up with a registered address as for a new one', async () => {
    await seedUnverifiedAccount()
    const cookieNames = (response: Response) =>
      response.headers.getSetCookie().map((value) => value.split('=')[0])
    const registered = await authRequest('/sign-up/email', { email, password: PASSWORD, name: 'X' })
    const fresh = await authRequest('/sign-up/email', {
      email: `new-${email}`,
      password: PASSWORD,
      name: 'Y',
    }).finally(() => db.delete(user).where(eq(user.email, `new-${email}`)))

    expect(registered.status).toBe(fresh.status)
    expect(cookieNames(registered)).toEqual(cookieNames(fresh))
  })

  it('keeps the password of a new account verified right after signing up', async () => {
    await db.delete(user).where(eq(user.id, userId))
    const signedUp = await authRequest('/sign-up/email', { email, password: PASSWORD, name: 'New' })
    expect(signedUp.status).toBe(200)
    const [created] = await db.select({ id: user.id }).from(user).where(eq(user.email, email))
    userId = created.id

    const verified = await authRequest(
      '/email-otp/verify-email',
      { email, otp: await emailedCode('email-verification') },
      cookiesOf(signedUp)
    )

    expect(verified.status).toBe(200)
    expect((await held()).providers).toEqual(['credential'])
  })

  it('leaves connected integrations and clears two-factor the squatter set up', async () => {
    await seedUnverifiedAccount()
    await addAccount('google-email')
    await addAccount('google')
    await db.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, userId))
    await db.insert(twoFactor).values({ id: generateId(), userId, secret: 'x', backupCodes: 'x' })

    await verifyThroughCallback('google')

    expect((await held()).providers).toEqual(['google', 'google-email'])
    expect(await db.select().from(twoFactor).where(eq(twoFactor.userId, userId))).toEqual([])
    const [row] = await db
      .select({ on: user.twoFactorEnabled })
      .from(user)
      .where(eq(user.id, userId))
    expect(row.on).toBe(false)
  })

  it('changes nothing for an account that is already verified', async () => {
    const attackerSession = await seedUnverifiedAccount()
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId))
    await addAccount('google')

    await verifyThroughCallback('google')

    expect(await held()).toEqual({
      sessions: [attackerSession],
      providers: ['google', 'microsoft'],
      apiKeys: 1,
    })
  })

  it('changes nothing where verification codes cannot be sent', async () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(false)
    const attackerSession = await seedUnverifiedAccount()
    await addAccount('google')

    await verifyThroughCallback('google')

    expect(await held()).toEqual({
      sessions: [attackerSession],
      providers: ['google', 'microsoft'],
      apiKeys: 1,
    })
  })
})
