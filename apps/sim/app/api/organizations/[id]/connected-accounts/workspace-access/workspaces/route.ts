import { searchOrganizationAccountWorkspacesContract } from '@/lib/api/contracts/organization-accounts'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  organizationAccountAccessOperations,
  searchOrganizationAccountWorkspaces,
} from '@/lib/credential-groups/application/organization-access'

export const GET = defineInternalJsonRoute({
  contract: searchOrganizationAccountWorkspacesContract,
  auth: internalSessionAuth,
  operation: organizationAccountAccessOperations.read,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-accounts:workspace-search' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, query }) => ({ organizationId: params.id, search: query.search }),
  useCase: searchOrganizationAccountWorkspaces,
})
