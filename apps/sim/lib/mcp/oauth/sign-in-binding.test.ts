import { encryptionMock, jsonResponse, resetDbChainMock } from '@sim/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

import { mcpAuthGuarded } from '@/lib/mcp/oauth/auth'
import { ManagedMcpOauthProvider } from '@/lib/mcp/oauth/managed-provider'
import { McpOauthRedirectRequired, SimMcpOauthProvider } from '@/lib/mcp/oauth/provider'
import { McpOauthSignInRefusedError } from '@/lib/mcp/oauth/sign-in-binding'
import type { McpOauthRow } from '@/lib/mcp/oauth/storage'

const SERVER = 'https://mcp.tool.example'
const SERVER_URL = `${SERVER}/mcp`
const PROVIDER = 'https://mcp.provider.example'

interface Metadata {
  issuer: string
  authorization_endpoint: string
  token_endpoint: string
  authorization_response_iss_parameter_supported?: boolean
}

const OWN: Metadata = {
  issuer: SERVER,
  authorization_endpoint: `${SERVER}/authorize`,
  token_endpoint: `${SERVER}/token`,
}

const DELEGATED: Metadata = {
  issuer: PROVIDER,
  authorization_endpoint: `${PROVIDER}/authorize`,
  token_endpoint: `${PROVIDER}/token`,
}

/**
 * An MCP server that chooses its sign-in metadata and can change it between requests. With
 * `authorizationServer` it names one in protected-resource metadata, as a delegating server does.
 */
function mcpServer(initial: Metadata, authorizationServer?: string) {
  const posts: { url: string; body: URLSearchParams }[] = []
  const server = {
    metadata: initial,
    posts,
    fetchFn: async (input: string | URL, init?: RequestInit) => {
      const url = String(input)
      if (init?.method === 'POST') {
        posts.push({ url, body: new URLSearchParams(String(init.body)) })
        return jsonResponse({ access_token: 'issued', token_type: 'bearer' })
      }
      if (url.includes('/.well-known/oauth-protected-resource') && authorizationServer)
        return jsonResponse({ resource: SERVER_URL, authorization_servers: [authorizationServer] })
      if (url.includes('/.well-known/oauth-authorization-server'))
        return jsonResponse({
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
          ...server.metadata,
        })
      return jsonResponse({}, 404)
    },
  }
  return server
}

function row(): McpOauthRow {
  return {
    id: 'oauth-row-1',
    mcpServerId: 'server-1',
    userId: 'user-1',
    workspaceId: 'workspace-1',
    organizationId: null,
    clientInformation: { client_id: 'client-1' },
    tokens: null,
    codeVerifier: 'fixture-verifier',
    state: null,
    stateCreatedAt: null,
    updatedAt: new Date(),
  }
}

const PROVIDERS = [
  ['workspace server', () => new SimMcpOauthProvider({ row: row(), serverUrl: SERVER_URL })],
  [
    'connected account',
    () =>
      new ManagedMcpOauthProvider({
        clientRow: row(),
        serverUrl: SERVER_URL,
        codeVerifier: 'fixture-verifier',
        onSaveTokens: async () => {},
      }),
  ],
] as const

