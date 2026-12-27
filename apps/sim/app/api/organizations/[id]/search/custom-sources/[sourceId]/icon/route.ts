import { removeCustomSourceIconContract } from '@/lib/api/contracts/custom-search-sources'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { removeOrganizationCustomSourceIcon } from '@/ee/sim-search/application/custom-source-icon'
import { customSourceOperations } from '@/ee/sim-search/application/custom-source-operations'

export const DELETE = defineInternalJsonRoute({
  contract: removeCustomSourceIconContract,
  auth: internalSessionAuth,
  operation: customSourceOperations.setIcon,
  rateLimit: internalRateLimits.none({ reason: 'Session-only organization settings' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, sourceId: params.sourceId }),
  useCase: removeOrganizationCustomSourceIcon,
  present: () => ({ success: true as const }),
})
