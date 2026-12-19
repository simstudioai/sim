import { AuditAction, AuditResourceType } from '@sim/audit'
import { permissionGroup } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
import { ACCESS_GRANT_NAME_MAX_LENGTH, MAX_ACCESS_GRANT_ITEMS } from '@/lib/access-grants/constants'
import {
  type AccessGrantActor,
  addPersonalAccessGrantItems,
  findPersonalAccessGrant,
  insertAccessGrantRecord,
  upsertAccessGrantMembers,
} from '@/lib/access-grants/repository'
import type { WorkspaceUseCaseAuditEntry } from '@/lib/core/application/authorized-workspace-use-case'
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
import type { AccessRequestActor } from '@/ee/access-requests/lib/application/principal'

function grantActor(actor: AccessRequestActor): AccessGrantActor {
  return actor.kind === 'user'
    ? { kind: 'user', id: actor.userId }
    : { kind: 'organization_api_key', id: actor.keyId }
}

/**
 * A feature, integration, model, tool, connector or authentication request. Approval applies it
 * one of two ways, which the preview and its fingerprint already reflect:
 *
 * - `policy` lifts the restriction in the requester's governing permission group, for everyone
 *   that group governs.
 * - `grant` changes no group. It gives the requester the item and its prerequisites through their
 *   personal grant at the request's place (everywhere for a request made outside any workspace):
 *   one per requester, place and end date, created on their first approval there and reused after,
 *   so it names only them and never counts toward the organization's grant cap. Or it adds them to
 *   a chosen grant that already gives exactly this item there. `endsAt` ends their access.
 */
export const permissionKind: AccessRequestKindResolver = {
  label: 'permission',
  applyFields: ['outcome', 'grantId', 'endsAt'],
  prepare: preparePolicyReview,
  lock: lockApproverAndRequester,
  async review(args) {
    const { preview, policy, grantPlan } = await loadPolicyReview(args)
    return {
      preview,
      async apply({ executor, row, decision, source, now }) {
        if (!policy.group || !policy.delta)
          throw new OrchestrationError(
            'conflict',
            'The governing permission group is no longer available'
          )
        if (preview.resolutionKind !== 'permission' || preview.outcome === 'policy') {
          if (decision.endsAt)
            throw new OrchestrationError('validation', 'An end date applies only to a grant')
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
        }
        const endsAt = decision.endsAt ? new Date(decision.endsAt) : null
        if (endsAt && endsAt <= now)
          throw new OrchestrationError('validation', 'The end date must be in the future')
        /** The requester can already use it there, so approving only fulfills the request. */
        if (preview.alreadyAvailable)
          return { decision: decisionFromPreview(preview, { grant: null }) }
        const actor = grantActor(source.actor)
        const member = { userId: row.requesterId, endsAt }
        if (preview.grant) {
          await upsertAccessGrantMembers(
            executor,
            row.organizationId,
            preview.grant.id,
            actor,
            [member],
            now
          )
          return {
            decision: decisionFromPreview(preview, {
              grant: { ...preview.grant, change: 'member_added' },
            }),
          }
        }
        if (!grantPlan)
          throw new OrchestrationError('internal', 'The grant outcome was not reviewed')
        const added = (itemKeys: readonly string[]) =>
          grantPlan.items.filter((item) => !itemKeys.includes(item.key))
        const personal = await findPersonalAccessGrant(
          executor,
          row.organizationId,
          row.requesterId,
          row.workspaceId,
          endsAt,
          (itemKeys) => itemKeys.length + added(itemKeys).length <= MAX_ACCESS_GRANT_ITEMS
        )
        if (personal) {
          await addPersonalAccessGrantItems(
            executor,
            row.organizationId,
            personal.id,
            actor,
            added(personal.itemKeys),
            now
          )
          return {
            decision: decisionFromPreview(preview, {
              grant: { id: personal.id, name: personal.name, change: 'items_added' },
            }),
          }
        }
        const requester = preview.request.requester
        const suffix = ` (${row.id.slice(0, 8)})`
        const name = `Personal access for ${requester.name || requester.email}`
          .slice(0, ACCESS_GRANT_NAME_MAX_LENGTH - suffix.length)
          .concat(suffix)
        const grantId = await insertAccessGrantRecord(
          executor,
          row.organizationId,
          actor,
          {
            personalUserId: row.requesterId,
            name,
            reason: preview.request.reason || 'Approved access request',
            endsAt: null,
            items: grantPlan.items,
            workspaceIds: grantPlan.places.workspaceIds,
            directoryGroupId: null,
          },
          now
        )
        await upsertAccessGrantMembers(executor, row.organizationId, grantId, actor, [member], now)
        return {
          decision: decisionFromPreview(preview, {
            grant: { id: grantId, name, change: 'created' },
          }),
        }
      },
    }
  },
  presentFulfilled: (decision, common) => ({
    ...common,
    resolutionKind: 'permission',
    group: decision.group,
    currentLimitCredits: null,
    outcome: decision.outcome ?? 'policy',
    grant: decision.grant,
    grantPlaces: null,
    alreadyAvailable: false,
  }),
  projectAudit: (decision, request): WorkspaceUseCaseAuditEntry[] => {
    if (decision.outcome === 'grant' && decision.grant) {
      const entry = {
        resourceType: AuditResourceType.ACCESS_GRANT,
        resourceId: decision.grant.id,
        resourceName: decision.grant.name,
        metadata: { requestId: request.id, userId: request.requester.id },
      }
      switch (decision.grant.change) {
        case 'created':
          return [
            { ...entry, action: AuditAction.ACCESS_GRANT_CREATED },
            { ...entry, action: AuditAction.ACCESS_GRANT_MEMBER_ADDED },
          ]
        case 'items_added':
          return [{ ...entry, action: AuditAction.ACCESS_GRANT_UPDATED }]
        default:
          return [{ ...entry, action: AuditAction.ACCESS_GRANT_MEMBER_ADDED }]
      }
    }
    return decision.group && decision.changes.length
      ? [
          {
            action: AuditAction.PERMISSION_GROUP_UPDATED,
            resourceType: AuditResourceType.PERMISSION_GROUP,
            resourceId: decision.group.id,
            resourceName: decision.group.name,
            metadata: { requestId: request.id, changes: decision.changes },
          },
        ]
      : []
  },
}
