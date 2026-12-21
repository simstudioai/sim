import { db } from '@sim/db'
import { userTableRows } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { and, eq } from 'drizzle-orm'
import { type NextRequest, NextResponse } from 'next/server'
import {
  v1DeleteTableRowContract,
  v1GetTableRowContract,
  v1UpdateTableRowContract,
} from '@/lib/api/contracts/v1/tables'
import { parseRequest } from '@/lib/api/server'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import type { RowData, TableSchema } from '@/lib/table'
import { updateRow } from '@/lib/table'
import { namedRowMapper } from '@/lib/table/cell-format'
import { buildIdByName, rowDataNameToId } from '@/lib/table/column-keys'
import { signalTableRowsChanged } from '@/lib/table/events'
import { performDeleteTableRow, recordTableRowChange } from '@/lib/table/orchestration'
import { tableInWorkspace } from '@/lib/table/rows/scope'
import { createExactEmptyTableRowSecretProvenance } from '@/lib/table/rows/secret-provenance'
import {
  accessError,
  checkAccess,
  orchestrationErrorResponse,
  orchestrationOutcomeErrorResponse,
  tableLockErrorResponse,
} from '@/app/api/table/utils'
import {
  capabilityGovernedUserId,
  checkRateLimit,
  checkWorkspaceScope,
  createRateLimitResponse,
  requireRateLimitPrincipal,
  requireWorkspaceRequestActor,
  tableAccessPrincipal,
  v1ValidationErrorResponse,
  v1ValidationErrorResponseFromError,
} from '@/app/api/v1/middleware'

const logger = createLogger('V1TableRowAPI')

export const dynamic = 'force-dynamic'
export const revalidate = 0

interface RowRouteParams {
  params: Promise<{ tableId: string; rowId: string }>
}

/** GET /api/v1/tables/[tableId]/rows/[rowId] — Get a single row. */
export const GET = withRouteHandler(async (request: NextRequest, context: RowRouteParams) => {
  const requestId = generateRequestId()

  try {
    const rateLimit = await checkRateLimit(request, 'table-row-detail')
    if (!rateLimit.allowed) {
      return createRateLimitResponse(rateLimit)
    }

    const parsed = await parseRequest(v1GetTableRowContract, request, context, {
      validationErrorResponse: () =>
        NextResponse.json({ error: 'workspaceId query parameter is required' }, { status: 400 }),
    })
    if (!parsed.success) return parsed.response
    const { tableId, rowId } = parsed.data.params
    const { workspaceId } = parsed.data.query

    const scopeError = await checkWorkspaceScope(rateLimit, workspaceId)
    if (scopeError) return scopeError

    const result = await checkAccess(tableId, tableAccessPrincipal(rateLimit), 'read')
    if (!result.ok) return accessError(result, requestId, tableId)

    if (result.table.workspaceId !== workspaceId) {
      return NextResponse.json({ error: 'Invalid workspace ID' }, { status: 400 })
    }

    const [row] = await db
      .select({
        id: userTableRows.id,
        data: userTableRows.data,
        position: userTableRows.position,
        createdAt: userTableRows.createdAt,
        updatedAt: userTableRows.updatedAt,
      })
      .from(userTableRows)
      .where(
        and(
          eq(userTableRows.id, rowId),
          eq(userTableRows.tableId, tableId),
          tableInWorkspace(tableId, workspaceId)
        )
      )
      .limit(1)

    if (!row) {
      return NextResponse.json({ error: 'Row not found' }, { status: 404 })
    }

    const toNamedRow = namedRowMapper((result.table.schema as TableSchema).columns)
    return NextResponse.json({
      success: true,
      data: {
        row: {
          id: row.id,
          data: toNamedRow(row.data as RowData),
          position: row.position,
          createdAt:
            row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
          updatedAt:
            row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
        },
      },
    })
  } catch (error) {
    logger.error('Error getting row:', error)
    return NextResponse.json({ error: 'Failed to get row' }, { status: 500 })
  }
})

