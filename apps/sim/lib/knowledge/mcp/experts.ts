import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import type { Principal } from '@sim/auth/principal'
import type { NextRequest } from 'next/server'
import { searchExpertsMcpSchema } from '@/lib/api/contracts/knowledge/mcp'
import { SEARCH_EXPERTS_DESCRIPTION } from '@/lib/api/contracts/mothership-assistant-tools'
import { OrchestrationError } from '@/lib/core/orchestration/types'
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
      inputSchema: searchExpertsMcpSchema,
      annotations: KNOWLEDGE_MCP_READ_ONLY,
    },
    async (input: unknown, extra: { signal: AbortSignal }) =>
      execute(
        'search_experts',
        knowledgeOperations.search,
        extra.signal,
        async (registry, signal, charge) =>
          projectResult(
            await searchExperts.execute({
              principal,
              input: {
                ...searchExpertsMcpSchema.parse(input),
                organizationId,
                surface: 'mcp',
                resultSecretRegistry: registry,
                signal,
                /** Each account is a separate provider search, charged as list_my_activity charges them. */
                admitReads: async (accounts) => {
                  const rejected = await charge(accounts - 1)
                  if (rejected) throw new OrchestrationError('unavailable', rejected)
                },
              },
              request,
            }),
            registry
          )
      )
  )
}
