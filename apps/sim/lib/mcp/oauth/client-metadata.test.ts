/**
 * @vitest-environment node
 */
import { auth, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import {
  encryptionMock,
  resetDbChainMock,
  resetEnvFlagsMock,
  resetEnvMock,
  setEnv,
  setEnvFlags,
} from '@sim/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/security/encryption', () => encryptionMock)

import { mcpOauthClientMetadataDocumentSchema } from '@/lib/api/contracts/mcp'
import {
  buildMcpOauthClientMetadataDocument,
  getMcpOauthClientMetadataUrl,
  getMcpOauthRedirectUrl,
} from '@/lib/mcp/oauth/client-metadata'
import { ManagedMcpOauthProvider } from '@/lib/mcp/oauth/managed-provider'
import {
  McpOauthRedirectRequired,
  type PreregisteredClient,
  SimMcpOauthProvider,
} from '@/lib/mcp/oauth/provider'
import type { McpOauthRow } from '@/lib/mcp/oauth/storage'

const APP_URL = 'https://sim.example.com'
const METADATA_URL = `${APP_URL}/api/mcp/oauth/client-metadata`
const CALLBACK_URL = `${APP_URL}/api/mcp/oauth/callback`
const SERVER_URL = 'https://mcp.example.com/mcp'
const ISSUER = 'https://auth.example.com'

afterEach(() => {
  resetEnvMock()
  resetEnvFlagsMock()
})

describe('Sim MCP OAuth client metadata document', () => {
  it('names its own URL as the client_id and lists the redirect URI Sim sends', () => {
    setEnv({ NEXT_PUBLIC_APP_URL: APP_URL })

    const document = buildMcpOauthClientMetadataDocument()

    expect(mcpOauthClientMetadataDocumentSchema.parse(document)).toEqual(document)
    expect(document.client_id).toBe(METADATA_URL)
    expect(document.redirect_uris).toEqual([getMcpOauthRedirectUrl()])
    expect(getMcpOauthRedirectUrl()).toBe(CALLBACK_URL)
  })

  it('normalizes the client_id, which the authorization server compares character for character', () => {
    setEnv({ NEXT_PUBLIC_APP_URL: 'https://Sim.Example.com:443/' })
    setEnvFlags({ isMcpOauthClientMetadataDocumentEnabled: true })

    expect(buildMcpOauthClientMetadataDocument().client_id).toBe(METADATA_URL)
    expect(getMcpOauthClientMetadataUrl(SERVER_URL)).toBe(METADATA_URL)
  })

  it.each([
    { appUrl: APP_URL, enabled: true, expected: METADATA_URL },
    { appUrl: APP_URL, enabled: false, expected: undefined },
    { appUrl: 'http://localhost:3000', enabled: true, expected: undefined },
  ])('offers $expected for $appUrl when enabled is $enabled', ({ appUrl, enabled, expected }) => {
    setEnv({ NEXT_PUBLIC_APP_URL: appUrl })
    setEnvFlags({ isMcpOauthClientMetadataDocumentEnabled: enabled })

    expect(getMcpOauthClientMetadataUrl(SERVER_URL)).toBe(expected)
  })

  it('registers dynamically with servers that reject metadata documents', () => {
    setEnv({ NEXT_PUBLIC_APP_URL: APP_URL })
    setEnvFlags({ isMcpOauthClientMetadataDocumentEnabled: true })

    expect(getMcpOauthClientMetadataUrl('https://mcp.canva.com/mcp')).toBeUndefined()
  })

  it('links Sim Cloud terms and privacy, which a self-hosted deployment leaves out', () => {
    setEnv({ NEXT_PUBLIC_APP_URL: APP_URL })

    setEnvFlags({ isHosted: true })
    expect(buildMcpOauthClientMetadataDocument()).toMatchObject({
      logo_uri: `${APP_URL}/favicon/web-app-manifest-512x512.png`,
      tos_uri: `${APP_URL}/terms`,
      policy_uri: `${APP_URL}/privacy`,
    })

    setEnvFlags({ isHosted: false })
    const selfHosted = buildMcpOauthClientMetadataDocument()
    expect(selfHosted.logo_uri).toBe(`${APP_URL}/favicon/web-app-manifest-512x512.png`)
    expect(selfHosted).not.toHaveProperty('tos_uri')
    expect(selfHosted).not.toHaveProperty('policy_uri')
  })
})

/** The response the authorization server returns to dynamic registration. */
const REGISTERED_CLIENT = {
  client_id: 'registered-client-1',
  redirect_uris: [CALLBACK_URL],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
}

