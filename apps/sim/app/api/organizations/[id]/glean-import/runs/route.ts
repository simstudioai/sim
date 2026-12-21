import { startGleanImportRunContract } from '@/lib/api/contracts/glean-import'
import { gleanImportRoutePolicy, presentRun } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { startGleanImportRun } from '@/lib/glean/import/application/person'

export const POST = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: startGleanImportRunContract,
  operation: startGleanImportRun.operation,
  useCase: startGleanImportRun,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  present: ({ run }) => ({ run: presentRun(run) }),
})