/** PATCH /api/v1/tables/[tableId]/rows/[rowId] — Partial update a single row. */
export const PATCH = withRouteHandler(async (request: NextRequest, context: RowRouteParams) => {
  const requestId = generateRequestId()

  try {
    const rateLimit = await checkRateLimit(request, 'table-row-detail')
    if (!rateLimit.allowed) {
      return createRateLimitResponse(rateLimit)
    }

    const parsed = await parseRequest(v1UpdateTableRowContract, request, context, {
      validationErrorResponse: v1ValidationErrorResponse,
    })
    if (!parsed.success) return parsed.response
    const { tableId, rowId } = parsed.data.params
    const validated = parsed.data.body

    const scopeError = await checkWorkspaceScope(rateLimit, validated.workspaceId, 'write')
    if (scopeError) return scopeError
    const actor = await requireWorkspaceRequestActor(rateLimit, validated.workspaceId)
    if (!actor.ok) return actor.response
    const actorUserId = actor.actorUserId

    const result = await checkAccess(tableId, tableAccessPrincipal(rateLimit), 'write')
    if (!result.ok) return accessError(result, requestId, tableId)

    const { table } = result

    if (table.workspaceId !== validated.workspaceId) {
      return NextResponse.json({ error: 'Invalid workspace ID' }, { status: 400 })
    }

    const idByName = buildIdByName(table.schema as TableSchema)
    const toNamedRow = namedRowMapper((table.schema as TableSchema).columns)
    const patchData = rowDataNameToId(validated.data as RowData, idByName)
    const updatedRow = await updateRow(
      {
        tableId,
        rowId,
        data: patchData,
        workspaceId: validated.workspaceId,
        actorUserId,
        capabilityGovernedUserId: capabilityGovernedUserId(rateLimit),
        /** Only a person's own session or key names a subject, so it holds their grants. */
        capabilityGovernedHoldsGrants: capabilityGovernedUserId(rateLimit) !== null,
        secretProvenance: createExactEmptyTableRowSecretProvenance(patchData),
      },
      table,
      requestId
    )

    // Live-collab: tell open viewers the change landed so they refetch.
    signalTableRowsChanged(tableId)
    // No `cancellationGuard` is passed here, so `updateRow` can't return null
    // from this caller. Defensive narrowing for TypeScript.
    if (!updatedRow) {
      return NextResponse.json({ error: 'Row not found' }, { status: 404 })
    }
    recordTableRowChange(requireRateLimitPrincipal(rateLimit), table, {
      op: 'update',
      rowId: updatedRow.id,
      rowsUpdated: Object.keys(patchData).length > 0 ? 1 : 0,
    })
    // Auto-dispatch for user edits is handled inside `updateRow` (mode: 'new').
    // Firing a second mode: 'incomplete' dispatch here would race with it AND
    // bulk-clear sibling-group outputs.

    return NextResponse.json({
      success: true,
      data: {
        row: {
          id: updatedRow.id,
          data: toNamedRow(updatedRow.data),
          position: updatedRow.position,
          createdAt:
            updatedRow.createdAt instanceof Date
              ? updatedRow.createdAt.toISOString()
              : updatedRow.createdAt,
          updatedAt:
            updatedRow.updatedAt instanceof Date
              ? updatedRow.updatedAt.toISOString()
              : updatedRow.updatedAt,
        },
        message: 'Row updated successfully',
      },
    })
  } catch (error) {
    const lockError = tableLockErrorResponse(error)
    if (lockError) return lockError
    const validationResponse = v1ValidationErrorResponseFromError(error)
    if (validationResponse) return validationResponse

    const classified = orchestrationErrorResponse(error)
    if (classified) return classified

    logger.error('Error updating row:', error)
    return NextResponse.json({ error: 'Failed to update row' }, { status: 500 })
  }
})

/** DELETE /api/v1/tables/[tableId]/rows/[rowId] — Delete a single row. */
export const DELETE = withRouteHandler(async (request: NextRequest, context: RowRouteParams) => {
  const requestId = generateRequestId()

  try {
    const rateLimit = await checkRateLimit(request, 'table-row-detail')
    if (!rateLimit.allowed) {
      return createRateLimitResponse(rateLimit)
    }

    const parsed = await parseRequest(v1DeleteTableRowContract, request, context, {
      validationErrorResponse: () =>
        NextResponse.json({ error: 'workspaceId query parameter is required' }, { status: 400 }),
    })
    if (!parsed.success) return parsed.response
    const { tableId, rowId } = parsed.data.params
    const { workspaceId } = parsed.data.query

    const scopeError = await checkWorkspaceScope(rateLimit, workspaceId, 'write')
    if (scopeError) return scopeError

    const result = await checkAccess(tableId, tableAccessPrincipal(rateLimit), 'write')
    if (!result.ok) return accessError(result, requestId, tableId)

    if (result.table.workspaceId !== workspaceId) {
      return NextResponse.json({ error: 'Invalid workspace ID' }, { status: 400 })
    }

    const outcome = await performDeleteTableRow({ table: result.table, rowId, requestId })
    if (!outcome.success) {
      return orchestrationOutcomeErrorResponse(outcome, 'Failed to delete row')
    }

    // Live-collab: tell open viewers the change landed so they refetch.
    signalTableRowsChanged(tableId)
    recordTableRowChange(requireRateLimitPrincipal(rateLimit), result.table, {
      op: 'delete',
      rowId,
      rowsDeleted: 1,
    })

    return NextResponse.json({
      success: true,
      data: {
        message: 'Row deleted successfully',
        deletedCount: 1,
      },
    })
  } catch (error) {
    const lockError = tableLockErrorResponse(error)
    if (lockError) return lockError
    const classified = orchestrationErrorResponse(error)
    if (classified) return classified
    logger.error('Error deleting row:', error)
    return NextResponse.json({ error: 'Failed to delete row' }, { status: 500 })
  }
})
