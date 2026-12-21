import { type NextRequest, NextResponse } from 'next/server'
import { deleteTableRowsAsyncContract } from '@/lib/api/contracts/tables'
import { parseRequest } from '@/lib/api/server'
import { checkSessionOrInternalAuth } from '@/lib/auth/hybrid'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import type { Filter } from '@/lib/table'
import { TableQueryValidationError } from '@/lib/table/errors'
import { assertRowDelete } from '@/lib/table/mutation-locks'
import { startTableRowsDelete } from '@/lib/table/orchestration/delete-rows'
import { toLegacyFilter } from '@/lib/table/query-builder/converters'
import {
  accessError,
  checkAccess,
  tableFilterError,
  userTableAccessPrincipal,
} from '@/app/api/table/utils'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

interface RouteParams {
  params: Promise<{ tableId: string }>
}

/**
 * POST /api/table/[tableId]/delete-async
 *
 * Kicks off a background "select all" delete: the client sends the active filter (and an optional
 * exclusion set) instead of every row id. Claims the table's single job slot (mutually exclusive
 * with imports), captures a `created_at` cutoff so rows inserted while the job runs survive, then
 * runs the paginated delete worker detached.
 */
export const POST = withRouteHandler(async (request: NextRequest, { params }: RouteParams) => {
  const requestId = generateRequestId()

  const authResult = await checkSessionOrInternalAuth(request, { requireWorkflowId: false })
  if (!authResult.success || !authResult.userId) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }
  const userId = authResult.userId

  const parsed = await parseRequest(deleteTableRowsAsyncContract, request, { params })
  if (!parsed.success) return parsed.response
  const { tableId } = parsed.data.params
  const { workspaceId, filter: wireFilter, excludeRowIds, estimatedCount } = parsed.data.body
  // Dual-grammar wire: a predicate downgrades losslessly-or-throws to the
  // legacy Filter the runners/persisted payloads still compile. A shape the
  // union accepted but the downgrade rejects (hybrid node, eq-with-array) is
  // caller error — 400, never the generic 500.
  let filter: Filter | undefined
  try {
    filter = toLegacyFilter(wireFilter)
  } catch (error) {
    if (error instanceof TableQueryValidationError) {
      return NextResponse.json({ error: error.message }, { status: 400 })
    }
    throw error
  }

  const access = await checkAccess(tableId, userTableAccessPrincipal(authResult, userId), 'write')
  if (!access.ok) return accessError(access, requestId, tableId)
  const { table } = access

  if (table.workspaceId !== workspaceId) {
    return NextResponse.json({ error: 'Invalid workspace ID' }, { status: 400 })
  }
  if (table.archivedAt) {
    return NextResponse.json({ error: 'Cannot delete from an archived table' }, { status: 400 })
  }

  // Gate the delete lock at enqueue: an admitted job runs to completion, so the
  // lock must be checked before the job is created (the worker is a trusted
  // continuation and does not re-check).
  assertRowDelete(table)

  // Validate the filter up front so the caller gets immediate feedback (the worker reuses it).
  const filterError = tableFilterError(wireFilter, table.schema.columns)
  if (filterError) return filterError

  const jobId = await startTableRowsDelete({
    table,
    userId,
    filter,
    excludeRowIds,
    estimatedCount,
  })
  if (!jobId) {
    return NextResponse.json(
      { error: 'A job is already in progress for this table' },
      { status: 409 }
    )
  }

  return NextResponse.json({ success: true, data: { tableId, jobId } })
})
