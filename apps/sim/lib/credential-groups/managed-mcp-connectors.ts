import { CREDENTIAL_GROUP_ACCOUNTS_PER_PROVIDER_LIMIT } from '@/lib/credential-groups/limits'
import { DEFAULT_HEX_HOST, normalizeHexHost } from '@/tools/hex/utils'

export const MANAGED_MCP_CONNECTOR_IDS = [
  'fireflies',
  'granola',
  'hex',
  'databricks',
  'coda',
  'notion',
  'hubspot',
  'lucid',
  'zoom',
] as const

export type ManagedMcpConnectorId = (typeof MANAGED_MCP_CONNECTOR_IDS)[number]

interface ManagedMcpConnectorMetadata {
  name: string
  description: string
  bgColor?: string
}

interface FixedManagedMcpConnector extends ManagedMcpConnectorMetadata {
  id: Exclude<ManagedMcpConnectorId, 'databricks' | 'hex' | 'hubspot' | 'zoom'>
  url: string
  oauthClientRegistration: 'dynamic'
}

/** Hex serves MCP on each workspace host; `url` is the app.hex.tech default. */
interface HexManagedMcpConnector extends ManagedMcpConnectorMetadata {
  id: 'hex'
  url: string
  oauthClientRegistration: 'dynamic'
}

interface DatabricksManagedMcpConnector extends ManagedMcpConnectorMetadata {
  id: 'databricks'
  oauthClientRegistration: 'preregistered'
}

interface FixedPreregisteredManagedMcpConnector extends ManagedMcpConnectorMetadata {
  id: 'hubspot' | 'zoom'
  url: string
  /** The only authorization server the deployment client secret is ever presented to. */
  authorizationServer: string
  oauthClientRegistration: 'preregistered'
}

export type ManagedMcpConnector =
  | FixedManagedMcpConnector
  | HexManagedMcpConnector
  | DatabricksManagedMcpConnector
  | FixedPreregisteredManagedMcpConnector

export const MANAGED_MCP_CONNECTORS = {
  hex: {
    id: 'hex',
    name: 'Hex',
    description: 'Search projects using your Hex account',
    url: hexMcpUrl(DEFAULT_HEX_HOST),
    oauthClientRegistration: 'dynamic',
  },
  zoom: {
    id: 'zoom',
    name: 'Zoom',
    description: 'Search past meetings, transcripts and notes using your Zoom account',
    url: 'https://mcp.zoom.us/mcp/meeting/streamable',
    authorizationServer: 'https://zoom.us',
    oauthClientRegistration: 'preregistered',
  },
  lucid: {
    id: 'lucid',
    name: 'Lucid',
    bgColor: '#282C33',
    description: 'Search Lucidchart diagrams and Lucidspark boards using your Lucid account',
    url: 'https://mcp.lucid.app/mcp/readonly',
    oauthClientRegistration: 'dynamic',
  },
  hubspot: {
    id: 'hubspot',
    name: 'HubSpot',
    description: 'Search CRM records using each person’s HubSpot permissions',
    url: 'https://mcp.hubspot.com',
    authorizationServer: 'https://mcp.hubspot.com',
    oauthClientRegistration: 'preregistered',
  },
  coda: {
    id: 'coda',
    name: 'Coda',
    description: 'Search and read Superhuman Docs (Coda) using each person’s OAuth account',
    url: 'https://docs.superhuman.com/apis/mcp',
    oauthClientRegistration: 'dynamic',
  },
  notion: {
    id: 'notion',
    name: 'Notion',
    description: 'Search and read Notion using each person’s OAuth account',
    url: 'https://mcp.notion.com/mcp',
    oauthClientRegistration: 'dynamic',
  },
  fireflies: {
    id: 'fireflies',
    name: 'Fireflies',
    description: 'Let each person connect their own Fireflies account',
    url: 'https://api.fireflies.ai/mcp',
    oauthClientRegistration: 'dynamic',
  },
  granola: {
    id: 'granola',
    name: 'Granola',
    description: 'Let each person connect their own Granola account',
    url: 'https://mcp.granola.ai/mcp',
    oauthClientRegistration: 'dynamic',
  },
  databricks: {
    id: 'databricks',
    name: 'Databricks',
    description: 'Let each person connect their own Databricks account',
    oauthClientRegistration: 'preregistered',
  },
} as const satisfies Record<ManagedMcpConnectorId, ManagedMcpConnector>

/**
 * The vendor-documented tool naming the signed-in account. Only these connectors can tell two
 * accounts apart, so every other connector stays at one connection per person.
 */
const MANAGED_MCP_ACCOUNT_IDENTITY_CALLS: Partial<
  Record<ManagedMcpConnectorId, { name: string; arguments: Record<string, unknown> }>
