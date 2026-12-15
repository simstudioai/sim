import { getGleanImportAdoptionContract } from '@/lib/api/contracts/glean-import'
import { gleanImportReadRoutePolicy } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { getGleanImportAdoption } from '@/lib/glean/import/application/admin'

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: getGleanImportAdoptionContract,
  operation: getGleanImportAdoption.operation,
  useCase: getGleanImportAdoption,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: ({ shutoffAt, ...adoption }) => ({
    adoption: { ...adoption, shutoffAt: shutoffAt?.toISOString() ?? null },
  }),
})
