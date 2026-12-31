import { createLogger } from '@sim/logger'
import { task } from '@trigger.dev/sdk'
import type { CleanupJobPayload } from '@/lib/billing/cleanup-dispatcher'
import { withRetentionAudit } from '@/lib/cleanup/audit'
import { DEFAULT_BATCH_SIZE, DEFAULT_MAX_BATCHES_PER_TABLE } from '@/lib/cleanup/batch-delete'
import { retentionCleanupQueue } from '@/lib/cleanup/queue'
import { cleanupFileVersions, fileRetentionOwners } from '@/lib/file-retention'

const logger = createLogger('CleanupFileVersions')
const MAX_VERSIONS_PER_RUN = DEFAULT_BATCH_SIZE * DEFAULT_MAX_BATCHES_PER_TABLE

export async function runCleanupFileVersions(payload: CleanupJobPayload): Promise<void> {
  const startTime = Date.now()
  const owners = fileRetentionOwners(payload)
  await withRetentionAudit(payload, async (tally, cutoff) => {
    const deleted = await cleanupFileVersions(
      owners,
      { plan: payload.plan, cutoff, label: payload.label },
      MAX_VERSIONS_PER_RUN
    )
    tally('fileVersions', deleted)
    const elapsed = ((Date.now() - startTime) / 1000).toFixed(2)
    logger.info(`File version cleanup: ${deleted} released in ${elapsed}s`, {
      label: payload.label,
    })
  })
}

export const cleanupFileVersionsTask = task({
  id: 'cleanup-file-versions',
  machine: 'large-1x',
  queue: retentionCleanupQueue,
  retry: { maxAttempts: 1 },
  run: runCleanupFileVersions,
})
