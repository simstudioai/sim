import { AuditAction, AuditResourceType, recordAuditOnce } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import type { CleanupJobPayload } from '@/lib/billing/cleanup-dispatcher'

const logger = createLogger('RetentionAudit')

/** Counts permanently deleted items of one kind. */
export type RetentionTally = (kind: string, count: number) => void

/**
 * Where the entry for a run belongs, or null for one that applies a plan's default period: only an
 * Enterprise organization sets its own, and its runs cover one workspace or the organization itself.
 */
function retentionAuditOwner({ plan, workspaceIds, organizationIds }: CleanupJobPayload) {
  if (plan !== 'enterprise') return null
  const [workspaceId] = workspaceIds
  if (workspaceId && workspaceIds.length === 1) {
    return { workspaceId, resourceType: AuditResourceType.WORKSPACE, resourceId: workspaceId }
  }
  const [organizationId] = organizationIds ?? []
  return organizationId && organizationIds?.length === 1
    ? {
        workspaceId: null,
        resourceType: AuditResourceType.ORGANIZATION,
        resourceId: organizationId,
      }
    : null
}

/**
 * Runs one retention cleanup and records what it deleted, if anything, even when it fails partway.
 * Awaited because a background worker can stop as soon as the run returns.
 */
export async function withRetentionAudit(
  payload: CleanupJobPayload,
  run: (tally: RetentionTally, cutoff: Date) => Promise<void>
): Promise<void> {
  const cutoff = new Date(Date.now() - payload.retentionHours * 60 * 60 * 1000)
  const deleted: Record<string, number> = {}
  try {
    await run((kind, count) => {
      if (count > 0) deleted[kind] = (deleted[kind] ?? 0) + count
    }, cutoff)
  } finally {
    const owner = retentionAuditOwner(payload)
    if (owner && Object.keys(deleted).length > 0) {
      await recordAuditOnce(generateId(), {
        workspaceId: owner.workspaceId,
        actorId: null,
        actorName: 'System',
        action: AuditAction.DATA_RETENTION_APPLIED,
        resourceType: owner.resourceType,
        resourceId: owner.resourceId,
        description: 'Permanently deleted data past its retention period',
        metadata: {
          ...(owner.workspaceId ? {} : { organizationId: owner.resourceId }),
          deleted,
          cutoff: cutoff.toISOString(),
          retentionHours: payload.retentionHours,
        },
      }).catch((error: unknown) => {
        logger.error('Failed to record a retention run', {
          label: payload.label,
          error: getErrorMessage(error),
        })
      })
    }
  }
}
