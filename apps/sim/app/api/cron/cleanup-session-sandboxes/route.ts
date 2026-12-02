import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import {
  reapExpiredSandboxes,
  reapPausedSessionSandboxes,
} from '@/lib/execution/remote-sandbox/session'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

const logger = createLogger('CleanupSessionSandboxesAPI')

/**
 * Retention sweep for sandboxes the provider keeps past their use. An idle workbench pauses
 * instead of dying and the provider keeps it indefinitely, so this run is what bounds how long its
 * files outlive the chat's last use. Providers that leave finished or orphaned sandboxes behind
 * (Kubernetes pods) are swept in the same run. Each half is a no-op where it does not apply, and
 * each settles on its own, so one failing neither stops nor hides the other.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'session sandbox cleanup')
  if (authError) return authError

  const [paused, expired] = await Promise.allSettled([
    reapPausedSessionSandboxes(),
    reapExpiredSandboxes(),
  ])
  const summary = {
    ...(paused.status === 'fulfilled' ? paused.value : {}),
    ...(expired.status === 'fulfilled' ? { expired: expired.value } : {}),
  }
  const failures = [
    ...(paused.status === 'rejected' ? [paused.reason] : []),
    ...(expired.status === 'rejected' ? [expired.reason] : []),
  ]
  if (paused.status === 'rejected') {
    logger.error('Failed to sweep paused session sandboxes', { error: paused.reason })
  }
  if (expired.status === 'rejected') {
    logger.error('Failed to sweep expired sandboxes', { error: expired.reason })
  }
  if (failures.length > 0) {
    return NextResponse.json(
      { error: getErrorMessage(failures[0], 'Failed to sweep session sandboxes'), ...summary },
      { status: 500 }
    )
  }
  logger.info('Swept paused and expired sandboxes', summary)
  return NextResponse.json({ success: true, ...summary })
})
