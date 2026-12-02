import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { sweepSessionSandboxes } from '@/lib/execution/remote-sandbox/session'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const logger = createLogger('CleanupSessionSandboxesAPI')

/** Runs the session sandbox retention sweep; see {@link sweepSessionSandboxes}. */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'session sandbox cleanup')
  if (authError) return authError

  const { paused, expired, failures } = await sweepSessionSandboxes()
  const summary = { ...paused, ...(expired ? { expired } : {}) }
  if (failures.length > 0) {
    return NextResponse.json(
      { error: getErrorMessage(failures[0], 'Failed to sweep session sandboxes'), ...summary },
      { status: 500 }
    )
  }
  logger.info('Swept paused and expired sandboxes', summary)
  return NextResponse.json({ success: true, ...summary })
})
