import { AuditAction, AuditResourceType } from '@sim/audit'
import { permissionGroup } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  loadPolicyReview,
  preparePolicyReview,
} from '@/ee/access-requests/lib/application/kinds/policy-review'
import {
  decisionFromPreview,
  lockApproverAndRequester,
} from '@/ee/access-requests/lib/application/kinds/shared'
import type { AccessRequestKindResolver } from '@/ee/access-requests/lib/application/kinds/types'

/**
 * A feature, integration, model, tool, connector or authentication request: approval lifts the
 * restriction in the requester's governing permission group, for everyone that group governs.
 * Apply takes no field.
 */
export const permissionKind: AccessRequestKindResolver = {
  label: 'permission',
  applyField: null,
  prepare: preparePolicyReview,
  lock: lockApproverAndRequester,
  async review(args) {
    const { preview, policy } = await loadPolicyReview(args)
    return {
      preview,
      async apply({ executor, row, now }) {
        if (!policy.group || !policy.delta)
          throw new OrchestrationError(
            'conflict',
            'The governing permission group is no longer available'
          )
        if (policy.delta.changes.length)
          await executor
            .update(permissionGroup)
            .set({ config: policy.delta.config, updatedAt: now })
            .where(
              and(
                eq(permissionGroup.id, policy.group.permissionGroupId),
                eq(permissionGroup.organizationId, row.organizationId)
              )
            )
        return { decision: decisionFromPreview(preview) }
      },
    }
  },
  presentFulfilled: (decision, common) => ({
    ...common,
    resolutionKind: 'permission',
    group: decision.group,
    currentLimitCredits: null,
  }),
  projectAudit: (decision, request) =>
    decision.group && decision.changes.length
      ? [
          {
            action: AuditAction.PERMISSION_GROUP_UPDATED,
            resourceType: AuditResourceType.PERMISSION_GROUP,
            resourceId: decision.group.id,
            resourceName: decision.group.name,
            metadata: { requestId: request.id, changes: decision.changes },
          },
        ]
      : [],
}
