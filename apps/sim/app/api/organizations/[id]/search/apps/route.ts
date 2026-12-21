import { listOrganizationSearchAppsContract } from '@/lib/api/contracts/organization-search-apps'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { listOrganizationSearchApps } from '@/lib/organizations/application/search-apps'

export const GET = defineInternalJsonRoute({
  contract: listOrganizationSearchAppsContract,
  operation: listOrganizationSearchApps.operation,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.user({ bucketName: 'organization-search-apps-read' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listOrganizationSearchApps,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
})
