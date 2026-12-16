import { finishGleanImportStepContract } from '@/lib/api/contracts/glean-import'
import { gleanImportRoutePolicy } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { finishGleanImportStep } from '@/lib/glean/import/application/person'

export const POST = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: finishGleanImportStepContract,
  operation: finishGleanImportStep.operation,
  useCase: finishGleanImportStep,
  mapInput: ({ params, body }) => ({ organizationId: params.id, ...body }),
  present: () => ({ success: true as const }),
})
