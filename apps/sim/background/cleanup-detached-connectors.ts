import { createLogger } from '@sim/logger'
import { task } from '@trigger.dev/sdk'
import { expireRestorableConnectors } from '@/lib/knowledge/connectors/restorable'

const logger = createLogger('CleanupDetachedConnectors')

export async function runCleanupDetachedConnectors(signal?: AbortSignal) {
  const result = await expireRestorableConnectors(signal)
  logger.info('Expired restorable connectors queued for deletion', result)
  return result
}

export const cleanupDetachedConnectorsTask = task({
  id: 'cleanup-detached-connectors',
  queue: { concurrencyLimit: 1 },
  retry: { maxAttempts: 1 },
  run: (_payload: Record<string, never>, { signal }) => runCleanupDetachedConnectors(signal),
})
