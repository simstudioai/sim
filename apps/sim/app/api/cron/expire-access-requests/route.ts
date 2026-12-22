import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { expirePendingAccessRequests } from '@/lib/access-requests/expiry'
import { verifyCronAuth } from '@/lib/auth/internal'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

const logger = createLogger('ExpireAccessRequestsAPI')

/** Closes access requests pending past their expiry; cron-authenticated. */
export const GET = withRouteHandler(async (request: NextRequest) => {
  const authError = verifyCronAuth(request, 'access request expiry')
  if (authError) return authError

  try {
    const result = await expirePendingAccessRequests()
    logger.info('Closed expired access requests', result)
    return NextResponse.json({ success: true, ...result })
  } catch (error) {
    logger.error('Failed to close expired access requests', { error })
    return NextResponse.json({ error: 'Failed to close expired access requests' }, { status: 500 })
  }
})