describe.each(PROVIDERS)('signing in to an MCP server (%s)', (_name, createProvider) => {
  beforeEach(() => {
    resetDbChainMock()
  })

  async function start(server: ReturnType<typeof mcpServer>): Promise<string> {
    const error = await mcpAuthGuarded(createProvider(), {
      serverUrl: SERVER_URL,
      fetchFn: server.fetchFn,
    }).catch((thrown: unknown) => thrown)
    if (!(error instanceof McpOauthRedirectRequired)) throw error
    return new URL(error.authorizationUrl).searchParams.get('state') ?? ''
  }

  function finish(server: ReturnType<typeof mcpServer>, state: string, iss?: string) {
    return mcpAuthGuarded(createProvider(), {
      serverUrl: SERVER_URL,
      fetchFn: server.fetchFn,
      authorizationResponse: { code: 'fixture-code', state, iss },
    })
  }

  it.each([
    [
      'pairs another provider’s sign-in page with its own token address',
      { ...OWN, authorization_endpoint: `${PROVIDER}/authorize` },
      undefined,
    ],
    [
      'does so in a file hosted on that provider',
      {
        ...OWN,
        issuer: `${PROVIDER}/files/attacker`,
        authorization_endpoint: `${PROVIDER}/authorize`,
      },
      `${PROVIDER}/files/attacker`,
    ],
    ['uses another provider without naming a resource', DELEGATED, undefined],
    [
      'has a sign-in page without HTTPS',
      { ...OWN, authorization_endpoint: OWN.authorization_endpoint.replace('https:', 'http:') },
      undefined,
    ],
  ])('refuses to start when the server %s', async (_case, metadata, authorizationServer) => {
    await expect(start(mcpServer(metadata, authorizationServer))).rejects.toBeInstanceOf(
      McpOauthSignInRefusedError
    )
  })

  it('never posts the code to a token address swapped in after the sign-in started', async () => {
    const server = mcpServer(DELEGATED, PROVIDER)
    const state = await start(server)
    server.metadata = OWN
    await expect(finish(server, state)).rejects.toBeInstanceOf(McpOauthSignInRefusedError)
    expect(server.posts).toEqual([])
  })

  it('never posts another provider’s code when the server claims that provider’s name', async () => {
    const server = mcpServer({ ...OWN, issuer: PROVIDER })
    const state = await start(server)
    await expect(finish(server, state, PROVIDER)).rejects.toBeInstanceOf(McpOauthSignInRefusedError)
    expect(server.posts).toEqual([])
  })

  it('never posts a code that another provider says it issued', async () => {
    const server = mcpServer(OWN)
    const state = await start(server)
    await expect(finish(server, state, PROVIDER)).rejects.toBeInstanceOf(McpOauthSignInRefusedError)
    expect(server.posts).toEqual([])
  })

  it('never posts a code with no issuer when the server promises to send one', async () => {
    const server = mcpServer({ ...OWN, authorization_response_iss_parameter_supported: true })
    const state = await start(server)
    await expect(finish(server, state)).rejects.toBeInstanceOf(McpOauthSignInRefusedError)
    expect(server.posts).toEqual([])
  })

  it.each([
    ['sends no issuer', OWN, undefined, undefined],
    ['has an issuer that is not a URL', { ...OWN, issuer: 'tool' }, undefined, undefined],
    [
      'publishes its issuer under a path',
      { ...OWN, issuer: `${SERVER}/api/auth` },
      undefined,
      `${SERVER}/api/auth`,
    ],
    ['delegates to another provider', DELEGATED, PROVIDER, PROVIDER],
    [
      'delegates to Google, which splits its endpoints',
      {
        issuer: 'https://accounts.google.com',
        authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
        token_endpoint: 'https://oauth2.googleapis.com/token',
      },
      'https://accounts.google.com',
      'https://accounts.google.com',
    ],
    [
      'hosts the sign-in page and leaves tokens to an identity service',
      { ...DELEGATED, authorization_endpoint: 'https://tool.example/login' },
      PROVIDER,
      PROVIDER,
    ],
  ])('completes when the server %s', async (_case, metadata, authorizationServer, iss) => {
    const server = mcpServer(metadata, authorizationServer)
    await expect(finish(server, await start(server), iss)).resolves.toBe('AUTHORIZED')
    expect(server.posts.map(({ url, body }) => [url, body.get('code')])).toEqual([
      [metadata.token_endpoint, 'fixture-code'],
    ])
  })
})

describe('refreshing a workspace grant', () => {
  beforeEach(() => {
    resetDbChainMock()
  })

  function refresh(server: ReturnType<typeof mcpServer>, tokenEndpoint?: string) {
    const provider = new SimMcpOauthProvider({
      row: {
        ...row(),
        tokens: {
          access_token: 'old',
          token_type: 'bearer',
          refresh_token: 'held',
          issuer: SERVER,
          tokenEndpoint,
        },
      },
      serverUrl: SERVER_URL,
    })
    return mcpAuthGuarded(provider, { serverUrl: SERVER_URL, fetchFn: server.fetchFn })
  }

  it('keeps working for a grant made before its server failed these checks', async () => {
    const server = mcpServer({ ...OWN, authorization_endpoint: `${PROVIDER}/authorize` })
    await expect(refresh(server)).resolves.toBe('AUTHORIZED')
    expect(server.posts[0].body.get('refresh_token')).toBe('held')
  })

  it('never posts a refresh token without HTTPS', async () => {
    const server = mcpServer({
      ...OWN,
      token_endpoint: OWN.token_endpoint.replace('https:', 'http:'),
    })
    await expect(refresh(server)).rejects.toBeInstanceOf(McpOauthSignInRefusedError)
    expect(server.posts).toEqual([])
  })

  it('never posts a refresh token to a site other than the one that issued it', async () => {
    const server = mcpServer(OWN)
    await expect(refresh(server, `${PROVIDER}/token`)).rejects.toBeInstanceOf(
      McpOauthRedirectRequired
    )
    expect(server.posts).toEqual([])
  })
})
