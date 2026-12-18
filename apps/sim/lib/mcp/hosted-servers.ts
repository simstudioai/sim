import {
  isManagedMcpConnectorUrl,
  MANAGED_MCP_CONNECTORS,
  type ManagedMcpConnectorId,
} from '@/lib/credential-groups/managed-mcp-connectors'

/**
 * How a hosted server signs in a client: it registers one on the fly, or it accepts only a client the
 * vendor issued, whose ID and secret the workspace supplies.
 */
type HostedMcpRegistration = 'dynamic' | 'preregistered'

/**
 * An MCP server an app's vendor hosts, which Connect offers out of the box. `appId` is the app in the
 * integration catalog it belongs to, so it carries that app's mark and category.
 */
export interface HostedMcpServer {
  appId: string
  name: string
  description: string
  /** Absent where each account serves its own host, as a Databricks workspace does. */
  url?: string
  registration: HostedMcpRegistration
  /** The managed connector Sim Search already signs in to at the same server. */
  managedConnectorId?: ManagedMcpConnectorId
}

/** A server Sim Search manages too: its name, address and sign-in come from the managed connector. */
function managed(id: ManagedMcpConnectorId, description: string): HostedMcpServer {
  const connector = MANAGED_MCP_CONNECTORS[id]
  return {
    appId: id,
    name: connector.name,
    description,
    ...('url' in connector ? { url: connector.url } : {}),
    registration: connector.oauthClientRegistration,
    managedConnectorId: id,
  }
}

/** The hosted servers Connect lists, each at the address its vendor documents. */
export const HOSTED_MCP_SERVERS: readonly HostedMcpServer[] = [
  managed('notion', 'Search, read and update pages and databases in Notion'),
  managed('hubspot', 'Search and read CRM records in HubSpot'),
  managed('hex', 'Search projects and their results in Hex'),
  managed('databricks', 'Query data through Databricks managed MCP services'),
  managed('zoom', 'Search meetings, transcripts and notes in Zoom'),
  managed('coda', 'Search and read docs in Coda'),
  managed('fireflies', 'Search meeting transcripts and summaries in Fireflies'),
  managed('granola', 'Search meeting notes in Granola'),
  managed('lucid', 'Search Lucidchart diagrams and Lucidspark boards'),
  {
    appId: 'linear',
    name: 'Linear',
    description: 'Find, create and update issues, projects and comments in Linear',
    url: 'https://mcp.linear.app/mcp',
    registration: 'dynamic',
  },
  {
    appId: 'github',
    name: 'GitHub',
    description: 'Work with repositories, issues and pull requests on GitHub',
    url: 'https://api.githubcopilot.com/mcp/',
    registration: 'preregistered',
  },
  {
    appId: 'asana',
    name: 'Asana',
    description: 'Find, create and update tasks and projects in Asana',
    url: 'https://mcp.asana.com/v2/mcp',
    registration: 'preregistered',
  },
  {
    appId: 'sentry',
    name: 'Sentry',
    description: 'Investigate issues, errors and releases in Sentry',
    url: 'https://mcp.sentry.dev/mcp',
    registration: 'dynamic',
  },
  {
    appId: 'stripe',
    name: 'Stripe',
    description: 'Look up customers, payments and subscriptions in Stripe',
    url: 'https://mcp.stripe.com',
    registration: 'dynamic',
  },
]

export function findHostedMcpServer(appId: string): HostedMcpServer | undefined {
  return HOSTED_MCP_SERVERS.find((server) => server.appId === appId)
}

function sameAddress(a: string, b: string): boolean {
  const normalize = (url: string) => url.trim().replace(/\/+$/, '').toLowerCase()
  return normalize(a) === normalize(b)
}

/**
 * The hosted server a workspace's own server connects to, judged by its address: a managed
 * connector's canonical endpoints (a Hex workspace host, a Databricks tenant), or the documented URL.
 */
export function hostedMcpServerAt(url: string | null | undefined): HostedMcpServer | undefined {
  if (!url) return undefined
  return HOSTED_MCP_SERVERS.find(
    (server) =>
      (server.managedConnectorId && isManagedMcpConnectorUrl(server.managedConnectorId, url)) ||
      (server.url !== undefined && sameAddress(server.url, url))
  )
}
