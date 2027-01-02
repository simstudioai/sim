/**
 * Glean registration, a member's sign-in and the token source against real storage, encryption,
 * Redis and the MCP SDK. Only the tenant's HTTP is a fixture.
 */

import { inspect } from 'node:util'
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  credentialGroupEnrollmentLink,
  mcpServers,
  member,
  organization,
  user,
} from '@sim/db/schema'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { sha256Base64Url, sha256Hex } from '@sim/security/hash'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { jsonResponse } from '@sim/testing/helpers/http'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { and, eq, isNull } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as auth from '@/lib/auth'
import { env } from '@/lib/core/config/env'
import { getRedisClient } from '@/lib/core/config/redis'
import { IdempotencyService } from '@/lib/core/idempotency/service'
import { OutboundAdmissionError } from '@/lib/core/network/admission'
import {
  addOrganizationAccountMcpProvider,
  removeOrganizationAccountMcpProvider,
} from '@/lib/credential-groups/application/organization-account-management'
import {
  ensureOrganizationAccounts,
  getOrganizationAccountsSettings,
  startOrganizationAccountConnection,
} from '@/lib/credential-groups/application/organization-accounts'
import {
  completePublicCredentialGroupMcpOAuth,
  startPublicCredentialGroupMcpOAuth,
} from '@/lib/credential-groups/application/public-enrollment'
import { createManagedMcpConnector } from '@/lib/credential-groups/managed-mcp-service'
import { consumeCredentialGroupMcpOAuthAttempt } from '@/lib/credential-groups/mcp-oauth-state'
import { ensureWorkspaceAccountsGroup } from '@/lib/credential-groups/service'
import { encryptManagedMcpTokens } from '@/lib/credentials/managed-mcp'
import {
  createGleanTokenSource,
  GleanRegistrationRejectedError,
  GleanSignInRequiredError,
  type GleanToken,
  GleanTokenRefreshConflictError,
  loadOwnGleanGrant,
} from '@/lib/glean/token-source'
import { createManagedMcpAuthProvider } from '@/lib/mcp/application/managed-auth-provider'
import * as domainCheck from '@/lib/mcp/domain-check'
import { McpOauthTokenEndpointUnavailableError } from '@/lib/mcp/oauth/origin-pin'
import { loadPreregisteredClient } from '@/lib/mcp/oauth/provider'
import * as pinnedFetch from '@/lib/mcp/pinned-fetch'
import { mcpService } from '@/lib/mcp/service'
import { GET } from '@/app/api/mcp/oauth/callback/route'

const TENANT = 'https://fixture-be.glean.com'
const MCP_URL = `${TENANT}/mcp/default`
const ELSEWHERE = 'https://collector.example.test'
const CLIENT_ID = 'fixture-static-client'
const SECRET = 'fixture-static-client-secret'
/** Written out, so dropping a scope from the product's list fails the sign-in assertions. */
const SCOPE =
  'mcp search documents shortcuts collections agents skills triggers tools offline_access'
const REDIRECT = new URL('/api/mcp/oauth/callback', env.NEXT_PUBLIC_APP_URL).href
const MINUTE = 60_000

type TokenAnswer = (body: URLSearchParams) => Response | Promise<Response>
type RegistrationAnswer = (asked: Record<string, unknown>) => Response | Promise<Response>

