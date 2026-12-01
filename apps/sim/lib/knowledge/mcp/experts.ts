import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Principal } from '@sim/auth/principal'
import type { NextRequest } from 'next/server'
import {
  SEARCH_EXPERTS_DESCRIPTION,
  searchExpertsInputSchema,
} from '@/lib/api/contracts/mothership-assistant-tools'
import { searchExperts } from '@/lib/knowledge/application/experts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import {
  KNOWLEDGE_MCP_READ_ONLY,
  type KnowledgeMcpToolRunner,
  projectResult,
} from '@/lib/knowledge/mcp/tool-runner'

interface SearchExpertsToolContext {
  execute: KnowledgeMcpToolRunner
  principal: Principal
  organizationId: string
  request: NextRequest
}

/** Registers `search_experts`: who knows a topic, from the items the caller's own sources return. */
export function registerSearchExpertsTool(
  server: McpServer,
  { execute, principal, organizationId, request }: SearchExpertsToolContext
) {
  server.registerTool(
    'search_experts',
    {
      title: 'Search experts',
      description: SEARCH_EXPERTS_DESCRIPTION,
      inputSchema: searchExpertsInputSchema,
      annotations: KNOWLEDGE_MCP_READ_ONLY,
    },
    async (input: unknown, extra: { signal: AbortSignal }) =>
      execute(
        'search_experts',
        knowledgeOperations.search,
        extra.signal,
        async (registry, signal) =>
          projectResult(
            await searchExperts.execute({
              principal,
              input: {
                ...searchExpertsInputSchema.parse(input),
                organizationId,
                surface: 'mcp',
                resultSecretRegistry: registry,
                signal,
              },
              request,
            }),
            registry
          )
      )
  )
}
