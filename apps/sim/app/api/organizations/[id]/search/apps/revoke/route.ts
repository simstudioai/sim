import { revokeOrganizationSearchAppContract } from '@/lib/api/contracts/organization-search-apps'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { revokeOrganizationSearchApp } from '@/lib/organizations/application/search-apps'

export const POST = defineInternalJsonRoute({
  contract: revokeOrganizationSearchAppContract,
  operation: revokeOrganizationSearchApp.operation,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-search-apps-revoke' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, key: body.key }),
  useCase: revokeOrganizationSearchApp,
  present: ({ revokedMembers, revokedClients }) => ({ revokedMembers, revokedClients }),
})