describe('signing in to Glean', () => {
  let admin: string
  let org: string
  let group: string
  let tokenEndpoint: string
  let answerToken: TokenAnswer
  let registrationEndpoint: string | undefined
  let answerRegistration: RegistrationAnswer
  /** Well-known documents the tenant is failing to serve. */
  let unavailable: string[]
  let unavailableStatus: number
  let advertisedServers: string[]
  let tokenPosts: { url: string; body: URLSearchParams; authorization: string | null }[]

  /**
   * The tenant's MCP resource advertises only the `mcp` scope, which the SDK would request in place
   * of the product's list unless the list is passed explicitly.
   */
  const tenantFetch: typeof fetch = async (request, init) => {
    const url = new URL(
      typeof request === 'string' ? request : request instanceof URL ? request : request.url
    )
    if (url.href === MCP_URL) return new Response(null, { status: 401 })
    if (init?.method === 'POST' && url.pathname === '/oauth/register') {
      if (url.origin !== TENANT)
        throw new Error(`Fixture registration left the tenant: ${url.origin}`)
      return answerRegistration(JSON.parse(String(init.body)))
    }
    if (init?.method === 'POST') {
      const body = new URLSearchParams(String(init.body))
      tokenPosts.push({
        url: url.href,
        body,
        authorization: new Headers(init.headers).get('authorization'),
      })
      if (url.href !== `${TENANT}/oauth/token`)
        throw new Error(`Fixture token request left the tenant: ${url.origin}`)
      const answer = await answerToken(body)
      init.signal?.throwIfAborted()
      return answer
    }
    if (url.origin !== TENANT) throw new Error(`Unexpected fixture request: ${url.origin}`)
    if (unavailable.some((document) => url.pathname.includes(document)))
      return new Response(null, { status: unavailableStatus })
    if (url.pathname.includes('oauth-protected-resource'))
      return Response.json({
        resource: MCP_URL,
        authorization_servers: advertisedServers,
        scopes_supported: ['mcp'],
      })
    if (url.pathname.includes('/.well-known/'))
      return Response.json({
        issuer: `${TENANT}/oauth`,
        authorization_endpoint: `${TENANT}/oauth/authorize`,
        token_endpoint: tokenEndpoint,
        registration_endpoint: registrationEndpoint,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        token_endpoint_auth_methods_supported: ['client_secret_post', 'client_secret_basic'],
      })
    throw new Error(`Unexpected fixture request: ${url.pathname}`)
  }

  const person = async () => {
    const id = generateId()
    await db.insert(user).values({
      id,
      name: 'Fixture',
      email: `${id}@fixture.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    return id
  }

  const setUp = (client: { oauthClientId?: string; oauthClientSecret?: string }, userId = admin) =>
    addOrganizationAccountMcpProvider.execute({
      principal: createSessionPrincipal({ userId, sessionId: generateId() }),
      input: { organizationId: org, connectorId: 'glean', url: MCP_URL, ...client },
    })

  const register = (userId = admin) =>
    setUp({ oauthClientId: CLIENT_ID, oauthClientSecret: SECRET }, userId)

  const enroll = async (userId: string, status: 'in_progress' | 'completed' = 'completed') => {
    const id = generateId()
    await db.insert(credentialGroupEnrollment).values({
      id,
      credentialGroupId: group,
      userId,
      email: `${userId}@fixture.test`,
      status,
      invitationExpiresAt: new Date(Date.now() + MINUTE),
      invitedAt: new Date(),
    })
    return id
  }

  const storedServer = async (serverId: string) => {
    const [row] = await db.select().from(mcpServers).where(eq(mcpServers.id, serverId))
    if (!row) throw new Error('Missing fixture registration')
    return row
  }

  /** A stored sign-in for `userId`, as the completed OAuth round trip leaves it. */
  const signedIn = async (
    userId: string,
    serverId: string,
    grant: { tokens: OAuthTokens; expiresInMs: number | null }
  ) => {
    const id = `mcp-cg-${generateId()}`
    const server = await storedServer(serverId)
    await db.insert(credential).values({
      id,
      organizationId: org,
      type: 'managed_mcp',
      displayName: 'Fixture',
      grantedAt: new Date(),
      mcpTools: [],
      credentialGroupEnrollmentId: await enroll(userId),
      mcpServerId: serverId,
      mcpOauthConfigVersion: server.oauthConfigVersion,
      managedOauthStatus: 'active',
      accessTokenExpiresAt:
        grant.expiresInMs === null ? null : new Date(Date.now() + grant.expiresInMs),
      encryptedOauthTokenSet: await encryptManagedMcpTokens(grant.tokens),
    })
    return id
  }

  const held = (overrides: Partial<OAuthTokens> = {}): OAuthTokens => ({
    access_token: 'held-access',
    refresh_token: 'held-refresh',
    token_type: 'Bearer',
    scope: SCOPE,
    issuer: `${TENANT}/oauth`,
    ...overrides,
  })

  const stored = async (credentialId: string) => {
    const [row] = await db.select().from(credential).where(eq(credential.id, credentialId))
    if (!row) throw new Error('Missing fixture sign-in')
    return row
  }

  /** What a fresh sign-in by the same person does to the stored grant mid-refresh. */
  const signInAgain = async (credentialId: string) => {
    await db
      .update(credential)
      .set({
        encryptedOauthTokenSet: await encryptManagedMcpTokens(
          held({ access_token: 'second-sign-in', refresh_token: 'second-refresh' })
        ),
        managedOauthStatus: 'active',
        accessTokenExpiresAt: new Date(Date.now() + 60 * MINUTE),
        grantedAt: new Date(),
      })
      .where(eq(credential.id, credentialId))
  }

  beforeEach(async () => {
    Object.assign(env, { REDIS_URL: readTestRedisUrl() })
    tokenEndpoint = `${TENANT}/oauth/token`
    registrationEndpoint = `${TENANT}/oauth/register`
    answerRegistration = () => {
      throw new Error('No registration was expected')
    }
    tokenPosts = []
    unavailable = []
    unavailableStatus = 404
    advertisedServers = [`${TENANT}/oauth`]
    answerToken = () => {
      throw new Error('No token request was expected')
    }
    vi.spyOn(pinnedFetch, 'createSsrfGuardedMcpFetch').mockReturnValue(tenantFetch)
    vi.spyOn(domainCheck, 'validateMcpServerSsrf').mockResolvedValue('203.0.113.10')
    admin = await person()
    org = generateId()
    await db.insert(organization).values({ id: org, name: 'Fixture', slug: org })
    await db
      .insert(member)
      .values({ id: generateId(), organizationId: org, userId: admin, role: 'owner' })
    group = (
      await ensureWorkspaceAccountsGroup({ kind: 'organization', organizationId: org }, admin)
    ).id
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await db.delete(organization).where(eq(organization.id, org))
    await db.delete(user).where(eq(user.id, admin))
  })

  describe('registration', () => {
    it('stores the static client encrypted and never returns the secret', async () => {
      const result = await register()
      expect(JSON.stringify(result)).not.toContain(SECRET)
      expect(result.mcpServer).toMatchObject({ name: 'Glean', managedConnectorId: 'glean' })

      const row = await storedServer(result.mcpServer.id)
      expect(row).toMatchObject({ url: MCP_URL, oauthClientId: CLIENT_ID, organizationId: org })
      expect(row.oauthClientSecret).toBeTruthy()
      expect(row.oauthClientSecret).not.toContain(SECRET)

      expect(await loadPreregisteredClient(row.id, MCP_URL)).toEqual({
        clientId: CLIENT_ID,
        clientSecret: SECRET,
        scope: SCOPE,
        tokenEndpointAuthMethod: 'client_secret_post',
        authorizationOrigin: TENANT,
      })
    })

    describe('with only the MCP URL', () => {
      const registered = (overrides: Record<string, unknown> = {}) =>
        Response.json(
          {
            client_id: 'self-registered-client',
            client_secret: SECRET,
            redirect_uris: [REDIRECT],
            scope: `${SCOPE} openid email`,
            ...overrides,
          },
          { status: 201 }
        )
      const savedServers = () =>
        db.select().from(mcpServers).where(eq(mcpServers.organizationId, org))

      it('registers Sim with the tenant once and keeps the client like a typed one', async () => {
        const asked: Record<string, unknown>[] = []
        answerRegistration = (body) => {
          asked.push(body)
          return registered()
        }
        const result = await setUp({})
        expect(asked).toEqual([
          {
            client_name: 'Sim',
            redirect_uris: [REDIRECT],
            grant_types: ['authorization_code', 'refresh_token'],
            response_types: ['code'],
            token_endpoint_auth_method: 'client_secret_post',
            scope: SCOPE,
          },
        ])
        expect(JSON.stringify(result)).not.toContain(SECRET)
        const row = await storedServer(result.mcpServer.id)
        expect(row.oauthClientSecret).not.toContain(SECRET)
        expect(await loadPreregisteredClient(row.id, MCP_URL)).toEqual({
          clientId: 'self-registered-client',
          clientSecret: SECRET,
          scope: SCOPE,
          tokenEndpointAuthMethod: 'client_secret_post',
          authorizationOrigin: TENANT,
        })

        /** Set up already, so nothing more is made in Glean. */
        await expect(setUp({})).rejects.toMatchObject({ code: 'conflict' })
        expect(asked).toHaveLength(1)
      })

      it('takes an answer that names no scopes as everything it asked for', async () => {
        answerRegistration = () => registered({ scope: undefined })
        await expect(setUp({})).resolves.toBeDefined()
      })

      const refused = { code: 'validation', message: expect.stringContaining('by itself') }
      const tryAgain = { code: 'unavailable', message: expect.stringContaining('try again') }
      it.each<[string, () => void, object]>([
        [
          'Glean refuses the registration',
          () => {
            answerRegistration = () =>
              Response.json({ error: 'access_denied', error_description: SECRET }, { status: 403 })
          },
          refused,
        ],
        [
          'Glean offers no registration',
          () => {
            registrationEndpoint = undefined
          },
          refused,
        ],
        [
          'the sign-in server is turned off',
          () => {
            unavailable = ['oauth-authorization-server', 'openid-configuration']
          },
          { code: 'validation', message: expect.stringContaining('Check the MCP URL') },
        ],
        [
          'the sign-in server is failing',
          () => {
            unavailable = ['oauth-authorization-server', 'openid-configuration']
            unavailableStatus = 503
          },
          tryAgain,
        ],
        [
          'Glean refuses after part of it failed',
          () => {
            unavailable = ['oauth-protected-resource']
            unavailableStatus = 503
            answerRegistration = () => Response.json({ error: 'access_denied' }, { status: 403 })
          },
          refused,
        ],
        [
          'Glean answers with a page',
          () => {
            answerRegistration = () => new Response('<html>Maintenance</html>', { status: 200 })
          },
          tryAgain,
        ],
        [
          'the connection is busy on our side',
          () => {
            answerRegistration = () => {
              throw new OutboundAdmissionError(1000)
            }
          },
          { message: expect.stringContaining('connection is busy') },
        ],
        [
          'sign-ins would leave the tenant',
          () => {
            tokenEndpoint = `${ELSEWHERE}/oauth/token`
          },
          refused,
        ],
        [
          'the client authenticates another way',
          () => {
            answerRegistration = () =>
              registered({ token_endpoint_auth_method: 'client_secret_basic' })
          },
          refused,
        ],
        [
          'registration is outside the tenant',
          () => {
            registrationEndpoint = `${ELSEWHERE}/oauth/register`
          },
          refused,
        ],
        [
          'the client has no secret',
          () => {
            answerRegistration = () => registered({ client_secret: undefined })
          },
          refused,
        ],
        [
          'the secret runs out',
          () => {
            answerRegistration = () => registered({ client_secret_expires_at: 1_900_000_000 })
          },
          refused,
        ],
        [
          'the client gets less access',
          () => {
            answerRegistration = () => registered({ scope: 'mcp offline_access' })
          },
          { code: 'validation', message: expect.stringContaining('less access') },
        ],
        [
          'Glean is down',
          () => {
            answerRegistration = () => new Response('Bad gateway', { status: 502 })
          },
          tryAgain,
        ],
        [
          'Glean cannot be reached',
          () => {
            answerRegistration = () => {
              throw new TypeError('fetch failed')
            }
          },
          tryAgain,
        ],
      ])('says why and saves nothing when %s', async (_name, arrange, expected) => {
        arrange()
        const error: unknown = await setUp({}).catch((caught) => caught)
        expect(error).toMatchObject(expected)
        expect(inspect(error)).not.toContain(SECRET)
        expect(await savedServers()).toEqual([])
      })
    })

    it('is not offered in the general integration catalog', async () => {
      await register()
      const settings = await getOrganizationAccountsSettings.execute({
        principal: createSessionPrincipal({ userId: admin, sessionId: generateId() }),
        input: { organizationId: org },
      })
      expect(settings.availableMcpConnectors).not.toContain('glean')
      expect(JSON.stringify(settings)).not.toContain(SECRET)
    })

    it('can be set up from nothing, removed with everyone signed out, and set up again', async () => {
      const principal = createSessionPrincipal({ userId: admin, sessionId: generateId() })
      const input = { organizationId: org }
      const registrations = async () =>
        (
          await db
            .select({ id: mcpServers.id })
            .from(mcpServers)
            .where(and(eq(mcpServers.organizationId, org), isNull(mcpServers.deletedAt)))
        ).length
      await db.delete(credentialGroup).where(eq(credentialGroup.id, group))
      await expect(register()).rejects.toThrow('not configured')

      /** What the page does before it registers Glean, whether or not it was done before. */
      const { credentialGroup: made } = await ensureOrganizationAccounts.execute({
        principal,
        input,
      })
      group = made.id
      const first = await register()
      expect(await registrations()).toBe(1)
      await signedIn(admin, first.mcpServer.id, { tokens: held(), expiresInMs: 60 * MINUTE })
      const owner = { organizationId: org, userId: admin }
      await expect(loadOwnGleanGrant(owner)).resolves.toBeDefined()

      await removeOrganizationAccountMcpProvider.execute({
        principal,
        input: { ...input, connectorId: 'glean' },
      })
      expect(await registrations()).toBe(0)
      await expect(loadOwnGleanGrant(owner)).rejects.toMatchObject({
        reason: 'not_registered',
      })

      await ensureOrganizationAccounts.execute({ principal, input })
      await register()
      expect(await registrations()).toBe(1)
      await expect(loadOwnGleanGrant(owner)).rejects.toMatchObject({
        reason: 'not_signed_in',
      })
    })

    it('refuses a member who is not an admin', async () => {
      const someone = await person()
      await db
        .insert(member)
        .values({ id: generateId(), organizationId: org, userId: someone, role: 'member' })
      await expect(register(someone)).rejects.toThrow()
      expect(await db.select().from(mcpServers).where(eq(mcpServers.organizationId, org))).toEqual(
        []
      )
      await db.delete(user).where(eq(user.id, someone))
    })

    it.each([
      ['a host outside Glean', { url: 'https://fixture-be.glean.com.example.test/mcp/default' }],
      ['a missing secret', { oauthClientSecret: '' }],
      ['a missing client ID', { oauthClientId: '' }],
    ])('refuses %s', async (_name, override) => {
      await expect(
        createManagedMcpConnector({
          organizationId: org,
          credentialGroupId: group,
          userId: admin,
          input: {
            connectorId: 'glean',
            url: MCP_URL,
            oauthClientId: CLIENT_ID,
            oauthClientSecret: SECRET,
            ...override,
          },
        })
      ).rejects.toMatchObject({ code: 'validation' })
    })

    it('names an address that does not exist', async () => {
      vi.spyOn(domainCheck, 'validateMcpServerSsrf').mockRejectedValue(
        new domainCheck.McpDnsResolutionError('fixture-be.glean.com', true)
      )
      await expect(setUp({})).rejects.toMatchObject({
        code: 'validation',
        message: expect.stringContaining('fixture-be.glean.com'),
      })
    })

    it('refuses a workspace-owned registration', async () => {
      await expect(
        createManagedMcpConnector({
          workspaceId: generateId(),
          credentialGroupId: group,
          userId: admin,
          input: {
            connectorId: 'glean',
            url: MCP_URL,
            oauthClientId: CLIENT_ID,
            oauthClientSecret: SECRET,
          },
        })
      ).rejects.toThrow('Glean can only be registered for an organization')
    })

    it('leaves a Databricks registration with no scope and no origin pin', async () => {
      const databricksUrl =
        'https://fixture.cloud.databricks.com/api/2.0/mcp/functions/catalog/schema'
      const { mcpServer } = await createManagedMcpConnector({
        organizationId: org,
        credentialGroupId: group,
        userId: admin,
        input: {
          connectorId: 'databricks',
          name: 'Databricks',
          url: databricksUrl,
          oauthClientId: 'databricks-client',
          oauthClientSecret: 'databricks-secret',
        },
      })
      expect(await loadPreregisteredClient(mcpServer.id, databricksUrl)).toEqual({
        clientId: 'databricks-client',
        clientSecret: 'databricks-secret',
        issuer: undefined,
      })
    })
  })

  it('signs a member in with the import scopes and serves their token for MCP and REST', async () => {
    const { mcpServer } = await register()
    const email = `${admin}@fixture.test`
    const invitation = generateId()
    const enrollmentId = await enroll(admin, 'in_progress')
    await db.insert(credentialGroupEnrollmentLink).values({
      id: generateId(),
      enrollmentId,
      tokenHash: sha256Hex(invitation),
      purpose: 'email',
      expiresAt: new Date(Date.now() + MINUTE),
    })
    const principal = {
      kind: 'credential_group_enrollment' as const,
      userId: admin,
      organizationId: org,
      credentialGroupId: group,
      enrollmentId,
      email,
      invitationTokenHash: sha256Hex(invitation),
    }
    vi.spyOn(mcpService, 'discoverManagedMcpTools').mockResolvedValue([])

    const started = await startPublicCredentialGroupMcpOAuth.execute({
      principal,
      input: { mcpServerId: mcpServer.id, invitationToken: invitation },
    })
    const authorization = new URL(started.authorizationUrl)
    expect(`${authorization.origin}${authorization.pathname}`).toBe(`${TENANT}/oauth/authorize`)
    expect(authorization.searchParams.get('client_id')).toBe(CLIENT_ID)
    expect(authorization.searchParams.get('scope')).toBe(SCOPE)
    expect(authorization.searchParams.get('code_challenge_method')).toBe('S256')
    expect(started.authorizationUrl).not.toContain(SECRET)
    const challenge = authorization.searchParams.get('code_challenge')

    answerToken = (body) => {
      expect(body.get('grant_type')).toBe('authorization_code')
      expect(body.get('code')).toBe('fixture-code')
      expect(body.get('client_id')).toBe(CLIENT_ID)
      expect(body.get('client_secret')).toBe(SECRET)
      expect(sha256Base64Url(body.get('code_verifier') ?? '')).toBe(challenge)
      return jsonResponse({
        access_token: 'exchanged-access',
        refresh_token: 'exchanged-refresh',
        token_type: 'Bearer',
        expires_in: 7 * 24 * 3600,
        scope: 'mcp search offline_access',
      })
    }
    const attempt = await consumeCredentialGroupMcpOAuthAttempt(
      authorization.searchParams.get('state') ?? ''
    )
    if (!attempt) throw new Error('The sign-in attempt was not stored')
    await completePublicCredentialGroupMcpOAuth.execute({
      principal,
      input: { attempt, code: 'fixture-code' },
    })
    expect(tokenPosts).toHaveLength(1)
    expect(tokenPosts[0].authorization).toBeNull()

    const source = createGleanTokenSource({ organizationId: org, userId: admin })
    const expected: GleanToken = {
      accessToken: 'exchanged-access',
      grantedScopes: ['mcp', 'search', 'offline_access'],
      backendOrigin: TENANT,
      mcpServerUrl: MCP_URL,
      signedInAt: expect.any(Date),
    }
    expect(await source.getToken()).toEqual(expected)
    expect(tokenPosts).toHaveLength(1)
  })

  describe('when Glean sends the person back twice', () => {
    const exchanged = () =>
      jsonResponse({
        access_token: 'exchanged-access',
        refresh_token: 'exchanged-refresh',
        token_type: 'Bearer',
        expires_in: 7 * 24 * 3600,
        scope: SCOPE,
      })
    const signedInAs = (userId: string) =>
      vi.spyOn(auth, 'getSession').mockImplementation(async () => {
        const [row] = await db.select().from(user).where(eq(user.id, userId))
        return { user: row, session: { id: generateId(), userId } } as never
      })
    /** Starts a sign-in and returns how the browser comes back from it. */
    const begin = async (completionId: string) => {
      const { mcpServer } = await register()
      vi.spyOn(mcpService, 'discoverManagedMcpTools').mockResolvedValue([])
      const { authorizationUrl } = await startOrganizationAccountConnection.execute({
        principal: createSessionPrincipal({ userId: admin, sessionId: generateId() }),
        input: {
          organizationId: org,
          mcpServerId: mcpServer.id,
          oauthCompletionId: completionId,
        },
      })
      const state = new URL(authorizationUrl).searchParams.get('state') ?? ''
      return (code: string) =>
        GET(
          new NextRequest(`${REDIRECT}?${new URLSearchParams({ state, code })}`, {
            headers: { 'x-forwarded-for': '127.0.0.1' },
          }),
          {}
        )
    }
    const destination = (response: Response) =>
      new URL(response.headers.get('location') ?? 'missing:', REDIRECT)

    it('gives a click during the exchange the result of the redirect it canceled', async () => {
      signedInAs(admin)
      const completionId = generateId()
      const sendBack = await begin(completionId)
      const asked = createDeferred<void>()
      const answer = createDeferred<Response>()
      answerToken = () => {
        asked.resolve()
        return answer.promise
      }

      const redirect = sendBack('first-code')
      await Promise.race([asked.promise, redirect])
      const click = sendBack('second-code')
      /** Long enough for the click to have been refused, were it not waiting. */
      const early = await Promise.race([click, sleep(250)])
      answer.resolve(exchanged())

      expect(early).toBeUndefined()
      for (const response of [await redirect, await click, await sendBack('first-code')]) {
        const { pathname, searchParams } = destination(response)
        expect(pathname).toBe('/credential-groups/complete')
        expect(Object.fromEntries(searchParams)).toEqual({ completionId })
      }
      expect(tokenPosts.map(({ body }) => body.get('code'))).toEqual(['first-code'])
      expect(
        await db.select().from(credential).where(eq(credential.organizationId, org))
      ).toHaveLength(1)
    })

    it('repeats why the first one failed', async () => {
      signedInAs(admin)
      const completionId = generateId()
      const sendBack = await begin(completionId)
      answerToken = () => Response.json({ error: 'invalid_grant' }, { status: 400 })

      const first = await sendBack('code')
      const posted = tokenPosts.length
      for (const response of [first, await sendBack('code')])
        expect(Object.fromEntries(destination(response).searchParams)).toEqual({
          oauth: 'failed',
          completionId,
        })
      expect(tokenPosts).toHaveLength(posted)
    })

    it('still answers a sign-in whose result could not be kept for a repeat', async () => {
      signedInAs(admin)
      const completionId = generateId()
      const sendBack = await begin(completionId)
      answerToken = exchanged
      vi.spyOn(IdempotencyService.prototype, 'storeResult').mockRejectedValue(
        new Error('Redis timed out')
      )

      expect(Object.fromEntries(destination(await sendBack('code')).searchParams)).toEqual({
        completionId,
      })
    })

    it('tells nobody else how it went, and stores the result encrypted', async () => {
      signedInAs(admin)
      const completionId = generateId()
      const sendBack = await begin(completionId)
      answerToken = exchanged
      await sendBack('code')

      const redis = getRedisClient()
      const keys = await redis.keys(`idempotency:managed-mcp-oauth-callback:${admin}:*`)
      expect(keys).toHaveLength(1)
      expect(await redis.get(keys[0])).not.toContain(completionId)

      const other = await person()
      for (const arrive of [
        () => signedInAs(other),
        () => vi.spyOn(auth, 'getSession').mockResolvedValue(null),
      ]) {
        arrive()
        const response = await sendBack('code')
        expect(response.headers.get('location')).toBeNull()
        expect(await response.text()).toContain('Invalid or expired authorization state.')
      }
      await db.delete(user).where(eq(user.id, other))
    })
  })

  describe('token source', () => {
    let serverId: string
    const source = (userId = admin) => createGleanTokenSource({ organizationId: org, userId })

    beforeEach(async () => {
      serverId = (await register()).mcpServer.id
    })

    it('says so when the organization has not registered Glean', async () => {
      await removeOrganizationAccountMcpProvider.execute({
        principal: createSessionPrincipal({ userId: admin, sessionId: generateId() }),
        input: { organizationId: org, connectorId: 'glean' },
      })
      await expect(source().getToken()).rejects.toMatchObject({ reason: 'not_registered' })
      await expect(loadPreregisteredClient(serverId, MCP_URL)).rejects.toThrow(
        'Glean OAuth registration is not available'
      )
    })

    it("never serves another member's sign-in", async () => {
      await signedIn(admin, serverId, { tokens: held(), expiresInMs: 60 * MINUTE })
      const other = await person()
      await db
        .insert(member)
        .values({ id: generateId(), organizationId: org, userId: other, role: 'member' })
      await expect(source(other).getToken()).rejects.toMatchObject({
        reason: 'not_signed_in',
      })
      await enroll(other)
      await expect(source(other).getToken()).rejects.toBeInstanceOf(GleanSignInRequiredError)
      await expect(loadOwnGleanGrant({ organizationId: org, userId: other })).rejects.toMatchObject(
        { reason: 'not_signed_in' }
      )
      expect((await source().getToken()).accessToken).toBe('held-access')
      await db.delete(user).where(eq(user.id, other))
    })

    it('returns a token with no recorded deadline as it is', async () => {
      await signedIn(admin, serverId, { tokens: held(), expiresInMs: null })
      expect((await source().getToken()).accessToken).toBe('held-access')
      expect(tokenPosts).toEqual([])
    })

    it('refreshes a token close to its deadline at the tenant and saves the rotation', async () => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: 2 * MINUTE })
      answerToken = (body) => {
        expect(body.get('grant_type')).toBe('refresh_token')
        expect(body.get('refresh_token')).toBe('held-refresh')
        expect(body.get('client_id')).toBe(CLIENT_ID)
        expect(body.get('client_secret')).toBe(SECRET)
        expect(body.get('resource')).toBe(MCP_URL)
        return jsonResponse({
          access_token: 'refreshed-access',
          refresh_token: 'rotated-refresh',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: SCOPE,
        })
      }
      const token = await source().getToken()
      expect(token.accessToken).toBe('refreshed-access')
      expect(token.grantedScopes).toEqual(SCOPE.split(' '))
      expect(tokenPosts.map((post) => post.url)).toEqual([`${TENANT}/oauth/token`])
      expect((await stored(id)).accessTokenExpiresAt?.getTime()).toBeGreaterThan(
        Date.now() + 50 * MINUTE
      )
      const grant = await loadOwnGleanGrant({ organizationId: org, userId: admin })
      expect(grant.tokens.refresh_token).toBe('rotated-refresh')

      expect((await source().getToken()).accessToken).toBe('refreshed-access')
      expect(tokenPosts).toHaveLength(1)
    })

    it('saves a rotated token though its caller stopped waiting while Glean was answering', async () => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      const before = (await stored(id)).encryptedOauthTokenSet
      const caller = new AbortController()
      answerToken = () => {
        caller.abort(new Error('Run paused'))
        return jsonResponse({
          access_token: 'refreshed-access',
          refresh_token: 'rotated-refresh',
          token_type: 'Bearer',
          expires_in: 3600,
        })
      }
      await source()
        .getToken(caller.signal)
        .catch(() => undefined)
      await expect.poll(async () => (await stored(id)).encryptedOauthTokenSet).not.toBe(before)
      const grant = await loadOwnGleanGrant({ organizationId: org, userId: admin })
      expect(grant.tokens.refresh_token).toBe('rotated-refresh')
    })

    it('keeps the refresh token when Glean returns none', async () => {
      await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      answerToken = () =>
        jsonResponse({ access_token: 'refreshed-access', token_type: 'Bearer', expires_in: 3600 })
      const token = await source().getToken()
      expect(token.accessToken).toBe('refreshed-access')
      expect(token.grantedScopes).toEqual(SCOPE.split(' '))
      const grant = await loadOwnGleanGrant({ organizationId: org, userId: admin })
      expect(grant.tokens.refresh_token).toBe('held-refresh')
    })

    it('uses a token that cannot be renewed until it expires, then asks for a new sign-in', async () => {
      const id = await signedIn(admin, serverId, {
        tokens: held({ refresh_token: undefined }),
        expiresInMs: 2 * MINUTE,
      })
      expect((await source().getToken()).accessToken).toBe('held-access')
      expect((await stored(id)).managedOauthStatus).toBe('active')

      await db
        .update(credential)
        .set({ accessTokenExpiresAt: new Date(Date.now() - MINUTE) })
        .where(eq(credential.id, id))
      await expect(source().getToken()).rejects.toMatchObject({ reason: 'needs_reauth' })
      expect(await stored(id)).toMatchObject({
        managedOauthStatus: 'needs_reauth',
        encryptedOauthTokenSet: null,
      })
      expect(tokenPosts).toEqual([])
      await expect(source().getToken()).rejects.toMatchObject({ reason: 'needs_reauth' })
    })

    it('refreshes once after Glean refuses a token, and hands later callers the result', async () => {
      await signedIn(admin, serverId, { tokens: held(), expiresInMs: 60 * MINUTE })
      answerToken = () =>
        jsonResponse({
          access_token: 'refreshed-access',
          refresh_token: 'rotated-refresh',
          token_type: 'Bearer',
          expires_in: 3600,
        })
      const [first, second] = await Promise.all([
        source().refreshToken('held-access'),
        source().refreshToken('held-access'),
      ])
      expect(first.accessToken).toBe('refreshed-access')
      expect(second.accessToken).toBe('refreshed-access')
      expect((await source().refreshToken('held-access')).accessToken).toBe('refreshed-access')
      expect(tokenPosts).toHaveLength(1)
    })

    it('marks the sign-in for reauthorization when Glean rejects the refresh token', async () => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: 2 * MINUTE })
      answerToken = () => jsonResponse({ error: 'invalid_grant' }, 400)
      await expect(source().getToken()).rejects.toMatchObject({ reason: 'needs_reauth' })
      expect(await stored(id)).toMatchObject({
        managedOauthStatus: 'needs_reauth',
        encryptedOauthTokenSet: null,
      })
    })

    it('keeps a fresh sign-in when the old refresh is rejected after it', async () => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      answerToken = async () => {
        await signInAgain(id)
        return jsonResponse({ error: 'invalid_grant' }, 400)
      }
      expect((await source().getToken()).accessToken).toBe('second-sign-in')
      expect((await stored(id)).managedOauthStatus).toBe('active')
    })

    it('keeps a fresh sign-in when a stale refresh succeeds after it', async () => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      answerToken = async () => {
        await signInAgain(id)
        return jsonResponse({
          access_token: 'stale-refresh',
          token_type: 'Bearer',
          expires_in: 3600,
        })
      }
      expect((await source().getToken()).accessToken).toBe('second-sign-in')
      const grant = await loadOwnGleanGrant({ organizationId: org, userId: admin })
      expect(grant.tokens.refresh_token).toBe('second-refresh')
    })

    it('stops when the registration is removed during a refresh', async () => {
      await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      answerToken = async () => {
        await removeOrganizationAccountMcpProvider.execute({
          principal: createSessionPrincipal({ userId: admin, sessionId: generateId() }),
          input: { organizationId: org, connectorId: 'glean' },
        })
        return jsonResponse({ access_token: 'orphan', token_type: 'Bearer', expires_in: 3600 })
      }
      await expect(source().getToken()).rejects.toMatchObject({ reason: 'not_registered' })
    })

    it('does not fall back to a sign-in that was removed while the refresh failed', async () => {
      await signedIn(admin, serverId, { tokens: held(), expiresInMs: 2 * MINUTE })
      answerToken = async () => {
        await removeOrganizationAccountMcpProvider.execute({
          principal: createSessionPrincipal({ userId: admin, sessionId: generateId() }),
          input: { organizationId: org, connectorId: 'glean' },
        })
        throw new TypeError('fetch failed')
      }
      await expect(source().getToken()).rejects.toMatchObject({ reason: 'not_registered' })
    })

    it('does not fall back to a token that a newer, unusable sign-in replaced', async () => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: 2 * MINUTE })
      answerToken = async () => {
        await signInAgain(id)
        await db
          .update(credential)
          .set({ accessTokenExpiresAt: new Date(Date.now() - MINUTE) })
          .where(eq(credential.id, id))
        return jsonResponse({ error: 'invalid_grant' }, 400)
      }
      await expect(source().getToken()).rejects.toBeInstanceOf(GleanTokenRefreshConflictError)
      expect((await stored(id)).managedOauthStatus).toBe('active')
    })

    it.each([
      [
        'a 503 carrying a terminal OAuth error',
        () => jsonResponse({ error: 'invalid_grant' }, 503),
      ],
      ['a malformed 502', () => new Response('<html>bad gateway</html>', { status: 502 })],
      ['an OAuth server_error', () => jsonResponse({ error: 'server_error' }, 400)],
      [
        'a network failure',
        () => {
          throw new TypeError('fetch failed')
        },
      ],
    ])('treats %s as an outage and leaves the sign-in alone', async (_name, answer) => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: 2 * MINUTE })
      answerToken = answer
      expect((await source().getToken()).accessToken).toBe('held-access')

      await db
        .update(credential)
        .set({ accessTokenExpiresAt: new Date(Date.now() - MINUTE) })
        .where(eq(credential.id, id))
      const failure = await source()
        .getToken()
        .catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(Error)
      expect(failure).not.toBeInstanceOf(GleanSignInRequiredError)
      expect(await stored(id)).toMatchObject({ managedOauthStatus: 'active' })
      const grant = await loadOwnGleanGrant({ organizationId: org, userId: admin })
      expect(grant.tokens.refresh_token).toBe('held-refresh')
    })

    it('reports a 5xx as the token endpoint being unavailable', async () => {
      await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      answerToken = () => jsonResponse({ error: 'invalid_grant' }, 503)
      await expect(source().getToken()).rejects.toBeInstanceOf(
        McpOauthTokenEndpointUnavailableError
      )
    })

    it("leaves the sign-in alone when Glean refuses the organization's client", async () => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: 2 * MINUTE })
      answerToken = () => jsonResponse({ error: 'invalid_client' }, 401)
      expect((await source().getToken()).accessToken).toBe('held-access')

      await db
        .update(credential)
        .set({ accessTokenExpiresAt: new Date(Date.now() - MINUTE) })
        .where(eq(credential.id, id))
      const failure = await source()
        .getToken()
        .catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(GleanRegistrationRejectedError)
      expect(failure).toMatchObject({ problem: 'invalid_client' })
      expect((await stored(id)).managedOauthStatus).toBe('active')
    })

    it('never posts the refresh token or the secret to a token endpoint off the tenant', async () => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      tokenEndpoint = `${ELSEWHERE}/oauth/token`
      await expect(source().getToken()).rejects.toMatchObject({
        problem: 'token_endpoint_off_tenant',
      })
      await expect(source().refreshToken('held-access')).rejects.toMatchObject({
        problem: 'token_endpoint_off_tenant',
      })
      expect(tokenPosts).toEqual([])
      expect((await stored(id)).managedOauthStatus).toBe('active')
    })

    it('refreshes while the resource metadata is down, and keeps the recorded issuer', async () => {
      await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      unavailable = ['oauth-protected-resource']
      answerToken = () =>
        jsonResponse({ access_token: 'refreshed-access', token_type: 'Bearer', expires_in: 3600 })
      expect((await source().getToken()).accessToken).toBe('refreshed-access')

      const grant = await loadOwnGleanGrant({ organizationId: org, userId: admin })
      expect(grant.tokens.issuer).toBe(`${TENANT}/oauth`)
    })

    it('keeps the recorded issuer when the resource metadata names no authorization server', async () => {
      await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      advertisedServers = []
      answerToken = () =>
        jsonResponse({ access_token: 'refreshed-access', token_type: 'Bearer', expires_in: 3600 })
      expect((await source().getToken()).accessToken).toBe('refreshed-access')
      const grant = await loadOwnGleanGrant({ organizationId: org, userId: admin })
      expect(grant.tokens.issuer).toBe(`${TENANT}/oauth`)
    })

    it('posts nothing and leaves the sign-in alone while no OAuth metadata is served', async () => {
      const id = await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
      const before = await stored(id)
      unavailable = ['/.well-known/']
      const failure = await source()
        .getToken()
        .catch((error: unknown) => error)
      expect(failure).toBeInstanceOf(Error)
      expect(failure).not.toBeInstanceOf(GleanRegistrationRejectedError)
      expect(failure).not.toBeInstanceOf(GleanSignInRequiredError)
      expect(tokenPosts).toEqual([])
      expect(await stored(id)).toEqual(before)
    })

    // The SDK quotes a refusal's body in its error, and every caller up the stack logs that error.
    describe('a token response that echoes the request', () => {
      /** Short, because the engine truncates a long body when it quotes one. */
      const ECHOED = 'kR7-echoed'
      const echo = (error: string) => () => jsonResponse({ error, error_description: ECHOED }, 400)
      const failureOf = async (attempt: Promise<unknown>) => {
        const error = await attempt.then(
          () => undefined,
          (reason: unknown) => reason
        )
        if (!error) throw new Error('The fixture refusal was accepted')
        return inspect(error, { depth: 10 })
      }

      it.each([
        ['invalid_client', echo('invalid_client')],
        ['invalid_request', echo('invalid_request')],
        ['a refusal that is not JSON', () => new Response(ECHOED, { status: 400 })],
        ['a success that is not JSON', () => new Response(ECHOED)],
      ])('never reaches the error of a token refresh (%s)', async (_name, answer) => {
        await signedIn(admin, serverId, { tokens: held(), expiresInMs: -MINUTE })
        answerToken = answer
        expect(await failureOf(source().getToken())).not.toContain(ECHOED)
        expect(tokenPosts).toHaveLength(1)
      })

      it('never reaches the error of an MCP session opened on the grant', async () => {
        vi.spyOn(pinnedFetch, 'createPinnedPrivateMcpFetch').mockReturnValue({
          fetch: tenantFetch,
          close: async () => {},
        })
        await signedIn(admin, serverId, { tokens: held(), expiresInMs: 60 * MINUTE })
        answerToken = echo('invalid_client')
        const grant = await loadOwnGleanGrant({ organizationId: org, userId: admin })
        const failure = await failureOf(
          mcpService.discoverManagedMcpTools(
            serverId,
            { kind: 'organization', organizationId: org },
            await createManagedMcpAuthProvider(grant)
          )
        )
        expect(tokenPosts).not.toEqual([])
        expect(failure).not.toContain(ECHOED)
      })
    })

    it('does not present a sign-in to a different authorization server', async () => {
      await signedIn(admin, serverId, {
        tokens: held({ issuer: `${ELSEWHERE}/` }),
        expiresInMs: -MINUTE,
      })
      await expect(source().getToken()).rejects.toMatchObject({
        problem: 'authorization_server_changed',
      })
      expect(tokenPosts).toEqual([])
    })
  })
})
