import { startGleanOrganizationImportContract } from '@/lib/api/contracts/glean-import'
import {
  gleanImportRoutePolicy,
  presentOrganizationRun,
} from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { startGleanOrganizationImport } from '@/lib/glean/import/application/organization'

export const POST = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: startGleanOrganizationImportContract,
  operation: startGleanOrganizationImport.operation,
  useCase: startGleanOrganizationImport,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  present: (run) => ({ run: presentOrganizationRun(run) }),
})
