import { createTableViewContract, listTableViewsContract } from '@/lib/api/contracts/tables'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalTableErrorPolicies } from '@/lib/table/api'
import { tableOperations } from '@/lib/table/application/operations'
import { createTableViewUseCase, listTableViewsUseCase } from '@/lib/table/application/views'

const rateLimit = internalRateLimits.none({
  reason: 'Existing authenticated table view routes have no request-rate policy',
})

/** GET /api/table/[tableId]/views - List every saved view on a table. */
export const GET = defineInternalJsonRoute({
  contract: listTableViewsContract,
  operation: tableOperations.listViews,
  useCase: listTableViewsUseCase,
  auth: internalSessionAuth,
  rateLimit,
  errorPolicy: internalTableErrorPolicies.concealTableAuthorization,
  mapInput: ({ params, query }) => ({ tableId: params.tableId, workspaceId: query.workspaceId }),
  present: ({ views }) => ({ success: true as const, data: { views } }),
})

/** POST /api/table/[tableId]/views - Save the current filter/sort/layout as a named view. */
export const POST = defineInternalJsonRoute({
  contract: createTableViewContract,
  operation: tableOperations.createView,
  useCase: createTableViewUseCase,
  auth: internalSessionAuth,
  rateLimit,
  errorPolicy: internalTableErrorPolicies.concealTableAuthorization,
  mapInput: ({ params, body }) => ({ tableId: params.tableId, ...body, strictRefs: false }),
  present: ({ view }) => ({ success: true as const, data: { view } }),
})
