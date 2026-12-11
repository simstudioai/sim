import type { FlooListDeploysParams, FlooListDeploysResponse } from '@/tools/floo/types'
import { FLOO_MCP_OUTPUTS, FLOO_MCP_URL, flooMcpCallBody, parseFlooMcpResponse } from '@/tools/floo/utils'
import type { ToolConfig } from '@/tools/types'

export const flooListDeploysTool: ToolConfig<FlooListDeploysParams, FlooListDeploysResponse> = {
  id: 'floo_list_deploys',
  name: 'Floo List Deploys',
  description: 'List recent deploys of a Floo app through the Floo MCP server',
  version: '1.0.0',
  effect: 'read',

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Floo API key (sent as a Bearer token to the Floo MCP server)',
    },
    appId: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'ID of the app to list deploys for',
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
    body: (params) => flooMcpCallBody('list_deploys', { app_id: params.appId }),
  },

  transformResponse: parseFlooMcpResponse,

  outputs: FLOO_MCP_OUTPUTS,
}
