import { db } from '@sim/db'
import { account, session, user } from '@sim/db/schema'
import { captureStatements } from '@sim/db/testing/statements'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { hashPassword } from 'better-auth/crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { getAuthPool } from '@/lib/auth/database-context'

const requestHeaders = vi.hoisted(() => ({ current: new Headers() }))

vi.mock('next/headers', () => ({
  headers: async () => requestHeaders.current,
  cookies: async () => ({ get: () => undefined, set: () => {} }),
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const HOUR_MS = 60 * 60 * 1000

/**
 * A session policy keeps a session's expiry close, which Better Auth reads as due for a slide on
 * every request. Each case signs in, gives the session the expiry a 48-hour idle timeout leaves it,
 * then reads it the ways Sim does and checks whether the row was rewritten and the cookie re-sent.
 */
describe('sliding a policy-shortened session in PostgreSQL', () => {
  let auth: typeof import('@/lib/auth/auth').auth
  let getSession: typeof import('@/lib/auth/auth').getSession
  let passwordHash: string
  let userIds: string[]
  const password = 'Session-refresh-fixture-password-58!'

  beforeAll(async () => {
    ;({ auth, getSession } = await import('@/lib/auth/auth'))
    passwordHash = await hashPassword(password)
  }, 90_000)

  beforeEach(() => {
    userIds = []
    requestHeaders.current = new Headers()
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true })
  })

  afterEach(async () => {
    if (userIds.length) await db.delete(user).where(inArray(user.id, userIds))
  })

  /** Signs a fresh user in and returns the session cookie and its row id. */
  async function signIn() {
    const id = generateId()
    const now = new Date()
    userIds.push(id)
    const email = `${id}@session-refresh.test`
    await db.insert(user).values({
      id,
      name: 'Session refresh fixture',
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
    const signedIn = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-in/email', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify({ email, password }),
      })
    )
    expect(signedIn.status).toBe(200)
    const cookie = signedIn.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
    const [row] = await db.select({ id: session.id }).from(session).where(eq(session.userId, id))
    return { cookie, sessionId: row.id }
  }

  /** Puts the session where a 48-hour idle timeout leaves it, last slid `slidAgoMs` ago. */
  async function shortenSession(sessionId: string, slidAgoMs: number) {
    const slidAt = new Date(Date.now() - slidAgoMs)
    await db
      .update(session)
      .set({ updatedAt: slidAt, expiresAt: new Date(slidAt.getTime() + 48 * HOUR_MS) })
      .where(eq(session.id, sessionId))
    return slidAt
  }

  async function updatedAt(sessionId: string) {
    const [row] = await db
      .select({ updatedAt: session.updatedAt })
      .from(session)
      .where(eq(session.id, sessionId))
    return row.updatedAt
  }

  /** Reads the session the ways Sim does, returning any session cookie the read sent back. */
  const readers: Array<[string, (cookie: string) => Promise<string[]>]> = [
    ['get-session', (cookie) => readOverHttp('/get-session', cookie)],
    ['an endpoint that requires a session', (cookie) => readOverHttp('/list-sessions', cookie)],
    [
      "Sim's server-side getSession",
      async (cookie) => {
        requestHeaders.current = new Headers({ cookie })
        expect(await getSession()).toMatchObject({ user: expect.any(Object) })
        return []
      },
    ],
  ]

  async function readOverHttp(path: string, cookie: string) {
    const response = await auth.handler(
      new Request(`http://localhost:3000/api/auth${path}`, { headers: { cookie } })
    )
    expect(response.status).toBe(200)
    return response.headers.getSetCookie().filter((value) => value.includes('session_token='))
  }

  it.each(readers)(
    'neither rewrites the row nor re-sends the cookie within the hour, read through %s',
    async (_, read) => {
      const { cookie, sessionId } = await signIn()
      const slidAt = await shortenSession(sessionId, 5 * 60 * 1000)

      expect(await read(cookie)).toEqual([])
      expect(await updatedAt(sessionId)).toEqual(slidAt)
    }
  )

  it.each(readers)('reads the session row once per check, read through %s', async (_, read) => {
    const { cookie, sessionId } = await signIn()
    await shortenSession(sessionId, 5 * 60 * 1000)

    const statements = await captureStatements(getAuthPool(), () => read(cookie))

    expect(statements.filter((sql) => sql.includes('"session"."token" = $1'))).toHaveLength(1)
  })

  it('slides the session once the hour has passed', async () => {
    const { cookie, sessionId } = await signIn()
    const slidAt = await shortenSession(sessionId, 2 * HOUR_MS)

    expect(await readOverHttp('/get-session', cookie)).toHaveLength(1)
    expect((await updatedAt(sessionId)).getTime()).toBeGreaterThan(slidAt.getTime())
  })
})
