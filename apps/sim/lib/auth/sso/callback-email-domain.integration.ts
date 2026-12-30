import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { db } from '@sim/db'
import { account, member, organization, session, ssoProvider, user } from '@sim/db/schema'
import { emailMailerMock } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { buildSsoErrorCallbackPath, readSsoErrorCode } from '@/lib/auth/sso/error-callback'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const PROVIDER_DOMAIN = 'verified-tenant.test'

/**
 * Drives a real OIDC sign-in through Better Auth's SSO callback against PostgreSQL, with a local
 * IdP the tenant controls: whatever address its userinfo asserts is what the callback receives.
 */
describe('SSO callback user writes in PostgreSQL', () => {
  let auth: typeof import('@/lib/auth/auth').auth
  let idp: Server
  let idpOrigin: string
  let assertedEmail: string
  let assertedSubject: string
  let ownerId: string
  let providerId: string
  let createdEmails: string[]
  let whileTokenPending: () => Promise<void>

  beforeAll(async () => {
    idp = createServer(async (request, response) => {
      if (request.url === '/token') await whileTokenPending()
      response.writeHead(200, { 'content-type': 'application/json' })
      if (request.url === '/token') {
        response.end(
          JSON.stringify({
            access_token: 'idp-access-token',
            token_type: 'Bearer',
            expires_in: 600,
          })
        )
        return
      }
      response.end(JSON.stringify({ sub: assertedSubject, email: assertedEmail, name: 'Asserted' }))
    })
    await new Promise<void>((resolve) => idp.listen(0, '127.0.0.1', resolve))
    idpOrigin = `http://127.0.0.1:${(idp.address() as AddressInfo).port}`
    vi.stubEnv('SSO_ENABLED', 'true')
    vi.stubEnv('TRUSTED_ORIGINS', idpOrigin)
    ;({ auth } = await import('@/lib/auth/auth'))
  }, 90_000)

  afterAll(async () => {
    vi.unstubAllEnvs()
    await new Promise((resolve) => idp.close(resolve))
  })

  beforeEach(async () => {
    ownerId = generateId()
    providerId = `tenant-idp-${generateId()}`
    assertedSubject = generateId()
    createdEmails = []
    whileTokenPending = async () => {}
    const now = new Date()
    await db.insert(user).values({
      id: ownerId,
      name: 'Tenant administrator',
      email: `${ownerId}@${PROVIDER_DOMAIN}`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
  })

  afterEach(async () => {
    await db.delete(ssoProvider).where(eq(ssoProvider.providerId, providerId))
    await db.delete(user).where(eq(user.id, ownerId))
    if (createdEmails.length > 0) await db.delete(user).where(inArray(user.email, createdEmails))
  })

  async function registerProvider(
    options: {
      overrideUserInfo?: boolean
      organizationId?: string
      ownerApproved?: boolean
      jitProvisioningEnabled?: boolean
    } = {}
  ) {
    await db.insert(ssoProvider).values({
      id: generateId(),
      providerId,
      userId: ownerId,
      organizationId: options.organizationId,
      ownerApprovedAt: options.ownerApproved === false ? null : undefined,
      jitProvisioningEnabled: options.jitProvisioningEnabled,
      issuer: idpOrigin,
      domain: PROVIDER_DOMAIN,
      domainVerified: true,
      oidcConfig: JSON.stringify({
        issuer: idpOrigin,
        clientId: 'tenant-client',
        clientSecret: 'tenant-client-secret',
        authorizationEndpoint: `${idpOrigin}/authorize`,
        tokenEndpoint: `${idpOrigin}/token`,
        userInfoEndpoint: `${idpOrigin}/userinfo`,
        jwksEndpoint: `${idpOrigin}/jwks`,
        pkce: false,
        overrideUserInfo: options.overrideUserInfo ?? false,
      }),
    })
  }

  /** Starts the sign-in, then returns from the IdP to the callback as the browser would. */
  async function signIn(
    callbackUrl: string,
    idpAnswer: Record<string, string>,
    browserCookie?: string
  ) {
    const started = await auth.handler(
      new Request('http://localhost:3000/api/auth/sign-in/sso', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost:3000' },
        body: JSON.stringify({
          providerId,
          callbackURL: callbackUrl,
          errorCallbackURL: buildSsoErrorCallbackPath({ callbackUrl }),
        }),
      })
    )
    expect(started.status).toBe(200)
    const { url } = (await started.json()) as { url: string }
    const state = new URL(url).searchParams.get('state') ?? ''
    expect(state).not.toBe('')
    const cookie = [
      ...started.headers.getSetCookie().map((value) => value.split(';')[0]),
      ...(browserCookie ? [browserCookie] : []),
    ].join('; ')
    const callback = new URL(`http://localhost:3000/api/auth/sso/callback/${providerId}`)
    callback.search = new URLSearchParams({ ...idpAnswer, state }).toString()
    return auth.handler(new Request(callback, { headers: { cookie } }))
  }

  function signInAs(email: string, browserCookie?: string) {
    assertedEmail = email
    createdEmails.push(email)
    return signIn('/workspace', { code: 'authorization-code' }, browserCookie)
  }

  function redirectOf(response: Response) {
    expect(response.status).toBe(302)
    return new URL(response.headers.get('location') ?? '', 'http://localhost:3000')
  }

  async function userByEmail(email: string) {
    const [row] = await db.select({ id: user.id }).from(user).where(eq(user.email, email))
    return row
  }

  it('creates no user or account for an asserted address outside the verified domain', async () => {
    await registerProvider()
    const victim = `ceo-${generateId()}@unverified-victim.test`

    const response = await signInAs(victim)

    expect(readSsoErrorCode(redirectOf(response).searchParams)).toBe('sso_provisioning_failed')
    expect(await userByEmail(victim)).toBeUndefined()
    expect(
      await db.select({ id: account.id }).from(account).where(eq(account.providerId, providerId))
    ).toHaveLength(0)
  })

  it('still creates the user for an asserted address inside the verified domain', async () => {
    await registerProvider()
    const member = `member-${generateId()}@${PROVIDER_DOMAIN}`

    const response = await signInAs(member)

    const redirect = redirectOf(response)
    expect(redirect.pathname).toBe('/workspace')
    expect(redirect.searchParams.has('error')).toBe(false)
    expect(await userByEmail(member)).toBeDefined()
  })

  it('reports the sign-up method without the tenant’s provider name', async () => {
    await registerProvider()

    const response = await signInAs(
      `member-${generateId()}@${PROVIDER_DOMAIN}`,
      `sim_sign_up=${Date.now() + 10 * 60_000}`
    )

    expect(redirectOf(response).pathname).toBe('/workspace')
    const signUpCookies = response.headers
      .getSetCookie()
      .filter((value) => value.startsWith('sim_sign_up='))
    expect(signUpCookies).toHaveLength(1)
    expect(signUpCookies[0]).toMatch(/^sim_sign_up=sso;/)
  })

  it('keeps a linked user’s email when the IdP later asserts an address outside the domain', async () => {
    await registerProvider({ overrideUserInfo: true })
    const member = `member-${generateId()}@${PROVIDER_DOMAIN}`
    await signInAs(member)
    const linked = await userByEmail(member)
    expect(linked).toBeDefined()

    const victim = `ceo-${generateId()}@unverified-victim.test`
    const response = await signInAs(victim)

    expect(readSsoErrorCode(redirectOf(response).searchParams)).toBe('sso_provisioning_failed')
    expect(await userByEmail(member)).toEqual(linked)
    expect(await userByEmail(victim)).toBeUndefined()
  })

  it('keeps the destination and the reason through repeated denied sign-ins', async () => {
    await registerProvider()
    const destination = '/invite/invitation-id?token=invitation-token'
    let callbackUrl = destination

    for (let attempt = 0; attempt < 3; attempt++) {
      const response = await signIn(callbackUrl, {
        error: 'access_denied',
        error_description: 'User is not assigned to the client application.',
      })
      const { searchParams } = redirectOf(response)
      expect(readSsoErrorCode(searchParams)).toBe('access_denied')
      callbackUrl = searchParams.get('callbackUrl') ?? ''
      expect(callbackUrl).toBe(destination)
    }
  })

  describe('existing accounts', () => {
    let providerOrganizationId: string
    let otherOrganizationId: string

    beforeEach(async () => {
      providerOrganizationId = generateId()
      otherOrganizationId = generateId()
      await db.insert(organization).values(
        [providerOrganizationId, otherOrganizationId].map((id) => ({
          id,
          name: 'SSO account access test',
          slug: id,
          createdAt: new Date(),
        }))
      )
    })

    afterEach(async () => {
      await db
        .delete(organization)
        .where(inArray(organization.id, [providerOrganizationId, otherOrganizationId]))
    })

    async function existingAccount(
      organizationId: string,
      role: string,
      options: { linked?: boolean; emailVerified?: boolean } = {}
    ) {
      const userId = generateId()
      const email = `${userId}@${PROVIDER_DOMAIN}`
      const now = new Date()
      await db.insert(user).values({
        id: userId,
        name: 'Existing account',
        email,
        emailVerified: options.emailVerified ?? true,
        createdAt: now,
        updatedAt: now,
      })
      await db.insert(member).values({ id: generateId(), userId, organizationId, role })
      if (options.linked) {
        await db.insert(account).values({
          id: generateId(),
          accountId: assertedSubject,
          providerId,
          userId,
          createdAt: now,
          updatedAt: now,
        })
      }
      return { userId, email }
    }

    async function footholds(userId: string) {
      const links = await db
        .select({ id: account.id })
        .from(account)
        .where(eq(account.userId, userId))
      const sessions = await db
        .select({ id: session.id })
        .from(session)
        .where(eq(session.userId, userId))
      return { links: links.length, sessions: sessions.length }
    }

    it('neither links nor signs in to an account of another organization', async () => {
      await registerProvider({
        organizationId: providerOrganizationId,
        jitProvisioningEnabled: false,
      })
      const victim = await existingAccount(otherOrganizationId, 'admin')

      const response = await signInAs(victim.email)

      expect(readSsoErrorCode(redirectOf(response).searchParams)).toBe('unable to link account')
      expect(await footholds(victim.userId)).toEqual({ links: 0, sessions: 0 })
    })

    it('leaves an account that moved to another organization untouched when its old link is used', async () => {
      await registerProvider({
        organizationId: providerOrganizationId,
        jitProvisioningEnabled: false,
      })
      const moved = await existingAccount(otherOrganizationId, 'member', {
        linked: true,
        emailVerified: false,
      })

      const response = await signInAs(moved.email)

      expect(readSsoErrorCode(redirectOf(response).searchParams)).toBe('sso_account_conflict')
      expect(await footholds(moved.userId)).toEqual({ links: 1, sessions: 0 })
      const [row] = await db
        .select({ emailVerified: user.emailVerified })
        .from(user)
        .where(eq(user.id, moved.userId))
      expect(row.emailVerified).toBe(false)
    })

    it('does not link the owner to a provider no owner approved', async () => {
      await registerProvider({ organizationId: providerOrganizationId, ownerApproved: false })
      const owner = await existingAccount(providerOrganizationId, 'owner')

      const response = await signInAs(owner.email)

      expect(readSsoErrorCode(redirectOf(response).searchParams)).toBe('unable to link account')
      expect(await footholds(owner.userId)).toEqual({ links: 0, sessions: 0 })
    })

    it('stops signing in a linked owner once the provider loses its approval', async () => {
      await registerProvider({ organizationId: providerOrganizationId, ownerApproved: false })
      const owner = await existingAccount(providerOrganizationId, 'owner', { linked: true })

      const response = await signInAs(owner.email)

      expect(readSsoErrorCode(redirectOf(response).searchParams)).toBe(
        'sso_owner_approval_required'
      )
      expect(await footholds(owner.userId)).toEqual({ links: 1, sessions: 0 })
    })

    it.each([
      { linked: false, code: 'unable to link account' },
      { linked: true, code: 'sso_owner_approval_required' },
    ])(
      'refuses the owner when the approval lands while the provider stalls its answer (linked: $linked)',
      async ({ linked, code }) => {
        await registerProvider({ organizationId: providerOrganizationId, ownerApproved: false })
        const owner = await existingAccount(providerOrganizationId, 'owner', { linked })
        whileTokenPending = async () => {
          await db
            .update(ssoProvider)
            .set({ ownerApprovedAt: new Date(0) })
            .where(eq(ssoProvider.providerId, providerId))
        }

        const response = await signInAs(owner.email)

        expect(readSsoErrorCode(redirectOf(response).searchParams)).toBe(code)
        expect(await footholds(owner.userId)).toEqual({ links: linked ? 1 : 0, sessions: 0 })
      }
    )

    it.each([
      { role: 'owner', ownerApproved: true },
      { role: 'member', ownerApproved: false },
    ])(
      'links and signs in an existing $role of its own organization (approved: $ownerApproved)',
      async ({ role, ownerApproved }) => {
        await registerProvider({ organizationId: providerOrganizationId, ownerApproved })
        const person = await existingAccount(providerOrganizationId, role)

        const response = await signInAs(person.email)

        expect(redirectOf(response).pathname).toBe('/workspace')
        expect(await footholds(person.userId)).toEqual({ links: 1, sessions: 1 })
      }
    )
  })
})
