import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { listTableJobsContract } from '@/lib/api/contracts/tables'
import { parseRequest } from '@/lib/api/server'
import { capabilityGovernedAuthUserId, checkSessionOrInternalAuth } from '@/lib/auth/hybrid'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { isWorkspaceCapabilityWithheld } from '@/lib/permission-groups/capability-assertions'
import { authenticatedPerson } from '@/lib/permission-groups/governed-subject'
import { listWorkspaceExportJobs } from '@/lib/table/jobs/service'
import { checkWorkspaceAccess } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('TableJobsAPI')

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * GET /api/table/jobs?workspaceId=…&type=export
 *
 * Lists a workspace's export jobs (running + recently finished) for the header tray. Exports are
 * excluded from the table-level job derivation, so the tray reads them here.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authResult = await checkSessionOrInternalAuth(request, { requireWorkflowId: false })
  if (!authResult.success || !authResult.userId) {
    return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  }

  const parsed = await parseRequest(listTableJobsContract, request, {})
  if (!parsed.success) return parsed.response
  const { workspaceId } = parsed.data.query

  const { hasAccess } = await checkWorkspaceAccess(workspaceId, authResult.userId)
  if (!hasAccess) {
    return NextResponse.json({ error: 'Access denied' }, { status: 403 })
  }

  /**
   * permission-group-enforced: tables.export — this listing is exports and
   * nothing else, and each row names a `jobId` that resolves to a finished
   * export file. Withheld as an empty list rather than a refusal: the caller has
   * no exports they may act on, and erroring the tray would report a failure
   * where the honest answer is that there is nothing to show.
   *
   * Keyed to the governed subject, which names nobody for an internal-JWT
   * executor call: `authResult.userId` there is the subject the executor
   * embedded, so reading it bare would hand the run's actor's group to a caller
   * the executor exemption deliberately passes ungated.
   */
  const governedUserId = capabilityGovernedAuthUserId(authResult)
  if (
    governedUserId &&
    (await isWorkspaceCapabilityWithheld(
      authenticatedPerson(governedUserId),
      workspaceId,
      'tables.export'
    ))
  ) {
    return NextResponse.json({ success: true, data: { jobs: [] } })
  }

  const jobs = await listWorkspaceExportJobs(workspaceId)
  logger.info(`Listed ${jobs.length} export jobs`, { workspaceId })
  return NextResponse.json({ success: true, data: { jobs } })
})