> = {
  notion: { name: 'notion-get-self', arguments: {} },
  granola: { name: 'get_account_info', arguments: {} },
  fireflies: { name: 'fireflies_get_user', arguments: {} },
  coda: { name: 'whoami', arguments: {} },
  hubspot: { name: 'get_user_details', arguments: { include: ['TOOL_INFORMATION'] } },
}

export function managedMcpAccountIdentityCall(connectorId: string | null | undefined) {
  return connectorId && isManagedMcpConnectorId(connectorId)
    ? MANAGED_MCP_ACCOUNT_IDENTITY_CALLS[connectorId]
    : undefined
}

export function managedMcpAccountLimit(connectorId: string | null | undefined): number {
  return managedMcpAccountIdentityCall(connectorId)
    ? CREDENTIAL_GROUP_ACCOUNTS_PER_PROVIDER_LIMIT
    : 1
}

const DATABRICKS_WORKSPACE_HOST_SUFFIXES = [
  '.cloud.databricks.com',
  '.cloud.databricks.us',
  '.cloud.databricks.mil',
  '.azuredatabricks.net',
  '.gcp.databricks.com',
  '.databricks.com',
] as const

const DATABRICKS_APP_HOST_SUFFIXES = [
  '.databricksapps.com',
  '.databricksapps.us',
  '.databricksapps.mil',
] as const

export function isManagedMcpConnectorId(value: string): value is ManagedMcpConnectorId {
  return MANAGED_MCP_CONNECTOR_IDS.some((connectorId) => connectorId === value)
}

export function getManagedMcpConnector(connectorId: string): ManagedMcpConnector {
  if (!isManagedMcpConnectorId(connectorId)) {
    throw new Error(`Unsupported managed MCP connector: ${connectorId}`)
  }
  return MANAGED_MCP_CONNECTORS[connectorId]
}

export function getManagedMcpConnectorBgColor(
  connectorId: string | null | undefined
): string | undefined {
  return connectorId && isManagedMcpConnectorId(connectorId)
    ? getManagedMcpConnector(connectorId).bgColor
    : undefined
}

function hostnameHasSuffix(hostname: string, suffixes: readonly string[]): boolean {
  return suffixes.some((suffix) => hostname.endsWith(suffix))
}

function hexMcpUrl(host: string): string {
  return `https://${host}/mcp`
}

/**
 * The Hex MCP URL for a typed workspace address. Accepts a bare host (`eu.hex.tech`) or the address
 * copied from the browser (`https://acme.hex.tech/workspace/`); the path is dropped because Hex
 * serves MCP at the host root. Refuses anything but a single label under hex.tech.
 */
export function hexMcpUrlFromAddress(address: string): string {
  const text = address.trim()
  let host = text.split('/')[0] ?? ''
  if (text.includes('://')) {
    try {
      host = new URL(text).hostname
    } catch {
      throw new Error('Enter a hex.tech workspace address, such as eu.hex.tech')
    }
  }
  try {
    return hexMcpUrl(normalizeHexHost(host))
  } catch {
    throw new Error('Enter a hex.tech workspace address, such as eu.hex.tech')
  }
}

/** The workspace host of a stored Hex MCP URL. */
export function hexHostFromMcpUrl(url: string): string {
  return new URL(requireManagedMcpConnectorUrl('hex', url)).hostname
}

export function requireManagedMcpConnectorUrl(
  connectorId: ManagedMcpConnectorId,
  rawUrl?: string
): string {
  const connector = getManagedMcpConnector(connectorId)
  if (connector.id === 'hex') {
    if (rawUrl === undefined) return connector.url
    const url = hexMcpUrlFromAddress(rawUrl)
    if (url !== rawUrl) throw new Error('Hex MCP URL must be https://<workspace>.hex.tech/mcp')
    return url
  }
  if ('url' in connector) {
    if (rawUrl !== undefined && rawUrl !== connector.url) {
      throw new Error(`${connector.name} uses the fixed MCP URL ${connector.url}`)
    }
    return connector.url
  }

  if (!rawUrl?.trim()) throw new Error('Databricks MCP URL is required')
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    throw new Error('Databricks MCP URL is invalid')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Databricks MCP URL must be a credential-free HTTPS URL')
  }

  const hostname = url.hostname.toLowerCase()
  const isWorkspaceHost = hostnameHasSuffix(hostname, DATABRICKS_WORKSPACE_HOST_SUFFIXES)
  const isAppHost = hostnameHasSuffix(hostname, DATABRICKS_APP_HOST_SUFFIXES)
  const isManagedServicePath =
    url.pathname.startsWith('/api/2.0/mcp/') || url.pathname.startsWith('/ai-gateway/mcp-services/')
  const isAppPath = url.pathname === '/mcp' || url.pathname === '/mcp/'
  if ((!isWorkspaceHost || !isManagedServicePath) && (!isAppHost || !isAppPath)) {
    throw new Error('Databricks MCP URL must point to an official Databricks MCP endpoint')
  }
  return url.toString().replace(/\/$/, '')
}
