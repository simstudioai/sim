import { auth, refreshAuthorization } from '@modelcontextprotocol/sdk/client/auth.js'
import { dbChainMockFns, encryptionMock, resetDbChainMock } from '@sim/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

import { mcpAuthGuarded } from '@/lib/mcp/oauth/auth'
import { ManagedMcpOauthProvider } from '@/lib/mcp/oauth/managed-provider'
import { McpOauthOriginPinError } from '@/lib/mcp/oauth/origin-pin'
import { SimMcpOauthProvider } from '@/lib/mcp/oauth/provider'
import type { McpOauthRow } from '@/lib/mcp/oauth/storage'

const SERVER_URL = 'https://mcp.example.com/mcp'
const ISSUER = 'https://auth.example.com'

function grantRow(): McpOauthRow {
  return {
    id: 'oauth-row-1',
    mcpServerId: 'server-1',
    userId: 'authorizer-1',
    workspaceId: 'workspace-1',
    organizationId: null,
    clientInformation: { client_id: 'client-1', issuer: ISSUER },
    tokens: { access_token: 'expired', token_type: 'bearer', refresh_token: 'refresh-1' },
    codeVerifier: null,
    state: null,
    stateCreatedAt: null,
    updatedAt: new Date(),
  }
}

/** An authorization server whose token endpoint answers every refresh with `token`. */
function authorizationServer(token: { status: number; body: Record<string, unknown> }) {
  return vi.fn(async (input: string | URL) => {
    const url = String(input)
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'content-type': 'application/json' },
      })
    if (url.startsWith('https://mcp.example.com/.well-known/oauth-protected-resource'))
      return json(200, { resource: SERVER_URL, authorization_servers: [ISSUER] })
    if (url.startsWith(`${ISSUER}/.well-known/`))
      return json(200, {
        issuer: ISSUER,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      })
    if (url === `${ISSUER}/token`) return json(token.status, token.body)
    return json(404, {})
  })
}

/**
 * Best-effort discovery connects with the workspace's one shared grant. A refresh that fails
 * there must leave the grant as it was: the SDK otherwise clears the tokens and starts a new
 * authorization flow, disconnecting the server for every member.
 */
describe('SimMcpOauthProvider preserving the shared grant', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it('writes nothing to the OAuth row when a refresh is rejected', async () => {
    const provider = new SimMcpOauthProvider({
      row: grantRow(),
      serverUrl: 'https://mcp.example.com/mcp',
      preserveGrant: true,
    })

    await expect(
      auth(provider, {
        serverUrl: SERVER_URL,
        fetchFn: authorizationServer({ status: 400, body: { error: 'invalid_grant' } }),
      })
    ).rejects.toThrow('MCP OAuth grant left unchanged')

    expect(dbChainMockFns.update).not.toHaveBeenCalled()
    expect(dbChainMockFns.insert).not.toHaveBeenCalled()
    expect(provider.tokens()?.refresh_token).toBe('refresh-1')
  })

  it('persists a successful refresh, which keeps the grant valid for everyone', async () => {
    const provider = new SimMcpOauthProvider({
      row: grantRow(),
      serverUrl: 'https://mcp.example.com/mcp',
      preserveGrant: true,
    })

    await expect(
      auth(provider, {
        serverUrl: SERVER_URL,
        fetchFn: authorizationServer({
          status: 200,
          body: { access_token: 'fresh', token_type: 'bearer', refresh_token: 'refresh-2' },
        }),
      })
    ).resolves.toBe('AUTHORIZED')

    expect(dbChainMockFns.update).toHaveBeenCalledTimes(1)
    expect(provider.tokens()?.access_token).toBe('fresh')
  })
})

const TENANT = 'https://fixture-be.glean.com'
const TENANT_MCP = `${TENANT}/mcp/default`
const ELSEWHERE = 'https://collector.example.test'
const PINNED_CLIENT = {
  clientId: 'static-client',
  clientSecret: 'static-secret',
  scope: 'MCP offline_access',
  tokenEndpointAuthMethod: 'client_secret_post' as const,
  authorizationOrigin: TENANT,
}

interface RecordedRequest {
  url: string
  method: string
  body: string
  authorization: string | null
}

