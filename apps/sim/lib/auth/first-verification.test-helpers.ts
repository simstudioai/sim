import { db } from '@sim/db'
import { account, apiKey, oauthClient, oauthTokenFamily, ssoProvider, user } from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import type { PgTable } from 'drizzle-orm/pg-core'
import { expect, vi } from 'vitest'

type Auth = typeof import('@/lib/auth/auth').auth
type Claims = Record<string, unknown>

const ORIGIN = 'http://localhost:3000'
export const PASSWORD = 'First-verification-fixture-password-27!'
export const OTHER_PASSWORD = 'First-verification-other-password-93!'
const IDP = 'https://idp.first-verification.test'

/**
 * Accounts whose email is verified for the first time, through the real Better Auth handler and
 * PostgreSQL. Only the providers' own endpoints and the mail provider are faked: the suite mocks
 * the mailer and sets the provider credentials before the auth config loads.
 */
export function firstVerificationHarness() {
  let auth: Auth
  let claims: Claims = {}
  const emails: string[] = []
  const clientId = generateId()
  const ssoOwnerId = generateId()
  const ssoProviderId = `first-verification-${generateId()}`

  /** What each provider says when it vouches for the address. An SSO provider's domain does. */
  const vouched = {
    google: { email_verified: true },
    microsoft: { xms_edov: true },
    [ssoProviderId]: {},
  } as Record<string, Claims>

  async function setUp(loaded: Auth) {
    auth = loaded
    await db.insert(oauthClient).values({
      id: clientId,
      clientId,
      name: 'First verification fixture',
      public: true,
      tokenEndpointAuthMethod: 'none',
      grantTypes: ['authorization_code', 'refresh_token'],
      redirectUris: ['http://127.0.0.1/callback'],
    })
    const now = new Date()
    await db.insert(user).values({
      id: ssoOwnerId,
      name: 'First verification fixture',
      email: `${ssoOwnerId}@first-verification.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(ssoProvider).values({
      id: generateId(),
      providerId: ssoProviderId,
      userId: ssoOwnerId,
      issuer: IDP,
      domain: 'first-verification.test',
      domainVerified: true,
      oidcConfig: JSON.stringify({
        issuer: IDP,
        clientId: 'idp-client',
        clientSecret: 'idp-secret',
        authorizationEndpoint: `${IDP}/authorize`,
        tokenEndpoint: `${IDP}/token`,
        userInfoEndpoint: `${IDP}/userinfo`,
        jwksEndpoint: `${IDP}/jwks`,
        pkce: false,
      }),
    })
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const { hostname, pathname } = new URL(input instanceof Request ? input.url : String(input))
      if (hostname === 'localhost' || hostname === '127.0.0.1') return realFetch(input, init)
      if (hostname === 'graph.microsoft.com') return new Response(null, { status: 404 })
      if (pathname === '/userinfo') return Response.json(claims)
      if (!pathname.endsWith('/token')) throw new Error(`Unexpected request to ${hostname}`)
      const idToken = [{ alg: 'none' }, claims, {}]
        .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
        .join('.')
      return Response.json({ access_token: 'token', token_type: 'Bearer', id_token: idToken })
    })
  }

  function resetMail() {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    emailMailerMockFns.mockSendEmail.mockReset()
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
  }

  async function removeAccounts() {
    if (emails.length) await db.delete(user).where(inArray(user.email, emails.splice(0)))
  }

  async function tearDown() {
    await db.delete(oauthClient).where(eq(oauthClient.id, clientId))
    await db.delete(user).where(eq(user.id, ssoOwnerId))
    vi.unstubAllGlobals()
  }

  function newEmail() {
    const email = `${generateId()}@first-verification.test`
    emails.push(email)
    return email
  }

  function lastEmailTo(email: string): string {
    const sent = emailMailerMockFns.mockSendEmail.mock.calls.map(([message]) => message)
    return sent.filter((message) => message.to === email).at(-1)?.html ?? ''
  }

  /** A browser with its own cookies, which it sends with every request. */
  function browser() {
    const cookies = new Map<string, string>()

    async function send(path: string, body?: object) {
      const response = await auth.handler(
        new Request(`${ORIGIN}/api/auth${path}`, {
          method: body ? 'POST' : 'GET',
          headers: {
            'content-type': 'application/json',
            origin: ORIGIN,
            cookie: cookieHeader(),
          },
          ...(body ? { body: JSON.stringify(body) } : {}),
        })
      )
      for (const cookie of response.headers.getSetCookie()) {
        const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie) ?? []
        if (value) cookies.set(name, value)
        else cookies.delete(name)
      }
      return response
    }

    function cookieHeader() {
      return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
    }

    return {
      send,
      cookieHeader,
      cookieNames: () => [...cookies.keys()].sort(),
      /** The account the browser is signed in to, as the server sees it. */
      async session() {
        return (await (await send('/get-session')).json())?.user ?? null
      },
      /** Signs in through a provider, which asserts `asserted`, and returns where it lands. */
      async signInWith(provider: string, asserted: Claims) {
        claims = { name: 'First verification fixture', ...asserted }
        const isSso = provider === ssoProviderId
        const started = isSso
          ? await send('/sign-in/sso', { providerId: provider, callbackURL: '/workspace' })
          : await send('/sign-in/social', { provider, callbackURL: '/workspace' })
        const state = new URL((await started.json()).url).searchParams.get('state') ?? ''
        const query = new URLSearchParams({ code: 'code', state })
        const callback = isSso ? '/sso/callback' : '/callback'
        return (await send(`${callback}/${provider}?${query}`)).headers.get('location')
      },
      signUp: (email: string, password: string) =>
        send('/sign-up/email', { email, password, name: 'First verification fixture' }),
      signIn: (email: string, password: string) => send('/sign-in/email', { email, password }),
      /** Asks for a new code and enters it, as the verify page does. */
      async enterCode(email: string) {
        await send('/email-otp/send-verification-otp', { email, type: 'email-verification' })
        const otp = />\s*(\d{6})\s*</.exec(lastEmailTo(email))?.[1]
        return send('/email-otp/verify-email', { email, otp })
      },
    }
  }

  /** Whether this password signs in to the account, in a browser that never has. */
  async function passwordWorks(email: string, password: string) {
    return (await browser().signIn(email, password)).status === 200
  }

  async function userIdOf(email: string) {
    const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email))
    return row.id
  }

  /** What someone signed in to the account can leave behind besides a session. */
  async function authorizeAccess(userId: string) {
    const now = new Date()
    await db.insert(apiKey).values({
      id: generateId(),
      userId,
      name: 'First verification fixture',
      key: generateId(),
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(oauthTokenFamily).values({
      id: generateId(),
      clientId,
      userId,
      createdAt: now,
      expiresAt: new Date(now.getTime() + 86_400_000),
    })
  }

  async function accessOf(userId: string) {
    const [methods, apiKeys, grants] = await Promise.all([
      db.select().from(account).where(eq(account.userId, userId)),
      db.$count(apiKey, eq(apiKey.userId, userId)),
      db.$count(oauthTokenFamily, eq(oauthTokenFamily.userId, userId)),
    ])
    return { methods: methods.map(({ providerId }) => providerId).sort(), apiKeys, grants }
  }

  return {
    get auth() {
      return auth
    },
    ssoProviderId,
    vouched,
    setUp,
    resetMail,
    removeAccounts,
    tearDown,
    newEmail,
    lastEmailTo,
    browser,
    passwordWorks,
    userIdOf,
    authorizeAccess,
    accessOf,
  }
}

/** Waits until `count` queries of this test database are waiting for a lock. */
export async function waitForLockWaits(count: number) {
  await vi.waitFor(
    async () => {
      const [{ waiting }] = await db.execute<{ waiting: number }>(sql`
        SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'
      `)
      expect(waiting).toBe(count)
    },
    { timeout: 10_000, interval: 25 }
  )
}

/**
 * Holds the next session this auth instance creates for the account, where the sign-in has
 * accepted the person and is about to create it, until `release`. Sessions after it pass.
 */
export async function holdNextSessionCreation(auth: Auth, userId: string) {
  const reached = createDeferred<void>()
  const release = createDeferred<void>()
  let held = false
  const { internalAdapter } = await auth.$context
  const createSession = internalAdapter.createSession
  const spy = vi
    .spyOn(internalAdapter, 'createSession')
    .mockImplementation(async (...args: Parameters<typeof createSession>) => {
      if (!held && args[0] === userId) {
        held = true
        reached.resolve()
        await release.promise
      }
      return createSession(...args)
    })
  return {
    /** Resolves once the held sign-in is waiting to create its session. */
    reached: () => reached.promise,
    release: () => {
      release.resolve()
      spy.mockRestore()
    },
  }
}

/** Holds every write to `table` until `release`, as a transaction that has locked it. */
export async function holdTable(table: PgTable) {
  const held = createDeferred<void>()
  const release = createDeferred<void>()
  const holder = db.transaction(async (tx) => {
    await tx.execute(sql`LOCK TABLE ${table} IN ACCESS EXCLUSIVE MODE`)
    held.resolve()
    await release.promise
  })
  await held.promise
  return {
    release: async () => {
      release.resolve()
      await holder
    },
  }
}
