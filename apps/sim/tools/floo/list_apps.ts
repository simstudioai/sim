import type { FlooListAppsParams, FlooListAppsResponse } from '@/tools/floo/types'
import { FLOO_MCP_OUTPUTS, FLOO_MCP_URL, flooMcpCallBody, parseFlooMcpResponse } from '@/tools/floo/utils'
import type { ToolConfig } from '@/tools/types'

export const flooListAppsTool: ToolConfig<FlooListAppsParams, FlooListAppsResponse> = {
  id: 'floo_list_apps',
  name: 'Floo List Apps',
  description: 'List the Floo apps in an organization through the Floo MCP server',
  version: '1.0.0',
  effect: 'read',

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Floo API key (sent as a Bearer token to the Floo MCP server)',
    },
    orgId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Organization ID to list apps for (defaults to the key owner\u2019s organization)',
    },
  },

  request: {
    url: FLOO_MCP_URL,
    method: 'POST',
    headers: (params) => ({
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${params.apiKey}`,
    }),
    body: (params) =>
      flooMcpCallBody('list_apps', params.orgId ? { org_id: params.orgId } : {}),
  },

  transformResponse: parseFlooMcpResponse,

  outputs: FLOO_MCP_OUTPUTS,
}
