import {
  addTableColumnContract,
  deleteTableColumnContract,
  updateTableColumnContract,
} from '@/lib/api/contracts/tables'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalTableErrorPolicies } from '@/lib/table/api'
import {
  addTableColumnUseCase,
  deleteTableColumnUseCase,
  updateTableColumnUseCase,
} from '@/lib/table/application/columns'
import { tableOperations } from '@/lib/table/application/operations'
import type { TableDefinition } from '@/lib/table/types'
import { normalizeColumn } from '@/lib/table/wire'

const rateLimit = internalRateLimits.none({
  reason: 'Existing authenticated table column mutations have no request-rate policy',
})

function presentColumns({ table }: { table: TableDefinition }) {
  return {
    success: true as const,
    data: { columns: table.schema.columns.map(normalizeColumn) },
  }
}

/** POST /api/table/[tableId]/columns - Adds a column to the table schema. */
export const POST = defineInternalJsonRoute({
  contract: addTableColumnContract,
  operation: tableOperations.addColumn,
  useCase: addTableColumnUseCase,
  auth: internalSessionAuth,
  rateLimit,
  errorPolicy: internalTableErrorPolicies.concealTableGroupAuthorization,
  mapInput: ({ params, body }) => ({ tableId: params.tableId, ...body }),
  present: presentColumns,
})

/** PATCH /api/table/[tableId]/columns - Updates a column (rename, type change, constraints). */
export const PATCH = defineInternalJsonRoute({
  contract: updateTableColumnContract,
  operation: tableOperations.updateColumn,
  useCase: updateTableColumnUseCase,
  auth: internalSessionAuth,
  rateLimit,
  errorPolicy: internalTableErrorPolicies.concealTableGroupAuthorization,
  mapInput: ({ params, body }) => ({ tableId: params.tableId, ...body }),
  present: presentColumns,
})

/** DELETE /api/table/[tableId]/columns - Deletes a column from the table schema. */
export const DELETE = defineInternalJsonRoute({
  contract: deleteTableColumnContract,
  operation: tableOperations.deleteColumn,
  useCase: deleteTableColumnUseCase,
  auth: internalSessionAuth,
  rateLimit,
  errorPolicy: internalTableErrorPolicies.concealTableGroupAuthorization,
  mapInput: ({ params, body }) => ({ tableId: params.tableId, ...body }),
  present: presentColumns,
})
