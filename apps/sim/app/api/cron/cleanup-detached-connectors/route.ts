import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { getJobQueue } from '@/lib/core/async-jobs'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { CLEANUP_DISPATCH_MAX_ATTEMPTS } from '@/background/cleanup-dispatch'

export const dynamic = 'force-dynamic'

const logger = createLogger('DetachedConnectorCleanupAPI')
const DETACHED_CONNECTOR_CLEANUP_INTERVAL_MS = 60 * 60 * 1000

/** GET /api/cron/cleanup-detached-connectors — delete disconnected sources whose restore window passed. */
export const GET = withRouteHandler(async (request: NextRequest) => {
  try {
    const authError = verifyCronAuth(request, 'detached connector cleanup')
    if (authError) return authError

    const queue = await getJobQueue()
    const scheduleWindow = Math.floor(Date.now() / DETACHED_CONNECTOR_CLEANUP_INTERVAL_MS)
    const jobId = await queue.enqueue(
      'cleanup-dispatch',
      { jobType: 'cleanup-detached-connectors' },
      {
        maxAttempts: CLEANUP_DISPATCH_MAX_ATTEMPTS,
        jobId: `cleanup-dispatch:cleanup-detached-connectors:${scheduleWindow}`,
        name: 'Detached connector cleanup dispatch',
        concurrencyKey: 'cleanup-dispatch:cleanup-detached-connectors',
        concurrencyLimit: 1,
        runner: async () => {
          const { dispatchCleanupJobs } = await import('@/lib/billing/cleanup-dispatcher')
          return dispatchCleanupJobs('cleanup-detached-connectors')
        },
      }
    )

    logger.info('Detached connector cleanup dispatch enqueued', { jobId })
    return NextResponse.json({ triggered: true, jobId })
  } catch (error) {
    logger.error('Failed to dispatch detached connector cleanup:', { error })
    return NextResponse.json(
      { error: 'Failed to dispatch detached connector cleanup' },
      { status: 500 }
    )
  }
})
