import { updateGleanImportItemContract } from '@/lib/api/contracts/glean-import'
import { gleanImportRoutePolicy } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { updateGleanImportItem } from '@/lib/glean/import/application/person'

export const PATCH = defineInternalJsonRoute({
  ...gleanImportRoutePolicy,
  contract: updateGleanImportItemContract,
  operation: updateGleanImportItem.operation,
  useCase: updateGleanImportItem,
  mapInput: ({ params, body }) => ({ organizationId: params.id, itemId: params.itemId, ...body }),
  present: () => ({ success: true as const }),
})
