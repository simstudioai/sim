import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import {
  getTableContract,
  getTableQuerySchema,
  updateTableContract,
} from '@/lib/api/contracts/tables'
import {
  defineInternalJsonRoute,
  internalErrorResponse,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { isZodError, validationErrorResponse } from '@/lib/api/server/validation'
import { checkSessionOrInternalAuth } from '@/lib/auth/hybrid'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { internalTableErrorPolicies, internalTableSessionOrExecutorAuth } from '@/lib/table/api'
import { tableOperations } from '@/lib/table/application/operations'
import { readTableDetailsUseCase, updateTableSettingsUseCase } from '@/lib/table/application/tables'
import { performDeleteTable } from '@/lib/table/orchestration'
import { normalizeColumn, toWireTimestamp } from '@/lib/table/wire'
import {
  accessError,
  checkAccess,
  orchestrationOutcomeErrorResponse,
  tableLockErrorResponse,
  userTableAccessPrincipal,
} from '@/app/api/table/utils'

const logger = createLogger('TableDetailAPI')

interface TableRouteParams {
  params: Promise<{ tableId: string }>
}

/** GET /api/table/[tableId] - Retrieves a single table's details. */
export const GET = defineInternalJsonRoute({
  contract: getTableContract,
  operation: tableOperations.read,
  auth: internalTableSessionOrExecutorAuth,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing internal table detail behavior',
  }),
  errorPolicy: {
    ...internalTableErrorPolicies.concealTableAuthorization,
    unhandled: () => internalErrorResponse(500, { error: 'Failed to get table' }),
  },
  mapInput: ({ params, query }, { principal }) => ({
    tableId: params.tableId,
    workspaceId: principal.kind === 'delegated' ? principal.workspaceId : query.workspaceId,
  }),
  useCase: readTableDetailsUseCase,
  present: ({ table, maxRows }) => ({
    success: true as const,
    data: {
      table: {
        id: table.id,
        name: table.name,
        description: table.description,
        schema: {
          columns: table.schema.columns.map(normalizeColumn),
          ...(table.schema.workflowGroups ? { workflowGroups: table.schema.workflowGroups } : {}),
        },
        metadata: table.metadata ?? null,
        rowCount: table.rowCount,
        maxRows,
        folderId: table.folderId ?? null,
        locks: table.locks,
        workspaceId: table.workspaceId,
        createdBy: table.createdBy,
        createdAt: toWireTimestamp(table.createdAt),
        updatedAt: toWireTimestamp(table.updatedAt),
        jobStatus: table.jobStatus ?? null,
        jobId: table.jobId ?? null,
        jobType: table.jobType ?? null,
        jobError: table.jobError ?? null,
        jobRowsProcessed: table.jobRowsProcessed ?? 0,
      },
    },
  }),
})

/** PATCH /api/table/[tableId] - Renames, moves, or changes the locks of a table, all at once. */
export const PATCH = defineInternalJsonRoute({
  contract: updateTableContract,
  operation: tableOperations.update,
  useCase: updateTableSettingsUseCase,
  auth: internalSessionAuth,
  rateLimit: internalRateLimits.none({
    reason: 'Preserve existing internal table settings behavior',
  }),
  errorPolicy: internalTableErrorPolicies.concealTableAuthorization,
  mapInput: ({ params, body }) => ({ tableId: params.tableId, ...body }),
  present: ({ table }) => ({ success: true as const, data: { table } }),
})

/** DELETE /api/table/[tableId] - Archives a table. */
export const DELETE = withRouteHandler(
  async (request: NextRequest, { params }: TableRouteParams) => {
    const requestId = generateRequestId()
    const { tableId } = await params

    try {
      const authResult = await checkSessionOrInternalAuth(request, { requireWorkflowId: false })
      if (!authResult.success || !authResult.userId) {
        logger.warn('Unauthorized table delete attempt')
        return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
      }

      const { searchParams } = new URL(request.url)
      const validated = getTableQuerySchema.parse({
        workspaceId: searchParams.get('workspaceId'),
      })

      const result = await checkAccess(
        tableId,
        userTableAccessPrincipal(authResult, authResult.userId),
        'write'
      )
      if (!result.ok) return accessError(result, requestId, tableId)

      const { table } = result

      if (table.workspaceId !== validated.workspaceId) {
        return NextResponse.json({ error: 'Invalid workspace ID' }, { status: 400 })
      }

      const outcome = await performDeleteTable({
        table,
        userId: authResult.userId,
        requestId,
        request,
      })
      if (!outcome.success) {
        return orchestrationOutcomeErrorResponse(outcome, 'Failed to delete table')
      }

      return NextResponse.json({
        success: true,
        data: {
          message: 'Table archived successfully',
        },
      })
    } catch (error) {
      const lockError = tableLockErrorResponse(error)
      if (lockError) return lockError
      if (isZodError(error)) {
        return validationErrorResponse(error)
      }

      logger.error('Error deleting table:', error)
      return NextResponse.json({ error: 'Failed to delete table' }, { status: 500 })
    }
  }
)
