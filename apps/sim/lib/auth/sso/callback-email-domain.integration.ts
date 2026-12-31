import { execFileSync } from 'node:child_process'
import { createHash, createSign } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { inflateRawSync } from 'node:zlib'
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
const SP_ENTITY_ID = 'http://localhost:3000'

/** A throwaway signing key and certificate, so no private key is committed. */
function createSamlSigner() {
  const directory = mkdtempSync(path.join(tmpdir(), 'sso-saml-'))
  try {
    const [key, cert] = ['key.pem', 'cert.pem'].map((name) => path.join(directory, name))
    const options = '-x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=tenant-idp'.split(' ')
    execFileSync('openssl', ['req', ...options, '-keyout', key, '-out', cert], { stdio: 'ignore' })
    return { key: readFileSync(key, 'utf8'), cert: readFileSync(cert, 'utf8') }
  } finally {
    rmSync(directory, { recursive: true })
  }
}

/**
 * A login response with a signed assertion. The signed parts are written in exclusive canonical
 * form, so their text is exactly what the verifier hashes.
 */
function signedSamlResponse(input: {
  signer: ReturnType<typeof createSamlSigner>
  issuer: string
  acsUrl: string
  requestId: string
  subject: string
  email: string
}) {
  const now = Date.now()
  const at = (offsetMs: number) => new Date(now + offsetMs).toISOString()
  const id = `_${generateId()}`
  const open = `<saml:Assertion xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" IssueInstant="${at(0)}" Version="2.0"><saml:Issuer>${input.issuer}</saml:Issuer>`
  const rest = `<saml:Subject><saml:NameID>${input.subject}</saml:NameID><saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><saml:SubjectConfirmationData InResponseTo="${input.requestId}" NotOnOrAfter="${at(60_000)}" Recipient="${input.acsUrl}"></saml:SubjectConfirmationData></saml:SubjectConfirmation></saml:Subject><saml:Conditions NotBefore="${at(-60_000)}" NotOnOrAfter="${at(60_000)}"><saml:AudienceRestriction><saml:Audience>${SP_ENTITY_ID}</saml:Audience></saml:AudienceRestriction></saml:Conditions><saml:AuthnStatement AuthnInstant="${at(0)}" SessionIndex="${id}"><saml:AuthnContext><saml:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:Password</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement><saml:AttributeStatement><saml:Attribute Name="email"><saml:AttributeValue>${input.email}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement></saml:Assertion>`
  const digest = createHash('sha256').update(`${open}${rest}`).digest('base64')
  const signedInfo = `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:CanonicalizationMethod Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:CanonicalizationMethod><ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></ds:SignatureMethod><ds:Reference URI="#${id}"><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform><ds:Transform Algorithm="http://www.w3.org/2001/10/xml-exc-c14n#"></ds:Transform></ds:Transforms><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod><ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`
  const signature = createSign('RSA-SHA256').update(signedInfo).sign(input.signer.key, 'base64')
  const certificate = input.signer.cert.replace(/-----[^-]+-----|\s/g, '')
  return Buffer.from(
    `<samlp:Response xmlns:samlp="urn:oasis:names:tc:SAML:2.0:protocol" Destination="${input.acsUrl}" ID="_${generateId()}" InResponseTo="${input.requestId}" IssueInstant="${at(0)}" Version="2.0"><saml:Issuer xmlns:saml="urn:oasis:names:tc:SAML:2.0:assertion">${input.issuer}</saml:Issuer><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Success"></samlp:StatusCode></samlp:Status>${open}<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">${signedInfo}<ds:SignatureValue>${signature}</ds:SignatureValue><ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certificate}</ds:X509Certificate></ds:X509Data></ds:KeyInfo></ds:Signature>${rest}</samlp:Response>`
  ).toString('base64')
}

