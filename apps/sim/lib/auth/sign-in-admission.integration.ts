/**
 * The login allowlist admits a person by their email, so a sign-in it governs needs that email
 * verified wherever this deployment can verify one. Real sign-ins run through Better Auth against
 * PostgreSQL, with only the providers' own HTTP endpoints and the mail provider faked.
 */

import { db, runOutsideTransactionContext } from '@sim/db'
import {
  account,
  member,
  organization,
  session,
  ssoProvider,
  user,
  verification,
} from '@sim/db/schema'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { isAccessRestrictedRedirect, isEmailUnconfirmedRedirect } from '@/lib/auth/constants'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const ORIGIN = 'http://localhost:3000'
const IDP = 'https://idp.sign-in-admission.test'
const ALLOWED_DOMAIN = 'allowed.sign-in-admission.test'
const TENANT = '11111111-2222-3333-4444-555555555555'
const PASSWORD = 'Sign-in-admission-fixture-password-64!'
const DESTINATION = '/workspace?from=sign-in'

interface Deployment {
  /** Whether it has a mail provider and asks for verification, so a code can be sent. */
  codes: boolean
  allowlist: boolean
  microsoftTenant?: string
  /** The organization every account on the deployment joins. */
  instanceOrganization?: string
}

interface Person {
  email: string
  /** The provider's stable id for them. */
  subject: string
}

let auth: typeof import('@/lib/auth/auth').auth
let createDesktopHandoffToken: typeof import('@/lib/auth/desktop-handoff').createDesktopHandoffToken
let claims: Record<string, unknown>
const emails: string[] = []

/** Better Auth reads its configuration once, so each deployment loads its own instance. */
function deploy({ codes, allowlist, microsoftTenant, instanceOrganization }: Deployment) {
  beforeAll(async () => {
    for (const [name, value] of Object.entries({
      EMAIL_VERIFICATION_ENABLED: String(codes),
      ALLOWED_LOGIN_DOMAINS: allowlist ? ALLOWED_DOMAIN : '',
      MICROSOFT_CLIENT_ID: 'microsoft-client',
      MICROSOFT_CLIENT_SECRET: 'microsoft-secret',
      MICROSOFT_TENANT_ID: microsoftTenant ?? '',
      GOOGLE_CLIENT_ID: 'google-client',
      GOOGLE_CLIENT_SECRET: 'google-secret',
      SSO_ENABLED: 'true',
      TRUSTED_ORIGINS: IDP,
      INSTANCE_ORG_NAME: instanceOrganization ?? '',
    }))
      vi.stubEnv(name, value)
    emailMailerMockFns.mockHasEmailService.mockReturnValue(codes)
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
    const realFetch = globalThis.fetch
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const { hostname, pathname } = new URL(input instanceof Request ? input.url : String(input))
      if (hostname === 'localhost' || hostname === '127.0.0.1') return realFetch(input, init)
      if (hostname === 'graph.microsoft.com') return new Response(null, { status: 404 })
      if (pathname.endsWith('/userinfo')) return Response.json(claims)
      if (pathname.endsWith('/token')) {
        const idToken = [{ alg: 'none' }, claims, {}]
          .map((part) => Buffer.from(JSON.stringify(part)).toString('base64url'))
          .join('.')
        return Response.json({ access_token: 'token', token_type: 'Bearer', id_token: idToken })
      }
      throw new Error(`Unexpected request to ${hostname}${pathname}`)
    })
    vi.resetModules()
    ;({ auth } = await import('@/lib/auth/auth'))
    ;({ createDesktopHandoffToken } = await import('@/lib/auth/desktop-handoff'))
  }, 90_000)

  afterAll(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })
}

afterEach(async () => {
  if (emails.length > 0) await db.delete(user).where(inArray(user.email, emails.splice(0)))
})

function person(domain = ALLOWED_DOMAIN): Person {
  const email = `${generateId()}@${domain}`
  emails.push(email)
  return { email, subject: generateId() }
}

