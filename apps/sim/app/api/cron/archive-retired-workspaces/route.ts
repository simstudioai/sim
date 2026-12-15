import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { archiveExpiredRetiredWorkspaces } from '@/lib/workspaces/member-workspaces/retired'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const logger = createLogger('ArchiveRetiredWorkspacesAPI')

/** Archives workspaces retired past their retention window; cron-authenticated. */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'retired workspace archive')
  if (authError) return authError

  try {
    const result = await archiveExpiredRetiredWorkspaces()
    logger.info('Archived expired retired workspaces', result)
    return NextResponse.json({ success: true, ...result })
  } catch (error) {
    logger.error('Failed to archive expired retired workspaces', { error })
    return NextResponse.json(
      { error: getErrorMessage(error, 'Failed to archive expired retired workspaces') },
      { status: 500 }
    )
  }
})
