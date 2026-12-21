import { searchWorkspaceKnowledgeContract } from '@/lib/api/contracts/knowledge'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalKnowledgeErrorPolicies } from '@/lib/knowledge/api/route-policies'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { searchFromSearchPage } from '@/lib/knowledge/live/search-page'

export const POST = defineInternalJsonRoute({
  contract: searchWorkspaceKnowledgeContract,
  auth: internalSessionAuth,
  operation: knowledgeOperations.search,
  rateLimit: internalRateLimits.none({
    reason:
      'Provider limits apply independently to each user grant; requests have bounded fanout and deadlines',
  }),
  errorPolicy: internalKnowledgeErrorPolicies.search,
  mapInput: ({ body: { reopened, ...search } }, { request }) => ({
    ...search,
    reopened,
    signal: request.signal,
    surface: 'dashboard' as const,
    activitySurface: 'search' as const,
  }),
  useCase: searchFromSearchPage,
  present: (data) => ({ success: true as const, data }),
})
