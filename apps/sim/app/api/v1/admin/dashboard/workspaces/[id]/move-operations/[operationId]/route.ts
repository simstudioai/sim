import { getErrorMessage } from '@sim/utils/errors'
import { NextResponse } from 'next/server'
import { adminDashboardWorkspaceMoveOperationContract } from '@/lib/api/contracts/v1/admin'
import { parseRequest } from '@/lib/api/server'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { getWorkspaceMoveOperation, WorkspaceMoveError } from '@/lib/workspaces/admin-move'
import { withFullAdminAuthParams } from '@/app/api/v1/admin/middleware'
import { adminBadRequestResponse, adminInternalErrorResponse } from '@/app/api/v1/admin/responses'

interface RouteParams {
  id: string
  operationId: string
}

export const GET = withRouteHandler(
  withFullAdminAuthParams<RouteParams>(async (request, context) => {
    const parsed = await parseRequest(
      adminDashboardWorkspaceMoveOperationContract,
      request,
      context
    )
    if (!parsed.success) return parsed.response
    try {
      return NextResponse.json({
        data: await getWorkspaceMoveOperation(
          parsed.data.params.id,
          parsed.data.query.destinationOrganizationId,
          parsed.data.query.expectedOwnerId,
          parsed.data.params.operationId
        ),
      })
    } catch (error) {
      if (error instanceof WorkspaceMoveError) return adminBadRequestResponse(error.message)
      return adminInternalErrorResponse(
        getErrorMessage(error, 'Could not load the workspace-move operation')
      )
    }
  })
)
