import { createLogger } from '@sim/logger'
import { task } from '@trigger.dev/sdk'
import type { CleanupJobPayload } from '@/lib/billing/cleanup-dispatcher'
import { retentionCleanupQueue } from '@/lib/cleanup/queue'
import { expireRestorableConnectors } from '@/lib/knowledge/connectors/restorable'

const logger = createLogger('CleanupDetachedConnectors')

export async function runCleanupDetachedConnectors(payload: CleanupJobPayload): Promise<void> {
  const { expired, failed } = await expireRestorableConnectors()
  logger.info('Expired restorable connectors queued for deletion', {
    label: payload.label,
    expired,
    failed,
  })
}

export const cleanupDetachedConnectorsTask = task({
  id: 'cleanup-detached-connectors',
  queue: retentionCleanupQueue,
  retry: { maxAttempts: 1 },
  run: runCleanupDetachedConnectors,
})
