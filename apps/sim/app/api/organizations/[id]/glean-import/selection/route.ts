import { updateGleanImportSelectionContract } from '@/lib/api/contracts/glean-import'
import { gleanImportRoutePolicy } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { updateGleanImportSelection } from '@/lib/glean/import/application/person'

export const PATCH = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: updateGleanImportSelectionContract,
  operation: updateGleanImportSelection.operation,
  useCase: updateGleanImportSelection,
  mapInput: ({ params, body }) => ({ organizationId: params.id, change: body }),
  present: () => ({ success: true as const }),
})
