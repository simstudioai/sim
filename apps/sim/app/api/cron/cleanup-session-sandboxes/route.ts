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
 * (Kubernetes pods) are swept in the same run. Each half is a no-op where it does not apply.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'session sandbox cleanup')
  if (authError) return authError

  try {
    const [result, expired] = await Promise.all([
      reapPausedSessionSandboxes(),
      reapExpiredSandboxes(),
    ])
    logger.info('Swept session sandboxes', { ...result, expired })
    return NextResponse.json({ success: true, ...result, expired })
  } catch (error) {
    logger.error('Failed to sweep paused session sandboxes', { error })
    return NextResponse.json(
      { error: getErrorMessage(error, 'Failed to sweep paused session sandboxes') },
      { status: 500 }
    )
  }
})
