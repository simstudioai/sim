import { db } from '@sim/db'
import { account, user } from '@sim/db/schema'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { hashPassword } from 'better-auth/crypto'
import { inArray } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** Verification is decided once, when the auth config is built. */
vi.hoisted(() => {
  process.env.EMAIL_VERIFICATION_ENABLED = 'true'
})

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const PASSWORD = 'Verification-code-fixture-password-41!'

/** Which requests email a verification code, through the real Better Auth handler and database. */
describe('email verification codes', () => {
  let auth: typeof import('@/lib/auth/auth').auth
  let passwordHash: string
  let emails: string[]

  beforeAll(async () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    ;({ auth } = await import('@/lib/auth/auth'))
    passwordHash = await hashPassword(PASSWORD)
  }, 90_000)

  beforeEach(() => {
    emails = []
    emailMailerMockFns.mockSendEmail.mockReset()
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
  })

  afterEach(async () => {
    if (emails.length) await db.delete(user).where(inArray(user.email, emails))
  })

  function newEmail() {
    const email = `${generateId()}@verification-code.test`
    emails.push(email)
    return email
  }

  async function createUnverifiedUser() {
    const id = generateId()
    const email = newEmail()
    const now = new Date()
    await db.insert(user).values({
      id,
      name: 'Verification code fixture',
      email,
      emailVerified: false,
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
    return email
  }

  /** Sends the cookies `previous` set, as the browser that received them would. */
  function post(path: string, body: object, previous?: Response) {
    const cookie = previous?.headers.getSetCookie().map((value) => value.split(';')[0])
    return auth.handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          cookie: cookie?.join('; ') ?? '',
        },
        body: JSON.stringify(body),
      })
    )
  }

  /** The codes emailed to an address, oldest first. */
  function codesSentTo(email: string): string[] {
    return emailMailerMockFns.mockSendEmail.mock.calls
      .map(([message]) => message)
      .filter((message) => message.to === email)
      .map((message) => />\s*(\d{6})\s*</.exec(message.html)?.[1] ?? 'no code')
  }

  it('emails one working code when an unverified account signs in', async () => {
    const email = await createUnverifiedUser()

    const refused = await post('/sign-in/email', { email, password: PASSWORD })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' })

    const codes = codesSentTo(email)
    expect(codes).toHaveLength(1)
    const verified = await post('/email-otp/verify-email', { email, otp: codes[0] }, refused)
    expect(verified.status).toBe(200)
    expect((await post('/sign-in/email', { email, password: PASSWORD })).status).toBe(200)
    expect(codesSentTo(email)).toHaveLength(1)
  })

  it('emails nothing when the password is wrong', async () => {
    const email = await createUnverifiedUser()
    expect((await post('/sign-in/email', { email, password: 'wrong-password' })).status).toBe(401)
    expect(codesSentTo(email)).toEqual([])
  })

  it('emails one code at sign-up', async () => {
    const email = newEmail()
    const response = await post('/sign-up/email', { email, password: PASSWORD, name: 'Fixture' })
    expect(response.status).toBe(200)
    expect(codesSentTo(email)).toEqual([expect.stringMatching(/^\d{6}$/)])
  })
})
