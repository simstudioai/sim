import type { FlooCreateAppParams, FlooCreateAppResponse } from '@/tools/floo/types'
import { FLOO_MCP_OUTPUTS, FLOO_MCP_URL, flooMcpCallBody, parseFlooMcpResponse } from '@/tools/floo/utils'
import type { ToolConfig } from '@/tools/types'

export const flooCreateAppTool: ToolConfig<FlooCreateAppParams, FlooCreateAppResponse> = {
  id: 'floo_create_app',
  name: 'Floo Create App',
  description:
    'Create a Floo app from a GitHub repository or with code Floo hosts; a Floo-hosted app\u2019s first deploy starts at once',
  version: '1.0.0',
  effect: 'write',

  params: {
    apiKey: {
      type: 'string',
      required: true,
      visibility: 'user-only',
      description: 'Floo API key (sent as a Bearer token to the Floo MCP server)',
    },
    name: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'Name for the new app',
    },
    orgId: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description: 'Organization ID to create the app in (defaults to the key owner\u2019s organization)',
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
      flooMcpCallBody('create_app', {
        name: params.name,
        ...(params.orgId ? { org_id: params.orgId } : {}),
      }),
  },

  transformResponse: parseFlooMcpResponse,

  outputs: FLOO_MCP_OUTPUTS,
}
