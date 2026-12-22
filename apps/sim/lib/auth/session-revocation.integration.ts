import { db } from '@sim/db'
import { account, apiKey, session, user } from '@sim/db/schema'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { hashPassword } from 'better-auth/crypto'
import { count, eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const requestHeaders = vi.hoisted(() => ({ current: new Headers() }))

vi.mock('next/headers', () => ({
  headers: async () => requestHeaders.current,
  cookies: async () => ({ get: () => undefined, set: () => {} }),
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

/**
 * A session that has been signed out or revoked must stop authorizing requests at once, through
 * every server read: Better Auth's own, Sim's `getSession`, and a route that mints a durable
 * credential from it. Each case keeps a copy of a signed-in browser's cookies, ends that session
 * one way, then presents the copy.
 */
describe('revoked sessions in PostgreSQL', () => {
  let auth: typeof import('@/lib/auth/auth').auth
  let getSession: typeof import('@/lib/auth/auth').getSession
  let revokeAllUserSessions: typeof import('@/lib/organizations/members/revocation').revokeAllUserSessions
  let createApiKey: typeof import('@/app/api/users/me/api-keys/route').POST
  let passwordHash: string
  let userIds: string[]
  const password = 'Session-revocation-fixture-password-73!'

  beforeAll(async () => {
    ;({ auth, getSession } = await import('@/lib/auth/auth'))
    ;({ revokeAllUserSessions } = await import('@/lib/organizations/members/revocation'))
    ;({ POST: createApiKey } = await import('@/app/api/users/me/api-keys/route'))
    passwordHash = await hashPassword(password)
  }, 90_000)

  beforeEach(() => {
    userIds = []
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true })
  })

  afterEach(async () => {
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
  })

  async function createUser() {
    const id = generateId()
    const now = new Date()
    userIds.push(id)
    const email = `${id}@session-revocation.test`
    await db.insert(user).values({
      id,
      name: 'Session revocation fixture',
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

  function request(path: string, body: object, cookie?: string) {
    return new Request(`http://localhost:3000/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'http://localhost:3000',
        'user-agent': 'Session revocation fixture',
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

  /** Signs in and reads the session once, the way a browser ends up holding its cookies. */
  async function signIn(email: string) {
    const signedIn = await auth.handler(request('/sign-in/email', { email, password }))
    expect(signedIn.status).toBe(200)
    const cookie = cookieHeader(signedIn)
    const read = await auth.handler(
      new Request('http://localhost:3000/api/auth/get-session', { headers: { cookie } })
    )
    expect(read.status).toBe(200)
    return cookieHeader(read, cookie)
  }

  async function simSession(cookie: string) {
    requestHeaders.current = new Headers({ cookie })
    return getSession()
  }

  async function mintApiKey(cookie: string) {
    requestHeaders.current = new Headers({ cookie })
    return createApiKey(
      new NextRequest('http://localhost:3000/api/users/me/api-keys', {
        method: 'POST',
        headers: { 'content-type': 'application/json', cookie },
        body: JSON.stringify({ name: 'Revocation fixture' }),
      }),
      { params: Promise.resolve({}) }
    )
  }

  async function apiKeyCount(userId: string) {
    const [row] = await db.select({ total: count() }).from(apiKey).where(eq(apiKey.userId, userId))
    return row?.total ?? 0
  }

  const revocations: Array<{
    name: string
    revoke: (fixture: { id: string; email: string; retained: string }) => Promise<void>
  }> = [
    {
      name: 'signing out',
      revoke: async ({ retained }) => {
        const signedOut = await auth.handler(request('/sign-out', {}, retained))
        expect(signedOut.status).toBe(200)
      },
    },
    {
      name: 'signing out every session from another device',
      revoke: async ({ email }) => {
        const other = await signIn(email)
        const revoked = await auth.handler(request('/revoke-sessions', {}, other))
        expect(revoked.status).toBe(200)
      },
    },
    {
      name: 'changing the password and ending other sessions',
      revoke: async ({ email }) => {
        const other = await signIn(email)
        const changed = await auth.handler(
          request(
            '/change-password',
            {
              currentPassword: password,
              newPassword: `${password}-changed`,
              revokeOtherSessions: true,
            },
            other
          )
        )
        expect(changed.status).toBe(200)
      },
    },
    {
      name: 'deleting the session rows, as a password reset does',
      revoke: async ({ id }) => {
        await db.delete(session).where(eq(session.userId, id))
      },
    },
    {
      name: 'revoking every session of a user in no organization',
      revoke: async ({ id }) => {
        await revokeAllUserSessions(id, { revokeOAuthGrants: true })
      },
    },
  ]

  it.each(revocations)('refuses a retained cookie after $name', async ({ revoke }) => {
    const fixture = await createUser()
    const retained = await signIn(fixture.email)
    expect((await simSession(retained))?.user.id).toBe(fixture.id)

    await revoke({ ...fixture, retained })

    expect(await auth.api.getSession({ headers: new Headers({ cookie: retained }) })).toBeNull()
    expect(await simSession(retained)).toBeNull()
    const minted = await mintApiKey(retained)
    expect(minted.status).toBe(401)
    expect(await apiKeyCount(fixture.id)).toBe(0)
  })

  it('still authorizes a live session, including minting a personal API key', async () => {
    const fixture = await createUser()
    const cookie = await signIn(fixture.email)

    const minted = await mintApiKey(cookie)
    expect(minted.status).toBe(200)
    expect(await apiKeyCount(fixture.id)).toBe(1)
  })
})