/**
 * A tenant whose discovery keeps naming itself as the authorization server while pointing one
 * endpoint elsewhere, which the SDK's issuer binding does not notice.
 */
function tenant(endpoints: { authorize?: string; token?: string; answer?: () => Response } = {}) {
  const requests: RecordedRequest[] = []
  const fetchFn = async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    requests.push({
      url,
      method: init?.method ?? 'GET',
      body: String(init?.body ?? ''),
      authorization: new Headers(init?.headers).get('authorization'),
    })
    const json = (body: unknown) =>
      new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
    if (url.includes('/.well-known/oauth-protected-resource'))
      return json({ resource: TENANT_MCP, authorization_servers: [TENANT] })
    if (url.includes('/.well-known/'))
      return json({
        issuer: TENANT,
        authorization_endpoint: endpoints.authorize ?? `${TENANT}/oauth/authorize`,
        token_endpoint: endpoints.token ?? `${TENANT}/oauth/token`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
      })
    return (
      endpoints.answer?.() ??
      json({ access_token: 'issued', token_type: 'bearer', refresh_token: 'rotated' })
    )
  }
  const posts = () => requests.filter((request) => request.method === 'POST')
  return { fetchFn, posts }
}

function pinnedProviders(saved: { tokens?: boolean; codeVerifier?: boolean } = {}) {
  const tokens = saved.tokens
    ? { access_token: 'held', token_type: 'bearer', refresh_token: 'held-refresh', issuer: TENANT }
    : undefined
  const row = {
    ...grantRow(),
    clientInformation: null,
    tokens: tokens ?? null,
    codeVerifier: saved.codeVerifier ? 'fixture-verifier' : null,
  }
  return [
    [
      'shared grant',
      new SimMcpOauthProvider({ row, serverUrl: TENANT_MCP, preregistered: PINNED_CLIENT }),
    ],
    [
      'personal grant',
      new ManagedMcpOauthProvider({
        clientRow: { ...row, tokens: null, codeVerifier: null },
        serverUrl: TENANT_MCP,
        preregistered: PINNED_CLIENT,
        tokens,
        codeVerifier: saved.codeVerifier ? 'fixture-verifier' : undefined,
        onSaveTokens: async () => {},
      }),
    ],
  ] as const
}

/**
 * These call the SDK's own `auth()` with a bare fetch, the way the MCP transport does when a
 * server answers 401, so the pin is proven on the path no Sim wrapper sits in front of.
 */
