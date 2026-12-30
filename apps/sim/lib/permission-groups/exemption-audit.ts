import { AuditAction, AuditResourceType, recordExemptedAccess } from '@sim/audit'
import { createLogger } from '@sim/logger'
import {
  type ExemptionUse,
  withExemptionListener,
} from '@/lib/permission-groups/exemption-use.server'

const logger = createLogger('ExemptionAudit')

interface ExemptedAttempt {
  /** What was attempted and from where, shared by its repeats. */
  attempt: Record<string, unknown>
  /** Metadata true of this occurrence alone, such as its run. */
  occurrence?: Record<string, unknown>
}

/**
 * Records that an admin was let past something their permission group blocks for its members. The
 * entry is about the restriction, so what the attempt then did, or whether it succeeded, is in that
 * operation's own entries. Never throws.
 */
export function recordExemptionUse(
  { group, restriction }: ExemptionUse,
  { attempt, occurrence }: ExemptedAttempt
): void {
  try {
    recordExemptedAccess({
      key: JSON.stringify([group.id, restriction, attempt]),
      params: {
        workspaceId: group.workspaceId,
        actorId: group.userId,
        action: AuditAction.ACCESS_EXEMPTION_USED,
        resourceType: AuditResourceType.PERMISSION_GROUP,
        resourceId: group.id,
        resourceName: group.name,
        description: `Used an admin exemption from "${group.name}" for ${restriction}`,
        metadata: {
          ...(group.workspaceId ? {} : { organizationId: group.organizationId }),
          restriction,
          ...attempt,
        },
      },
      occurrenceMetadata: occurrence,
    })
  } catch (error) {
    logger.error('Failed to record an exemption use', { error, restriction })
  }
}

/**
 * Runs a gate that sits outside any application operation, such as a raw route's, recording what an
 * exemption lets past it as `attempt`. Without a name nothing is recorded here, for a check that
 * only decides what a page shows.
 */
export function withNamedAttempt<T>(attempt: string | undefined, gate: () => T): T {
  if (attempt === undefined) return gate()
  return withExemptionListener(
    (use) => recordExemptionUse(use, { attempt: { operation: attempt } }),
    gate,
    attempt
  )
}
