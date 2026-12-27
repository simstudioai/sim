import { discoverOAuthServerInfo } from '@modelcontextprotocol/sdk/client/auth.js'
import { isSealed } from '@sim/security/encryption'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  getManagedMcpConnector,
  isManagedMcpConnectorUrl,
  MANAGED_MCP_CONNECTOR_IDS,
} from '@/lib/credential-groups/managed-mcp-connectors'
import {
  McpDnsResolutionError,
  McpDomainNotAllowedError,
  McpSsrfError,
  validateMcpDomain,
  validateMcpServerSsrf,
} from '@/lib/mcp/domain-check'
import { assertSafeOauthServerUrl, findMcpResourceMetadataUrl } from '@/lib/mcp/oauth'
import { getMcpOauthClientMetadataUrl } from '@/lib/mcp/oauth/client-metadata'
import { createSsrfGuardedMcpFetch } from '@/lib/mcp/pinned-fetch'
import { createEnvVarPattern } from '@/executor/utils/reference-validation'

const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9a-z-]+$/i
const HEADER_VALUE = /^[\t\x20-\x7e]+$/

/** Headers that sign the call in, or that the MCP client and the connection set themselves. */
const RESERVED_HEADERS = new Set([
  'accept',
  'authorization',
  'connection',
  'content-length',
  'content-type',
  'cookie',
  'host',
  'last-event-id',
  'proxy-authorization',
  'transfer-encoding',
  'upgrade',
])

const invalid = (message: string) => new OrchestrationError('validation', message)

/** `value` is null for a saved header whose value the admin left as it is. */
export interface CustomSourceHeaderInput {
  name: string
  value: string | null
}

function requireNotBuiltIn(url: string) {
  const bare = url.replace(/\/$/, '')
  const builtIn = MANAGED_MCP_CONNECTOR_IDS.find((id) =>
    [bare, `${bare}/`].some((candidate) => isManagedMcpConnectorUrl(id, candidate))
  )
  if (builtIn)
    throw invalid(
      `Sim already supports ${getManagedMcpConnector(builtIn).name}. Add it from Sources.`
    )
}

/** The address as saved. Everything but the network checks, so a bad one never leaves Sim. */
function parseServerUrl(rawUrl: string): string {
  const trimmed = rawUrl.trim()
  if (createEnvVarPattern().test(trimmed))
    throw invalid('Enter the full address, without variables')
  let url: URL
  try {
    url = assertSafeOauthServerUrl(trimmed)
  } catch {
    throw invalid('Enter an address that starts with https://')
  }
  if (url.username || url.password || url.search || url.hash || /[?#]/.test(trimmed))
    throw invalid('Remove the sign-in details, query or # from the address')
  requireNotBuiltIn(url.href)
  return url.href
}

export async function requireServerUrl(rawUrl: string): Promise<string> {
  const url = parseServerUrl(rawUrl)
  try {
    validateMcpDomain(url)
    await validateMcpServerSsrf(url)
  } catch (error) {
    if (
      error instanceof McpDomainNotAllowedError ||
      error instanceof McpSsrfError ||
      error instanceof McpDnsResolutionError
    )
      throw new OrchestrationError(
        error instanceof McpDomainNotAllowedError ? 'forbidden' : 'validation',
        error.message,
        { cause: error }
      )
    throw error
  }
  return url
}

/** Resolves values left unchanged against the saved ones, and refuses headers that sign in. */
export function resolveHeaders(
  input: readonly CustomSourceHeaderInput[],
  saved: Readonly<Record<string, string>> = {}
): Record<string, string> {
  const savedByName = new Map(
    Object.entries(saved).map(([name, value]) => [name.toLowerCase(), value])
  )
  const headers = new Map<string, [string, string]>()
  for (const entry of input) {
    const name = entry.name.trim()
    const key = name.toLowerCase()
    if (!HEADER_NAME.test(name)) throw invalid('Header names cannot have spaces or symbols')
    if (key === 'authorization' || key === 'proxy-authorization' || key === 'cookie')
      throw invalid(`Remove the ${name} header. Each person signs in with their own account.`)
    if (RESERVED_HEADERS.has(key) || key.startsWith('mcp-'))
      throw invalid(`Sim sets the ${name} header itself. Remove it.`)
    if (headers.has(key)) throw invalid(`The ${name} header is listed twice`)
    const value = entry.value ?? savedByName.get(key)
    if (value === undefined) throw invalid(`Enter a value for the ${name} header`)
    if (!HEADER_VALUE.test(value) || createEnvVarPattern().test(value) || isSealed(value))
      throw invalid(`The value of the ${name} header is not valid`)
    headers.set(key, [name, value])
  }
  return Object.fromEntries(headers.values())
}

export interface CustomSourceSignIn {
  /** Exactly as the server names it, which is how grants and clients are bound to it. */
  authorizationServer: string
  /** The service registers no clients itself, so an admin must bring one. */
  requiresClient: boolean
}

/** The sign-in service the server names now. Contacts it without sending any secret. */
export async function findSignInService(url: string): Promise<CustomSourceSignIn> {
  const notFound = (cause?: unknown) =>
    new OrchestrationError(
      'validation',
      "Sim couldn't find a sign-in service at this address. The server must let each person sign in with OAuth.",
      { cause }
    )
  const info = await discoverOAuthServerInfo(url, {
    resourceMetadataUrl: await findMcpResourceMetadataUrl(url),
    fetchFn: createSsrfGuardedMcpFetch({ serverUrl: url }),
  }).catch((error: unknown) => {
    throw notFound(error)
  })
  const metadata = info.authorizationServerMetadata
  if (!metadata) throw notFound()
  const authorizationServer = String(info.authorizationServerUrl)
  try {
    for (const endpoint of [
      authorizationServer,
      metadata.authorization_endpoint,
      metadata.token_endpoint,
    ])
      assertSafeOauthServerUrl(endpoint)
  } catch (error) {
    throw notFound(error)
  }
  return {
    authorizationServer,
    requiresClient:
      !metadata.registration_endpoint &&
      !(
        'client_id_metadata_document_supported' in metadata &&
        metadata.client_id_metadata_document_supported === true &&
        getMcpOauthClientMetadataUrl(url)
      ),
  }
}

/** Finds the service again when it is saved, because the server may name another by then. */
export async function requireConfirmedSignIn(
  url: string,
  confirmed: string,
  clientId: string | null
) {
  const signIn = await findSignInService(url)
  if (signIn.authorizationServer !== confirmed)
    throw new OrchestrationError(
      'conflict',
      'The sign-in service changed. Check the address again before you continue.'
    )
  if (signIn.requiresClient && !clientId)
    throw invalid('This sign-in service needs an OAuth client. Add its client ID.')
}
