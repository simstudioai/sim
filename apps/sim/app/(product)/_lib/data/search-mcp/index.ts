/** Search MCP's settings: the organization's endpoint and the apps a member may connect to it. */

export { getSearchMcpUrl } from '@/lib/knowledge/mcp/urls'
export {
  allowedSearchMcpClients,
  type SearchMcpClient,
} from '@/app/(product)/_lib/data/search-mcp/clients'
