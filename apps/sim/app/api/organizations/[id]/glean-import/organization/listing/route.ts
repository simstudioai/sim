import { startGleanOrganizationListingContract } from '@/lib/api/contracts/glean-import'
import {
  gleanImportRoutePolicy,
  presentOrganizationRun,
} from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { lookForGleanOrganizationItems } from '@/lib/glean/import/application/organization'

export const POST = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: startGleanOrganizationListingContract,
  operation: lookForGleanOrganizationItems.operation,
  useCase: lookForGleanOrganizationItems,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: (run) => ({ run: presentOrganizationRun(run) }),
})
