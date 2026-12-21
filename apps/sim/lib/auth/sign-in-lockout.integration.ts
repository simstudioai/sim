import { db } from '@sim/db'
import { account, user, verification } from '@sim/db/schema'
import { emailMailerMock } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { hashPassword } from 'better-auth/crypto'
import { inArray } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

/** Password guessing against one address, through the real Better Auth handler and Redis. */
describe('sign-in lockout in PostgreSQL and Redis', () => {
  let auth: typeof import('@/lib/auth/auth').auth
  let passwordHash: string
  let userIds: string[]
  const password = 'Sign-in-lockout-fixture-password-58!'

  beforeAll(async () => {
    ;({ auth } = await import('@/lib/auth/auth'))
    passwordHash = await hashPassword(password)
  }, 90_000)

  beforeEach(() => {
    userIds = []
  })

  afterEach(async () => {
    vi.useRealTimers()
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
  })

  async function createUser() {
    const id = generateId()
    const now = new Date()
    userIds.push(id)
    const email = `${id}@sign-in-lockout.test`
    await db.insert(user).values({
      id,
      name: 'Sign-in lockout fixture',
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

  function post(path: string, body: object) {
    return auth.handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify(body),
      })
    )
  }

  const signIn = (email: string, attempt = password) =>
    post('/sign-in/email', { email, password: attempt })

  async function fail(email: string, times: number) {
    for (let attempt = 0; attempt < times; attempt++) {
      expect((await signIn(email, 'wrong-password')).status).toBe(401)
    }
  }

  it('refuses even the right password for 15 minutes after six failures', async () => {
    const { email } = await createUser()
    await fail(email, 6)

    const locked = await signIn(email)
    expect(locked.status).toBe(429)
    const retryAfter = Number(locked.headers.get('Retry-After'))
    expect(retryAfter).toBeGreaterThan(14 * 60)
    expect(retryAfter).toBeLessThanOrEqual(15 * 60)
    expect(await locked.json()).toMatchObject({
      message: expect.stringContaining('Too many failed sign-in attempts'),
    })
    expect((await signIn(email.toUpperCase())).status).toBe(429)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 14 * 60_000 })
    expect((await signIn(email)).status).toBe(429)
    vi.setSystemTime(Date.now() + 60_000)
    expect((await signIn(email)).status).toBe(200)
  })

  it('checks no more than six passwords sent at once', async () => {
    const { email } = await createUser()
    const responses = await Promise.all(
      Array.from({ length: 12 }, () => signIn(email, 'wrong-password'))
    )
    expect(responses.filter((response) => response.status === 401)).toHaveLength(6)
    expect(responses.filter((response) => response.status === 429)).toHaveLength(6)
  })

  it('starts over after a successful sign-in', async () => {
    const { email } = await createUser()
    for (let round = 0; round < 3; round++) {
      await fail(email, 5)
      expect((await signIn(email)).status).toBe(200)
    }
  })

  it('unlocks when the password is reset', async () => {
    const { id, email } = await createUser()
    await fail(email, 6)
    const token = generateId()
    await db.insert(verification).values({
      id: generateId(),
      identifier: `reset-password:${token}`,
      value: id,
      expiresAt: new Date(Date.now() + 60_000),
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    const newPassword = `${password}-new`
    expect((await post('/reset-password', { token, newPassword })).status).toBe(200)
    expect((await signIn(email, newPassword)).status).toBe(200)
  })

  it('neither counts nor clears on a request without a password', async () => {
    const { email } = await createUser()
    await fail(email, 5)
    expect((await post('/sign-in/email', { email })).status).toBe(400)
    await fail(email, 1)
    expect((await post('/sign-in/email', { email })).status).toBe(400)
    expect((await signIn(email)).status).toBe(429)
  })

  it('locks an address without an account the same way, and leaves others alone', async () => {
    const unknown = `${generateId()}@sign-in-lockout.test`
    await fail(unknown, 6)
    expect((await signIn(unknown)).status).toBe(429)
    expect((await signIn((await createUser()).email)).status).toBe(200)
  })
})
