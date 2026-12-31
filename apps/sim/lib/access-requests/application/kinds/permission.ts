import { AuditAction, AuditResourceType } from '@sim/audit'
import { permissionGroup } from '@sim/db/schema'
import { truncateAtCodePoint } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import { ACCESS_GRANT_NAME_MAX_LENGTH } from '@/lib/access-grants/constants'
import type { ExpandedAccessGrantItem } from '@/lib/access-grants/items'
import {
  type AccessGrantActor,
  addApprovedAccessGrantItems,
  findPersonalAccessGrant,
  findRequestedWorkspaceGrant,
  insertAccessGrantMembers,
  insertAccessGrantRecord,
} from '@/lib/access-grants/repository'
import {
  fitsItems,
  loadPolicyReview,
  preparePolicyReview,
} from '@/lib/access-requests/application/kinds/policy-review'
import {
  decisionFromPreview,
  lockApproverAndRequesters,
} from '@/lib/access-requests/application/kinds/shared'
import type { AccessRequestKindResolver } from '@/lib/access-requests/application/kinds/types'
import type { AccessRequestActor } from '@/lib/access-requests/application/principal'
import { adoptWorkspaceOnlyRequests } from '@/lib/access-requests/filing'
import type { StoredAccessRequest } from '@/lib/access-requests/repository'
import type { AccessRequestDecision } from '@/lib/access-requests/schemas'
import type { WorkspaceUseCaseAuditEntry } from '@/lib/core/application/authorized-workspace-use-case'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'

function grantActor(actor: AccessRequestActor): AccessGrantActor {
  return actor.kind === 'user'
    ? { kind: 'user', id: actor.userId }
    : { kind: 'organization_api_key', id: actor.keyId }
}

/** `label` as a grant name, made unique by the request that created the grant. */
function grantName(label: string, requestId: string): string {
  const suffix = ` (${requestId.slice(0, 8)})`
  return truncateAtCodePoint(label, ACCESS_GRANT_NAME_MAX_LENGTH - suffix.length, '').concat(suffix)
}

interface GrantApplication {
  executor: DbTransaction
  row: StoredAccessRequest
  actor: AccessGrantActor
  items: readonly ExpandedAccessGrantItem[]
  workspaceIds: string[]
  endsAt: Date | null
  reason: string
  now: Date
}

/** Adds the items `reusable` lacks to it, or has `create` make a grant holding them all. */
async function applyToGrant(
  { executor, row, actor, items, now }: GrantApplication,
  find: (fits: (heldKeys: readonly string[]) => boolean) => Promise<{
    id: string
    name: string
    itemKeys: string[]
  } | null>,
  create: () => Promise<{ id: string; name: string }>
): Promise<NonNullable<AccessRequestDecision['grant']>> {
  const reusable = await find(fitsItems(items))
  if (!reusable)
    return { ...(await create()), change: 'created', items: items.map((item) => item.key) }
  const newItems = items.filter((item) => !reusable.itemKeys.includes(item.key))
  await addApprovedAccessGrantItems(executor, row.organizationId, reusable.id, actor, newItems, now)
  return {
    id: reusable.id,
    name: reusable.name,
    change: 'items_added',
    items: newItems.map((item) => item.key),
  }
}

/** Gives one requester the items through their personal grant at the reviewed place. */
function grantToPerson(application: GrantApplication, requester: { name: string }) {
  const { executor, row, actor, items, workspaceIds, endsAt, reason, now } = application
  return applyToGrant(
    application,
    (fits) =>
      findPersonalAccessGrant(
        executor,
        row.organizationId,
        row.requesterId,
        workspaceIds[0] ?? null,
        endsAt,
        fits
      ),
    async () => {
      const name = grantName(`Personal access for ${requester.name}`, row.id)
      const id = await insertAccessGrantRecord(
        executor,
        row.organizationId,
        actor,
        {
          audience: 'people',
          personalUserId: row.requesterId,
          name,
          reason,
          endsAt: null,
          items: [...items],
          workspaceIds,
          directoryGroupId: null,
        },
        now
      )
      await insertAccessGrantMembers(
        executor,
        row.organizationId,
        id,
        actor,
        [{ userId: row.requesterId, endsAt }],
        now
      )
      return { id, name }
    }
  )
}

/** Gives the workspace the items through the grant its earlier approvals made. */
function grantToWorkspace(application: GrantApplication, workspace: { id: string; name: string }) {
  const { executor, row, actor, items, endsAt, reason, now } = application
  return applyToGrant(
    application,
    (fits) => findRequestedWorkspaceGrant(executor, row.organizationId, workspace.id, endsAt, fits),
    async () => {
      const name = grantName(`Workspace access for ${workspace.name}`, row.id)
      const id = await insertAccessGrantRecord(
        executor,
        row.organizationId,
        actor,
        {
          audience: 'workspaces',
          fromRequests: true,
          name,
          reason,
          endsAt,
          items: [...items],
          workspaceIds: [workspace.id],
          directoryGroupId: null,
        },
        now
      )
      return { id, name }
    }
  )
}

