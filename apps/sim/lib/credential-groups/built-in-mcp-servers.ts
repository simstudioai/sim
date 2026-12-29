import { mcpServers } from '@sim/db/schema'
import { sql } from 'drizzle-orm'
import { CUSTOM_MCP_CONNECTOR_ID } from '@/lib/credential-groups/managed-mcp-connectors'

/**
 * Leaves out servers the organization added itself, for reads that describe or connect servers by
 * their catalog entry. A row with no connector still matches, so callers keep reporting it.
 */
export function builtInMcpServerCondition() {
  return sql`${mcpServers.managedConnectorId} IS DISTINCT FROM ${CUSTOM_MCP_CONNECTOR_ID}`
}
