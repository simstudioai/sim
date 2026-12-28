import { CREDENTIAL_GROUP_ACCOUNTS_PER_PROVIDER_LIMIT } from '@/lib/credential-groups/limits'
import { DEFAULT_HEX_HOST, normalizeHexHost } from '@/tools/hex/utils'

export const MANAGED_MCP_CONNECTOR_IDS = [
  'fireflies',
  'granola',
  'hex',
  'databricks',
  'glean',
  'coda',
  'notion',
  'hubspot',
  'lucid',
  'zoom',
] as const

export type ManagedMcpConnectorId = (typeof MANAGED_MCP_CONNECTOR_IDS)[number]

/**
 * Stored as the connector of a server an organization added itself. It is not a
 * `ManagedMcpConnectorId`: such a server has no catalog entry, cannot be granted to a workspace,
 * and is called only through `lib/custom-mcp`.
 */
export const CUSTOM_MCP_CONNECTOR_ID = 'custom'

/** Starts the key that names a custom source where a built-in one is named by its type. */
export const CUSTOM_MCP_SOURCE_PREFIX = 'custom_mcp:'

/** Whether this names a custom source, or one of its tools. */
export function isCustomMcpKey(key: string) {
  return key.startsWith(CUSTOM_MCP_SOURCE_PREFIX)
}

/** A custom source's tool id, which also names the one account a person has on that source. */
export function parseCustomMcpToolId(
  toolId: string
): { sourceId: string; toolName: string } | null {
  if (!isCustomMcpKey(toolId)) return null
  const rest = toolId.slice(CUSTOM_MCP_SOURCE_PREFIX.length)
  const separator = rest.indexOf(':')
  if (separator < 1 || separator === rest.length - 1) return null
  return { sourceId: rest.slice(0, separator), toolName: rest.slice(separator + 1) }
}

export type ManagedMcpServerConnectorId = ManagedMcpConnectorId | typeof CUSTOM_MCP_CONNECTOR_ID

interface ManagedMcpConnectorMetadata {
  name: string
  description: string
  bgColor?: string
  /**
   * Sign-ins serve the organization's import alone: registered for an organization from the
   * import's settings, never offered in the catalog, and never grantable to a workspace.
   */
  importOnly?: true
}

interface FixedManagedMcpConnector extends ManagedMcpConnectorMetadata {
  id: Exclude<ManagedMcpConnectorId, 'databricks' | 'glean' | 'hubspot' | 'zoom'>
  url: string
  oauthClientRegistration: 'dynamic'
}

/**
 * The organization supplies its own tenant URL when it adds the connector, and the OAuth client it
 * made for Sim. Glean's may be left out: Sim then registers one with the tenant while it is added.
 */
export type TenantRegisteredManagedMcpConnectorId = 'databricks' | 'glean'

interface TenantRegisteredManagedMcpConnector extends ManagedMcpConnectorMetadata {
  id: TenantRegisteredManagedMcpConnectorId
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
  | TenantRegisteredManagedMcpConnector
  | FixedPreregisteredManagedMcpConnector

export const MANAGED_MCP_CONNECTORS = {
  hex: {
    id: 'hex',
    name: 'Hex',
    description: 'Search projects using your Hex account',
    /** The default; an admin can move Hex to another workspace host, which serves its own MCP. */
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
  glean: {
    id: 'glean',
    name: 'Glean',
    description: 'Let each person connect their own Glean account',
    importOnly: true,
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
  hubspot: { name: 'get_user_details', arguments: {} },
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

/**
 * Every scope a Glean sign-in requests: the MCP server, the REST and Platform reads, and the
 * refresh token. A registration cannot widen or narrow it. Spelled as Glean's authorization server
 * advertises them, since scopes are case-sensitive; its API docs write the same names in capitals.
 * This is the set a live tenant was tested with. Nothing is read under `skills`, `triggers` or
 * `tools` by name, but whether Glean's answers about agents depend on them is not known.
 */
export const GLEAN_SIGN_IN_SCOPES = [
  'mcp',
  'search',
  'documents',
  'shortcuts',
  'collections',
  'agents',
  'skills',
  'triggers',
  'tools',
  'offline_access',
] as const

const GLEAN_HOST_SUFFIX = '.glean.com'
const GLEAN_MCP_PATH = /^\/mcp(?:\/[A-Za-z0-9_-]+){1,3}$/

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

/** The stored connector of any server people sign in to; throws for one Sim does not know. */
export function managedMcpServerConnectorId(connectorId: string): ManagedMcpServerConnectorId {
  return connectorId === CUSTOM_MCP_CONNECTOR_ID
    ? CUSTOM_MCP_CONNECTOR_ID
    : getManagedMcpConnector(connectorId).id
}

type ImportOnlyManagedMcpConnectorId = {
  [Id in ManagedMcpConnectorId]: (typeof MANAGED_MCP_CONNECTORS)[Id] extends { importOnly: true }
    ? Id
    : never
}[ManagedMcpConnectorId]

/** A connector the general catalog can add. */
export type CatalogManagedMcpConnectorId = Exclude<
  ManagedMcpConnectorId,
  ImportOnlyManagedMcpConnectorId
>

export function isCatalogManagedMcpConnector(
  connectorId: ManagedMcpConnectorId
): connectorId is CatalogManagedMcpConnectorId {
  return !getManagedMcpConnector(connectorId).importOnly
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
  try {
    return hexMcpUrl(normalizeHexHost(address))
  } catch {
    throw new Error('Enter a hex.tech workspace address, such as eu.hex.tech')
  }
}

/**
 * Whether a stored server URL is a canonical endpoint for the connector: its fixed URL, a Databricks
 * tenant URL, or `https://<workspace>.hex.tech/mcp`.
 */
export function isManagedMcpConnectorUrl(
  connectorId: ManagedMcpConnectorId,
  url: string | null
): boolean {
  if (!url) return false
  try {
    return requireManagedMcpConnectorUrl(connectorId, url) === url
  } catch {
    return false
  }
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

  if (!rawUrl?.trim()) throw new Error(`${connector.name} MCP URL is required`)
  let url: URL
  try {
    url = new URL(rawUrl.trim())
  } catch {
    throw new Error(`${connector.name} MCP URL is invalid`)
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error(`${connector.name} MCP URL must be a credential-free HTTPS URL`)
  }

  const hostname = url.hostname.toLowerCase()
  if (connector.id === 'glean') {
    const pathname = url.pathname.replace(/\/$/, '')
    if (
      url.port ||
      !hostname.endsWith(GLEAN_HOST_SUFFIX) ||
      hostname.length === GLEAN_HOST_SUFFIX.length ||
      !GLEAN_MCP_PATH.test(pathname)
    ) {
      throw new Error('Glean MCP URL must be https://<your-backend>.glean.com/mcp/<server-name>')
    }
    return `${url.origin}${pathname}`
  }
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
