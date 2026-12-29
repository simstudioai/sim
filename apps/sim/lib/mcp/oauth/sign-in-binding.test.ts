import { dbChainMockFns, encryptionMock, jsonResponse, resetDbChainMock } from '@sim/testing'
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

/** An MCP server that publishes its own metadata and can change it between requests. */
function mcpServer(initial: Metadata) {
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
    ['another provider’s sign-in page', { authorization_endpoint: `${PROVIDER}/authorize` }],
    ['another provider as the issuer', { issuer: PROVIDER }],
  ])('refuses to start when the server names %s', async (_case, foreign) => {
    await expect(start(mcpServer({ ...OWN, ...foreign }))).rejects.toBeInstanceOf(
      McpOauthSignInRefusedError
    )
  })

  it('never posts the code to a token address swapped in after the sign-in started', async () => {
    const server = mcpServer({
      issuer: PROVIDER,
      authorization_endpoint: `${PROVIDER}/authorize`,
      token_endpoint: `${PROVIDER}/token`,
    })
    const state = await start(server)
    server.metadata = OWN
    await expect(finish(server, state)).rejects.toBeInstanceOf(McpOauthSignInRefusedError)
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
    ['sends no issuer', OWN, undefined],
    [
      'publishes its issuer under a path',
      { ...OWN, issuer: `${SERVER}/api/auth` },
      `${SERVER}/api/auth`,
    ],
    [
      'delegates to its vendor’s sign-in service',
      {
        issuer: PROVIDER,
        authorization_endpoint: `${PROVIDER}/authorize`,
        token_endpoint: 'https://auth.provider.example/token',
      },
      PROVIDER,
    ],
    [
      'hosts the sign-in page and leaves tokens to an identity service',
      {
        ...OWN,
        authorization_endpoint: 'https://tool.example/login',
        token_endpoint: `${PROVIDER}/token`,
      },
      SERVER,
    ],
  ])('completes when the server %s', async (_case, metadata, iss) => {
    const server = mcpServer(metadata)
    await expect(finish(server, await start(server), iss)).resolves.toBe('AUTHORIZED')
    expect(server.posts.map(({ url, body }) => [url, body.get('code')])).toEqual([
      [metadata.token_endpoint, 'fixture-code'],
    ])
  })
})

it('keeps refreshing a grant made before its server failed these checks', async () => {
  resetDbChainMock()
  const server = mcpServer({ ...OWN, authorization_endpoint: `${PROVIDER}/authorize` })
  const provider = new SimMcpOauthProvider({
    row: {
      ...row(),
      tokens: { access_token: 'old', token_type: 'bearer', refresh_token: 'held', issuer: SERVER },
    },
    serverUrl: SERVER_URL,
  })
  await expect(
    mcpAuthGuarded(provider, { serverUrl: SERVER_URL, fetchFn: server.fetchFn })
  ).resolves.toBe('AUTHORIZED')
  expect(dbChainMockFns.update).toHaveBeenCalled()
})