/**
 * A feature, integration, model, tool, connector or authentication request. Approval applies it
 * one of three ways, which the preview and its fingerprint already reflect:
 *
 * - `policy` lifts the restriction in the requester's governing permission group, for everyone
 *   that group governs.
 * - `grant` changes no group. It gives each requester the item and its prerequisites through their
 *   personal grant, in the request's workspace or everywhere: one per requester, place and end
 *   date, created on their first approval there and reused after, so it names only them and never
 *   counts toward the organization's grant cap.
 * - `workspace_grant` gives them to the workspace, everyone working in it and its automated runs,
 *   through one grant per workspace and end date that approvals create and reuse.
 *
 * `endsAt` ends the access either grant gives.
 */
export const permissionKind: AccessRequestKindResolver = {
  label: 'permission',
  applyFields: ['outcome', 'appliesIn', 'endsAt'],
  prepare: preparePolicyReview,
  lock: lockApproverAndRequesters,
  async review(args) {
    const { preview, policy, grantPlan, requests, stale } = await loadPolicyReview(args)
    return {
      preview,
      async apply({ executor, row, decision, source, now }) {
        if (!policy.group || !policy.delta)
          throw new OrchestrationError(
            'conflict',
            'The governing permission group is no longer available'
          )
        /** Only an item no person can use has a request here that does not name the workspace. */
        if (
          row.workspaceId &&
          [...requests, ...stale].some(({ requestedFor }) => requestedFor !== 'workspace') &&
          preview.request.requestedFor === 'workspace'
        )
          await adoptWorkspaceOnlyRequests(executor, {
            organizationId: row.organizationId,
            workspaceId: row.workspaceId,
            targetKey: row.targetKey,
          })
        /** Every request of the entry: what `applied` says it got, and none for a stale one. */
        const entry = (applied: (request: StoredAccessRequest) => AccessRequestDecision) => [
          ...requests.map((request) => ({ requestId: request.id, decision: applied(request) })),
          ...stale.map((request) => ({ requestId: request.id, decision: null })),
        ]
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
          return { entry: entry(() => decisionFromPreview(preview)) }
        }
        const endsAt = decision.endsAt ? new Date(decision.endsAt) : null
        if (endsAt && endsAt <= now)
          throw new OrchestrationError('validation', 'The end date must be in the future')
        /** Everyone it would reach can already use it there, so approving only fulfills. */
        if (preview.alreadyAvailable)
          return { entry: entry(() => decisionFromPreview(preview, { grant: null })) }
        if (!grantPlan)
          throw new OrchestrationError('internal', 'The grant outcome was not reviewed')
        const application = {
          executor,
          actor: grantActor(source.actor),
          items: grantPlan.items,
          workspaceIds: grantPlan.places.workspaceIds,
          endsAt,
          now,
        }
        const reasonOf = (request: StoredAccessRequest) =>
          request.reason || 'Approved access request'
        if (preview.outcome === 'workspace_grant') {
          if (!row.workspaceId)
            throw new OrchestrationError('internal', 'The workspace grant names no workspace')
          /** The request opened may be one this closes, so the grant comes from one it approves. */
          const from = requests.find(({ id }) => id === row.id) ?? requests[0] ?? row
          const grant = await grantToWorkspace(
            { ...application, row: from, reason: reasonOf(from) },
            { id: row.workspaceId, name: preview.impact.workspaceNames[0] ?? 'workspace' }
          )
          return { entry: entry(() => decisionFromPreview(preview, { grant })) }
        }
        const grants = new Map<string, AccessRequestDecision['grant']>()
        for (const request of grantPlan.recipients) {
          const person = preview.request.requesters.find(
            ({ requestId }) => requestId === request.id
          )
          grants.set(
            request.id,
            await grantToPerson(
              { ...application, row: request, reason: reasonOf(request) },
              { name: person?.name || person?.email || 'member' }
            )
          )
        }
        return {
          entry: entry((request) =>
            decisionFromPreview(preview, { grant: grants.get(request.id) ?? null })
          ),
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
    outcomes: [],
    appliesIn: decision.appliesIn,
    grant: decision.grant,
    grantPlaces: null,
    grantItems: null,
    alreadyAvailable: false,
  }),
  projectAudit: (decision, request): WorkspaceUseCaseAuditEntry[] => {
    if (decision.outcome !== 'policy' && decision.grant) {
      const toWorkspace = decision.outcome === 'workspace_grant'
      const entry = {
        resourceType: AuditResourceType.ACCESS_GRANT,
        resourceId: decision.grant.id,
        resourceName: decision.grant.name,
        metadata: {
          requestId: request.id,
          ...(toWorkspace
            ? { workspaceId: request.workspaceId }
            : { userId: request.requester.id }),
          items: decision.grant.items ?? [],
        },
      }
      if (decision.grant.change !== 'created')
        return [{ ...entry, action: AuditAction.ACCESS_GRANT_UPDATED }]
      return [
        { ...entry, action: AuditAction.ACCESS_GRANT_CREATED },
        ...(toWorkspace ? [] : [{ ...entry, action: AuditAction.ACCESS_GRANT_MEMBER_ADDED }]),
      ]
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