/**
 * Drives real OIDC and SAML sign-ins through Better Auth's SSO callbacks against PostgreSQL, with an
 * IdP the tenant controls: whatever address it asserts is what the callback receives.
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

  /** Asks for the sign-in, answering where the browser is sent and the cookies it carries. */
  async function startSignIn(callbackUrl: string) {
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
    return {
      idpParams: new URL(url).searchParams,
      cookies: started.headers.getSetCookie().map((value) => value.split(';')[0]),
    }
  }

  /** Starts the sign-in, then returns from the IdP to the callback as the browser would. */
  async function signIn(
    callbackUrl: string,
    idpAnswer: Record<string, string>,
    browserCookie?: string
  ) {
    const { idpParams, cookies } = await startSignIn(callbackUrl)
    const state = idpParams.get('state') ?? ''
    expect(state).not.toBe('')
    const cookie = [...cookies, ...(browserCookie ? [browserCookie] : [])].join('; ')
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

    describe('over SAML', () => {
      let signer: ReturnType<typeof createSamlSigner>
      let acsUrl: string

      beforeAll(() => {
        signer = createSamlSigner()
      })

      async function registerSamlProvider(ownerApproved: boolean) {
        acsUrl = `http://localhost:3000/api/auth/sso/saml2/callback/${providerId}`
        await db.insert(ssoProvider).values({
          id: generateId(),
          providerId,
          userId: ownerId,
          organizationId: providerOrganizationId,
          ownerApprovedAt: ownerApproved ? undefined : null,
          jitProvisioningEnabled: false,
          issuer: idpOrigin,
          domain: PROVIDER_DOMAIN,
          domainVerified: true,
          samlConfig: JSON.stringify({
            issuer: idpOrigin,
            entryPoint: `${idpOrigin}/sso`,
            cert: signer.cert,
            callbackUrl: acsUrl,
            wantAssertionsSigned: true,
            idpMetadata: { metadata: '' },
            spMetadata: {
              metadata: `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${SP_ENTITY_ID}"><md:SPSSODescriptor AuthnRequestsSigned="false" WantAssertionsSigned="false" protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol"><md:AssertionConsumerService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST" Location="${acsUrl}" index="1"/></md:SPSSODescriptor></md:EntityDescriptor>`,
            },
          }),
        })
      }

      async function signInOverSaml(email: string) {
        const { idpParams, cookies } = await startSignIn('/workspace')
        const request = inflateRawSync(
          Buffer.from(idpParams.get('SAMLRequest') ?? '', 'base64')
        ).toString()
        return auth.handler(
          new Request(acsUrl, {
            method: 'POST',
            headers: {
              'content-type': 'application/x-www-form-urlencoded',
              origin: idpOrigin,
              cookie: cookies.join('; '),
            },
            body: new URLSearchParams({
              RelayState: idpParams.get('RelayState') ?? '',
              SAMLResponse: signedSamlResponse({
                signer,
                issuer: idpOrigin,
                acsUrl,
                requestId: / ID="([^"]+)"/.exec(request)?.[1] ?? '',
                subject: assertedSubject,
                email,
              }),
            }),
          })
        )
      }

      it('signs in the owner through a provider an owner approved', async () => {
        await registerSamlProvider(true)
        const owner = await existingAccount(providerOrganizationId, 'owner')

        const response = await signInOverSaml(owner.email)

        const redirect = redirectOf(response)
        expect(redirect.searchParams.get('error')).toBeNull()
        expect(redirect.pathname).toBe('/workspace')
        expect(await footholds(owner.userId)).toEqual({ links: 1, sessions: 1 })
      })

      it.each([
        { account: 'the owner without approval', ownOrganization: true, role: 'owner' },
        { account: 'a member of another organization', ownOrganization: false, role: 'member' },
      ])('neither links nor signs in $account', async ({ ownOrganization, role }) => {
        await registerSamlProvider(false)
        const refused = await existingAccount(
          ownOrganization ? providerOrganizationId : otherOrganizationId,
          role
        )

        const response = await signInOverSaml(refused.email)

        expect(readSsoErrorCode(redirectOf(response).searchParams)).toBe('unable_to_link_account')
        expect(await footholds(refused.userId)).toEqual({ links: 0, sessions: 0 })
      })
    })
  })
})
