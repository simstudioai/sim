import { createLogger } from '@sim/logger'
import { task } from '@trigger.dev/sdk'
import { runUnusedDocumentReview } from '@/lib/knowledge/documents/unused-review'

const logger = createLogger('UnusedDocumentReview')

export async function runUnusedDocumentReviewJob(signal?: AbortSignal) {
  const result = await runUnusedDocumentReview(signal)
  logger.info('Unused document review finished', result)
  return result
}

export const unusedDocumentReviewTask = task({
  id: 'unused-document-review',
  queue: { concurrencyLimit: 1 },
  retry: { maxAttempts: 1 },
  run: (_payload: Record<string, never>, { signal }) => runUnusedDocumentReviewJob(signal),
})
