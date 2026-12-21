import { createDataDrainContract, listDataDrainsContract } from '@/lib/api/contracts/data-drains'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  authorizeDataDrainOperation,
  createDataDrain,
  listDataDrains,
} from '@/ee/data-drains/application/drains'
import { dataDrainOperations } from '@/ee/data-drains/application/operations'
import { dataDrainRouteErrorPolicy } from '@/ee/data-drains/lib/route-policy'
import { serializeDrain } from '@/ee/data-drains/lib/serializers'

export const GET = defineInternalJsonRoute({
  contract: listDataDrainsContract,
  auth: internalSessionAuth,
  operation: dataDrainOperations.list,
  rateLimit: internalRateLimits.none({
    reason: 'Preserves existing organization-admin data-drain route policy',
  }),
  errorPolicy: dataDrainRouteErrorPolicy,
  beforeParse: async ({ principal, params }) => {
    if (typeof params.id === 'string')
      await authorizeDataDrainOperation(principal, dataDrainOperations.list, {
        organizationId: params.id,
      })
  },
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listDataDrains,
  present: (rows) => ({
    drains: rows.map((row) => ({ ...serializeDrain(row), failing: row.failing })),
  }),
})

export const POST = defineInternalJsonRoute({
  contract: createDataDrainContract,
  auth: internalSessionAuth,
  operation: dataDrainOperations.create,
  rateLimit: internalRateLimits.none({
    reason: 'Preserves existing organization-admin data-drain route policy',
  }),
  errorPolicy: dataDrainRouteErrorPolicy,
  beforeParse: async ({ principal, params }) => {
    if (typeof params.id === 'string')
      await authorizeDataDrainOperation(principal, dataDrainOperations.create, {
        organizationId: params.id,
      })
  },
  mapInput: ({ params, body }) => ({ organizationId: params.id, body }),
  useCase: createDataDrain,
  present: (row) => ({ drain: serializeDrain(row) }),
})
