import { readSearchIntegrationAccountsContract } from '@/lib/api/contracts/knowledge/search-integrations'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalKnowledgeErrorPolicies } from '@/lib/knowledge/api/route-policies'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { readSearchIntegrationAccounts } from '@/ee/sim-search/application/search-integrations'

export const GET = defineInternalJsonRoute({
  contract: readSearchIntegrationAccountsContract,
  auth: internalSessionAuth,
  operation: knowledgeOperations.readSearchIntegrationAccounts,
  rateLimit: internalRateLimits.user({ bucketName: 'knowledge.search.integrations.accounts' }),
  errorPolicy: internalKnowledgeErrorPolicies.connectors,
  mapInput: ({ query }) => query,
  useCase: readSearchIntegrationAccounts,
  present: (data) => ({ success: true as const, data }),
})
