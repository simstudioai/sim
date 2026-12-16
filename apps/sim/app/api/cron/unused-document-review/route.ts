import { createLogger } from '@sim/logger'
import { type NextRequest, NextResponse } from 'next/server'
import { verifyCronAuth } from '@/lib/auth/internal'
import { getJobQueue } from '@/lib/core/async-jobs'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'

export const dynamic = 'force-dynamic'

const logger = createLogger('UnusedDocumentReviewAPI')
const UNUSED_DOCUMENT_REVIEW_INTERVAL_MS = 24 * 60 * 60 * 1000

/**
 * GET /api/cron/unused-document-review — archive unanswered unused documents and queue this week's
 * digests. Runs on its own schedule, not the cleanup dispatcher: the 30-day archive date was
 * promised in the digest.
 */
export const GET = withRouteHandler(async (request: NextRequest) => {
  try {
    const authError = verifyCronAuth(request, 'unused document review')
    if (authError) return authError

    const queue = await getJobQueue()
    const scheduleWindow = Math.floor(Date.now() / UNUSED_DOCUMENT_REVIEW_INTERVAL_MS)
    const jobId = await queue.enqueue(
      'unused-document-review',
      {},
      {
        maxAttempts: 1,
        jobId: `unused-document-review:${scheduleWindow}`,
        name: 'Unused document review',
        concurrencyKey: 'cleanup:unused-document-review',
        concurrencyLimit: 1,
        runner: async (_payload, signal) => {
          const { runUnusedDocumentReviewJob } = await import('@/background/unused-document-review')
          return runUnusedDocumentReviewJob(signal)
        },
      }
    )

    logger.info('Unused document review dispatched', { jobId })
    return NextResponse.json({ triggered: true, jobId })
  } catch (error) {
    logger.error('Failed to dispatch unused document review', { error })
    return NextResponse.json(
      { error: 'Failed to dispatch unused document review' },
      { status: 500 }
    )
  }
})
