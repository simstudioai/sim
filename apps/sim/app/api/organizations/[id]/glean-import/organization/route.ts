import { getGleanOrganizationImportContract } from '@/lib/api/contracts/glean-import'
import {
  gleanImportReadRoutePolicy,
  presentOrganizationRun,
  presentRunError,
} from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { getGleanOrganizationImport } from '@/lib/glean/import/application/organization'

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: getGleanOrganizationImportContract,
  operation: getGleanOrganizationImport.operation,
  useCase: getGleanOrganizationImport,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: ({ blocked, run, lastImport, listingRunId, listingError }) => ({
    blocked,
    run: run && presentOrganizationRun(run),
    lastImport: lastImport && {
      ...presentOrganizationRun(lastImport),
      outcomes: lastImport.outcomes,
    },
    listingRunId,
    listingError: presentRunError(listingError),
  }),
})
