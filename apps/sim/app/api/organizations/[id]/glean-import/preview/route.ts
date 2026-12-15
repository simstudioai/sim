import { startGleanImportPreviewContract } from '@/lib/api/contracts/glean-import'
import { gleanImportRoutePolicy, presentRun } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { previewGleanImport } from '@/lib/glean/import/application/person'

export const POST = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: startGleanImportPreviewContract,
  operation: previewGleanImport.operation,
  useCase: previewGleanImport,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: ({ run }) => ({ run: presentRun(run) }),
})
