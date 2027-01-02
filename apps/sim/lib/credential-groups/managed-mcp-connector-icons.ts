import {
  AtomicMailIcon,
  CodaIcon,
  DatabricksIcon,
  FirefliesIcon,
  GranolaIcon,
  HexIcon,
  HubspotIcon,
  LucidIcon,
  McpIcon,
  NotionIcon,
  ZoomIcon,
} from '@/components/icons'
import type { ManagedMcpConnectorId } from '@/lib/credential-groups/managed-mcp-connectors'

const MANAGED_MCP_CONNECTOR_ICONS = {
  atomicmail: AtomicMailIcon,
  fireflies: FirefliesIcon,
  granola: GranolaIcon,
  hex: HexIcon,
  hubspot: HubspotIcon,
  lucid: LucidIcon,
  zoom: ZoomIcon,
  coda: CodaIcon,
  notion: NotionIcon,
  databricks: DatabricksIcon,
  glean: McpIcon,
} as const satisfies Record<ManagedMcpConnectorId, typeof FirefliesIcon>

export function getManagedMcpConnectorIcon(connectorId: ManagedMcpConnectorId) {
  return MANAGED_MCP_CONNECTOR_ICONS[connectorId]
}