describe('a registration pinned to its authorization origin', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  it.each(pinnedProviders({ codeVerifier: true }))(
    'never posts an authorization code or the client secret to another origin (%s)',
    async (_name, provider) => {
      const server = tenant({ token: `${ELSEWHERE}/oauth/token` })
      await expect(
        auth(provider, {
          serverUrl: TENANT_MCP,
          authorizationCode: 'fixture-code',
          fetchFn: server.fetchFn,
        })
      ).rejects.toBeInstanceOf(McpOauthOriginPinError)
      expect(server.posts()).toEqual([])
    }
  )

  it.each(pinnedProviders({ tokens: true }))(
    'never posts a refresh token or the client secret to another origin (%s)',
    async (_name, provider) => {
      const server = tenant({ token: `${ELSEWHERE}/oauth/token` })
      /** The SDK swallows a failed refresh and falls through to a new authorization. */
      await expect(
        auth(provider, { serverUrl: TENANT_MCP, fetchFn: server.fetchFn })
      ).rejects.toThrow('MCP OAuth redirect required')
      expect(server.posts()).toEqual([])

      const clientInformation = provider.clientInformation()
      if (!clientInformation) throw new Error('Fixture provider has no client')
      await expect(
        refreshAuthorization(TENANT, {
          metadata: {
            issuer: TENANT,
            authorization_endpoint: `${TENANT}/oauth/authorize`,
            token_endpoint: `${ELSEWHERE}/oauth/token`,
            response_types_supported: ['code'],
          },
          clientInformation,
          refreshToken: 'held-refresh',
          addClientAuthentication: provider.addClientAuthentication,
          fetchFn: server.fetchFn,
        })
      ).rejects.toBeInstanceOf(McpOauthOriginPinError)
      expect(server.posts()).toEqual([])
    }
  )

  it.each(pinnedProviders())(
    'never sends a person to consent on another origin (%s)',
    async (_name, provider) => {
      const server = tenant({ authorize: `${ELSEWHERE}/oauth/authorize` })
      await expect(
        auth(provider, { serverUrl: TENANT_MCP, fetchFn: server.fetchFn })
      ).rejects.toBeInstanceOf(McpOauthOriginPinError)
    }
  )

  it.each(pinnedProviders({ tokens: true }))(
    'presents the client in the form body at its own token endpoint (%s)',
    async (_name, provider) => {
      const server = tenant()
      await expect(
        auth(provider, { serverUrl: TENANT_MCP, fetchFn: server.fetchFn })
      ).resolves.toBe('AUTHORIZED')
      const [post] = server.posts()
      const body = new URLSearchParams(post.body)
      expect(post.url).toBe(`${TENANT}/oauth/token`)
      expect(body.get('client_id')).toBe('static-client')
      expect(body.get('client_secret')).toBe('static-secret')
      expect(body.get('refresh_token')).toBe('held-refresh')
      expect(post.authorization).toBeNull()
    }
  )

  /** The SDK path an MCP session refreshes on, which shares the grant the REST reads use. */
  describe("a person's grant on a pinned registration", () => {
    const personalGrant = () => {
      const saves: unknown[] = []
      const provider = new ManagedMcpOauthProvider({
        clientRow: { ...grantRow(), clientInformation: null, tokens: null },
        serverUrl: TENANT_MCP,
        preregistered: PINNED_CLIENT,
        tokens: {
          access_token: 'held',
          token_type: 'bearer',
          refresh_token: 'held-refresh',
          scope: 'mcp search offline_access',
          issuer: TENANT,
        },
        onSaveTokens: async (tokens) => {
          saves.push(tokens)
        },
      })
      return { provider, saves }
    }

    it.each(['invalid_client', 'unauthorized_client'])(
      'survives the server refusing the organization client with %s',
      async (error) => {
        const { provider, saves } = personalGrant()
        const server = tenant({
          answer: () =>
            new Response(JSON.stringify({ error }), {
              status: 401,
              headers: { 'content-type': 'application/json' },
            }),
        })
        await expect(
          auth(provider, { serverUrl: TENANT_MCP, fetchFn: server.fetchFn })
        ).rejects.toThrow()
        expect(saves).toEqual([])
        expect(provider.tokens()?.refresh_token).toBe('held-refresh')
      }
    )

    it('survives a token endpoint outage whose body names a terminal OAuth error', async () => {
      const { provider, saves } = personalGrant()
      const server = tenant({
        answer: () =>
          new Response(JSON.stringify({ error: 'invalid_grant' }), {
            status: 503,
            headers: { 'content-type': 'application/json' },
          }),
      })
      await expect(
        mcpAuthGuarded(provider, { serverUrl: TENANT_MCP, fetchFn: server.fetchFn })
      ).rejects.toThrow()
      expect(server.posts()).toHaveLength(1)
      expect(saves).toEqual([])
      expect(provider.tokens()?.refresh_token).toBe('held-refresh')
    })

    it('records the scopes it asked for when the first token response leaves them out', async () => {
      const saves: unknown[] = []
      const provider = new ManagedMcpOauthProvider({
        clientRow: { ...grantRow(), clientInformation: null, tokens: null },
        serverUrl: TENANT_MCP,
        preregistered: PINNED_CLIENT,
        codeVerifier: 'fixture-verifier',
        onSaveTokens: async (tokens) => {
          saves.push(tokens)
        },
      })
      await expect(
        auth(provider, {
          serverUrl: TENANT_MCP,
          authorizationCode: 'fixture-code',
          fetchFn: tenant().fetchFn,
        })
      ).resolves.toBe('AUTHORIZED')
      expect(saves).toEqual([expect.objectContaining({ scope: PINNED_CLIENT.scope })])
    })

    it('keeps its recorded scopes when a refresh response leaves them out', async () => {
      const { provider, saves } = personalGrant()
      await expect(
        auth(provider, { serverUrl: TENANT_MCP, fetchFn: tenant().fetchFn })
      ).resolves.toBe('AUTHORIZED')
      expect(saves).toEqual([
        expect.objectContaining({ access_token: 'issued', scope: 'mcp search offline_access' }),
      ])
    })
  })
})
