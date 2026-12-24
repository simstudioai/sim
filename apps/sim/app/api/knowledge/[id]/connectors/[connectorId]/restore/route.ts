import { restoreKnowledgeConnectorContract } from '@/lib/api/contracts/knowledge'
import { defineInternalJsonRoute, internalRateLimits } from '@/lib/api/server/routes'
import {
  internalKnowledgeErrorPolicies,
  internalKnowledgeSessionOrExecutorAuth,
} from '@/lib/knowledge/api/route-policies'
import { restoreKnowledgeConnector } from '@/lib/knowledge/application/connectors'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'

export const POST = defineInternalJsonRoute({
  contract: restoreKnowledgeConnectorContract,
  auth: internalKnowledgeSessionOrExecutorAuth,
  operation: knowledgeOperations.restoreConnector,
  rateLimit: internalRateLimits.none({
    reason: 'Matches the internal connector-delete route it reverses',
  }),
  errorPolicy: internalKnowledgeErrorPolicies.connectors,
  mapInput: ({ params }) => ({
    connectorId: params.connectorId,
    knowledgeBaseId: params.id,
    source: 'ui' as const,
  }),
  useCase: restoreKnowledgeConnector,
  present: () => ({ success: true as const }),
})
