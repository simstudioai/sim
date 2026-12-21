import { listDataDrainRunsContract } from '@/lib/api/contracts/data-drains'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { authorizeDataDrainOperation, listDataDrainRuns } from '@/ee/data-drains/application/drains'
import { dataDrainOperations } from '@/ee/data-drains/application/operations'
import { dataDrainRouteErrorPolicy } from '@/ee/data-drains/lib/route-policy'
import { serializeDrainRun } from '@/ee/data-drains/lib/serializers'

export const GET = defineInternalJsonRoute({
  contract: listDataDrainRunsContract,
  auth: internalSessionAuth,
  operation: dataDrainOperations.runs,
  rateLimit: internalRateLimits.none({
    reason: 'Preserves existing organization-admin data-drain route policy',
  }),
  errorPolicy: dataDrainRouteErrorPolicy,
  beforeParse: async ({ principal, params }) => {
    if (typeof params.id === 'string')
      await authorizeDataDrainOperation(principal, dataDrainOperations.runs, {
        organizationId: params.id,
      })
  },
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    drainId: params.drainId,
    limit: query?.limit,
  }),
  useCase: listDataDrainRuns,
  present: (rows) => ({ runs: rows.map(serializeDrainRun) }),
})
