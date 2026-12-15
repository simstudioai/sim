import { getGleanImportRunContract } from '@/lib/api/contracts/glean-import'
import { gleanImportReadRoutePolicy, presentRun } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { getGleanImportRun } from '@/lib/glean/import/application/person'

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: getGleanImportRunContract,
  operation: getGleanImportRun.operation,
  useCase: getGleanImportRun,
  mapInput: ({ params }) => ({ organizationId: params.id, runId: params.runId }),
  present: ({ run }) => ({ run: presentRun(run) }),
})