/** An authorization server that offers dynamic registration and, optionally, metadata documents. */
function authorizationServer({ acceptsMetadataDocuments }: { acceptsMetadataDocuments: boolean }) {
  return vi.fn(async (input: string | URL, _init?: RequestInit) => {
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
        registration_endpoint: `${ISSUER}/register`,
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        ...(acceptsMetadataDocuments ? { client_id_metadata_document_supported: true } : {}),
      })
    if (url === `${ISSUER}/register`) return json(201, REGISTERED_CLIENT)
    return json(404, {})
  })
}

function newRow(): McpOauthRow {
  return {
    id: 'oauth-row-1',
    mcpServerId: 'server-1',
    userId: 'user-1',
    workspaceId: 'workspace-1',
    organizationId: null,
    clientInformation: null,
    tokens: null,
    codeVerifier: null,
    state: null,
    stateCreatedAt: null,
    updatedAt: new Date(),
  }
}

const PREREGISTERED: PreregisteredClient = { clientId: 'preregistered-client-1' }

const providers: Array<{
  name: string
  create: (preregistered?: PreregisteredClient) => OAuthClientProvider
}> = [
  {
    name: 'SimMcpOauthProvider',
    create: (preregistered) =>
      new SimMcpOauthProvider({ row: newRow(), serverUrl: SERVER_URL, preregistered }),
  },
  {
    name: 'ManagedMcpOauthProvider',
    create: (preregistered) =>
      new ManagedMcpOauthProvider({
        clientRow: newRow(),
        serverUrl: SERVER_URL,
        preregistered,
        onSaveTokens: vi.fn(async () => {}),
      }),
  },
]

/** Runs the SDK's authorization step and returns the URL it sends the user to. */
async function authorizationUrl(
  provider: OAuthClientProvider,
  fetchFn: ReturnType<typeof authorizationServer>
): Promise<URL> {
  const error = await auth(provider, { serverUrl: SERVER_URL, fetchFn }).then(
    () => undefined,
    (caught: unknown) => caught
  )
  expect(error).toBeInstanceOf(McpOauthRedirectRequired)
  return new URL((error as McpOauthRedirectRequired).authorizationUrl)
}

function registrationCalls(fetchFn: ReturnType<typeof authorizationServer>) {
  return fetchFn.mock.calls.filter(([input]) => String(input) === `${ISSUER}/register`)
}

describe.each(providers)('$name client registration', ({ create }) => {
  beforeEach(() => {
    resetDbChainMock()
    setEnv({ NEXT_PUBLIC_APP_URL: APP_URL })
    setEnvFlags({ isMcpOauthClientMetadataDocumentEnabled: true })
  })

  it('presents the metadata document URL as its client_id without registering', async () => {
    const provider = create()
    const fetchFn = authorizationServer({ acceptsMetadataDocuments: true })

    const url = await authorizationUrl(provider, fetchFn)

    expect(url.searchParams.get('client_id')).toBe(METADATA_URL)
    expect(url.searchParams.get('redirect_uri')).toBe(CALLBACK_URL)
    expect(registrationCalls(fetchFn)).toHaveLength(0)
    expect((await provider.clientInformation())?.client_id).toBe(METADATA_URL)
  })

  it('registers dynamically with a server that does not accept metadata documents', async () => {
    const provider = create()
    const fetchFn = authorizationServer({ acceptsMetadataDocuments: false })

    const url = await authorizationUrl(provider, fetchFn)

    expect(url.searchParams.get('client_id')).toBe(REGISTERED_CLIENT.client_id)
    expect(registrationCalls(fetchFn)).toHaveLength(1)
  })

  it('registers dynamically while the deployment does not present the document', async () => {
    setEnvFlags({ isMcpOauthClientMetadataDocumentEnabled: false })
    const provider = create()
    const fetchFn = authorizationServer({ acceptsMetadataDocuments: true })

    const url = await authorizationUrl(provider, fetchFn)

    expect(url.searchParams.get('client_id')).toBe(REGISTERED_CLIENT.client_id)
    expect(registrationCalls(fetchFn)).toHaveLength(1)
  })

  it('keeps a pre-registered client ahead of the metadata document', async () => {
    const provider = create(PREREGISTERED)
    const fetchFn = authorizationServer({ acceptsMetadataDocuments: true })

    const url = await authorizationUrl(provider, fetchFn)

    expect(url.searchParams.get('client_id')).toBe(PREREGISTERED.clientId)
    expect(registrationCalls(fetchFn)).toHaveLength(0)
  })
})
