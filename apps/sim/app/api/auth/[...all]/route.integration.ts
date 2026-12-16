import { db } from '@sim/db'
import { account, user } from '@sim/db/schema'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { hashPassword } from 'better-auth/crypto'
import { inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** A connector registers with Better Auth only when its client id is configured at import. */
vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = 'catch-all-fixture-client-id'
  process.env.GOOGLE_CLIENT_SECRET = 'catch-all-fixture-client-secret'
})

const AUTH_URL = 'http://localhost:3000/api/auth'
const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token'
const PASSWORD = 'Catch-all-fixture-password-27!'
const ACCESS_TOKEN = 'connected-app-access-token'
const REFRESH_TOKEN = 'connected-app-refresh-token'

describe('auth catch-all route against the real library', () => {
  let route: typeof import('@/app/api/auth/[...all]/route')
  let passwordHash: string
  let memberId: string
  let administratorId: string

  beforeAll(async () => {
    const originalFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      const target = input instanceof Request ? input.url : String(input)
      if (target === 'https://accounts.google.com/.well-known/openid-configuration') {
        return Response.json({
          issuer: 'https://accounts.google.com',
          authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
          token_endpoint: GOOGLE_TOKEN_URL,
        })
      }
      if (target === GOOGLE_TOKEN_URL) {
        return Response.json({ access_token: ACCESS_TOKEN, expires_in: 3600, token_type: 'Bearer' })
      }
      return originalFetch(input, init)
    })
    route = await import('@/app/api/auth/[...all]/route')
    passwordHash = await hashPassword(PASSWORD)
  }, 90_000)

  afterAll(() => vi.unstubAllGlobals())

  async function createUser(role: 'user' | 'admin') {
    const id = generateId()
    const now = new Date()
    await db.insert(user).values({
      id,
      name: 'Catch-all fixture',
      email: `${id}@auth-catch-all.test`,
      emailVerified: true,
      role,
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
    return id
  }

  beforeEach(async () => {
    memberId = await createUser('user')
    administratorId = await createUser('admin')
    const now = new Date()
    await db.insert(account).values({
      id: generateId(),
      accountId: 'connected-app-user',
      userId: memberId,
      providerId: 'google-email',
      accessToken: ACCESS_TOKEN,
      refreshToken: REFRESH_TOKEN,
      accessTokenExpiresAt: new Date(now.getTime() + 60 * 60 * 1000),
      createdAt: now,
      updatedAt: now,
    })
  })

  afterEach(async () => {
    await db.delete(user).where(inArray(user.id, [memberId, administratorId]))
  })

  function post(path: string, body: object, cookie?: string) {
    return route.POST(
      createMockRequest(
        'POST',
        body,
        { origin: 'http://localhost:3000', ...(cookie ? { cookie } : {}) },
        `${AUTH_URL}/${path}`
      ),
      undefined
    )
  }

  async function signIn(id: string) {
    const response = await post('sign-in/email', {
      email: `${id}@auth-catch-all.test`,
      password: PASSWORD,
    })
    expect(response.status).toBe(200)
    return response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')
  }

  it.each(['get-access-token', 'refresh-token'])(
    'does not return a connected account token from %s',
    async (path) => {
      const cookie = await signIn(memberId)

      const response = await post(path, { providerId: 'google-email' }, cookie)

      expect(await response.text()).not.toContain('connected-app-')
      expect(response.status).toBe(404)
    }
  )

  it('still lets a platform administrator impersonate a user', async () => {
    const cookie = await signIn(administratorId)

    const response = await post('admin/impersonate-user', { userId: memberId }, cookie)

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ user: { id: memberId } })
  })
})
