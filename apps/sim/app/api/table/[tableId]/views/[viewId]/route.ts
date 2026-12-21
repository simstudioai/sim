import { deleteTableViewContract, updateTableViewContract } from '@/lib/api/contracts/tables'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalTableErrorPolicies } from '@/lib/table/api'
import { tableOperations } from '@/lib/table/application/operations'
import { deleteTableViewUseCase, updateTableViewUseCase } from '@/lib/table/application/views'

const rateLimit = internalRateLimits.none({
  reason: 'Existing authenticated table view routes have no request-rate policy',
})

/** PATCH /api/table/[tableId]/views/[viewId] - Rename, overwrite config, or set as default. */
export const PATCH = defineInternalJsonRoute({
  contract: updateTableViewContract,
  operation: tableOperations.updateView,
  useCase: updateTableViewUseCase,
  auth: internalSessionAuth,
  rateLimit,
  errorPolicy: internalTableErrorPolicies.concealTableAuthorization,
  mapInput: ({ params, body }) => ({ ...params, ...body, strictRefs: false }),
  present: ({ view }) => ({ success: true as const, data: { view } }),
})

/** DELETE /api/table/[tableId]/views/[viewId] - Remove a saved view. */
export const DELETE = defineInternalJsonRoute({
  contract: deleteTableViewContract,
  operation: tableOperations.deleteView,
  useCase: deleteTableViewUseCase,
  auth: internalSessionAuth,
  rateLimit,
  errorPolicy: internalTableErrorPolicies.concealTableAuthorization,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  present: () => ({ success: true as const, data: { deleted: true as const } }),
})
