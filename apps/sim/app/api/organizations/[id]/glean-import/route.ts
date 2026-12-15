import { getGleanImportContract } from '@/lib/api/contracts/glean-import'
import { gleanImportReadRoutePolicy, presentRun } from '@/lib/api/server/glean-import-routes'
import { defineInternalJsonRoute } from '@/lib/api/server/routes'
import { getGleanImport } from '@/lib/glean/import/application/person'

export const GET = defineInternalJsonRoute({
  ...gleanImportReadRoutePolicy,
  contract: getGleanImportContract,
  operation: getGleanImport.operation,
  useCase: getGleanImport,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: ({ settings, latestRun, firstImportedAt, ...rest }) => ({
    import: {
      ...rest,
      shutoffAt: settings?.shutoffAt.toISOString() ?? null,
      paused: settings?.pausedAt != null,
      latestRun: latestRun && presentRun(latestRun),
      firstImportedAt: firstImportedAt?.toISOString() ?? null,
    },
  }),
})
