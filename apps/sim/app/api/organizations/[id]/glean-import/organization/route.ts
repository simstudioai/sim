import { getGleanOrganizationImportContract } from '@/lib/api/contracts/glean-import'
import {
  gleanImportReadRoutePolicy,
  presentOrganizationError,
  presentOrganizationRun,
} from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { getGleanOrganizationImport } from '@/lib/glean/import/application/organization'

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: getGleanOrganizationImportContract,
  operation: getGleanOrganizationImport.operation,
  useCase: getGleanOrganizationImport,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: ({ blocked, run, last, listing, listingError }) => ({
    blocked,
    run: run && presentOrganizationRun(run),
    last: last && { ...presentOrganizationRun(last), outcomes: last.outcomes },
    listing,
    listingError: presentOrganizationError(listingError),
  }),
})
