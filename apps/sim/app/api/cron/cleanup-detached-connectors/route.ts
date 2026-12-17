import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { getJobQueue } from '@/lib/core/async-jobs'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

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
      'cleanup-detached-connectors',
      {},
      {
        maxAttempts: 1,
        jobId: `cleanup-detached-connectors:${scheduleWindow}`,
        name: 'Detached connector cleanup',
        concurrencyKey: 'cleanup:detached-connectors',
        concurrencyLimit: 1,
        runner: async (_payload, signal) => {
          const { runCleanupDetachedConnectors } = await import(
            '@/background/cleanup-detached-connectors'
          )
          return runCleanupDetachedConnectors(signal)
        },
      }
    )

    logger.info('Detached connector cleanup dispatched', { jobId })
    return NextResponse.json({ triggered: true, jobId })
  } catch (error) {
    logger.error('Failed to dispatch detached connector cleanup', { error })
    return NextResponse.json(
      { error: 'Failed to dispatch detached connector cleanup' },
      { status: 500 }
    )
  }
})