function post(path: string, body: object, cookie = '', client = '203.0.113.1') {
  return auth.handler(
    new Request(`${ORIGIN}/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: ORIGIN,
        cookie,
        'x-forwarded-for': client,
      },
      body: JSON.stringify(body),
    })
  )
}

const cookiesOf = (response: Response) =>
  response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')

const hasSession = (response: Response) => /session_token=[^;]/.test(cookiesOf(response))

/** Where a provider sign-in leaves the browser, once the provider has sent it back. */
async function signInWith(
  start: { path: string; body: object; callback: string },
  asserted: Record<string, unknown>
) {
  claims = { name: 'Admission fixture', ...asserted }
  const started = await post(start.path, { ...start.body, callbackURL: DESTINATION })
  expect(started.status).toBe(200)
  const state = new URL((await started.json()).url).searchParams.get('state') ?? ''
  const response = await auth.handler(
    new Request(
      `${ORIGIN}/api/auth${start.callback}?${new URLSearchParams({ code: 'c', state })}`,
      {
        headers: { cookie: cookiesOf(started) },
      }
    )
  )
  expect(response.status).toBe(302)
  const to = new URL(response.headers.get('location') ?? '', ORIGIN)
  return { to, path: `${to.pathname}${to.search}`, signedIn: hasSession(response), response }
}

const signInWithProvider = (
  provider: 'microsoft' | 'google',
  { email, subject }: Person,
  proof: Record<string, unknown> = {}
) =>
  signInWith(
    { path: '/sign-in/social', body: { provider }, callback: `/callback/${provider}` },
    { sub: subject, email, ...proof }
  )

const accountOf = async ({ email }: Person) => {
  const [row] = await db
    .select({ id: user.id, emailVerified: user.emailVerified })
    .from(user)
    .where(eq(user.email, email))
  return row
}

/** An account this deployment held before it asked for verified emails, with its Microsoft link. */
async function existingMicrosoftAccount(
  { email, subject }: Person,
  values: { role?: string; emailVerified?: boolean } = {}
) {
  const id = generateId()
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Admission fixture',
    email,
    emailVerified: false,
    createdAt: now,
    updatedAt: now,
    ...values,
  })
  await db.insert(account).values({
    id: generateId(),
    accountId: subject,
    providerId: 'microsoft',
    userId: id,
    createdAt: now,
    updatedAt: now,
  })
  return id
}

function codeSentTo({ email }: Person): string | undefined {
  const message = emailMailerMockFns.mockSendEmail.mock.calls
    .map(([sent]) => sent)
    .filter((sent) => sent.to === email)
    .at(-1)
  return message && />\s*(\d{6})\s*</.exec(message.html)?.[1]
}

/** Asks for a code and enters it, as the verify page does in the browser that started the sign-in. */
async function verify(who: Person, started?: Response) {
  const requested = await post('/email-otp/send-verification-otp', {
    email: who.email,
    type: 'email-verification',
  })
  expect(requested.status).toBe(200)
  const otp = codeSentTo(who)
  expect(otp).toBeDefined()
  return post(
    '/email-otp/verify-email',
    { email: who.email, otp },
    started ? cookiesOf(started) : ''
  )
}

const verifyPage = ({ email }: Person) =>
  `/verify?${new URLSearchParams({ sendCode: 'true', redirectAfter: DESTINATION, email })}`

describe('a deployment with a login allowlist that can send codes', () => {
  deploy({ codes: true, allowlist: true })

  it('sends a Microsoft sign-in to verify its email, then lets it in for good', async () => {
    const member = person()

    const first = await signInWithProvider('microsoft', member)
    expect(first).toMatchObject({ path: verifyPage(member), signedIn: false })

    const verified = await verify(member, first.response)
    expect(verified.status).toBe(200)
    expect(hasSession(verified)).toBe(true)
    expect(await signInWithProvider('microsoft', member)).toMatchObject({
      path: DESTINATION,
      signedIn: true,
    })
  })

  it.each(['user', 'admin'])('asks the same of an existing account with role %s', async (role) => {
    const member = person()
    await existingMicrosoftAccount(member, { role })

    expect(await signInWithProvider('microsoft', member)).toMatchObject({
      path: verifyPage(member),
      signedIn: false,
    })
    expect(hasSession(await verify(member))).toBe(true)
  })

  it('removes a Microsoft sign-in the browser entering the code did not use', async () => {
    const owner = person()
    const { response } = await signInWithProvider('microsoft', person())

    await signInWithProvider('microsoft', owner)
    expect(hasSession(await verify(owner, response))).toBe(true)
    expect(await signInWithProvider('microsoft', owner)).toMatchObject({ signedIn: false })
  })

  it('answers an address outside the allowlist the same, and neither creates nor mails it', async () => {
    const outsider = person('elsewhere.test')
    const proof = async (who: Person) => {
      const { response } = await signInWithProvider('microsoft', who)
      return /sign_in_proof=([^;]+)/.exec(cookiesOf(response))?.[1]
    }
    const cookieShape = ({ response }: { response: Response }) =>
      response.headers
        .getSetCookie()
        .map((cookie) =>
          cookie.replace(/=[^;]*/, (value) => `=${decodeURIComponent(value).length}`)
        )

    const refused = await signInWithProvider('microsoft', outsider)
    expect(refused).toMatchObject({ path: verifyPage(outsider), signedIn: false })
    expect(cookieShape(refused)).toEqual(
      cookieShape(await signInWithProvider('microsoft', person()))
    )
    const allowed = person()
    for (const who of [outsider, allowed]) {
      const first = await proof(who)
      expect(decodeURIComponent(first ?? '')).toMatch(/^[a-zA-Z0-9]{32}:microsoft\./)
      expect(await proof(who)).toBe(first)
    }
    expect(await accountOf(outsider)).toBeUndefined()
    const requested = await post('/email-otp/send-verification-otp', {
      email: outsider.email,
      type: 'email-verification',
    })
    expect(requested.status).toBe(200)
    expect(codeSentTo(outsider)).toBeUndefined()
  })

  it('tells someone removed from the allowlist so once they have proven their address', async () => {
    const former = person('elsewhere.test')
    await existingMicrosoftAccount(former)

    expect(await signInWithProvider('microsoft', former)).toMatchObject({
      path: verifyPage(former),
    })
    const verified = await verify(former)
    expect(verified.status).toBe(403)
    expect(await verified.json()).toMatchObject({ code: 'ACCESS_RESTRICTED' })
  })

  it('answers wrong codes the same for an address off the allowlist', async () => {
    const guess = async (who: Person) => {
      await signInWithProvider('microsoft', who)
      await post('/email-otp/send-verification-otp', {
        email: who.email,
        type: 'email-verification',
      })
      const answers: unknown[] = []
      for (let attempt = 0; attempt < 5; attempt++) {
        /** From a new client each time, so no limit on one client answers for the code. */
        const answer = await post(
          '/email-otp/verify-email',
          { email: who.email, otp: '000000' },
          '',
          `198.51.100.${attempt + 1}`
        )
        answers.push([answer.status, await answer.json()])
      }
      return answers
    }
    expect(await guess(person())).toEqual(await guess(person('elsewhere.test')))
  })

  it('lets the owner in through a password reset when someone else signed in first', async () => {
    const owner = person()
    await signInWithProvider('microsoft', { ...owner, subject: generateId() })
    const refused = await signInWithProvider('microsoft', owner)
    expect(refused.path).toBe('/oauth-error?error=account_not_linked')

    await auth.api.requestPasswordReset({ body: { email: owner.email } })
    const mail = emailMailerMockFns.mockSendEmail.mock.calls
      .map(([sent]) => sent)
      .filter((sent) => sent.to === owner.email)
      .at(-1)
    const token = /reset-password\/([^?"&]+)/.exec(mail?.html ?? '')?.[1]
    expect((await post('/reset-password', { token, newPassword: PASSWORD })).status).toBe(200)
    const credentials = { email: owner.email, password: PASSWORD }
    const started = await post('/sign-in/email', credentials)
    expect(await started.json()).toMatchObject({ code: 'EMAIL_NOT_VERIFIED' })
    expect((await verify(owner, started)).status).toBe(200)
    expect(hasSession(await post('/sign-in/email', credentials))).toBe(true)
  })

  it.each([
    ['Microsoft confirming the address', 'microsoft', { xms_edov: true }],
    ['Google confirming the address', 'google', { email_verified: true }],
  ] as const)('signs in directly with %s', async (_, provider, proof) => {
    expect(await signInWithProvider(provider, person(), proof)).toMatchObject({
      path: DESTINATION,
      signedIn: true,
    })
  })

  it('signs in through a trusted identity provider, which verifies the address', async () => {
    const owner = person()
    const employee = person()
    const ownerId = await existingMicrosoftAccount(owner, { emailVerified: true })
    const providerId = `admission-${generateId()}`
    await db.insert(ssoProvider).values({
      id: generateId(),
      providerId,
      userId: ownerId,
      issuer: IDP,
      domain: ALLOWED_DOMAIN,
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

    const signIn = await signInWith(
      { path: '/sign-in/sso', body: { providerId }, callback: `/sso/callback/${providerId}` },
      { sub: employee.subject, email: employee.email }
    )

    expect(signIn).toMatchObject({ path: DESTINATION, signedIn: true })
    expect(await accountOf(employee)).toMatchObject({ emailVerified: true })
  })

  it('creates an account for a directory or a password sign-up, which verifies with a code', async () => {
    const provisioned = person()
    await auth.api.createUser({
      body: { email: provisioned.email, name: 'Provisioned', data: { emailVerified: false } },
    })
    expect(await accountOf(provisioned)).toMatchObject({ emailVerified: false })

    const newcomer = person()
    const signUp = await post('/sign-up/email', {
      email: newcomer.email,
      password: PASSWORD,
      name: 'Newcomer',
    })
    expect(signUp.status).toBe(200)
    expect(hasSession(signUp)).toBe(false)
    expect(hasSession(await verify(newcomer))).toBe(true)
  })

  it('leaves an open session working, the desktop app it signs in included', async () => {
    const member = person()
    const signedIn = await signInWithProvider('microsoft', member, { xms_edov: true })
    const { id } = (await accountOf(member)) ?? { id: '' }
    await db.update(user).set({ emailVerified: false }).where(eq(user.id, id))

    const read = await auth.handler(
      new Request(`${ORIGIN}/api/auth/get-session`, {
        headers: { cookie: cookiesOf(signedIn.response) },
      })
    )
    expect((await read.json()).user).toMatchObject({ email: member.email })
    const [open] = await db.select().from(session).where(eq(session.userId, id))
    const authorizing = { userId: id, sessionId: open.id, createdAt: new Date() }
    await createDesktopHandoffToken(authorizing)
    expect(await db.select().from(session).where(eq(session.userId, id))).toHaveLength(2)
  })
})

describe('an allowlisted deployment whose accounts all join one organization', () => {
  const slug = `admission-${generateId()}`
  deploy({ codes: true, allowlist: true, instanceOrganization: slug })

  const membershipOf = async (who: Person) => {
    const [row] = await db
      .select({ role: member.role })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(and(eq(user.email, who.email), eq(organization.slug, slug)))
    return row?.role
  }
  const signUp = ({ email }: Person) =>
    post('/sign-up/email', { email, password: PASSWORD, name: 'Newcomer' })
  const idOf = async (who: Person) => (await accountOf(who))?.id ?? ''

  /** Signs someone in who provisions the organization, so whoever comes next is an ordinary member. */
  async function provision() {
    const owner = person()
    const { response } = await signInWithProvider('microsoft', owner)
    await verify(owner, response)
    expect(await membershipOf(owner)).toBe('owner')
    const [row] = await db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.slug, slug))
    return { owner, organizationId: row.id }
  }

  async function remove(who: Person, organizationId: string) {
    const userId = await idOf(who)
    const [row] = await db.select({ id: member.id }).from(member).where(eq(member.userId, userId))
    const { removeUserFromOrganization } = await import('@/lib/billing/organizations/membership')
    expect(
      await removeUserFromOrganization({ userId, organizationId, memberId: row.id })
    ).toMatchObject({ success: true, removed: true })
    expect(await membershipOf(who)).toBeUndefined()
  }

  afterEach(async () => {
    await db.delete(organization).where(eq(organization.slug, slug))
  })

  it.each([
    ['Microsoft sign-in', (who: Person) => signInWithProvider('microsoft', who)],
    ['password sign-up', signUp],
  ])('adds an account from a %s only once its email is verified', async (_, start) => {
    const newcomer = person()

    await start(newcomer)
    expect(await accountOf(newcomer)).toMatchObject({ emailVerified: false })
    expect(await db.select().from(organization).where(eq(organization.slug, slug))).toEqual([])

    expect((await verify(newcomer)).status).toBe(200)
    expect(await membershipOf(newcomer)).toBe('owner')
  })

  it('adds it as well when another provider confirms the address instead of a code', async () => {
    const newcomer = person()
    await signUp(newcomer)

    const signedIn = await signInWithProvider('google', newcomer, { email_verified: true })
    expect(signedIn.signedIn).toBe(true)
    expect(await membershipOf(newcomer)).toBe('owner')
  })

  it('does not add an account an administrator only looks into', async () => {
    const admin = person()
    const newcomer = person()
    await existingMicrosoftAccount(admin, { role: 'admin' })
    await signUp(newcomer)
    const { id } = (await accountOf(newcomer)) ?? { id: '' }

    const signedIn = await signInWithProvider('microsoft', admin, { xms_edov: true })
    const looked = await post(
      '/admin/impersonate-user',
      { userId: id },
      cookiesOf(signedIn.response)
    )
    expect(looked.status).toBe(200)
    expect(await membershipOf(newcomer)).toBeUndefined()
  })

  it('does not bring back a member who was removed', async () => {
    const { organizationId } = await provision()
    const removed = person()
    const { response } = await signInWithProvider('microsoft', removed)
    await verify(removed, response)
    expect(await membershipOf(removed)).toBe('member')
    await remove(removed, organizationId)

    expect(await signInWithProvider('microsoft', removed)).toMatchObject({ signedIn: true })
    expect(await membershipOf(removed)).toBeUndefined()
  })

  it('does not bring back a member added and removed before their first sign-in', async () => {
    const { organizationId } = await provision()
    const removed = person()
    await signUp(removed)
    const { ensureUserInOrganization } = await import('@/lib/billing/organizations/membership')
    const userId = await idOf(removed)
    await ensureUserInOrganization({ userId, organizationId, role: 'member' })
    await remove(removed, organizationId)

    expect(hasSession(await verify(removed))).toBe(true)
    expect(await membershipOf(removed)).toBeUndefined()
  })

  it('does not bring back a member removed after another of their sign-ins saw the join pending', async () => {
    const { organizationId } = await provision()
    const removed = person()
    await signUp(removed)
    const userId = await idOf(removed)
    const { finishPostponedInstanceOrganizationJoin } =
      await import('@/lib/organizations/instance-org')

    await db.transaction(
      (tx) =>
        runOutsideTransactionContext(async () => {
          /** Fixes what this sign-in reads to the time before the other one. */
          await tx.select().from(user).where(eq(user.id, userId))
          expect(hasSession(await verify(removed))).toBe(true)
          await remove(removed, organizationId)
          await finishPostponedInstanceOrganizationJoin(userId, tx)
        }),
      { isolationLevel: 'repeatable read' }
    )
    expect(await membershipOf(removed)).toBeUndefined()
  })

  it('does not bring back an owner who handed the organization over and was removed', async () => {
    const successor = person()
    const removed = person()
    await signUp(successor)
    await signUp(removed)
    const { createOrganizationWithOwner } =
      await import('@/lib/billing/organizations/create-organization')
    const { ensureUserInOrganization, transferOrganizationOwnership } =
      await import('@/lib/billing/organizations/membership')
    const [currentOwnerUserId, newOwnerUserId] = [await idOf(removed), await idOf(successor)]
    const { organizationId } = await createOrganizationWithOwner({
      ownerUserId: currentOwnerUserId,
      name: slug,
      slug,
    })
    await ensureUserInOrganization({ userId: newOwnerUserId, organizationId, role: 'member' })
    expect(
      await transferOrganizationOwnership({ organizationId, currentOwnerUserId, newOwnerUserId })
    ).toMatchObject({ success: true })
    await remove(removed, organizationId)

    expect(hasSession(await verify(removed))).toBe(true)
    expect(await membershipOf(removed)).toBeUndefined()
  })

  it('tries again at the next sign-in when joining fails', async () => {
    await provision()
    const newcomer = person()
    const signedUp = await signUp(newcomer)
    /** Two organizations with the slug: which of them is meant is the operator's to say. */
    const duplicateId = generateId()
    await db.insert(organization).values({ id: duplicateId, name: slug, slug })

    expect(hasSession(await verify(newcomer, signedUp))).toBe(true)
    expect(await membershipOf(newcomer)).toBeUndefined()

    await db.delete(organization).where(eq(organization.id, duplicateId))
    const credentials = { email: newcomer.email, password: PASSWORD }
    expect(hasSession(await post('/sign-in/email', credentials))).toBe(true)
    expect(await membershipOf(newcomer)).toBe('member')
  })

  it('does not add an account whose first sign-in comes after the record expired', async () => {
    await provision()
    const latecomer = person()
    await signUp(latecomer)
    const userId = await idOf(latecomer)
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId))
    await db
      .update(verification)
      .set({ expiresAt: new Date(Date.now() - 1000) })
      .where(eq(verification.value, userId))

    const credentials = { email: latecomer.email, password: PASSWORD }
    expect(hasSession(await post('/sign-in/email', credentials))).toBe(true)
    expect(await membershipOf(latecomer)).toBeUndefined()
  })

  it('leaves the transaction of a sign-in usable when the record cannot be read', async () => {
    const { finishPostponedInstanceOrganizationJoin } =
      await import('@/lib/organizations/instance-org')

    await db.transaction(async (tx) => {
      await tx.execute(sql`set local search_path to pg_catalog`)
      await finishPostponedInstanceOrganizationJoin(generateId(), tx)
      await expect(tx.execute(sql`select 1 as alive`)).resolves.toMatchObject([{ alive: 1 }])
    })
  })

  it('adds an account an administrator creates at once, though it is not verified', async () => {
    await provision()
    const provisioned = person()
    await auth.api.createUser({ body: { email: provisioned.email, name: 'Provisioned' } })
    expect(await accountOf(provisioned)).toMatchObject({ emailVerified: false })
    expect(await membershipOf(provisioned)).toBe('member')
  })

  it('opens every one of several first sign-ins in the organization', async () => {
    const { organizationId } = await provision()
    const newcomer = person()
    await signUp(newcomer)
    const userId = await idOf(newcomer)
    await db.update(user).set({ emailVerified: true }).where(eq(user.id, userId))

    const credentials = { email: newcomer.email, password: PASSWORD }
    await Promise.all(Array.from({ length: 4 }, () => post('/sign-in/email', credentials)))
    const sessions = await db
      .select({ active: session.activeOrganizationId })
      .from(session)
      .where(eq(session.userId, userId))
    expect(sessions).toEqual(Array.from({ length: 4 }, () => ({ active: organizationId })))
  })
})

describe('a deployment with a login allowlist that cannot send codes', () => {
  deploy({ codes: false, allowlist: true })

  it('refuses a new Microsoft sign-in alike on and off the allowlist, creating nothing', async () => {
    const member = person()
    const outsider = person('elsewhere.test')

    const refused = await signInWithProvider('microsoft', member)
    expect(refused.to.pathname).toBe('/oauth-error')
    expect(isEmailUnconfirmedRedirect(refused.to.searchParams.get('error') ?? '')).toBe(true)
    expect(refused.signedIn).toBe(false)
    expect(await signInWithProvider('microsoft', outsider)).toMatchObject({ path: refused.path })
    expect(await accountOf(member)).toBeUndefined()
    expect(await accountOf(outsider)).toBeUndefined()
  })

  it.each(['user', 'admin'])(
    'refuses an existing Microsoft account with role %s until its address is confirmed',
    async (role) => {
      const member = person()
      await existingMicrosoftAccount(member, { role })

      const refused = await signInWithProvider('microsoft', member)
      expect(refused.to.pathname).toBe('/oauth-error')
      expect(isEmailUnconfirmedRedirect(refused.to.searchParams.get('error') ?? '')).toBe(true)
      expect(refused.signedIn).toBe(false)
      expect(await signInWithProvider('microsoft', member, { xms_edov: true })).toMatchObject({
        signedIn: true,
      })
    }
  )

  it('keeps password accounts working, whose email nothing here can verify', async () => {
    const { email } = person()
    const signUp = await post('/sign-up/email', { email, password: PASSWORD, name: 'Admin' })
    expect(hasSession(signUp)).toBe(true)
    expect(hasSession(await post('/sign-in/email', { email, password: PASSWORD }))).toBe(true)
  })
})

describe('a deployment that can send codes and whose Microsoft sign-in takes only its own tenant', () => {
  deploy({ codes: true, allowlist: true, microsoftTenant: TENANT })

  it('asks that tenant’s accounts for a code too', async () => {
    const member = person()
    expect(await signInWithProvider('microsoft', member)).toMatchObject({
      path: verifyPage(member),
      signedIn: false,
    })
  })
})

describe('a deployment without codes whose Microsoft sign-in takes only its own tenant', () => {
  deploy({ codes: false, allowlist: true, microsoftTenant: TENANT })

  it('still refuses another provider that does not confirm the address', async () => {
    const refused = await signInWithProvider('google', person(), { email_verified: false })
    expect(isEmailUnconfirmedRedirect(refused.to.searchParams.get('error') ?? '')).toBe(true)
    expect(refused.signedIn).toBe(false)
  })

  it('admits that tenant’s accounts by the allowlist', async () => {
    expect(await signInWithProvider('microsoft', person())).toMatchObject({ signedIn: true })

    const refused = await signInWithProvider('microsoft', person('elsewhere.test'))
    expect(isAccessRestrictedRedirect(refused.to.searchParams.get('error') ?? '')).toBe(true)
    expect(refused.signedIn).toBe(false)
  })
})

describe.each([true, false])('a deployment without an allowlist, codes %s', (codes) => {
  deploy({ codes, allowlist: false })

  it('signs a Microsoft account in as before', async () => {
    const anyone = person('elsewhere.test')
    expect(await signInWithProvider('microsoft', anyone)).toMatchObject({
      path: DESTINATION,
      signedIn: true,
    })
    expect(await accountOf(anyone)).toMatchObject({ emailVerified: false })
  })
})
