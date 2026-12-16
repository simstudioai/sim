import { v2RestoreKnowledgeConnectorContract } from '@/lib/api/contracts/v2/knowledge'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2KnowledgeErrorPolicies } from '@/lib/knowledge/api/route-policies'
import { restoreKnowledgeConnector } from '@/lib/knowledge/application/connectors'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'

export const POST = defineV2JsonRoute({
  contract: v2RestoreKnowledgeConnectorContract,
  auth: v2ApiKeyAuth,
  operation: knowledgeOperations.restoreConnector,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2KnowledgeErrorPolicies.concealKnowledgeBaseAuthorization,
  mapInput: ({ params, body }) => ({
    knowledgeBaseId: params.knowledgeBaseId,
    connectorId: params.connectorId,
    assertedWorkspaceId: body.workspaceId,
    source: 'api' as const,
  }),
  useCase: restoreKnowledgeConnector,
  present: ({ connectorId, status }) => ({
    data: { id: connectorId, restored: true as const, status },
  }),
})
