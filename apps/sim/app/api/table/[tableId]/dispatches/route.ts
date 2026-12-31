import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { type ActiveDispatch, listActiveDispatchesContract } from '@/lib/api/contracts/tables'
import { parseRequest } from '@/lib/api/server'
import { checkSessionOrInternalAuth } from '@/lib/auth/hybrid'
import { generateRequestId } from '@/lib/core/utils/request'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { countRunningCells, listActiveDispatches } from '@/lib/table/dispatcher'
import { accessError, checkAccess, userTableAccessPrincipal } from '@/app/api/table/utils'

const logger = createLogger('TableDispatchesAPI')

interface RouteParams {
  params: Promise<{ tableId: string }>
}

/**
 * GET /api/table/[tableId]/dispatches
 *
 * Returns active (`pending` / `dispatching`) dispatches for the table. Drives
 * the client's "about to run" overlay so refresh during a long Run-all keeps
 * the queued indicators on rows the dispatcher hasn't reached yet.
 */
export const GET = withRouteHandler(async (request: NextRequest, { params }: RouteParams) => {
  const requestId = generateRequestId()

  try {
    const authResult = await checkSessionOrInternalAuth(request, { requireWorkflowId: false })
    if (!authResult.success || !authResult.userId) {
      return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
    }

    const parsed = await parseRequest(listActiveDispatchesContract, request, { params })
    if (!parsed.success) return parsed.response
    const { tableId } = parsed.data.params

    const result = await checkAccess(
      tableId,
      userTableAccessPrincipal(authResult, authResult.userId),
      'read'
    )
    if (!result.ok) return accessError(result, requestId, tableId)

    const rows = await listActiveDispatches(tableId)
    // Unclaimed `pending` pre-stamps are real queued work while a dispatch is
    // active; with none active they're abandoned orphans that would pin the
    // "X running" badge above zero forever.
    const { byRowId: runningByRowId, hasRunning } = await countRunningCells(tableId, {
      includeUnclaimedPreStamps: rows.length > 0,
    })
    const dispatches: ActiveDispatch[] = rows.map((r) => ({
      id: r.id,
      status: r.status as 'pending' | 'dispatching',
      mode: r.mode,
      isManualRun: r.isManualRun,
      cursor: r.cursor,
      scope: r.scope,
      ...(r.limit ? { limit: r.limit } : {}),
    }))

    return NextResponse.json({
      success: true,
      data: {
        dispatches,
        runningByRowId,
        hasRunning,
      },
    })
  } catch (error) {
    logger.error('list-dispatches failed:', error)
    return NextResponse.json({ error: 'Failed to list active dispatches' }, { status: 500 })
  }
})
