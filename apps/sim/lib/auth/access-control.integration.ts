import { db } from '@sim/db'
import { account, session, user, verification } from '@sim/db/schema'
import { emailMailerMock } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { isAccessRestrictedRedirect } from '@/lib/auth/constants'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const ALLOWED_DOMAIN = 'allowed-company.test'
const ALLOWED_EMAIL = `contractor-${generateId()}@elsewhere.test`

/**
 * Drives a real GitHub sign-in through Better Auth's social callback against PostgreSQL, with only
 * GitHub's own HTTP endpoints faked. The sign-in request carries no email, so the address is first
 * known at the callback.
 */
describe('login allowlist at a social sign-in in PostgreSQL', () => {
  let auth: typeof import('@/lib/auth/auth').auth
  let githubId: string
  let githubEmail: string
  let emails: string[]

  beforeAll(async () => {
    vi.stubEnv('GITHUB_CLIENT_ID', 'github-client')
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'github-client-secret')
    vi.stubEnv('ALLOWED_LOGIN_DOMAINS', ALLOWED_DOMAIN)
    vi.stubEnv('ALLOWED_LOGIN_EMAILS', ALLOWED_EMAIL)
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input)
      if (url === 'https://github.com/login/oauth/access_token') {
        return Response.json({ access_token: 'github-token', token_type: 'bearer' })
      }
      if (url === 'https://api.github.com/user') {
        return Response.json({ id: githubId, login: 'octocat', email: githubEmail })
      }
      if (url === 'https://api.github.com/user/emails') {
        return Response.json([{ email: githubEmail, primary: true, verified: true }])
      }
      return realFetch(input, init)
    })
    ;({ auth } = await import('@/lib/auth/auth'))
  }, 90_000)

  afterAll(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  beforeEach(() => {
    githubId = generateId()
    emails = []
  })

  afterEach(async () => {
    await db.delete(user).where(inArray(user.email, emails))
  })

  /** Starts the sign-in, then returns from GitHub to the callback as the browser would. */
  async function signInWithGithub(email: string, browserCookie?: string) {
    githubEmail = email
    emails.push(email.toLowerCase())
    const started = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-in/social', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify({ provider: 'github', callbackURL: '/workspace' }),
      })
    )
    expect(started.status).toBe(200)
    const { url } = (await started.json()) as { url: string }
    const callback = new URL('http://localhost:3000/api/auth/callback/github')
    callback.searchParams.set('code', 'authorization-code')
    callback.searchParams.set('state', new URL(url).searchParams.get('state') ?? '')
    const cookie = [
      ...started.headers.getSetCookie().map((value) => value.split(';')[0]),
      ...(browserCookie ? [browserCookie] : []),
    ].join('; ')
    const response = await auth.handler(new Request(callback, { headers: { cookie } }))
    expect(response.status).toBe(302)
    return {
      redirect: new URL(response.headers.get('location') ?? '', 'http://localhost:3000'),
      sessionCookie: response.headers
        .getSetCookie()
        .find((value) => /session_token=[^;]/.test(value)),
      signUpCookie: response.headers
        .getSetCookie()
        .find((value) => value.startsWith('sim_sign_up=')),
    }
  }

  async function usersByEmail(email: string) {
    return db.select({ id: user.id }).from(user).where(eq(user.email, email))
  }

  it('keeps the browser’s sign-in cookie as long as the server accepts the sign-in', async () => {
    const started = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-in/social', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify({ provider: 'github', callbackURL: '/workspace' }),
      })
    )
    const { url } = (await started.json()) as { url: string }
    const state = new URL(url).searchParams.get('state') ?? ''
    const [record] = await db
      .select({ createdAt: verification.createdAt, expiresAt: verification.expiresAt })
      .from(verification)
      .where(eq(verification.identifier, state))
    const cookie = started.headers.getSetCookie().find((value) => value.includes(state))
    const cookieSeconds = Number(cookie?.match(/max-age=(\d+)/i)?.[1])
    const recordSeconds =
      (record.expiresAt.getTime() - (record.createdAt?.getTime() ?? Number.NaN)) / 1000

    expect(recordSeconds).toBeGreaterThan(0)
    expect(cookieSeconds).toBeGreaterThanOrEqual(Math.floor(recordSeconds))
  })

  it('creates no account for an address outside the allowlist', async () => {
    const outsider = `outsider-${generateId()}@gmail.test`

    const { redirect, sessionCookie } = await signInWithGithub(outsider)

    expect(redirect.pathname).toBe('/oauth-error')
    expect(isAccessRestrictedRedirect(redirect.searchParams.get('error') ?? '')).toBe(true)
    expect(sessionCookie).toBeUndefined()
    expect(await usersByEmail(outsider)).toHaveLength(0)
  })

  it('creates no session for an existing account that is no longer on the allowlist', async () => {
    const former = `former-${generateId()}@gmail.test`
    const userId = generateId()
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Former member',
      email: former,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(account).values({
      id: generateId(),
      accountId: githubId,
      providerId: 'github',
      userId,
      createdAt: now,
      updatedAt: now,
    })

    const { redirect, sessionCookie } = await signInWithGithub(former)

    expect(redirect.pathname).toBe('/oauth-error')
    expect(isAccessRestrictedRedirect(redirect.searchParams.get('error') ?? '')).toBe(true)
    expect(sessionCookie).toBeUndefined()
    expect(
      await db.select({ id: session.id }).from(session).where(eq(session.userId, userId))
    ).toHaveLength(0)
  })

  it.each([
    ['an allowed domain', `Member-${generateId()}@${ALLOWED_DOMAIN}`],
    ['an allowed address', ALLOWED_EMAIL],
  ])('signs in %s', async (_, email) => {
    const { redirect, sessionCookie } = await signInWithGithub(email)

    expect(redirect.pathname).toBe('/workspace')
    expect(sessionCookie).toBeDefined()
    expect(await usersByEmail(email.toLowerCase())).toHaveLength(1)
  })

  it('tells the browser the sign-up method once, when the account is created', async () => {
    const email = `measured-${generateId()}@${ALLOWED_DOMAIN}`
    const marker = `sim_sign_up=${Date.now() + 10 * 60_000}`

    const signUp = await signInWithGithub(email, marker)
    expect(signUp.sessionCookie).toBeDefined()
    expect(signUp.signUpCookie).toMatch(/^sim_sign_up=github;/)
    expect(signUp.signUpCookie).not.toMatch(/httponly/i)
    const maxAge = Number(signUp.signUpCookie?.match(/max-age=(\d+)/i)?.[1])
    expect(maxAge).toBeGreaterThan(0)
    expect(maxAge).toBeLessThanOrEqual(10 * 60)

    const returning = await signInWithGithub(email, marker)
    expect(returning.sessionCookie).toBeDefined()
    expect(returning.signUpCookie).toBeUndefined()
  })

  it('sets no sign-up cookie for a visitor who has not allowed measurement', async () => {
    const { sessionCookie, signUpCookie } = await signInWithGithub(
      `unmeasured-${generateId()}@${ALLOWED_DOMAIN}`
    )

    expect(sessionCookie).toBeDefined()
    expect(signUpCookie).toBeUndefined()
  })
})
