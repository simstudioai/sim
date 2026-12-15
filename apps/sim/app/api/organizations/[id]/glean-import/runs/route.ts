import { startGleanImportRunContract } from '@/lib/api/contracts/glean-import'
import { gleanImportRoutePolicy, presentRun } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { startGleanImport } from '@/lib/glean/import/application/person'

export const POST = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: startGleanImportRunContract,
  operation: startGleanImport.operation,
  useCase: startGleanImport,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    action: body.action,
    itemIds: body.action === 'retry' ? body.ids : undefined,
  }),
  present: ({ run }) => ({ run: presentRun(run) }),
})
